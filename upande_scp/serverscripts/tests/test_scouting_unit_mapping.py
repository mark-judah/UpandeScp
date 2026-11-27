"""createScoutingEntry maps a block entry with no row to its Triad from GPS
(blocks surveyed into Hexa -> Triad). Kaitet port: only the triad half of the
mutara module; kaitet has no nearest-tree/zone mapping or mapping_status.

Run: bench --site kaitet.local run-tests \
        --module upande_scp.serverscripts.tests.test_scouting_unit_mapping
"""

import json
import math
import time
from types import SimpleNamespace
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from pyproj import Transformer

from upande_scp.serverscripts.mobile import create_scouting_entry as CSE
from upande_scp.serverscripts.mobile import geo_utils

# Fixture blocks (raw-inserted inside the test transaction, rolled back in tearDown).
PH1_BLOCK = "_Test SCP Map Tree Blk - MUT"  # Row + Orchard Trees with Point geojson
OTHER_BLOCK = "_Test SCP Map Other Blk - MUT"
HEXA_BLOCK = "_Test SCP Map Hexa Blk - MUT"  # one Hexa bed + six triangle Triads
HEXA = f"{HEXA_BLOCK} - Hexa 1"
TREE_ROW = f"{PH1_BLOCK} - Row 1"
TRI_ORIGIN = (36.70, 0.10)  # lng, lat; away from real blocks
TREE_ORIGIN = (36.60, 0.10)
SIDE = 5.0
EPSG = "EPSG:32637"
GH = "_Test SCP Units GH 1 - MUT"
DAY = "2026-10-01"
SETTINGS = "Scouting and Crop Protection Settings"
M_PER_DEG = 111_320.0


class TestScoutingUnitMapping(IntegrationTestCase):
	def setUp(self):
		frappe.clear_cache()
		geo_utils.clear_zone_cache()
		geo_utils.clear_tree_cache()
		self._build_fixtures()

	def _build_fixtures(self):
		company = frappe.db.get_value("Company", {}, "name")
		for blk in (PH1_BLOCK, OTHER_BLOCK, HEXA_BLOCK):
			frappe.get_doc(
				{"doctype": "Warehouse", "name": blk, "warehouse_name": blk, "company": company, "is_group": 0}
			).db_insert()
		# Trees: three in a row, 10 m apart going east, with Point geojson.
		fwd = Transformer.from_crs("EPSG:4326", EPSG, always_xy=True)
		inv = Transformer.from_crs(EPSG, "EPSG:4326", always_xy=True)
		frappe.get_doc({"doctype": "Bed", "name": TREE_ROW, "greenhouse": PH1_BLOCK, "unit_type": "Row", "bed": 1}).db_insert()
		x0, y0 = fwd.transform(*TREE_ORIGIN)
		self.tree_pts = {}
		for n in (1, 2, 3):
			lng, lat = inv.transform(x0 + 10 * n, y0)
			name = f"{TREE_ROW} - Tree {n}"
			feature = {"type": "Feature", "properties": {}, "geometry": {"type": "Point", "coordinates": [lng, lat]}}
			frappe.get_doc(
				{"doctype": "Orchard Tree", "name": name, "row": TREE_ROW, "tree": n, "block": PH1_BLOCK,
				 "geojson": json.dumps(feature)}
			).db_insert()
			self.tree_pts[name] = (lat, lng)
		# Hexa bed + six triangles (pointy-top hexagon, circumradius SIDE, centre cx, cy).
		frappe.get_doc({"doctype": "Bed", "name": HEXA, "greenhouse": HEXA_BLOCK, "unit_type": "Hexa", "bed": 1}).db_insert()
		cx, cy = fwd.transform(*TRI_ORIGIN)
		self.centre = (cx, cy)
		for t in range(1, 7):
			a0, a1 = math.radians(30 + 60 * (t - 1)), math.radians(30 + 60 * t)
			pts = [(cx, cy), (cx + SIDE * math.cos(a0), cy + SIDE * math.sin(a0)),
				   (cx + SIDE * math.cos(a1), cy + SIDE * math.sin(a1)), (cx, cy)]
			ring = [list(inv.transform(x, y)) for x, y in pts]
			feature = {"type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates": [ring]}}
			frappe.get_doc(
				{"doctype": "Triad", "name": f"{HEXA} - Triad {t}", "row": HEXA, "triad": t, "block": HEXA_BLOCK,
				 "geojson": json.dumps(feature)}
			).db_insert()
		self.inv = inv

	def _utm_latlng(self, dx, dy):
		lng, lat = self.inv.transform(self.centre[0] + dx, self.centre[1] + dy)
		return lat, lng

	def _triad_point(self, t, frac=0.5):
		"""A point inside triangle t, on the bisector from the centre."""
		a = math.radians(30 + 60 * (t - 1) + 30)
		r = SIDE * math.cos(math.radians(30)) * frac * 1.0
		return self._utm_latlng(r * math.cos(a), r * math.sin(a))

	def tearDown(self):
		frappe.db.rollback()
		frappe.clear_cache()
		geo_utils.clear_zone_cache()
		geo_utils.clear_tree_cache()

	def _post(self, **over):
		user = frappe.db.get_value("Employee", {"user_id": ["is", "set"]}, "user_id")
		entry = {
			"scouts_name": user,
			"block": PH1_BLOCK,
			"date_of_capture": DAY,
			"time_of_capture": "09:15:00",
		}
		entry.update(over)
		prev = getattr(frappe.local, "request", None)
		try:
			frappe.local.request = SimpleNamespace(get_json=lambda: entry)
			frappe.local.response = frappe._dict()
			with patch.object(frappe.db, "commit"), patch.object(frappe, "publish_realtime"):
				CSE.createScoutingEntry()
			result = frappe.local.response["data"][0]
		finally:
			frappe.local.request = prev
		return result

	def _send(self, **over):
		result = self._post(**over)
		self.assertEqual(result["status"], "success", result)
		return frappe.get_doc("Scouting Entry", result["name"])

	def _tree(self):
		name = f"{TREE_ROW} - Tree 2"
		lat, lon = self.tree_pts[name]
		return frappe._dict(name=name, row=TREE_ROW), lat, lon

	# ---------------------------------------------------------------- triads

	def test_point_inside_triangle_maps_it(self):
		lat, lng = self._triad_point(3)
		self.assertEqual(geo_utils.triad_in_block(lat, lng, 3, HEXA_BLOCK), (f"{HEXA} - Triad 3", HEXA))
		doc = self._send(block=HEXA_BLOCK, latitude=lat, longitude=lng, accuracy=3)
		self.assertEqual(doc.triad, f"{HEXA} - Triad 3")

	def test_point_on_shared_edge_is_deterministic(self):
		# The edge centre -> V(90 deg) is shared by triads 1 and 2.
		lat, lng = self._utm_latlng(0, SIDE / 2)
		results = {geo_utils.triad_in_block(lat, lng, 3, HEXA_BLOCK) for _ in range(5)}
		self.assertEqual(results, {(f"{HEXA} - Triad 1", HEXA)})

	def test_point_outside_within_buffer_takes_nearest(self):
		# 1 m beyond the outer edge of triangle 1 (outer edge midpoint at 60 deg).
		a = math.radians(60)
		d = SIDE * math.cos(math.radians(30)) + 1.0
		lat, lng = self._utm_latlng(d * math.cos(a), d * math.sin(a))
		self.assertEqual(geo_utils.triad_in_block(lat, lng, 3, HEXA_BLOCK), (f"{HEXA} - Triad 1", HEXA))

	def test_point_beyond_buffer_unmapped(self):
		lat, lng = self._utm_latlng(100, 100)
		self.assertEqual(geo_utils.triad_in_block(lat, lng, 3, HEXA_BLOCK), (None, None))
		doc = self._send(block=HEXA_BLOCK, latitude=lat, longitude=lng, accuracy=3)
		self.assertFalse(doc.triad)

	def test_triad_search_stays_in_block(self):
		lat, lng = self._triad_point(2)
		self.assertEqual(geo_utils.triad_in_block(lat, lng, 3, OTHER_BLOCK), (None, None))
		self.assertEqual(geo_utils.triad_in_block(lat, lng, 3, None), (None, None))

	def test_deleted_triad_not_served_after_stamp_bump(self):
		from upande_scp.serverscripts.geo.field_geo import bump_geo_version

		lat, lng = self._triad_point(3)
		self.assertEqual(geo_utils.triad_in_block(lat, lng, 3, HEXA_BLOCK)[0], f"{HEXA} - Triad 3")
		# A regenerate in another process deletes the Triad and bumps the shared stamp;
		# this process's memory is not cleared.
		frappe.db.delete("Triad", {"name": f"{HEXA} - Triad 3"})
		bump_geo_version()
		name, _hexa = geo_utils.triad_in_block(lat, lng, 3, HEXA_BLOCK)
		self.assertNotEqual(name, f"{HEXA} - Triad 3")

	def test_entry_stores_hexa_in_row_and_triad(self):
		lat, lng = self._triad_point(5)
		result = self._post(block=HEXA_BLOCK, latitude=lat, longitude=lng, accuracy=3)
		self.assertEqual(result["status"], "success", result)
		self.assertEqual(result["triad"], f"{HEXA} - Triad 5")
		self.assertEqual(result["row"], HEXA)
		doc = frappe.get_doc("Scouting Entry", result["name"])
		self.assertEqual((doc.row, doc.triad), (HEXA, f"{HEXA} - Triad 5"))

	def test_tree_block_still_maps_trees(self):
		t, lat, lon = self._tree()
		# Kaitet: the scout picks the row; the tree comes from GPS as before.
		doc = self._send(row=t.row, latitude=lat, longitude=lon, accuracy=3)
		self.assertEqual(doc.tree, t.name)
		self.assertEqual(doc.row, t.row)
		self.assertFalse(doc.triad)
