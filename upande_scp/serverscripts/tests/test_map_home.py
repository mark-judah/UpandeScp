"""Where maps open: Map Settings rows, else the middle of the farm's mapped blocks.

Run: bench --site kaitet.local run-tests --module upande_scp.serverscripts.tests.test_map_home
"""

import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from upande_scp.serverscripts.scouting import scouting_metrics_api as api

SQUARE = {"type": "Polygon", "coordinates": [[[34.0, 1.0], [34.2, 1.0], [34.2, 1.4], [34.0, 1.4], [34.0, 1.0]]]}


def _settings(rows=(), lat=0, lon=0):
	return SimpleNamespace(lat=lat, lon=lon, default_zoom=16, get=lambda k: list(rows))


class TestMapHome(unittest.TestCase):
	def test_coords_walks_collections(self):
		fc = {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": SQUARE}]}
		self.assertEqual(len(list(api._coords(fc))), 5)

	def test_bounds_from_location_or_raw_outline(self):
		rows = [("F", json.dumps(SQUARE)), ("F", json.dumps({"type": "Point", "coordinates": [34.4, 1.2]})), ("G", "not json")]
		with patch.object(api.frappe.db, "has_column", return_value=True), patch.object(api.frappe.db, "sql", return_value=rows) as sql:
			b = api._farm_block_bounds()
		self.assertEqual(b, {"F": (34.0, 1.0, 34.4, 1.4)})
		self.assertIn("coalesce(nullif(`custom_location`, ''), nullif(`custom_raw_geojson`, ''))", sql.call_args[0][0])

	def test_farm_without_row_opens_on_its_blocks_and_fills_the_site_default(self):
		with patch.object(api.frappe, "get_doc", return_value=_settings()), patch.object(
			api, "_farm_block_bounds", return_value={"Endebess": (34.0, 1.0, 34.2, 1.4)}
		):
			s = api._build_map_settings()
		e = s["farms"]["Endebess"]
		self.assertAlmostEqual(e["lon"], 34.1)
		self.assertAlmostEqual(e["lat"], 1.2)
		self.assertEqual(e["bounds"], [34.0, 1.0, 34.2, 1.4])
		self.assertEqual((s["lat"], s["lon"]), (e["lat"], e["lon"]))

	def test_a_set_row_keeps_its_view_and_gains_bounds(self):
		row = SimpleNamespace(farm="A", lat=2.0, lon=30.0, default_zoom=17)
		with patch.object(api.frappe, "get_doc", return_value=_settings([row], lat=-1, lon=36)), patch.object(
			api, "_farm_block_bounds", return_value={"A": (29.9, 1.9, 30.1, 2.1)}
		):
			s = api._build_map_settings()
		self.assertEqual(s["farms"]["A"], {"lat": 2.0, "lon": 30.0, "zoom": 17.0, "bounds": [29.9, 1.9, 30.1, 2.1]})
		self.assertEqual((s["lat"], s["lon"]), (-1.0, 36.0))
