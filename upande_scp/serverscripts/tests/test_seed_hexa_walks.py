"""Seeded scout walks over a Hexa/Triad block (Hexa 3D map demo data).

The fixture is a `_Test` farm with one block of Hexas (5 m side, six Triads each),
so nothing touches the real Endebess blocks.

Run: bench --site <site> run-tests --module upande_scp.serverscripts.tests.test_seed_hexa_walks
"""

import json
import math
import unittest
from collections import defaultdict

import frappe
from shapely.geometry import Point, Polygon

from upande_scp.serverscripts.seed import seed_hexa_walks as S

TEST_FARM = "_Test Hexa Walk Farm"
TEST_BLOCK_LABEL = "_Test Hexa Walk BLK"
ORIGIN = (36.70, 0.20)  # lng, lat
SIDE = 5.0
M_LAT = 111_320.0


def _hexa_polygons(cx, cy):
	"""The six triad triangles of a flat-top hexagon centred (cx, cy) in metres."""
	verts = [(cx + SIDE * math.cos(math.radians(60 * k)), cy + SIDE * math.sin(math.radians(60 * k))) for k in range(6)]
	return [[(cx, cy), verts[k], verts[(k + 1) % 6]] for k in range(6)]


def _lnglat(x, y):
	return [ORIGIN[0] + x / (M_LAT * math.cos(math.radians(ORIGIN[1]))), ORIGIN[1] + y / M_LAT]


class TestSeedHexaWalks(unittest.TestCase):
	def setUp(self):
		self.addCleanup(self._teardown)
		self._teardown()
		self.farm = self._ensure_farm()
		self.block = self._ensure_block()
		self._seed()

	def _ensure_farm(self):
		if not frappe.db.exists("Farm", TEST_FARM):
			farm = frappe.get_doc({"doctype": "Farm", "farm_name": TEST_FARM})
			farm.flags.ignore_mandatory = True
			farm.insert(ignore_permissions=True)
		return TEST_FARM

	def _ensure_block(self):
		existing = frappe.db.exists("Warehouse", {"warehouse_name": TEST_BLOCK_LABEL})
		if existing:
			return existing
		doc = frappe.get_doc(
			{
				"doctype": "Warehouse",
				"warehouse_name": TEST_BLOCK_LABEL,
				"company": frappe.db.get_value("Company", {}, "name"),
				"is_group": 0,
				"custom_farm": self.farm,
				"warehouse_type": "Block",
			}
		)
		doc.insert(ignore_permissions=True)
		return doc.name

	def _seed(self):
		self.triads = {}  # name -> (hexa bed, Polygon)
		self.hexas = []
		dx, h = 1.5 * SIDE, math.sqrt(3) * SIDE
		n = 0
		for r in range(4):
			for c in range(5):
				n += 1
				cx, cy = c * dx, r * h + (h / 2 if c % 2 else 0)
				bed = f"{self.block} - Hexa {n}"
				frappe.get_doc(
					{"doctype": "Bed", "name": bed, "greenhouse": self.block, "unit_type": "Hexa", "bed": n, "farm": self.farm}
				).db_insert()
				self.hexas.append(bed)
				for t, tri in enumerate(_hexa_polygons(cx, cy), start=1):
					ring = [_lnglat(x, y) for x, y in tri] + [_lnglat(*tri[0])]
					name = f"{bed} - Triad {t}"
					feature = {"type": "Feature", "properties": {"kind": "triad"}, "geometry": {"type": "Polygon", "coordinates": [ring]}}
					frappe.get_doc(
						{
							"doctype": "Triad",
							"name": name,
							"row": bed,
							"triad": t,
							"block": self.block,
							"farm": self.farm,
							"geojson": json.dumps(feature),
						}
					).db_insert()
					self.triads[name] = (bed, Polygon(ring))
		frappe.db.commit()

	def _teardown(self):
		S.purge(farm=TEST_FARM)
		block = frappe.db.get_value("Warehouse", {"warehouse_name": TEST_BLOCK_LABEL}, "name")
		if block:
			frappe.db.delete("Triad", {"block": block})
			frappe.db.delete("Bed", {"greenhouse": block})
			frappe.delete_doc("Warehouse", block, force=True, ignore_permissions=True)
		if frappe.db.exists("Farm", TEST_FARM):
			frappe.delete_doc("Farm", TEST_FARM, force=True, ignore_permissions=True)
		frappe.db.commit()

	def _entries(self):
		return frappe.get_all(
			"Scouting Entry",
			filters={"block": self.block},
			fields=["name", "scouts_name", "date_of_capture", "time_of_capture", "block", "row", "triad", "latitude", "longitude", "crop_scouted"],
			order_by="date_of_capture, time_of_capture",
		)

	def test_run_creates_walks_inside_triads(self):
		result = S.run(farm=TEST_FARM, scouts=2, days=2, per_walk=8, seed=7)
		entries = self._entries()
		self.assertEqual(result["entries"], len(entries))
		self.assertGreater(len(entries), 0)
		scouts = {e.scouts_name for e in entries}
		for s in scouts:
			self.assertTrue(frappe.db.get_value("Employee", s, "employee_name").startswith("Hexa3D Seed Scout"))
		self.assertLessEqual(len(scouts), 2)
		for e in entries:
			self.assertEqual(e.crop_scouted, "Coffee")
			self.assertIn(e.triad, self.triads)
			bed, poly = self.triads[e.triad]
			self.assertEqual(e.row, bed)
			self.assertTrue(poly.contains(Point(float(e.longitude), float(e.latitude))), e)
			self.assertTrue(frappe.db.get_value("Scouting Entry", e.name, "block"))

	def test_times_and_gap(self):
		S.run(farm=TEST_FARM, scouts=2, days=2, per_walk=8, seed=7)
		by = defaultdict(list)
		for e in self._entries():
			by[(e.scouts_name, e.date_of_capture)].append(e.time_of_capture.total_seconds() / 60)
		self.assertTrue(by)
		for key, mins in by.items():
			self.assertEqual(mins, sorted(mins))
			gaps = [b - a for a, b in zip(mins, mins[1:])]
			self.assertTrue(any(g > 30 for g in gaps), (key, mins))  # the break between the two sessions
			within = [g for g in gaps if g <= 30]
			self.assertTrue(all(1.0 <= g <= 5.0 for g in within), (key, within))  # walk + 1-3 min inspection
			self.assertTrue(all(6 * 60 <= m <= 18 * 60 for m in mins))

	def test_stations_follow_straight_legs_every_15m(self):
		S.run(farm=TEST_FARM, scouts=1, days=1, per_walk=14, seed=3)
		entries = self._entries()[:14]  # (a walk ends at the block's far end, so a 35 m fixture gives fewer)
		self.assertGreaterEqual(len(entries), 5)
		kx = M_LAT * math.cos(math.radians(ORIGIN[1]))
		pts = [(float(e.longitude) * kx, float(e.latitude) * M_LAT) for e in entries]
		d = [math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:])]
		self.assertTrue(all(2 <= x <= 45 for x in d), d)  # a turn or a pass wrap in a 35 m block can stretch a hop
		self.assertTrue(10 <= sorted(d)[len(d) // 2] <= 22, d)

	def test_findings_have_coffee_catalogue_rows(self):
		S.run(farm=TEST_FARM, scouts=2, days=2, per_walk=20, seed=7)
		names = [e.name for e in self._entries()]
		pest_rows = frappe.get_all("Pests Scouting Entry", filters={"parent": ("in", names)}, fields=["pest", "stage", "count", "plant_section"])
		self.assertGreaterEqual(len(pest_rows), 1)
		coffee = set(frappe.get_all("Pest Filter", filters={"crop_scouted": "Coffee"}, pluck="pest"))
		self.assertTrue(all(r.pest in coffee for r in pest_rows))
		with_finding = frappe.db.count("Pests Scouting Entry", {"parent": ("in", names)}) + frappe.db.count(
			"Diseases Scouting Entry", {"parent": ("in", names)}
		)
		self.assertTrue(0.03 < with_finding / len(names) < 0.7, with_finding / len(names))

	def test_purge_removes_everything(self):
		S.run(farm=TEST_FARM, scouts=2, days=2, per_walk=8, seed=7)
		n = len(self._entries())
		self.assertGreater(n, 0)
		# another farm's purge (e.g. the real Endebess seed's) leaves this farm's seed alone
		self.assertEqual(S.purge(farm="_No Such Seed Farm"), 0)
		self.assertEqual(len(self._entries()), n)
		self.assertTrue(frappe.db.exists("Employee", {"employee_name": ("like", "Hexa3D Seed Scout%")}))
		self.assertEqual(S.purge(farm=TEST_FARM), n)
		self.assertEqual(self._entries(), [])
		# seed Employees go once they have no seed entries anywhere (another farm's seed may keep them)
		for emp in frappe.get_all("Employee", filters={"employee_name": ("like", "Hexa3D Seed Scout%")}, pluck="name"):
			self.assertTrue(frappe.db.exists("Scouting Entry", {"scouts_name": emp}), emp)
		self.assertEqual(S.purge(farm=TEST_FARM), 0)
