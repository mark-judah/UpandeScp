"""Production Unit <-> SCP field units: the outline fallback and the "Field units" card.

Data-driven against the site (kaitet.local, mutara.local): cases that need a Production Unit with an
outline, or a unit over blocks with Triads, skip where the site has none.
"""

import json
import unittest

import frappe

from upande_scp.serverscripts.geo import block_outline as BO
from upande_scp.serverscripts.geo import field_units as FU

SQUARE = {"type": "Polygon", "coordinates": [[[36.0, 0.0], [36.001, 0.0], [36.001, 0.001], [36.0, 0.001], [36.0, 0.0]]]}


class TestAsCollection(unittest.TestCase):
	def test_every_stored_shape_reads_as_a_collection(self):
		feat = {"type": "Feature", "properties": {"name": "x"}, "geometry": SQUARE}
		fc = {"type": "FeatureCollection", "features": [feat]}
		for raw in (SQUARE, feat, fc, json.dumps(feat), json.dumps(fc)):
			got = BO.as_collection(raw)
			self.assertEqual(got["type"], "FeatureCollection")
			self.assertEqual(got["features"][0]["geometry"]["type"], "Polygon")

	def test_blank_or_broken_is_none(self):
		for raw in (None, "", "{", "[]", {"type": "FeatureCollection", "features": []},
					{"type": "Feature", "geometry": None}, {"type": "Polygon"}):
			self.assertIsNone(BO.as_collection(raw))


def _pu_outlined_block_without_own():
	if not BO.has_production_units():
		return None
	r = frappe.db.sql(
		"""select pu.warehouse from `tabProduction Unit` pu join `tabWarehouse` w on w.name = pu.warehouse
		   where ifnull(pu.geojson, '') != '' and ifnull(w.custom_raw_geojson, '') = ''
		     and w.warehouse_type = 'Block' and w.disabled = 0 limit 1""")
	return r[0][0] if r else None


class TestOutlineFallback(unittest.TestCase):
	def tearDown(self):
		frappe.db.rollback()

	def test_the_warehouse_outline_wins(self):
		r = frappe.db.sql("select name from `tabWarehouse` where ifnull(custom_raw_geojson, '') != '' limit 1")
		if not r:
			self.skipTest("no warehouse with an outline")
		raw, source = BO.raw_outline(r[0][0])
		self.assertEqual(source, "Warehouse")
		self.assertEqual(raw, frappe.db.get_value("Warehouse", r[0][0], "custom_raw_geojson"))

	def test_a_block_without_its_own_outline_uses_its_production_unit(self):
		block = _pu_outlined_block_without_own()
		if not block:
			self.skipTest("no block outlined only on its Production Unit")
		raw, source = BO.raw_outline(block)
		self.assertEqual(source, "Production Unit")
		self.assertIsNotNone(BO.as_collection(raw))
		# the Hexa grid can cut it...
		from upande_scp.serverscripts.geo.regenerate_hexa_grid import _block_outline

		self.assertIsNotNone(_block_outline(block))
		# ...and the maps draw it
		from upande_scp.serverscripts.geo.geo_builders import build_blocks_geojson

		self.assertIn(block, {f["properties"]["block"] for f in build_blocks_geojson()["features"]})

	def test_nothing_is_written_to_the_warehouse(self):
		block = _pu_outlined_block_without_own()
		if not block:
			self.skipTest("no block outlined only on its Production Unit")
		BO.raw_outline(block)
		from upande_scp.serverscripts.geo.geo_builders import build_blocks_geojson

		build_blocks_geojson()
		self.assertFalse(frappe.db.get_value("Warehouse", block, "custom_raw_geojson"))

	def test_no_production_app_no_fallback(self):
		orig = BO.has_production_units
		BO.has_production_units = lambda: False
		try:
			self.assertEqual(BO.production_unit_outlines(["anything"]), {})
			self.assertEqual(BO.production_unit_stamp(), "")
		finally:
			BO.has_production_units = orig


class TestFieldUnitsCard(unittest.TestCase):
	def _unit_over_triads(self):
		if not BO.has_production_units():
			return None
		r = frappe.db.sql(
			"""select pu.name, pu.warehouse from `tabProduction Unit` pu
			   where pu.warehouse in (select distinct block from `tabTriad`) limit 1""")
		return r[0] if r else None

	def test_counts_follow_the_parent_links(self):
		hit = self._unit_over_triads()
		if not hit:
			self.skipTest("no Production Unit over a block with Triads")
		pu, wh = hit
		out = FU.summarize(pu)
		row = next(b for b in out["blocks"] if b["warehouse"] == wh)
		self.assertEqual(row["triads"], frappe.db.count("Triad", {"block": wh}))
		self.assertEqual(row["hexas"], frappe.db.count("Bed", {"greenhouse": wh, "unit_type": "Hexa"}))
		# every Triad of the block hangs off one of its Hexas
		self.assertEqual(
			frappe.db.sql("select count(*) from `tabTriad` t join `tabBed` b on b.name = t.row"
						  " where t.block = %s and b.greenhouse = %s", (wh, wh))[0][0],
			row["triads"],
		)
		self.assertTrue(out["has_units"])

	def test_a_group_unit_adds_up_its_children(self):
		if not BO.has_production_units():
			self.skipTest("no upande_production")
		r = frappe.db.sql(
			"""select p.name from `tabProduction Unit` p where p.is_group = 1 and exists (
			     select 1 from `tabProduction Unit` c where c.parent_production_unit = p.name
			     and c.warehouse in (select distinct block from `tabTriad`)) limit 1""")
		if not r:
			self.skipTest("no group unit over Triad blocks")
		group = FU.summarize(r[0][0])
		kids = frappe.get_all("Production Unit", filters={"parent_production_unit": r[0][0]}, pluck="name")
		self.assertEqual(group["totals"]["triads"], sum(FU.summarize(k)["totals"].get("triads", 0) for k in kids))

	def test_the_endpoint_checks_read_permission(self):
		if not BO.has_production_units():
			self.skipTest("no upande_production")
		name = frappe.db.get_value("Production Unit", {}, "name")
		if not name:
			self.skipTest("no Production Unit")
		frappe.set_user("Guest")
		try:
			with self.assertRaises(frappe.PermissionError):
				FU.get_field_units(name)
		finally:
			frappe.set_user("Administrator")
