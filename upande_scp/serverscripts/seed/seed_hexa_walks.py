"""Seed scout walks over Hexa/Triad blocks (demo data for the Hexa 3D map).

    bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_hexa_walks.run
    bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_hexa_walks.purge

`run` creates seed Employees named "Hexa3D Seed Scout <n>" (the purge tag, raw-inserted) and
walks them over a handful of blocks (M2, Geisha 3, J2, A7 by name, else the first blocks that
have Hexa units). A walk is the classic scouting ZIGZAG: straight legs from one edge of the block
to the opposite edge, turning at the edge and coming back at an angle, advancing along the
block's long axis (derived from the Triad centroids by PCA; the edges from the lattice extent).
A station (one Scouting Entry) is taken every STATION_SPACING_M along the legs (+-jitter), and is
mapped to the triad containing the point; GPS is that point. Walking is ~1 m/s plus 1-3 min of
inspection per station. A scout owns their block(s) and works about three days in four, a morning
and an afternoon session; each session carries on from where the last ended, so days cover
different ground. Findings come from the Coffee Pest Filter / Disease Filter rows: sparse, with a
few spatially clustered hot spots. Entries are written straight to the tables (no doc events, so
no cumulative-alert jobs fire) and the scouting caches are invalidated afterwards. `purge`
removes the entries and the seed Employees in one call.
"""

import json
import math
import random
from collections import defaultdict
from datetime import date, timedelta

import frappe
from shapely import STRtree
from shapely.geometry import Point, Polygon

CROP = "Coffee"
EMP_PREFIX = "Hexa3D Seed Scout"
M_LAT = 111_320.0
MIN_HEXAS = 10
DEFAULT_BLOCKS = ("M2", "Geisha 3", "J2", "A7")
# Who walks what by default (block labels): scout 1 the first tuple, and so on. Scouts 1-3 keep the
# original blocks; 4-8 each take blocks of their own, so every scout on the legend has zigzag walks.
SCOUT_PLAN = (
	("M2", "A7"),
	("Geisha 3",),
	("J2",),
	("Geisha 2",),
	("H4",),
	("D4", "A5"),
	("B1",),
	("N2",),
)
STATION_SPACING_M = 15.0  # distance between inspection stations along a leg
STATION_JITTER_M = 3.0  # +- along the leg
WALK_SPEED_MPS = 1.0
INSPECT_SECONDS = (60, 180)  # time spent at each station
LEG_ADVANCE_FRACTION = 0.5  # advance along the long axis per leg, x the band width
MAX_LEG_M = 120.0  # a walk covers a band at most this wide, so a big block is done section by section
EDGE_INSET_M = 3.0
BASE_RATE = 0.04  # chance of a finding away from any hot spot
HOT_RATE = 0.65  # extra chance at a hot spot's centre
HOT_SIGMA_M = 30.0
SESSIONS = ((7 * 60, 60), (13 * 60, 60))  # (earliest start minute, start spread) - morning, afternoon
_ERODE_M = 0.05  # stations sit this far inside a triad so GPS rounding keeps them inside


def _ring(geojson):
	g = json.loads(geojson) if isinstance(geojson, str) else geojson
	if g.get("type") == "Feature":
		g = g.get("geometry") or {}
	coords = g.get("coordinates") or []
	if g.get("type") == "MultiPolygon":
		coords = coords[0] if coords else []
	return coords[0] if coords else []


def _blocks(farm, blocks, max_blocks):
	if blocks:
		return list(blocks)
	have = frappe.db.sql(
		"""select distinct t.block, w.warehouse_name from `tabTriad` t
		left join `tabWarehouse` w on w.name = t.block where t.farm = %s""",
		farm,
	)
	by_label = {}
	for name, label in have:
		by_label[(label or "").strip().lower()] = name
		by_label[(name or "").strip().lower()] = name
	picked = [by_label[w.lower()] for w in DEFAULT_BLOCKS if w.lower() in by_label]
	if picked:
		return picked
	rows = frappe.db.sql(
		"""select greenhouse, count(*) n from `tabBed`
		where farm=%s and unit_type='Hexa' group by greenhouse having n >= %s order by n, greenhouse limit %s""",
		(farm, MIN_HEXAS, int(max_blocks)),
	)
	return [r[0] for r in rows]



def _block_map(block):
	"""A block's triads in metres, a point->triad index, its long axis and per-slice width extent."""
	rows = frappe.get_all("Triad", filters={"block": block}, fields=["name", "row", "geojson"], limit_page_length=0)
	raw = []
	for r in rows:
		ring = _ring(r.geojson)
		if len(ring) >= 4 and r.row:
			raw.append((r.name, r.row, ring))
	if not raw:
		return None
	lat0 = sum(y for _, _, ring in raw for _, y in ring) / sum(len(ring) for _, _, ring in raw)
	kx = M_LAT * math.cos(math.radians(lat0))
	polys = [Polygon([(x * kx, y * M_LAT) for x, y in ring]) for _, _, ring in raw]
	polys = [p if p.is_valid else p.buffer(0) for p in polys]
	cents = [(p.centroid.x, p.centroid.y) for p in polys]
	n = len(cents)
	mx, my = sum(c[0] for c in cents) / n, sum(c[1] for c in cents) / n
	sxx = sum((c[0] - mx) ** 2 for c in cents)
	syy = sum((c[1] - my) ** 2 for c in cents)
	sxy = sum((c[0] - mx) * (c[1] - my) for c in cents)
	ang = 0.5 * math.atan2(2 * sxy, sxx - syy)  # long axis
	ux, uy = math.cos(ang), math.sin(ang)
	vx, vy = -uy, ux
	uv = [((x - mx) * ux + (y - my) * uy, (x - mx) * vx + (y - my) * vy) for x, y in cents]
	slice_m = 4 * STATION_SPACING_M
	umin, umax = min(u for u, _ in uv), max(u for u, _ in uv)
	nb = max(1, int((umax - umin) / slice_m) + 1)
	lo, hi = [None] * nb, [None] * nb
	for u, v in uv:  # lattice extent across the block per slice along it
		b = min(nb - 1, int((u - umin) / slice_m))
		lo[b] = v if lo[b] is None else min(lo[b], v)
		hi[b] = v if hi[b] is None else max(hi[b], v)
	filled = [i for i in range(nb) if lo[i] is not None]

	def extent(u):
		b = min(nb - 1, max(0, int((u - umin) / slice_m)))
		i = min(filled, key=lambda k: abs(k - b))
		return lo[i], hi[i]

	widths = sorted(hi[i] - lo[i] for i in filled)
	eroded = [p.buffer(-_ERODE_M) if p.area > 4 * _ERODE_M**2 else p for p in polys]
	return {
		"nodes": [(raw[i][0], raw[i][1]) for i in range(n)],
		"polys": eroded,
		"tree": STRtree(eroded),
		"kx": kx,
		"origin": (mx, my),
		"axis": (ux, uy, vx, vy),
		"urange": (umin, umax),
		"extent": extent,
		"width": widths[len(widths) // 2],
		"cents": cents,
		"full": STRtree(polys),
		"fpolys": polys,
		"vrange": (min(v for _, v in uv), max(v for _, v in uv)),
	}


def _locate(bm, x, y):
	"""Index of the triad containing metre point (x, y), or None."""
	pt = Point(x, y)
	for i in bm["tree"].query(pt):
		if bm["polys"][i].contains(pt):
			return int(i)
	return None


def _inside(bm, x, y):
	"""True when metre point (x, y) lies on a triad of the block (shared edges count)."""
	pt = Point(x, y)
	return any(bm["fpolys"][i].intersects(pt) for i in bm["full"].query(pt))


def _clip(bm, a, b):
	"""End of the straight leg a->b: b, or the last point over the block before it first leaves it."""
	length = math.hypot(b[0] - a[0], b[1] - a[1])
	n = max(1, int(length / 0.5))
	last = a
	for k in range(1, n + 1):
		p = (a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)
		if not _inside(bm, *p):
			return last
		last = p
	return last


def _segment_inside(bm, a, b):
	n = max(1, int(math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5))
	return all(_inside(bm, a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(n + 1))


class _Zigzag:
	"""A scout's zigzag over one block. A walk is ONE clean zigzag: legs alternate between the two
	sides of a band (at most MAX_LEG_M wide) and each advances a constant step along the long axis,
	so legs never cross. A leg that would leave the block is clipped at its first exit and the scout
	turns there. A later walk carries on from where the last ended; at the block's far end the next
	walk starts over half a step out of phase, in the next band."""

	def __init__(self, bm, rng, phase, urange=None, full=False):
		"""`urange` limits the walk to a stretch of the block's long axis (half a block shared by two
		scouts); `full` = ONE complete pass: start at the near end of the first band, sweep every band
		once, then `done` (stations() returns nothing more)."""
		self.bm, self.rng = bm, rng
		self.urange = urange or bm["urange"]
		umin, umax = self.urange
		vmin, vmax = bm["vrange"]
		band = min(MAX_LEG_M, vmax - vmin)
		self.step = max(1.5 * STATION_SPACING_M, LEG_ADVANCE_FRACTION * min(bm["width"], MAX_LEG_M))
		self.full = full
		self.bands = max(1, math.ceil((vmax - vmin) / MAX_LEG_M)) if full else 0
		# a full pass splits the width into equal bands (no sliver band to walk back over)
		self.band_w = (vmax - vmin) / self.bands + 0.01 if full else MAX_LEG_M
		self.u = umin if full else umin + phase * (umax - umin)
		self.vb = vmin if full else vmin + rng.random() * max(0.0, (vmax - vmin) - band)
		self.pos, self.side, self.wraps = None, False, 0
		self.dir = 1  # along the long axis; a full pass snakes: each band walked the other way

	def _beyond(self, u):
		return u > self.urange[1] if self.dir > 0 else u < self.urange[0]

	@property
	def done(self):
		return self.full and self.wraps >= self.bands

	def _xy(self, u, v):
		ux, uy, vx, vy = self.bm["axis"]
		ox, oy = self.bm["origin"]
		return ox + u * ux + v * vx, oy + u * uy + v * vy

	def _u(self, p):
		ux, uy, _, _ = self.bm["axis"]
		return (p[0] - self.bm["origin"][0]) * ux + (p[1] - self.bm["origin"][1]) * uy

	def _band(self, u):
		lo, hi = self.bm["extent"](u)
		b0, b1 = max(lo, self.vb), min(hi, self.vb + self.band_w)
		if self.full:  # stay in the band: where it is pinched, walk its nearest sliver
			if b1 < b0:
				b0 = b1 = min(max(self.vb, lo), hi)
			return b0, b1
		return (b0, b1) if b1 - b0 >= 4 * EDGE_INSET_M else (lo, hi)

	def _edge(self, u, hi_side):
		b0, b1 = self._band(u)
		inset = min(EDGE_INSET_M, (b1 - b0) / 4)
		return self._xy(u, (b1 - inset) if hi_side else (b0 + inset))

	def _wrap(self):
		umin, _ = self.urange
		vmin, vmax = self.bm["vrange"]
		self.wraps += 1
		if self.full:  # next band, walked back the other way from here
			self.vb += self.band_w
			self.dir = -self.dir
			self.pos = None
			return
		self.u = umin + (self.wraps % 2) * self.step / 2
		self.vb += MAX_LEG_M
		if self.vb + MAX_LEG_M / 2 > vmax:
			self.vb = vmin
		self.pos = None

	def _seek_start(self):
		"""A start on the band's edge (moved inward until over a triad); False when the block is done."""
		for _ in range(40):
			if self._beyond(self.u + self.step * self.dir):
				self._wrap()
			if self.done:
				return False
			self.side = self.rng.random() < 0.5
			b0, b1 = self._band(self.u)
			inset = min(EDGE_INSET_M, (b1 - b0) / 4)
			v = (b1 - inset) if self.side else (b0 + inset)
			dv = -1.0 if self.side else 1.0
			for _ in range(int((b1 - b0) / 1.0)):
				p = self._xy(self.u, v)
				if _inside(self.bm, *p):
					self.pos = p
					return True
				v += dv
			self.u += self.dir * self.step / 2
		return False

	def _polyline(self, length):
		if self.pos is None and not self._seek_start():
			return []
		line = [self.pos]
		total = 0.0
		while total < length:
			us = self._u(self.pos)
			if self._beyond(us + self.step * self.dir):
				if not self.full:
					self._wrap()  # far end of the block: this walk is done
					break
				# a full pass snakes on: into the next band, back the other way, same walk
				self.wraps += 1
				if self.done:
					break
				self.vb += self.band_w
				self.dir = -self.dir
			end = _clip(self.bm, self.pos, self._edge(us + self.step * self.dir, not self.side))
			if (self._u(end) - us) * self.dir < 0.25 * self.step:  # boxed in against the block's outline
				self.u, self.pos = us + self.dir * self.step / 2, None
				break
			total += math.hypot(end[0] - self.pos[0], end[1] - self.pos[1])
			line.append(end)
			self.pos, self.side = end, not self.side
		return line

	def _at(self, line, cum, s):
		for k in range(1, len(line)):
			if s <= cum[k] or k == len(line) - 1:
				t = (s - cum[k - 1]) / ((cum[k] - cum[k - 1]) or 1.0)
				t = min(max(t, 0.0), 1.0)
				return line[k - 1][0] + (line[k][0] - line[k - 1][0]) * t, line[k - 1][1] + (line[k][1] - line[k - 1][1]) * t
		return line[0]

	def stations(self, count):
		if self.done:
			return []
		return self._stations(count)

	def _stations(self, count):
		"""`count` (x, y, triad index) stations along ONE zigzag, an arc of STATION_SPACING_M (+-jitter)
		apart, every hop a straight line over the block; the walk ends early where it can't continue."""
		bm = self.bm
		for _ in range(6):
			line = self._polyline(count * STATION_SPACING_M + 2 * STATION_JITTER_M)
			if len(line) > 1:
				break
		else:
			return []
		cum = [0.0]
		for a, b in zip(line, line[1:]):
			cum.append(cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
		out, k, prev_s, skipped = [], 0, -STATION_SPACING_M, 0
		while len(out) < count:
			s = max(0.0, k * STATION_SPACING_M + self.rng.uniform(-STATION_JITTER_M, STATION_JITTER_M))
			s = max(s, prev_s + STATION_SPACING_M - 2 * STATION_JITTER_M)
			if s > cum[-1]:
				break
			placed = None
			for off in (0, 0.3, -0.3, 0.7, -0.7):
				x, y = self._at(line, cum, min(max(s + off, 0.0), cum[-1]))
				i = _locate(bm, x, y)
				if i is not None:
					placed = (x, y, i)
					break
			if placed is None or (out and not _segment_inside(bm, (out[-1][0], out[-1][1]), (placed[0], placed[1]))):
				# a full pass skips a station that can't be reached in a straight line (a notch in the
				# outline) and carries on; two in a row ends the walk
				if self.full and skipped < 2:
					skipped += 1
					k += 1
					continue
				break
			skipped = 0
			out.append(placed)
			prev_s = s
			k += 1
		return out


def _hotspots(bm, rng):
	"""A few hot-spot centres per block (metres), each with a favoured finding and an intensity."""
	n = max(2, len(bm["cents"]) // 500)
	return [(*rng.choice(bm["cents"]), rng.uniform(0.6, 1.0), rng.random()) for _ in range(n)]


def _intensity(hot, x, y):
	best, pick = 0.0, None
	for cx, cy, amp, tag in hot:
		v = amp * math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * HOT_SIGMA_M**2))
		if v > best:
			best, pick = v, tag
	return best, pick


def _catalogue():
	pests = []
	for f in frappe.get_all("Pest Filter", filters={"crop_scouted": CROP}, fields=["name", "pest"]):
		stages = frappe.get_all("Pests Stages", filters={"parent": f.name}, pluck="stage") or ["Damages"]
		pests.append((f.pest, stages))
	diseases = []
	for f in frappe.get_all("Disease Filter", filters={"crop_scouted": CROP}, fields=["name", "disease"]):
		stages = frappe.get_all("Disease Stages", filters={"parent": f.name}, pluck="stage") or [""]
		diseases.append((f.disease, stages))
	return pests, diseases


def _employees(n, company):
	out = []
	for i in range(1, n + 1):
		name = f"{EMP_PREFIX} {i}"
		existing = frappe.db.get_value("Employee", {"employee_name": name}, "name")
		if not existing:
			# Raw insert, like upande_core's test fixtures: this site's Employee carries
			# a Server Script guard (Reference Validated) and an after_insert mailer that
			# have nothing to do with demo scouts.
			existing = f"HEXA3D-SEED-{i}"
			frappe.db.sql(
				"""insert into `tabEmployee`
					(name, creation, modified, modified_by, owner, docstatus, idx, employee_name,
					 first_name, company, status, gender, date_of_joining, date_of_birth,
					 employee_number, national_id, tax_id)
					values (%(n)s, now(), now(), 'Administrator', 'Administrator', 0, 0, %(label)s,
					 %(label)s, %(company)s, 'Active', 'Male', '2020-01-01', '1990-01-01', %(n)s, %(n)s, %(n)s)""",
				{"n": existing, "label": name, "company": company},
			)
		out.append(existing)
	return out


def _write(doc):
	"""Insert like Document.insert without doc events (no per-entry alert jobs)."""
	doc.set_user_and_timestamp()
	doc.set_new_name()
	doc.set_parent_in_children()
	doc.db_insert()
	for child in doc.get_all_children():
		child.db_insert()


def _plan(farm, scouts):
	"""SCOUT_PLAN resolved to block names on this farm (labels it lacks dropped), or None when any
	of the first `scouts` scouts would be left with no block."""
	have = frappe.db.sql(
		"""select distinct t.block, w.warehouse_name from `tabTriad` t
		left join `tabWarehouse` w on w.name = t.block where t.farm = %s""",
		farm,
	)
	by_label = {}
	for name, label in have:
		by_label[(label or "").strip().lower()] = name
		by_label[(name or "").strip().lower()] = name
	plan = [[by_label[w.lower()] for w in own if w.lower() in by_label] for own in SCOUT_PLAN[:scouts]]
	return plan if len(plan) == scouts and all(plan) else None


def run(farm="Endebess", scouts=8, days=5, per_walk=40, seed=7, blocks=None, max_blocks=4):
	"""Seed Coffee zigzag walks (`per_walk` stations per session); dates end today; times are daytime.
	Without `blocks`, scouts follow SCOUT_PLAN (one or two blocks each)."""
	rng = random.Random(seed)
	plan = None if blocks else _plan(farm, int(scouts))
	chosen = [b for own in plan for b in own] if plan else _blocks(farm, blocks, max_blocks)
	maps = {}
	for b in chosen:
		bm = _block_map(b)
		if bm:
			maps[b] = bm
	if not maps:
		frappe.throw(f"No block of {farm} has Hexa/Triad units to walk.")
	order = list(maps)
	company = frappe.db.get_value("Warehouse", order[0], "company") or frappe.db.get_value("Farm", farm, "company")
	scouts = int(scouts)
	emps = _employees(scouts, company)
	pests, diseases = _catalogue()
	findings = [("pest", p) for p in pests] + [("disease", d) for d in diseases]
	sections = frappe.get_all("Plant Section", pluck="name") or [None]
	today = date.today()
	made = {"entries": 0, "walks": 0, "pest_rows": 0, "disease_rows": 0, "blocks": order, "employees": emps}
	hot = {b: _hotspots(maps[b], rng) for b in order}
	# each scout owns blocks[si::scouts]; with fewer blocks than scouts they share, from different phases
	if plan:
		own = [[b for b in p if b in maps] or [order[si % len(order)]] for si, p in enumerate(plan)]
	else:
		own = [order[si::scouts] if len(order) >= scouts else [order[si % len(order)]] for si in range(scouts)]
	walkers = {}
	last_doc_by_day = {}

	for d in range(int(days)):
		day = today - timedelta(days=int(days) - 1 - d)
		for si, emp in enumerate(emps):
			if int(days) >= 4 and (d + si) % 4 == 3:  # a day off: about three days in four
				continue
			block = own[si][d % len(own[si])]
			bm = maps[block]
			zz = walkers.setdefault((si, block), _Zigzag(bm, rng, phase=(si * 0.31 + 0.07) % 1.0))
			for start_min, spread in SESSIONS:
				seq = zz.stations(int(per_walk))
				if not seq:
					continue
				made["walks"] += 1
				sec = (start_min + rng.randrange(spread)) * 60 + rng.randrange(60)
				prev = None
				for x, y, i in seq:
					if prev:
						sec += int(math.hypot(x - prev[0], y - prev[1]) / WALK_SPEED_MPS) + rng.randint(*INSPECT_SECONDS)
					prev = (x, y)
					tname, hexa = bm["nodes"][i]
					doc = frappe.get_doc(
						{
							"doctype": "Scouting Entry",
							"naming_series": "SCE-.YYYY.-",
							"scouts_name": emp,
							"crop_scouted": CROP,
							"block": block,
							"row": hexa,
							"triad": tname,
							"date_of_capture": day,
							"time_of_capture": f"{sec // 3600:02d}:{sec % 3600 // 60:02d}:{sec % 60:02d}",
							"latitude": f"{y / M_LAT:.7f}",
							"longitude": f"{x / bm['kx']:.7f}",
						}
					)
					level, tag = _intensity(hot[block], x, y)
					if findings and rng.random() < BASE_RATE + HOT_RATE * level:
						if tag is not None and level > 0.25 and rng.random() < 0.8:
							kind, item = findings[int(tag * len(findings)) % len(findings)]
						else:
							kind, item = rng.choice(findings)
						name, stages = item
						count = 1 + int(level * rng.uniform(2, 10))
						if kind == "pest":
							doc.append(
								"pests_scouting_entry",
								{"plant_section": rng.choice(sections), "pest": name, "stage": rng.choice(stages), "count": count},
							)
							made["pest_rows"] += 1
						else:
							doc.append(
								"diseases_scouting_entry",
								{"plant_section": rng.choice(sections), "disease": name, "stage": rng.choice(stages)},
							)
							made["disease_rows"] += 1
					_write(doc)
					made["entries"] += 1
					last_doc_by_day[day] = doc
	frappe.db.commit()
	_invalidate(last_doc_by_day.values())
	return made

# ---------- a month: every block once, fast and slow scouts ----------

# (walking m/s, inspection seconds per station)
SPEEDS = {"fast": (1.4, (30, 75)), "slow": (0.8, (120, 240))}
# (earliest start minute, start spread minutes, working minutes)
MONTH_SESSIONS = ((7 * 60, 30, 210), (13 * 60 + 30, 30, 150))
MIN_TRIADS = 60  # smaller "blocks" are slivers, not walked
PAIR_MIN_TRIADS = 1500  # a block shared by a fast and a slow scout is a big one


def _month_blocks(farm):
	return [
		r[0]
		for r in frappe.db.sql(
			"""select block, count(*) n from `tabTriad` where farm=%s
			group by block having n >= %s order by block""",
			(farm, MIN_TRIADS),
		)
	]


def _pass_sessions(bm, rng, speed, urange=None):
	"""ONE complete zigzag pass over a block (or the `urange` half of it) cut into sessions that each
	fill a session's working time at this scout's pace: [(session index, [(x, y, triad i, sec)])]."""
	mps, inspect = SPEEDS[speed]
	per_station = STATION_SPACING_M / mps + sum(inspect) / 2
	zz = _Zigzag(bm, rng, 0.0, urange=urange, full=True)
	out, pending = [], None
	for k in range(10_000):
		if zz.done and not pending:
			break
		budget = MONTH_SESSIONS[k % len(MONTH_SESSIONS)][2] * 60
		sec, prev, timed = 0, None, []
		# a session keeps walking until its working time is used: a walk stopped by the outline
		# carries on from where the scout stands, unless that is a jump (then the next session
		# starts there)
		for _ in range(20):
			left = budget - sec
			if left < per_station:
				break
			if pending:
				seq, pending = pending, None
			elif zz.done:
				break
			else:
				seq = zz.stations(max(2, int(left / per_station)))
			if not seq:
				continue
			if prev and math.hypot(seq[0][0] - prev[0], seq[0][1] - prev[1]) > 2 * STATION_SPACING_M:
				pending = seq
				break
			for x, y, i in seq:
				if prev:
					sec += int(math.hypot(x - prev[0], y - prev[1]) / mps) + rng.randint(*inspect)
				prev = (x, y)
				timed.append((x, y, i, sec))
		if timed:
			out.append(timed)
	return out


def plan_month(farm="Endebess", fast=4, slow=4, pair_every=4, seed=11, days=30):
	"""The month's plan without writing: who walks what, sessions needed vs available."""
	return _month(farm, int(fast), int(slow), int(pair_every), int(seed), int(days), write=False)


def run_month(farm="Endebess", fast=4, slow=4, pair_every=4, seed=11, days=30):
	"""Seed a month of Coffee scouting on every block of `farm`: each block walked ONCE in one
	complete zigzag pass within the last `days` days. `fast` scouts walk quickly and inspect briefly,
	`slow` ones the opposite, so in the same working time a fast scout covers more stations. Every
	`pair_every`-th big block is shared: one fast and one slow scout each take half (along its long
	axis), both starting it on the first working day. A scout's sessions are spread evenly over the
	month (Sundays off). Run `purge` first."""
	return _month(farm, int(fast), int(slow), int(pair_every), int(seed), int(days), write=True)


def _month(farm, fast, slow, pair_every, seed, days, write):
	rng = random.Random(seed)
	blocks = _month_blocks(farm)
	if not blocks:
		frappe.throw(f"No block of {farm} has Hexa/Triad units to walk.")
	speeds = ["fast"] * fast + ["slow"] * slow
	maps, cost = {}, {}
	for b in blocks:
		bm = _block_map(b)
		if bm:
			maps[b] = bm
	big = [b for b in maps if len(maps[b]["nodes"]) >= PAIR_MIN_TRIADS]
	pairs = set(big[pair_every - 1 :: pair_every]) if pair_every > 0 and fast and slow else set()
	# jobs per scout, each a list of sessions; pairs first so both halves start together
	jobs = [[] for _ in speeds]
	load = [0] * len(speeds)

	def least(kind):
		return min((k for k, sp in enumerate(speeds) if sp == kind), key=lambda k: load[k])

	for b in [b for b in maps if b in pairs]:
		bm = maps[b]
		u0, u1 = bm["urange"]
		mid = (u0 + u1) / 2
		for kind, ur in (("fast", (u0, mid)), ("slow", (mid, u1))):
			k = least(kind)
			sess = _pass_sessions(bm, rng, kind, urange=ur)
			jobs[k].append((b, sess))
			load[k] += len(sess)
	# the rest, biggest first, to whoever would finish soonest (longest-processing-time first)
	rest = sorted((b for b in maps if b not in pairs), key=lambda b: -len(maps[b]["nodes"]))
	for b in rest:
		bm = maps[b]
		best = None
		for kind in set(speeds):
			k = least(kind)
			sess = _pass_sessions(bm, random.Random(rng.random()), kind)
			if best is None or load[k] + len(sess) < best[0]:
				best = (load[k] + len(sess), k, sess)
		_, k, sess = best
		jobs[k].append((b, sess))
		load[k] += len(sess)
	today = date.today()
	workdays = [today - timedelta(days=days - 1 - d) for d in range(days)]
	workdays = [d for d in workdays if d.weekday() != 6]
	slots = [(d, si) for d in workdays for si in range(len(MONTH_SESSIONS))]
	summary = {
		"blocks": len(maps),
		"shared_blocks": sorted(pairs),
		"slots_available": len(slots),
		"scouts": [{"speed": sp, "blocks": [b for b, _ in jobs[k]], "sessions": load[k]} for k, sp in enumerate(speeds)],
		"stations": sum(len(x) for j in jobs for _, sess in j for x in sess),
	}
	if not write:
		return summary
	over = [k for k in range(len(speeds)) if load[k] > len(slots)]
	if over:
		frappe.throw(f"Scouts {over} need more sessions than the month has ({len(slots)}): add scouts.")
	company = frappe.db.get_value("Warehouse", blocks[0], "company") or frappe.db.get_value("Farm", farm, "company")
	emps = _employees(len(speeds), company)
	pests, diseases = _catalogue()
	findings = [("pest", p) for p in pests] + [("disease", d) for d in diseases]
	sections = frappe.get_all("Plant Section", pluck="name") or [None]
	hot = {b: _hotspots(maps[b], rng) for b in maps}
	made = {"entries": 0, "walks": 0, "pest_rows": 0, "disease_rows": 0}
	last_doc_by_day = {}
	for k, emp in enumerate(emps):
		flat = [(b, sess) for b, ss in jobs[k] for sess in ss]
		n = len(flat)
		for j, (b, sess) in enumerate(flat):
			# spread evenly over the month; a pair's first half-session lands on slot 0 for both
			day, si = slots[min(len(slots) - 1, (j * len(slots)) // max(n, 1))]
			start_min, spread, _ = MONTH_SESSIONS[si]
			base = (start_min + rng.randrange(spread)) * 60 + rng.randrange(60)
			made["walks"] += 1
			bm = maps[b]
			for x, y, i, sec in sess:
				doc = _station_doc(emp, b, bm, day, base + sec, x, y, i, hot[b], findings, sections, rng, made)
				_write(doc)
				made["entries"] += 1
				last_doc_by_day[day] = doc
	frappe.db.commit()
	_invalidate(last_doc_by_day.values())
	summary.update(made, employees=emps)
	return summary


def _station_doc(emp, block, bm, day, sec, x, y, i, hot, findings, sections, rng, made):
	tname, hexa = bm["nodes"][i]
	doc = frappe.get_doc(
		{
			"doctype": "Scouting Entry",
			"naming_series": "SCE-.YYYY.-",
			"scouts_name": emp,
			"crop_scouted": CROP,
			"block": block,
			"row": hexa,
			"triad": tname,
			"date_of_capture": day,
			"time_of_capture": f"{sec // 3600:02d}:{sec % 3600 // 60:02d}:{sec % 60:02d}",
			"latitude": f"{y / M_LAT:.7f}",
			"longitude": f"{x / bm['kx']:.7f}",
		}
	)
	level, tag = _intensity(hot, x, y)
	if findings and rng.random() < BASE_RATE + HOT_RATE * level:
		if tag is not None and level > 0.25 and rng.random() < 0.8:
			kind, item = findings[int(tag * len(findings)) % len(findings)]
		else:
			kind, item = rng.choice(findings)
		name, stages = item
		count = 1 + int(level * rng.uniform(2, 10))
		if kind == "pest":
			doc.append(
				"pests_scouting_entry",
				{"plant_section": rng.choice(sections), "pest": name, "stage": rng.choice(stages), "count": count},
			)
			made["pest_rows"] += 1
		else:
			doc.append(
				"diseases_scouting_entry",
				{"plant_section": rng.choice(sections), "disease": name, "stage": rng.choice(stages)},
			)
			made["disease_rows"] += 1
	return doc


def _invalidate(docs):
	from upande_scp.serverscripts.common.cache_utils import invalidate_on_change

	for doc in docs:
		invalidate_on_change(doc)


def purge(farm="Endebess"):
	"""Delete the seed entries on ``farm``'s Triads, and the seed Employees once they have no seed
	entries left anywhere; returns the entries removed. Another farm's seed is left alone."""
	emps = frappe.get_all("Employee", filters={"employee_name": ("like", f"{EMP_PREFIX} %")}, pluck="name")
	if not emps:
		return 0
	names = frappe.db.sql_list(
		"""select se.name from `tabScouting Entry` se
		where se.scouts_name in %(emps)s
		and se.triad in (select t.name from `tabTriad` t where t.farm = %(farm)s)""",
		{"emps": tuple(emps), "farm": farm},
	)
	sample = frappe.get_doc("Scouting Entry", names[0]) if names else None
	for i in range(0, len(names), 500):
		chunk = names[i : i + 500]
		for child in frappe.get_meta("Scouting Entry").get_table_fields():
			frappe.db.delete(child.options, {"parent": ("in", chunk), "parenttype": "Scouting Entry"})
		frappe.db.delete("Scouting Entry", {"name": ("in", chunk)})
	for emp in emps:
		if not frappe.db.exists("Scouting Entry", {"scouts_name": emp}):
			frappe.db.delete("Employee", {"name": emp})
	frappe.db.commit()
	if sample:
		_invalidate([sample])
	return len(names)
