"""Seed scout walks over Hexa/Triad blocks (demo data for the Hexa 3D map).

    bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_hexa_walks.run
    bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_hexa_walks.purge

`run` creates seed Employees named "Hexa3D Seed Scout <n>" (the purge tag, raw-inserted) and
walks them over a handful of blocks (M2, Geisha 3, J2, A7 by name, else the first blocks that
have Hexa units). A walk moves triad -> ADJACENT triad (shared edge, crossing into the next
hexa), self-avoiding, holding a heading so the route sweeps the block boustrophedon-style with
some jitter; it only re-treads triads when boxed in. 20-60 s between entries, GPS inside the
triad. Each scout owns their own block(s) and starting area and works about three days in
four, in a morning and an afternoon session (a long break between). Findings come from the
Coffee Pest Filter / Disease Filter rows: sparse, with a few spatially clustered hot spots.
Entries are written straight to the tables (no doc events, so no cumulative-alert jobs fire)
and the scouting caches are invalidated afterwards. `purge` removes the entries and the seed
Employees in one call.
"""

import json
import math
import random
from collections import defaultdict, deque
from datetime import date, timedelta

import frappe
from shapely.geometry import Point, Polygon

CROP = "Coffee"
EMP_PREFIX = "Hexa3D Seed Scout"
M_LAT = 111_320.0
MIN_HEXAS = 10
DEFAULT_BLOCKS = ("M2", "Geisha 3", "J2", "A7")
BASE_RATE = 0.04  # chance of a finding away from any hot spot
HOT_RATE = 0.65  # extra chance at a hot spot's centre
STEP_SECONDS = (20, 60)
SESSIONS = ((7 * 60, 60), (13 * 60, 60))  # (earliest start minute, start spread) - morning, afternoon
_KEY = 1e7  # vertex rounding for edge matching (~1 cm)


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
	"""Triad graph of a block: nodes with centroids (metres), shared-edge neighbours, largest component."""
	rows = frappe.get_all("Triad", filters={"block": block}, fields=["name", "row", "geojson"], limit_page_length=0)
	nodes = []  # (name, hexa, Polygon, vertex keys)
	for r in rows:
		ring = _ring(r.geojson)
		if len(ring) >= 4 and r.row:
			nodes.append((r.name, r.row, Polygon(ring), [(round(x * _KEY), round(y * _KEY)) for x, y in ring]))
	if not nodes:
		return None
	lat0 = sum(n[2].centroid.y for n in nodes) / len(nodes)
	kx = M_LAT * math.cos(math.radians(lat0))
	xy = [(n[2].centroid.x * kx, n[2].centroid.y * M_LAT) for n in nodes]
	edges, verts = defaultdict(list), defaultdict(list)
	for i, n in enumerate(nodes):
		keys = n[3]
		for a, b in zip(keys, keys[1:]):
			if a != b:
				edges[(min(a, b), max(a, b))].append(i)
		for k in set(keys):
			verts[k].append(i)
	nbrs = [set() for _ in nodes]
	for members in edges.values():
		for i in members:
			nbrs[i].update(j for j in members if j != i)
	for i, n in enumerate(nodes):  # boxed-in triads (block edge, sparse lattices) may touch at a corner
		if len(nbrs[i]) < 2:
			for k in set(n[3]):
				nbrs[i].update(j for j in verts[k] if j != i)
				for j in verts[k]:
					if j != i and len(nbrs[j]) < 2:
						nbrs[j].add(i)
	seen, best = set(), []
	for s in range(len(nodes)):
		if s in seen:
			continue
		comp, q = [s], deque([s])
		seen.add(s)
		while q:
			for j in nbrs[q.popleft()]:
				if j not in seen:
					seen.add(j)
					comp.append(j)
					q.append(j)
		if len(comp) > len(best):
			best = comp
	hops = sorted(
		math.hypot(xy[i][0] - xy[j][0], xy[i][1] - xy[j][1]) for i in range(0, len(nodes), max(1, len(nodes) // 300)) for j in nbrs[i]
	)
	spacing = hops[len(hops) // 2] if hops else 3.0
	return {"nodes": nodes, "xy": xy, "nbrs": [sorted(s) for s in nbrs], "component": best, "spacing": max(spacing, 0.5)}


def _point_in(poly, rng):
	c = poly.centroid
	minx, miny, maxx, maxy = poly.bounds
	for _ in range(40):
		p = Point(c.x + rng.uniform(-0.3, 0.3) * (maxx - minx), c.y + rng.uniform(-0.3, 0.3) * (maxy - miny))
		if poly.contains(p):
			return p
	return poly.representative_point()


def _unit(dx, dy):
	n = math.hypot(dx, dy) or 1.0
	return dx / n, dy / n


class _Walker:
	"""One scout's persistent position and heading in one block; `visited` is shared by all scouts."""

	def __init__(self, bm, visited, rng):
		self.bm, self.visited, self.rng = bm, visited, rng
		self.cur = None
		self.heading = (1.0, 0.0)
		self.side = 1

	def _free(self, i):
		return self.visited[i] == 0

	def _escape(self, src):
		"""Shortest path (excluding src) to the nearest unvisited triad, or []."""
		prev, q = {src: None}, deque([src])
		while q and len(prev) < 4000:
			i = q.popleft()
			for j in self.bm["nbrs"][i]:
				if j in prev:
					continue
				prev[j] = i
				if self._free(j):
					path = [j]
					while prev[path[-1]] != src:
						path.append(prev[path[-1]])
					return path[::-1]
				q.append(j)
		return []

	def start(self, taken):
		"""Begin a session: continue from the last position, else far from the other scouts."""
		comp = [i for i in self.bm["component"] if self._free(i)]
		if self.cur is not None:
			path = self._escape(self.cur) if not self._free(self.cur) else [self.cur]
			if path:
				self.cur = path[-1]
				return self.cur
		if not comp:
			return None
		cands = [self.rng.choice(comp) for _ in range(24)]
		xy = self.bm["xy"]
		self.cur = max(cands, key=lambda i: min([math.hypot(xy[i][0] - xy[j][0], xy[i][1] - xy[j][1]) for j in taken] or [0]))
		a = self.rng.uniform(0, 2 * math.pi)
		self.heading = (math.cos(a), math.sin(a))
		return self.cur

	def _pick(self, direction, floor):
		xy, rng = self.bm["xy"], self.rng
		best, best_s = None, None
		cx, cy = xy[self.cur]
		for j in self.bm["nbrs"][self.cur]:
			if not self._free(j):
				continue
			d = _unit(xy[j][0] - cx, xy[j][1] - cy)
			dot = d[0] * direction[0] + d[1] * direction[1]
			if dot < floor:
				continue
			s = dot + rng.gauss(0, 0.3)
			if best_s is None or s > best_s:
				best, best_s = j, s
		return best

	def step(self):
		"""Next triad(s) of the walk: normally one adjacent unvisited triad ahead; at a row end a
		sideways shift (then back the other way); when boxed in, the shortest path to fresh ground."""
		hx, hy = self.heading
		nxt = self._pick(self.heading, 0.15)
		if nxt is not None:
			self._move(nxt)
			return [nxt]
		for _ in range(2):  # try the other side if the first is blocked
			side = (-hy, hx) if self.side > 0 else (hy, -hx)
			j = self._pick(side, 0.15)
			if j is not None:
				self._move(j)
				out = [j]
				k = self._pick(side, 0.15)  # a second shift keeps successive rows apart
				if k is not None:
					self._move(k)
					out.append(k)
				self.heading = (-hx, -hy)
				return out
			self.side = -self.side
		path = self._escape(self.cur)
		for j in path:
			self._move(j)
		if path and self.rng.random() < 0.5:
			self.heading = (-hx, -hy)
		return path

	def _move(self, i):
		self.visited[i] += 1
		self.cur = i


def _hotspots(bm, rng):
	"""A few hot-spot centres per block, each with a favoured finding index and an intensity."""
	comp = bm["component"]
	n = max(2, len(comp) // 500)
	return [(rng.choice(comp), rng.uniform(0.6, 1.0), rng.random()) for _ in range(n)]


def _intensity(bm, hot, i):
	x, y = bm["xy"][i]
	sigma = 5 * bm["spacing"]
	best, pick = 0.0, None
	for c, amp, tag in hot:
		cx, cy = bm["xy"][c]
		v = amp * math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * sigma * sigma))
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


def run(farm="Endebess", scouts=3, days=5, per_walk=60, seed=7, blocks=None, max_blocks=4):
	"""Seed Coffee walks; returns counts. Dates end today; times are daytime."""
	rng = random.Random(seed)
	chosen = _blocks(farm, blocks, max_blocks)
	maps = {}
	for b in chosen:
		bm = _block_map(b)
		if bm and bm["component"]:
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
	visited = {b: defaultdict(int) for b in order}
	hot = {b: _hotspots(maps[b], rng) for b in order}
	# each scout owns blocks[si::scouts]; with fewer blocks than scouts they share, from different starts
	own = [order[si::scouts] if len(order) >= scouts else [order[si % len(order)]] for si in range(scouts)]
	walkers, starts = {}, {b: [] for b in order}
	last_doc_by_day = {}

	for d in range(int(days)):
		day = today - timedelta(days=int(days) - 1 - d)
		for si, emp in enumerate(emps):
			if int(days) >= 4 and (d + si) % 4 == 3:  # a day off: about three days in four
				continue
			block = own[si][d % len(own[si])]
			bm = maps[block]
			w = walkers.setdefault((si, block), _Walker(bm, visited[block], rng))
			for start_min, spread in SESSIONS:
				node = w.start(starts[block])
				if node is None:
					continue
				starts[block].append(node)
				made["walks"] += 1
				sec = (start_min + rng.randrange(spread)) * 60 + rng.randrange(60)
				seq = [node]
				visited[block][node] += 1
				while len(seq) < int(per_walk):
					got = w.step()
					if not got:
						break
					seq.extend(got)
				for k, i in enumerate(seq[: int(per_walk)]):
					if k:
						sec += rng.randint(*STEP_SECONDS)
					tname, hexa, tpoly, _ = bm["nodes"][i]
					p = _point_in(tpoly, rng)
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
							"latitude": f"{p.y:.7f}",
							"longitude": f"{p.x:.7f}",
						}
					)
					level, tag = _intensity(bm, hot[block], i)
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
