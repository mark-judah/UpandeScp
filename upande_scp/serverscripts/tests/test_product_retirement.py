"""Retiring unused spray products: the rules, apply/restore, and the pickers.

Usage and stock are stubbed so the rules are tested without building Work Orders;
the apply/restore/picker parts run against real throwaway Items and Spray Products.
Run: bench --site <site> run-tests \
        --module upande_scp.serverscripts.tests.test_product_retirement
"""

import unittest
from datetime import timedelta
from unittest import mock

import frappe
from frappe.utils import add_days, getdate, nowdate

from upande_scp.serverscripts.common import crop_protection as cp
from upande_scp.serverscripts.spray_plan_creator import product_retirement as pr

SETTINGS = "Scouting and Crop Protection Settings"
CHEM_GROUP = "_TEST RET Chemicals"
FOL_GROUP = "_TEST RET Foliars"
P = "_TEST-RET-"
MOD = "upande_scp.serverscripts.spray_plan_creator.product_retirement"


def _group(name):
	if not frappe.db.exists("Item Group", name):
		frappe.get_doc({"doctype": "Item Group", "item_group_name": name,
		                "parent_item_group": "All Item Groups"}).insert(ignore_permissions=True)


def _item(code, group, created_days_ago=800):
	if frappe.db.exists("Item", code):
		frappe.delete_doc("Item", code, force=True, ignore_permissions=True)
	frappe.get_doc({"doctype": "Item", "item_code": code, "item_name": code,
	                "item_group": group, "stock_uom": "Nos", "is_stock_item": 0}
	               ).insert(ignore_permissions=True)
	# Old enough that the "new item" protection does not apply.
	frappe.db.set_value("Item", code, "creation", add_days(nowdate(), -created_days_ago),
	                    update_modified=False)
	return code


def _use(last=None, plans=0, open_=0, farms=None):
	return {"last_sprayed": getdate(last) if last else None, "last_farm": None,
	        "by_farm": farms or {}, "plans": plans, "open": open_}


class TestProductRetirement(unittest.TestCase):
	@classmethod
	def setUpClass(cls):
		frappe.set_user("Administrator")
		_group(CHEM_GROUP)
		_group(FOL_GROUP)
		s = frappe.get_single(SETTINGS)
		s.append("chemical_item_groups", {"item_group": CHEM_GROUP})
		s.append("foliar_item_groups", {"item_group": FOL_GROUP})
		s.save(ignore_permissions=True)
		frappe.db.commit()
		frappe.clear_cache()
		cls.used = _item(P + "USED", CHEM_GROUP)
		cls.old = _item(P + "OLD", CHEM_GROUP)
		cls.never = _item(P + "NEVER", CHEM_GROUP)
		cls.openplan = _item(P + "OPEN", CHEM_GROUP)
		cls.fol_unplanned = _item(P + "FOL-NONE", FOL_GROUP)
		cls.fol_planned_old = _item(P + "FOL-OLD", FOL_GROUP)
		cls.stocked = _item(P + "STOCK", CHEM_GROUP)
		cls.fresh = _item(P + "FRESH", CHEM_GROUP, created_days_ago=10)
		cls.codes = [cls.used, cls.old, cls.never, cls.openplan, cls.fol_unplanned,
		             cls.fol_planned_old, cls.stocked, cls.fresh]
		frappe.db.commit()

	@classmethod
	def tearDownClass(cls):
		for name in frappe.get_all(cp.PRODUCT, filters={"item": ["like", f"{P}%"]}, pluck="name"):
			frappe.delete_doc(cp.PRODUCT, name, force=True, ignore_permissions=True)
		for name in frappe.get_all("Item", filters={"item_code": ["like", f"{P}%"]}, pluck="name"):
			frappe.delete_doc("Item", name, force=True, ignore_permissions=True)
		s = frappe.get_single(SETTINGS)
		s.chemical_item_groups = [r for r in s.chemical_item_groups if r.item_group != CHEM_GROUP]
		s.foliar_item_groups = [r for r in s.foliar_item_groups if r.item_group != FOL_GROUP]
		s.save(ignore_permissions=True)
		for g in (CHEM_GROUP, FOL_GROUP):
			if frappe.db.exists("Item Group", g):
				frappe.delete_doc("Item Group", g, force=True, ignore_permissions=True)
		frappe.db.commit()
		frappe.clear_cache()

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.set_value(cp.PRODUCT, {"item": ["like", f"{P}%"]},
		                    {"retired": 0, "retired_on": None, "retired_reason": None})
		self.usage = {
			self.used: _use(add_days(nowdate(), -30), plans=3, farms={"Karen": getdate(add_days(nowdate(), -30))}),
			self.old: _use(add_days(nowdate(), -400), plans=1),
			self.never: _use(),
			self.openplan: _use(plans=1, open_=1),
			self.fol_unplanned: _use(),
			self.fol_planned_old: _use(add_days(nowdate(), -500), plans=2),
			self.stocked: _use(),
			self.fresh: _use(),
		}

	def _review(self, skip_in_stock=True):
		usage = self.usage
		with mock.patch(f"{MOD}._usage", lambda codes: {c: usage.get(c) or _use() for c in codes}), \
		     mock.patch(f"{MOD}._in_stock", lambda codes: {self.stocked: 5.0}):
			res = pr.review(365, skip_in_stock)
		mine = {r["item"]: r for r in res["items"] if r["item"].startswith(P)}
		return res, mine

	def test_rules_and_protections(self):
		_, mine = self._review()
		self.assertEqual(set(mine), {self.old, self.never, self.fol_unplanned, self.fol_planned_old})
		self.assertEqual(mine[self.fol_unplanned]["reason"], "Foliar never included in any plan")
		self.assertTrue(mine[self.old]["reason"].startswith("Not sprayed in 365 days"))
		self.assertTrue(mine[self.never]["reason"].startswith("Never sprayed"))
		self.assertEqual(mine[self.fol_unplanned]["type"], "Foliar")
		self.assertEqual(mine[self.old]["type"], "Chemical")

	def test_stock_protection_is_optional(self):
		_, mine = self._review(skip_in_stock=False)
		self.assertIn(self.stocked, mine)
		self.assertEqual(mine[self.stocked]["stock"], 5.0)

	def test_dry_run_changes_nothing_and_apply_retires(self):
		computed = self._review(True)[0]
		with mock.patch(f"{MOD}.review", lambda d, s: computed):
			dry = pr.retire_unused_products(dry_run=1)
			self.assertTrue(dry["dry_run"])
			self.assertEqual(frappe.db.count(cp.PRODUCT, {"item": ["like", f"{P}%"], "retired": 1}), 0)
			res = pr.retire_unused_products(dry_run=0, items=[self.old, self.used])
		# Only items that are on the computed list are applied; USED is ignored.
		self.assertEqual(res["retired"], 1)
		row = frappe.db.get_value(cp.PRODUCT, self.old, ["retired", "retired_on", "retired_reason"], as_dict=True)
		self.assertEqual(row.retired, 1)
		self.assertEqual(str(row.retired_on), nowdate())
		self.assertTrue(row.retired_reason)
		self.assertEqual(frappe.db.get_value(cp.PRODUCT, self.used, "retired"), 0)

	def test_retired_hidden_from_pickers_but_still_resolves_and_restores(self):
		self.assertIn(self.never, cp.crop_protection_item_codes())
		frappe.db.set_value(cp.PRODUCT, self.never, "retired", 1)
		self.assertNotIn(self.never, cp.crop_protection_item_codes())
		self.assertIn(self.never, cp.retired_item_codes())
		# The product search used by the Application Plan.
		from upande_scp.serverscripts.scouting.scouting_metrics_api import list_chemical_items
		with mock.patch("upande_scp.serverscripts.spray_compliance.context.untargeted_items", lambda: []):
			hits = {r["item_code"] if "item_code" in r else r.get("name") for r in list_chemical_items(q=P, limit=100)}
			self.assertNotIn(self.never, hits)
			self.assertIn(self.old, hits)
			listed = {r["item"] for r in pr.list_retired_products()}
			self.assertIn(self.never, listed)
			# Past plans and reports still resolve it.
			self.assertIsNotNone(cp.get_spray_product(self.never))
			self.assertTrue(cp.is_chemical(self.never))
			self.assertEqual(pr.restore_product([self.never])["restored"], 1)
			hits = {r["item_code"] if "item_code" in r else r.get("name") for r in list_chemical_items(q=P, limit=100)}
		self.assertIn(self.never, hits)
		self.assertEqual(frappe.db.get_value(cp.PRODUCT, self.never, "retired"), 0)
		self.assertIsNone(frappe.db.get_value(cp.PRODUCT, self.never, "retired_reason"))

	def test_role_gate(self):
		frappe.set_user("Guest")
		try:
			for fn, kw in ((pr.retire_unused_products, {}), (pr.list_retired_products, {}),
			               (pr.restore_product, {"items": [self.old]})):
				with self.assertRaises(frappe.ValidationError):
					fn(**kw)
		finally:
			frappe.set_user("Administrator")
