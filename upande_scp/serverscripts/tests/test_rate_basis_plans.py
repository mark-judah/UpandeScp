"""Plans store and use each chemical line's rate basis (Hectarage / Water).

Plain TestCase (FrappeTestCase bootstraps records, which fails on this site); rate rows
and places are patched so no real product or warehouse is needed.
"""

import unittest
from unittest.mock import patch

import frappe

from upande_scp.serverscripts.common import spray_rates as sr
from upande_scp.serverscripts.spray_plan_creator import approval_review as AR
from upande_scp.serverscripts.spray_plan_creator import drafts as D

ROWS = [
	{"basis": "Water", "lower": 1.0, "upper": 2.0, "per_qty": 1000.0, "per_uom": "Litre",
	 "per_base": 1000.0, "stock_uom": "Litre", "crop": None, "source": "crop"},
	{"basis": "Hectarage", "lower": 10.0, "upper": 20.0, "per_qty": 1.0, "per_uom": "Hectare",
	 "per_base": 10000.0, "stock_uom": "Litre", "crop": None, "source": "crop"},
]
AREA_ONLY = [ROWS[1]]


def _plan_patches(kind, rows=ROWS, group=None):
	return [
		patch.object(sr, "rates_for", side_effect=lambda code, crop: list(rows)),
		patch.object(sr, "place_kind_of", return_value=kind),
		patch.object(AR, "rates_for", side_effect=lambda code, crop: list(rows)),
		patch.object(AR, "place_kind_of", return_value=kind),
		patch.object(sr, "_group_basis", return_value=group),
		patch.object(D.crop_catalog, "crop_for_greenhouse", return_value=None),
	]


class TestRateBasisPlans(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self._ps = []

	def tearDown(self):
		for p in self._ps:
			p.stop()

	def _start(self, ps):
		for p in ps:
			p.start()
			self._ps.append(p)

	def _wo(self, basis):
		return frappe._dict(
			name="WO-T", custom_type="Application Floor Plan", custom_greenhouse="GH-T",
			custom_area=1.0, custom_water_volume=1000.0,
			required_items=[frappe._dict(
				item_code="ITEM-T", item_name="T", stock_uom="Litre", required_qty=0,
				custom_rate_basis=basis,
				get=lambda k, d=None, b=basis: b if k == "custom_rate_basis" else d,
			)],
		)

	def _review(self, basis, qty):
		wo = self._wo(basis)
		wo.required_items[0].required_qty = qty
		wo.get = lambda k, d=None: getattr(wo, k, d)
		doc = frappe._dict(wo)
		doc.get = wo.get
		with patch.object(AR.frappe, "get_doc", return_value=doc), \
			patch.object(AR.frappe, "get_single", return_value=frappe._dict()), \
			patch.object(AR.frappe.db, "exists", return_value=True), \
			patch.object(AR.C, "load_products", return_value={}), \
			patch.object(AR, "_ingredients", return_value={}), \
			patch.object(AR, "_compliance", return_value={}), \
			patch.object(AR, "_detect_resistance_warnings", return_value=[]):
			return AR.get_approval_review("WO-T")["chemicals"][0]

	def test_draft_round_trips_rate_basis(self):
		wo = frappe.new_doc("Work Order")
		with patch.object(D, "_resolve_item_code", side_effect=lambda c: c), \
			patch.object(D.crop_protection, "max_reentry_interval_hrs", return_value=0), \
			patch.object(D.crop_protection, "reentry_time", return_value=None), \
			patch.object(D.crop_protection, "max_phi_days", return_value=0):
			D._apply_payload(wo, {"chemicals": [
				{"item_code": "ITEM-A", "item_name": "A", "rate_basis": "Water", "qty": 1},
				{"item_code": "ITEM-B", "item_name": "B", "qty": 1},
				{"item_code": "ITEM-C", "item_name": "C", "rate_basis": "bogus", "qty": 1},
			]})
		self.assertEqual([r.custom_rate_basis for r in wo.required_items], ["Water", None, None])
		out = D._expand_wo(wo)
		self.assertEqual([c["rate_basis"] for c in out["chemicals"]], ["Water", None, None])

	def test_blank_line_basis_uses_rule(self):
		self._start(_plan_patches("block"))
		# 15 L per ha on a 1 ha plan is in the Area range (10-20); as water (1000 L) it is 15 per 1000 L
		chem = self._review(None, 15.0)
		self.assertEqual(chem["rate_limits"], {"lower": 10.0, "upper": 20.0})
		self.assertEqual(chem["rate_status"], "ok")

	def test_blank_line_ignores_group_default(self):
		# a line saved before the feature keeps the place rule even if the group says Water
		self._start(_plan_patches("block", group="Water"))
		chem = self._review(None, 15.0)
		self.assertEqual(chem["rate_limits"], {"lower": 10.0, "upper": 20.0})
		self.assertEqual(chem["rate_status"], "ok")

	def test_approval_uses_stored_basis(self):
		self._start(_plan_patches("block"))
		# 1.5 L: in the Water range (1-2 per 1000 L), far below the Area range (10-20 per ha)
		self.assertEqual(self._review(None, 1.5)["rate_status"], "below")
		chem = self._review("Water", 1.5)
		self.assertEqual(chem["rate_status"], "ok")
		self.assertEqual(chem["rate_limits"], {"lower": 1.0, "upper": 2.0})

	def test_all_area_greenhouse_needs_no_water(self):
		self._start(_plan_patches("greenhouse", AREA_ONLY))
		payload = {"custom_greenhouse": "GH-T"}
		chems = [{"item_code": "A", "rate_basis": "Hectarage"}, {"item_code": "B", "rate_basis": "Hectarage"}]
		self.assertFalse(D._mix_needs_water(payload, chems))

	def test_water_line_or_blank_greenhouse_needs_water(self):
		self._start(_plan_patches("greenhouse"))
		payload = {"custom_greenhouse": "GH-T"}
		self.assertTrue(D._mix_needs_water(payload, [
			{"item_code": "A", "rate_basis": "Hectarage"}, {"item_code": "B", "rate_basis": "Water"}]))
		# blank lines follow the rule: greenhouse -> Water row preferred
		self.assertTrue(D._mix_needs_water(payload, [{"item_code": "A"}]))

	def test_block_blank_stays_area(self):
		self._start(_plan_patches("block"))
		self.assertFalse(D._mix_needs_water({"custom_greenhouse": "GH-T"}, [{"item_code": "A"}]))
		self.assertTrue(D._mix_needs_water({"custom_greenhouse": "GH-T"}, [{"item_code": "A", "rate_basis": "Water"}]))

	def test_approval_names_the_unit_of_each_rate(self):
		self._start(_plan_patches("block"))
		area = self._review(None, 15.0)
		self.assertEqual((area["rate_basis"], area["rate_unit"]), ("Hectarage", "per Hectare of area"))
		water = self._review("Water", 1.5)
		self.assertEqual((water["rate_basis"], water["rate_unit"]), ("Water", "per 1000 Litre of water"))

	def test_approval_unit_without_rate_rows_is_per_1000_l(self):
		self._start(_plan_patches("greenhouse", rows=[]))
		chem = self._review(None, 2.0)
		self.assertEqual(chem["rate_unit"], "per 1000 Litre of water")
		self.assertAlmostEqual(chem["application_rate"], 2.0)
