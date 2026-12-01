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
		for r in range(8):
			for c in range(10):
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

	def _sessions(self, per_walk=14, seed=3, scouts=1, days=1):
		S.run(farm=TEST_FARM, scouts=scouts, days=days, per_walk=per_walk, seed=seed)
		kx = M_LAT * math.cos(math.radians(ORIGIN[1]))
		out, cur, last = [], [], None
		for e in self._entries():
			t = e.time_of_capture.total_seconds()
			if last is not None and (t - last > 1800 or e.scouts_name != cur[-1][0]):
				out.append([p for _, p in cur])
				cur = []
			cur.append((e.scouts_name, (float(e.longitude) * kx, float(e.latitude) * M_LAT)))
			last = t
		out.append([p for _, p in cur])
		return out

	def test_hops_are_about_one_station_spacing(self):
		sessions = self._sessions(per_walk=5)  # the fixture block is only ~75 m across
		self.assertTrue(any(len(s) >= 4 for s in sessions), [len(s) for s in sessions])
		limit = 2 * S.STATION_SPACING_M + 2 * S.STATION_JITTER_M
		hops = [math.hypot(b[0] - a[0], b[1] - a[1]) for s in sessions for a, b in zip(s, s[1:])]
		self.assertLessEqual(max(hops), limit, hops)
		self.assertTrue(8 <= sorted(hops)[len(hops) // 2] <= 20, hops)

	def test_a_walk_is_one_zigzag_that_never_crosses_itself(self):
		from shapely.geometry import LineString

		for s in self._sessions(per_walk=30, seed=5):
			segs = [LineString([a, b]) for a, b in zip(s, s[1:]) if a != b]
			for i in range(len(segs)):
				for j in range(i + 2, len(segs)):
					self.assertFalse(segs[i].intersects(segs[j]), (i, j))

	def test_every_hop_stays_inside_the_block(self):
		kx = M_LAT * math.cos(math.radians(ORIGIN[1]))
		polys = [p.buffer(0.1 / M_LAT) for _, p in self.triads.values()]
		for s in self._sessions(per_walk=30, seed=9):
			for a, b in zip(s, s[1:]):
				n = max(1, int(math.hypot(b[0] - a[0], b[1] - a[1])))
				for k in range(n + 1):
					x, y = a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n
					pt = Point(x / kx, y / M_LAT)
					self.assertTrue(any(p.contains(pt) for p in polys), (a, b, k))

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


class TestMonthPass(TestSeedHexaWalks):
	"""run_month's building block: ONE complete pass over a block, at a fast and a slow pace."""

	def _pass(self, speed, seed=4):
		import random

		bm = S._block_map(self.block)
		return S._pass_sessions(bm, random.Random(seed), speed)

	def test_one_pass_covers_the_block_and_ends(self):
		for speed in ("fast", "slow"):
			sessions = self._pass(speed)
			self.assertTrue(sessions)
			stations = [p for s in sessions for p in s]
			# the pass reaches both ends of the block along its long axis
			bm = S._block_map(self.block)
			us = [S._Zigzag(bm, None, 0.0, full=True)._u((x, y)) for x, y, _, _ in stations]
			u0, u1 = bm["urange"]
			self.assertLess(min(us) - u0, 0.25 * (u1 - u0))
			self.assertLess(u1 - max(us), 0.25 * (u1 - u0))

	def test_fast_scout_is_quicker_per_station(self):
		def pace(sessions):
			ts = [(s[-1][3] - s[0][3]) / (len(s) - 1) for s in sessions if len(s) > 1]
			return sum(ts) / len(ts)

		self.assertLess(pace(self._pass("fast")) * 2, pace(self._pass("slow")))

	def test_sessions_fit_their_working_time_and_never_jump(self):
		for speed in ("fast", "slow"):
			for k, s in enumerate(self._pass(speed)):
				self.assertLessEqual(s[-1][3], S.MONTH_SESSIONS[k % 2][2] * 60 + 300)
				for a, b in zip(s, s[1:]):
					self.assertLessEqual(math.hypot(b[0] - a[0], b[1] - a[1]), 2 * S.STATION_SPACING_M)
