"""SCP Greenhouse Layout -> core Bed and Zone rows, on the real database.

A throwaway farm and greenhouse (100 m x 40 m) are made per test and rolled back.
"""

import json
import math
import unittest
from unittest import mock

import frappe

from upande_scp.serverscripts.geo import greenhouse_layout as GL
from upande_scp.serverscripts.geo import greenhouse_layout_api as API

DY = 100 / (math.radians(1) * GL.R_EARTH)
DX = 40 / (math.radians(1) * GL.R_EARTH)
OUTLINE = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {}, "geometry": {
	"type": "Polygon", "coordinates": [[[37, 0], [37 + DX, 0], [37 + DX, DY], [37, DY], [37, 0]]]}}]}
FARM = "_Test Layout Farm"


def _ensure(doctype, key, **values):
	if not frappe.db.exists(doctype, key):
		frappe.get_doc({"doctype": doctype, **values}).insert(ignore_permissions=True)


class TestGreenhouseLayoutWrite(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		company = frappe.db.get_value("Company", {}, "name")
		_ensure("Warehouse Type", "Greenhouse", name="Greenhouse")
		for ft in ("Has Greenhouses", "Has Beds", "Has Zones"):
			_ensure("Farm Type", ft, farm_type=ft)
		if not frappe.db.exists("Farm", FARM):
			f = frappe.new_doc("Farm")
			f.farm_name = FARM
			if f.meta.has_field("company"):
				f.company = company
			for ft in ("Has Greenhouses", "Has Beds", "Has Zones"):
				f.append("farm_type", {"farm_type": ft})
			f.flags.ignore_mandatory = True
			f.insert(ignore_permissions=True)
		wh = frappe.get_doc({
			"doctype": "Warehouse", "warehouse_name": "_Test Layout GH", "company": company,
			"warehouse_type": "Greenhouse", "custom_farm": FARM,
			"custom_location": json.dumps(OUTLINE),
		})
		wh.insert(ignore_permissions=True)
		self.gh = wh.name

	def tearDown(self):
		frappe.db.rollback()

	def _layout(self, beds=(3, 2), **kw):
		doc = frappe.get_doc({
			"doctype": API.DOCTYPE, "greenhouse": self.gh, "entrance": "S", "a_side": "Left",
			"bed_width": 1, "bed_gap": 0.5, "centre_path_width": 2, "side_margin": 1,
			"entrance_space": 2, "end_space": 2, "zones_per_side": 4, "use_partitions": 1,
			"partitions": [{"partition_name": f"Section {i + 1}", "beds": n} for i, n in enumerate(beds)],
			**kw,
		})
		doc.insert(ignore_permissions=True)
		return doc

	def _beds(self):
		return frappe.get_all(
			"Bed", filters={"greenhouse": self.gh},
			fields=["name", "bed", "custom_partition", "custom_partition_bed", "custom_bed_side",
					"custom_bed_label", "bed_length", "bed_width"],
			order_by="bed asc",
		)

	def test_generate_writes_a_bed_per_side_with_its_partition_label_and_zones(self):
		self._layout()
		out = API.generate_layout(self.gh, now=1)
		self.assertEqual((out["beds_created"], out["zones_created"]), (10, 40))
		beds = self._beds()
		self.assertEqual([b.bed for b in beds], list(range(1, 11)))
		self.assertEqual(beds[0].name, f"{self.gh} - Bed 1")
		self.assertEqual(
			[b.custom_bed_label for b in beds][5:8],
			["Section 1 · 3B", "Section 2 · 1A", "Section 2 · 1B"],
		)
		self.assertEqual((beds[6].custom_partition, beds[6].custom_partition_bed, beds[6].custom_bed_side),
						 ("Section 2", 1, "A"))
		self.assertAlmostEqual(beds[0].bed_length, 18, delta=0.01)
		z = frappe.get_doc("Zone", f"{beds[0].name} - Zone 2")
		gj = z.geojson if isinstance(z.geojson, dict) else json.loads(z.geojson)
		self.assertEqual(gj["features"][0]["properties"], {"fid": 2, "line_id": 1, "zone_id": 2})
		doc = frappe.get_doc(API.DOCTYPE, self.gh)
		self.assertEqual((doc.status, doc.beds_generated, doc.zones_generated), ("Generated", 10, 40))

	def test_the_maps_read_the_generated_zones(self):
		from upande_scp.serverscripts.geo.get_beds_and_zones import decode_zone
		self._layout()
		API.generate_layout(self.gh, now=1)
		rows = frappe.get_all("Zone", filters={"greenhouse": self.gh}, fields=["name", "geojson", "bed"])
		decoded = [decode_zone(r) for r in rows]
		self.assertTrue(all(decoded), "a generated zone the map decoder refuses")

	def test_generating_again_updates_in_place_and_removes_what_is_gone(self):
		doc = self._layout()
		API.generate_layout(self.gh, now=1)
		doc.reload()
		doc.partitions[1].beds = 1
		doc.bed_width = 1.2
		doc.save(ignore_permissions=True)
		out = API.generate_layout(self.gh, now=1)
		self.assertEqual(out["beds_created"], 0)
		self.assertEqual(len(self._beds()), 8)
		self.assertEqual(frappe.db.count("Zone", {"greenhouse": self.gh}), 32)
		self.assertEqual(self._beds()[0].bed_width, 1.2)

	def test_a_scouted_bed_is_kept_when_the_layout_drops_it(self):
		doc = self._layout()
		API.generate_layout(self.gh, now=1)
		last = f"{self.gh} - Bed 10"
		with mock.patch.object(API, "_referenced", side_effect=lambda refs, names: {n for n in names if n.startswith(last)}):
			doc.reload()
			doc.partitions[1].beds = 1
			doc.save(ignore_permissions=True)
			out = API.generate_layout(self.gh, now=1)
		self.assertIn(last, out["kept_beds"])
		self.assertTrue(frappe.db.exists("Bed", last))
		self.assertFalse(frappe.db.exists("Bed", f"{self.gh} - Bed 9"))

	def test_a_layout_that_does_not_fit_refuses_to_save(self):
		with self.assertRaises(frappe.ValidationError) as e:
			self._layout(beds=(80,))
		self.assertIn("too many", str(e.exception))

	def test_a_farm_without_zones_is_refused_before_anything_is_written(self):
		self._layout()
		frappe.db.delete("Farm Type Item", {"parent": FARM, "farm_type": "Has Zones"})
		with self.assertRaises(frappe.ValidationError) as e:
			API.generate_layout(self.gh, now=1)
		self.assertIn("Has Zones", str(e.exception))
		self.assertEqual(self._beds(), [])

	def test_preview_writes_nothing(self):
		self._layout()
		p = API.preview_layout(self.gh)
		self.assertEqual((p["bed_sides"], p["zones"]), (10, 40))
		self.assertEqual(len(p["geojson"]["features"]), 10)
		self.assertEqual(self._beds(), [])

	def test_the_phone_bundle_carries_section_side_length_and_zone_count(self):
		from upande_scp.serverscripts.mobile.get_farm_data_bundle import _build_farm_bundle
		self._layout()
		API.generate_layout(self.gh, now=1)
		beds = _build_farm_bundle(FARM)["beds_by_warehouse"][self.gh]
		seventh = next(b for b in beds if b["bed"] == 7)
		self.assertEqual(
			(seventh["partition"], seventh["partition_bed"], seventh["side"], seventh["zone_count"]),
			("Section 2", 1, "A", 4),
		)
		self.assertAlmostEqual(seventh["bed_length"], 18, delta=0.01)
		from upande_scp.serverscripts.mobile.greenhouse_beds import fetchGreenhouseBeds
		one = next(b for b in fetchGreenhouseBeds(self.gh) if b["bed"] == 7)
		self.assertEqual((one["partition"], one["side"], one["zone_count"]), ("Section 2", "A", 4))

	def test_large_layouts_go_to_the_background(self):
		self._layout(beds=(30,), zones_per_side=30)
		with mock.patch.object(API.frappe, "enqueue") as enq:
			out = API.generate_layout(self.gh)
		self.assertTrue(out["queued"])
		enq.assert_called_once()
		self.assertEqual(frappe.db.get_value(API.DOCTYPE, self.gh, "status"), "Generating")


if __name__ == "__main__":
	unittest.main()
