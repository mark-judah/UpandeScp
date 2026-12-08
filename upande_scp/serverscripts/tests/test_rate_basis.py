"""Rate basis: which determinant (Water / Hectarage) a chemical is dosed by.

Plain TestCase (FrappeTestCase bootstraps records, which fails on this site); every
write is rolled back after each test.
"""

import unittest

import frappe

from upande_scp.serverscripts.common import spray_rates as sr

CROP = "_Test Struct Crop"
GROUP = "_RB Group"
MIXED = [
	{"basis": "Water", "lower": 1, "upper": 2},
	{"basis": "Hectarage", "lower": 3, "upper": 4},
]


class TestRateBasis(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("rate_basis_test")
		if not frappe.db.exists("Crop Scouted", CROP):
			frappe.get_doc({"doctype": "Crop Scouted", "crop_name": CROP}).insert(ignore_permissions=True)
		self.group = frappe.get_doc({
			"doctype": "SCP Crop Group", "group_name": GROUP, "enabled": 1,
			"crops": [{"crop": CROP}],
		}).insert(ignore_permissions=True)

	def tearDown(self):
		frappe.db.rollback(save_point="rate_basis_test")

	def _set(self, **kw):
		for k, v in kw.items():
			self.group.set(k, v)
		self.group.save(ignore_permissions=True)

	def test_default_basis_without_group(self):
		self.assertEqual(sr.default_basis(None, "block"), "Hectarage")
		self.assertEqual(sr.default_basis(None, "greenhouse"), "Water")

	def test_default_basis_from_group(self):
		self._set(rate_basis="Water")
		self.assertEqual(sr.default_basis(CROP, "block"), "Water")
		self._set(rate_basis="")
		self.assertEqual(sr.default_basis(CROP, "block"), "Hectarage")
		self.assertEqual(sr.default_basis(CROP, "greenhouse"), "Water")
		self._set(rate_basis="Water", enabled=0)
		self.assertEqual(sr.default_basis(CROP, "block"), "Hectarage")

	def test_pick_row_by_basis(self):
		self.assertEqual(sr.pick_row(MIXED, "Hectarage")["basis"], "Hectarage")
		self.assertEqual(sr.pick_row(MIXED, "Water")["basis"], "Water")
		self.assertEqual(sr.pick_row(MIXED, True)["basis"], "Hectarage")
		self.assertEqual(sr.pick_row(MIXED, False)["basis"], "Water")

	def test_pick_row_falls_back_to_only_basis(self):
		self.assertEqual(sr.pick_row([MIXED[1]], "Water")["basis"], "Hectarage")
		self.assertIsNone(sr.pick_row([], "Water"))

	def test_available_bases(self):
		self.assertEqual(sr.available_bases(MIXED), ["Water", "Hectarage"])
		self.assertEqual(sr.available_bases(MIXED + [MIXED[0]]), ["Water", "Hectarage"])
		self.assertEqual(sr.available_bases([{"basis": "Water", "lower": 0, "upper": 0}]), [])
		self.assertEqual(sr.available_bases([]), [])

	def test_line_basis(self):
		self.assertEqual(sr.line_basis("Water", None, "block"), "Water")
		self.assertEqual(sr.line_basis("", None, "block"), "Hectarage")
		self.assertEqual(sr.line_basis("junk", None, "greenhouse"), "Water")

	def test_blank_line_ignores_group_default(self):
		self._set(rate_basis="Water")
		self.assertEqual(sr.line_basis("", CROP, "block"), "Hectarage")
		self.assertEqual(sr.line_basis("junk", CROP, "block"), "Hectarage")
		self.assertEqual(sr.line_basis("Hectarage", CROP, "block"), "Hectarage")
		self.assertEqual(sr.default_basis(CROP, "block"), "Water")

	def test_needs_water_from_line_bases(self):
		item = frappe.db.sql(
			"""SELECT i.name FROM `tabItem` i
			   LEFT JOIN `tabSpray Product` sp ON sp.name = i.name
			   WHERE sp.name IS NULL LIMIT 1"""
		)[0][0]
		d = frappe.get_doc({
			"doctype": "Spray Product", "item": item, "category": "Chemical",
			"crop_rates": [{"basis": "Hectarage", "lower_rate_limit": 1, "upper_rate_limit": 2}],
		}).insert(ignore_permissions=True)
		self.assertFalse(sr.needs_water([d.name], None, line_bases=["Hectarage"]))
		self.assertFalse(sr.needs_water([d.name], None, line_bases=["Water"]))  # only an Area row: falls back to it
		self.assertTrue(sr.needs_water([d.name, "No Such Product"], None, line_bases=["Hectarage", "Water"]))

	def test_place_kind_and_endpoint(self):
		self.assertEqual(sr.place_kind_of(None), "greenhouse")
		out = sr.get_rate_basis_default(crop=CROP, place=None)
		self.assertEqual(out, {"basis": "Water", "source": "rule", "place_kind": "greenhouse"})
		self._set(rate_basis="Hectarage")
		out = sr.get_rate_basis_default(crop=CROP, place=None)
		self.assertEqual(out, {"basis": "Hectarage", "source": "crop_group", "place_kind": "greenhouse"})
