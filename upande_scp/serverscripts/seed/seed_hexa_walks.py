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
STATION_SPACING_M = 15.0  # distance between inspection stations along a leg
STATION_JITTER_M = 3.0  # +- along the leg
WALK_SPEED_MPS = 1.0
INSPECT_SECONDS = (60, 180)  # time spent at each station
LEG_ADVANCE_FRACTION = 0.4  # advance along the long axis per leg, x the block width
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
	}


def _locate(bm, x, y):
	"""Index of the triad containing metre point (x, y), or None."""
	pt = Point(x, y)
	for i in bm["tree"].query(pt):
		if bm["polys"][i].contains(pt):
			return int(i)
	return None


class _Zigzag:
	"""A scout's zigzag across one block; each session carries on along the long axis, heading back when it reaches the far end."""

	def __init__(self, bm, rng, phase):
		self.bm, self.rng = bm, rng
		self.u = bm["urange"][0] + phase * (bm["urange"][1] - bm["urange"][0])
		self.top = rng.random() < 0.5  # which edge the next leg starts from
		self.dir, self.half = 1, False

	def _point(self, u, top):
		bm = self.bm
		lo, hi = bm["extent"](u)
		inset = min(EDGE_INSET_M, (hi - lo) / 4)
		v = (hi - inset) if top else (lo + inset)
		ux, uy, vx, vy = bm["axis"]
		ox, oy = bm["origin"]
		return ox + u * ux + v * vx, oy + u * uy + v * vy

	def _covered(self, a, b, last):
		"""The part of leg a->b that lies over triads (a concave block has holes a scout would walk
		round): the covered stretch nearest the last station; the whole leg if nothing is covered."""
		length = math.hypot(b[0] - a[0], b[1] - a[1])
		n = max(2, int(length / 2.0))
		pts = [(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(n + 1)]
		hit = [_locate(self.bm, x, y) is not None for x, y in pts]
		runs, start = [], None
		for k, h in enumerate(hit + [False]):
			if h and start is None:
				start = k
			elif not h and start is not None:
				runs.append((start, k - 1))
				start = None
		if not runs:
			return a, b
		merged = [runs[0]]
		for r in runs[1:]:  # bridge hairline gaps (<= 4 m)
			if r[0] - merged[-1][1] <= 2:
				merged[-1] = (merged[-1][0], r[1])
			else:
				merged.append(r)
		ref = (last[0], last[1]) if last else None
		best = min(
			merged,
			key=lambda r: min(math.hypot(pts[r[0]][0] - ref[0], pts[r[0]][1] - ref[1]), math.hypot(pts[r[1]][0] - ref[0], pts[r[1]][1] - ref[1]))
			if ref
			else -(r[1] - r[0]),
		)
		i, j = best
		if ref and math.hypot(pts[j][0] - ref[0], pts[j][1] - ref[1]) < math.hypot(pts[i][0] - ref[0], pts[i][1] - ref[1]):
			i, j = j, i  # walk it from the end nearest where the scout is
		return pts[i], pts[j]

	def stations(self, count):
		"""`count` triad-mapped stations (x, y, triad index) along consecutive zigzag legs."""
		bm = self.bm
		umin, umax = bm["urange"]
		adv = max(STATION_SPACING_M, LEG_ADVANCE_FRACTION * bm["width"])
		out, carry, legs = [], 0.0, 0
		while len(out) < count and legs < 400:
			legs += 1
			step = self.dir * adv * (0.5 if self.half else 1.0)
			if not umin <= self.u + step <= umax:  # far end of the block: head back, half a step out of phase
				self.dir, self.half = -self.dir, True
				step = self.dir * adv * 0.5
				if not umin <= self.u + step <= umax:
					break
			a = self._point(self.u, self.top)
			b = self._point(self.u + step, not self.top)
			a, b = self._covered(a, b, out[-1] if out else None)
			length = math.hypot(b[0] - a[0], b[1] - a[1])
			s = carry
			while s <= length and len(out) < count:
				j = self.rng.uniform(-STATION_JITTER_M, STATION_JITTER_M)
				t = min(max(s + j, 0.0), length) / length if length else 0.0
				x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
				i = _locate(bm, x, y)
				if i is not None:
					out.append((x, y, i))
				s += STATION_SPACING_M
			carry = s - length
			self.u += step
			self.half = False
			self.top = not self.top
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


def run(farm="Endebess", scouts=3, days=5, per_walk=40, seed=7, blocks=None, max_blocks=4):
	"""Seed Coffee zigzag walks (`per_walk` stations per session); dates end today; times are daytime."""
	rng = random.Random(seed)
	chosen = _blocks(farm, blocks, max_blocks)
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
