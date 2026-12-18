"""Procurement general-store setting: reads, validation, fallback, patch. DB tests roll back."""

import unittest
from unittest.mock import patch

import frappe

from upande_scp.serverscripts.store import procurement_setup as ps

SETTINGS = ps.SETTINGS


def _make_wh(company, name):
	d = frappe.get_doc({"doctype": "Warehouse", "warehouse_name": name, "company": company})
	d.insert(ignore_permissions=True, ignore_mandatory=True)
	return d.name


def _make_group_wh(company, name):
	d = frappe.get_doc(
		{"doctype": "Warehouse", "warehouse_name": name, "company": company, "is_group": 1}
	)
	d.insert(ignore_permissions=True, ignore_mandatory=True)
	return d.name


class TestProcurementSetup(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self._p = patch.object(frappe.db, "commit")
		self._p.start()
		companies = [
			c
			for c in frappe.get_all("Company", pluck="name", order_by="creation asc")
			if frappe.db.exists("Cost Center", {"company": c, "is_group": 0, "disabled": 0})
		][:2]
		if not companies:
			self.skipTest("no Company")
		self.co = companies[0]
		self.other = companies[1] if len(companies) > 1 else None
		s = frappe.get_doc(SETTINGS)
		s.set("procurement_stores", [])
		s.flags.ignore_permissions = True
		s.save()
		self.wh1 = _make_wh(self.co, "ZZ Proc Test Chem")
		self.wh2 = _make_wh(self.co, "ZZ Proc Test Fert")
		self.cc = frappe.db.get_value(
			"Cost Center", {"company": self.co, "is_group": 0, "disabled": 0}, "name"
		)
		self.group_cc = frappe.db.get_value(
			"Cost Center", {"company": self.co, "is_group": 1}, "name"
		)

	def tearDown(self):
		frappe.db.rollback()
		self._p.stop()
		frappe.set_user("Administrator")
		frappe.clear_cache(doctype=SETTINGS)

	def _save(self, **kw):
		args = dict(
			company=self.co,
			single_general_store=1,
			chemical_general_store=self.wh1,
			fertilizer_general_store=None,
			cost_center=self.cc,
		)
		args.update(kw)
		return ps.save_setup(**args)

	def test_unconfigured(self):
		self.assertIsNone(ps.store_setup(self.co))
		self.assertFalse(ps.is_configured(self.co))
		self.assertIsNone(ps.general_store_for(self.co))

	def test_save_and_read_back(self):
		out = self._save()
		self.assertTrue(out["configured"])
		self.assertEqual(ps.store_setup(self.co).chemical_general_store, self.wh1)
		self.assertTrue(ps.is_configured(self.co))
		# saving again updates the same row, not a second one
		self._save(chemical_general_store=self.wh2)
		self.assertEqual(len(frappe.get_doc(SETTINGS).procurement_stores), 1)
		self.assertEqual(ps.store_setup(self.co).chemical_general_store, self.wh2)

	def test_fertilizer_falls_back_to_chemical(self):
		self._save()
		self.assertEqual(ps.general_store_for(self.co, "chemical"), self.wh1)
		self.assertEqual(ps.general_store_for(self.co, "foliar"), self.wh1)
		self._save(fertilizer_general_store=self.wh2)
		self.assertEqual(ps.general_store_for(self.co, "foliar"), self.wh2)
		self.assertEqual(ps.general_store_for(self.co, "chemical"), self.wh1)

	def test_no_store_mode(self):
		self._save(single_general_store=0, chemical_general_store=None, cost_center=None)
		self.assertTrue(ps.is_configured(self.co))
		self.assertIsNone(ps.general_store_for(self.co))
		self.assertIsNone(ps.general_store_for(self.co, "foliar"))

	def test_single_requires_store_and_cost_centre(self):
		with self.assertRaises(frappe.ValidationError):
			self._save(chemical_general_store=None)
		with self.assertRaises(frappe.ValidationError):
			self._save(cost_center=None)

	def test_is_configured_needs_cost_centre_when_single(self):
		s = frappe.get_doc(SETTINGS)
		s.append(
			"procurement_stores",
			{"company": self.co, "single_general_store": 1, "chemical_general_store": self.wh1},
		)
		s.flags.ignore_permissions = True
		s.save()
		self.assertFalse(ps.is_configured(self.co))

	def test_foreign_company_warehouse_refused(self):
		if not self.other:
			self.skipTest("needs two companies")
		foreign = _make_wh(self.other, "ZZ Proc Test Foreign")
		with self.assertRaises(frappe.ValidationError):
			self._save(chemical_general_store=foreign)

	def test_group_warehouse_refused(self):
		g = _make_group_wh(self.co, "ZZ Proc Test Group")
		with self.assertRaises(frappe.ValidationError):
			self._save(chemical_general_store=g)

	def test_group_cost_centre_refused(self):
		if not self.group_cc:
			self.skipTest("no group cost centre")
		with self.assertRaises(frappe.ValidationError):
			self._save(cost_center=self.group_cc)

	def test_non_gm_cannot_save(self):
		with patch.object(ps, "_can_edit", return_value=False):
			with self.assertRaises(frappe.PermissionError):
				self._save()

	def test_get_setup_scoping(self):
		self._save()
		out = ps.get_setup()
		self.assertTrue(out["can_edit"])
		self.assertIn(self.co, [c["company"] for c in out["companies"]])
		with patch.object(ps.crop_scope, "allowed_companies", return_value=set()):
			self.assertEqual(ps.get_setup()["companies"], [])
		with patch.object(ps.crop_scope, "allowed_companies", return_value={self.co}):
			self.assertEqual([c["company"] for c in ps.get_setup()["companies"]], [self.co])
		with patch.object(ps.crop_scope, "allowed_companies", return_value={self.co}):
			with self.assertRaises(frappe.PermissionError):
				ps.setup_options("Not A Company I See")

	def test_setup_options(self):
		opts = ps.setup_options(self.co)
		self.assertIn(self.wh1, [w["name"] for w in opts["warehouses"]])
		self.assertTrue(all("farm" in w for w in opts["warehouses"]))

	def test_patch_idempotent(self):
		from upande_scp.patches.v1_0 import procurement_stores_from_general_chemical_store as pt

		abbr = frappe.db.get_value("Company", self.co, "abbr")
		name = f"General Chemical Store - {abbr}"
		if not frappe.db.exists("Warehouse", name):
			d = frappe.get_doc({"doctype": "Warehouse", "warehouse_name": "General Chemical Store", "company": self.co})
			d.insert(ignore_permissions=True, ignore_mandatory=True)
			self.assertEqual(d.name, name)
		pt.execute()
		pt.execute()
		rows = [r for r in frappe.get_doc(SETTINGS).procurement_stores if r.company == self.co]
		self.assertEqual(len(rows), 1)
		self.assertEqual(rows[0].chemical_general_store, name)
		self.assertEqual(rows[0].fertilizer_general_store, name)
		self.assertEqual(rows[0].single_general_store, 1)
