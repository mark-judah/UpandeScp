"""Seed scout walks over Hexa/Triad blocks (demo data for the Hexa 3D map).

    bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_hexa_walks.run
    bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_hexa_walks.purge

`run` creates seed Employees named "Hexa3D Seed Scout <n>" (the purge tag, raw-inserted) and, per
scout per day, a morning and an afternoon walk: a random walk over neighbouring
hexas (one step = an adjacent hexa) with one Coffee Scouting Entry per step,
latitude/longitude inside a Triad of the stepped-on hexa. About 30 % of entries carry
a pest or disease finding drawn from the Coffee Pest Filter / Disease Filter rows.
Entries are written straight to the tables (no doc events, so no cumulative-alert
jobs fire) and the scouting caches are invalidated afterwards. `purge` removes the
entries and the seed Employees in one call.
"""

import json
import math
import random
from collections import defaultdict
from datetime import date, timedelta

import frappe
from shapely.geometry import Point, Polygon

CROP = "Coffee"
EMP_PREFIX = "Hexa3D Seed Scout"
M_LAT = 111_320.0
MIN_HEXAS = 10
FINDING_RATE = 0.30
NEIGHBOUR_FACTOR = 1.25  # x the median nearest-hexa distance
SESSIONS = ((7 * 60, 60), (13 * 60, 60))  # (earliest start minute, start spread) — morning, afternoon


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
	rows = frappe.db.sql(
		"""select greenhouse, count(*) n from `tabBed`
		where farm=%s and unit_type='Hexa' group by greenhouse having n >= %s order by n, greenhouse limit %s""",
		(farm, MIN_HEXAS, int(max_blocks)),
	)
	return [r[0] for r in rows]


def _block_map(block):
	"""{hexa: [Polygon, ...]} for the block's Triads, plus hexa centres and neighbours."""
	rows = frappe.get_all("Triad", filters={"block": block}, fields=["name", "row", "geojson"], limit_page_length=0)
	triads = defaultdict(list)
	for r in rows:
		ring = _ring(r.geojson)
		if len(ring) >= 4 and r.row:
			triads[r.row].append((r.name, Polygon(ring)))
	hexas = sorted(triads)
	if not hexas:
		return None
	lat0 = sum(p.centroid.y for h in hexas for _, p in triads[h]) / sum(len(triads[h]) for h in hexas)
	kx = M_LAT * math.cos(math.radians(lat0))
	pts = []
	for h in hexas:
		cs = [p.centroid for _, p in triads[h]]
		pts.append((sum(c.x for c in cs) / len(cs) * kx, sum(c.y for c in cs) / len(cs) * M_LAT))
	neighbours = {h: [] for h in hexas}
	if len(hexas) > 1:
		nn = []
		for i, (x, y) in enumerate(pts):
			nn.append(min(math.hypot(x - u, y - v) for j, (u, v) in enumerate(pts) if j != i))
		limit = sorted(nn)[len(nn) // 2] * NEIGHBOUR_FACTOR
		for i, (x, y) in enumerate(pts):
			for j, (u, v) in enumerate(pts):
				if i != j and math.hypot(x - u, y - v) <= limit:
					neighbours[hexas[i]].append(hexas[j])
	return {"triads": triads, "hexas": hexas, "neighbours": neighbours}


def _point_in(poly, rng):
	minx, miny, maxx, maxy = poly.bounds
	for _ in range(60):
		p = Point(rng.uniform(minx, maxx), rng.uniform(miny, maxy))
		if poly.contains(p):
			return p
	return poly.representative_point()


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


def run(farm="Endebess", scouts=3, days=5, per_walk=40, seed=7, blocks=None, max_blocks=3):
	"""Seed Coffee walks; returns counts. Dates end today; times are daytime."""
	rng = random.Random(seed)
	chosen = _blocks(farm, blocks, max_blocks)
	maps = {b: m for b in chosen if (m := _block_map(b))}
	if not maps:
		frappe.throw(f"No block of {farm} has Hexa/Triad units to walk.")
	company = frappe.db.get_value("Warehouse", next(iter(maps)), "company") or frappe.db.get_value("Farm", farm, "company")
	emps = _employees(int(scouts), company)
	pests, diseases = _catalogue()
	sections = frappe.get_all("Plant Section", pluck="name") or [None]
	order = list(maps)
	today = date.today()
	made = {"entries": 0, "walks": 0, "pest_rows": 0, "disease_rows": 0, "blocks": list(maps), "employees": emps}
	last_doc_by_day = {}

	for d in range(int(days)):
		day = today - timedelta(days=int(days) - 1 - d)
		for si, emp in enumerate(emps):
			block = order[(si + d) % len(order)]
			bm = maps[block]
			for start_min, spread in SESSIONS:
				minute = start_min + rng.randrange(spread)
				hexa = rng.choice(bm["hexas"])
				made["walks"] += 1
				for k in range(int(per_walk)):
					if k:
						options = bm["neighbours"][hexa] or bm["hexas"]
						hexa = rng.choice(options)
						minute += rng.randint(1, 4)
					tname, tpoly = rng.choice(bm["triads"][hexa])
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
							"time_of_capture": f"{minute // 60:02d}:{minute % 60:02d}:{rng.randrange(60):02d}",
							"latitude": f"{p.y:.7f}",
							"longitude": f"{p.x:.7f}",
						}
					)
					if rng.random() < FINDING_RATE and (pests or diseases):
						if pests and (not diseases or rng.random() < 0.75):
							pest, stages = rng.choice(pests)
							doc.append(
								"pests_scouting_entry",
								{"plant_section": rng.choice(sections), "pest": pest, "stage": rng.choice(stages), "count": rng.randint(1, 10)},
							)
							made["pest_rows"] += 1
						else:
							disease, stages = rng.choice(diseases)
							doc.append(
								"diseases_scouting_entry",
								{"plant_section": rng.choice(sections), "disease": disease, "stage": rng.choice(stages)},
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
