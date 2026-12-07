"""Spray team and spray kit quick-create endpoints (the plan form's "+" buttons).

Run against a site with the Mutara seed (farm Mutara, its creator test user, employees):
    PYTHONPATH=<worktree> bench --site mutara.local run-tests --module \
        upande_scp.serverscripts.tests.test_plan_form_quick_create
Every test rolls back.
"""

import unittest

import frappe

from upande_scp.serverscripts.common import crop_scope
from upande_scp.serverscripts.spray_plan_creator import kits
from upande_scp.serverscripts.spray_plan_creator.bootstrap import fetch_creator_bootstrap
from upande_scp.serverscripts.sprayers import api

FARM = "Mutara"
CREATOR = "test.e2e.creator@example.com"
OTHER_FARM = "_Test SCP Units Farm"


def _employees(n, company="Mutara"):
	rows = frappe.get_all(
		"Employee", filters={"status": "Active", "company": company}, pluck="name",
		order_by="name", limit_page_length=n,
	)
	assert len(rows) == n, f"need {n} active {company} employees"
	return rows


def _roleless_user():
	rows = frappe.db.sql(
		"""SELECT name FROM tabUser u WHERE enabled = 1 AND name NOT IN ('Administrator', 'Guest')
		     AND NOT EXISTS (SELECT 1 FROM `tabHas Role` h WHERE h.parent = u.name
		                       AND h.role IN ('SCP General Manager', 'System Manager',
		                                      'SCP Spray Supervisor', 'SCP Spray Plan Creator'))
		    LIMIT 1"""
	)
	assert rows, "need a user without SCP roles"
	return rows[0][0]


class _Base(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		crop_scope.clear_cache()

	def tearDown(self):
		frappe.db.rollback()
		frappe.set_user("Administrator")
		crop_scope.clear_cache()

	def members(self, n=2):
		emps = _employees(n)
		return [{"employee": emps[0], "role": "Supervisor"}] + [
			{"employee": e, "role": "Sprayer"} for e in emps[1:]
		]


class TestCreateSprayTeam(_Base):
	def test_creator_makes_a_team_on_their_farm(self):
		frappe.set_user(CREATOR)
		t = api.create_spray_team("Quick Alpha", FARM, self.members(3))
		self.assertEqual(t["farm"], FARM)
		self.assertEqual(t["enabled"], 1)
		self.assertEqual([m["role"] for m in t["members"]], ["Supervisor", "Sprayer", "Sprayer"])
		self.assertTrue(frappe.db.exists("Spray Team", "Quick Alpha"))

	def test_new_team_reaches_the_planner_bootstrap_without_the_farm_in_its_name(self):
		frappe.set_user(CREATOR)
		api.create_spray_team("Quick Alpha", FARM, self.members(2))
		boot = fetch_creator_bootstrap()
		names = {t["name"]: t for t in boot["spray_teams"]}
		self.assertIn("Quick Alpha", names)
		self.assertEqual(names["Quick Alpha"]["custom_farm"], FARM)
		self.assertEqual(len(names["Quick Alpha"]["members"]), 2)

	def test_needs_a_supervisor(self):
		emps = _employees(2)
		with self.assertRaisesRegex(frappe.ValidationError, "supervisor"):
			api.create_spray_team("Quick Beta", FARM, [{"employee": e, "role": "Sprayer"} for e in emps])
		with self.assertRaisesRegex(frappe.ValidationError, "supervisor"):
			api.create_spray_team("Quick Beta", FARM, [])

	def test_needs_a_name_and_a_farm(self):
		with self.assertRaisesRegex(frappe.ValidationError, "name"):
			api.create_spray_team("   ", FARM, self.members())
		with self.assertRaisesRegex(frappe.ValidationError, "farm"):
			api.create_spray_team("Quick Gamma", "", self.members())

	def test_refuses_a_duplicate_name(self):
		api.create_spray_team("Quick Delta", FARM, self.members())
		with self.assertRaisesRegex(frappe.ValidationError, "already exists"):
			api.create_spray_team("  Quick   Delta ", FARM, self.members())

	def test_refuses_a_farm_the_user_is_not_rostered_on(self):
		frappe.set_user(CREATOR)
		with self.assertRaises(frappe.PermissionError):
			api.create_spray_team("Quick Eps", OTHER_FARM, self.members())
		self.assertFalse(frappe.db.exists("Spray Team", "Quick Eps"))

	def test_refuses_a_user_with_no_spray_role(self):
		frappe.set_user(_roleless_user())
		with self.assertRaises(frappe.PermissionError):
			api.create_spray_team("Quick Zeta", FARM, self.members())

	def test_refuses_members_of_another_company_unknown_roles_and_inactive(self):
		other = frappe.get_all(
			"Employee", filters={"status": "Active", "company": ["!=", "Mutara"]}, pluck="name", limit=1
		)
		if other:
			with self.assertRaisesRegex(frappe.ValidationError, "not in"):
				api.create_spray_team("Quick Eta", FARM, [{"employee": other[0], "role": "Supervisor"}])
		emp = _employees(1)[0]
		with self.assertRaisesRegex(frappe.ValidationError, "Unknown team role"):
			api.create_spray_team("Quick Eta", FARM, [{"employee": emp, "role": "Boss"}])
		with self.assertRaisesRegex(frappe.ValidationError, "does not exist"):
			api.create_spray_team("Quick Eta", FARM, [{"employee": "NO-SUCH-EMP", "role": "Supervisor"}])
		frappe.db.set_value("Employee", emp, "status", "Inactive")
		with self.assertRaisesRegex(frappe.ValidationError, "not active"):
			api.create_spray_team("Quick Eta", FARM, [{"employee": emp, "role": "Supervisor"}])


class TestSprayKit(_Base):
	def _warehouse(self):
		rows = frappe.get_all(
			"Warehouse", filters={"custom_farm": FARM, "disabled": 0, "is_group": 0}, pluck="name", limit=1
		)
		assert rows
		return rows[0]

	def test_options_list_the_farms_warehouses_and_default_to_the_kits_one(self):
		frappe.set_user(CREATOR)
		o = kits.kit_warehouse_options(FARM)
		self.assertIn(self._warehouse(), o["warehouses"])
		used = frappe.get_all("Spray Equipment Details", pluck="warehouse")
		if used:
			self.assertIn(o["default"], used)

	def test_creator_makes_a_kit_and_the_bootstrap_offers_it(self):
		frappe.set_user(CREATOR)
		wh = self._warehouse()
		r = kits.create_spray_kit("Quick Kit 9", wh, FARM)
		self.assertEqual(r, {"kit": "Quick Kit 9", "warehouse": wh, "custom_farm": FARM})
		offered = {k["kit"]: k for k in fetch_creator_bootstrap()["kits"]}
		self.assertIn("Quick Kit 9", offered)
		self.assertEqual(offered["Quick Kit 9"]["custom_farm"], FARM)
		# the work order's WIP warehouse is resolved from the same row
		self.assertEqual(
			frappe.db.get_value("Spray Equipment Details", {"kit": "Quick Kit 9"}, "warehouse"), wh
		)

	def test_name_is_unique_case_insensitively(self):
		wh = self._warehouse()
		kits.create_spray_kit("Quick Kit 9", wh, FARM)
		with self.assertRaisesRegex(frappe.ValidationError, "already exists"):
			kits.create_spray_kit("quick  kit 9", wh, FARM)

	def test_validation(self):
		wh = self._warehouse()
		with self.assertRaisesRegex(frappe.ValidationError, "name"):
			kits.create_spray_kit(" ", wh, FARM)
		with self.assertRaisesRegex(frappe.ValidationError, "warehouse"):
			kits.create_spray_kit("Quick Kit 8", "", FARM)
		with self.assertRaisesRegex(frappe.ValidationError, "does not exist"):
			kits.create_spray_kit("Quick Kit 8", "No such store", FARM)
		other = frappe.get_all(
			"Warehouse", filters={"custom_farm": ["!=", FARM], "disabled": 0, "is_group": 0}, pluck="name", limit=1
		)
		if other:
			with self.assertRaisesRegex(frappe.ValidationError, "not a usable warehouse"):
				kits.create_spray_kit("Quick Kit 8", other[0], FARM)

	def test_farm_scope_and_roles(self):
		wh = self._warehouse()
		frappe.set_user(CREATOR)
		with self.assertRaises(frappe.PermissionError):
			kits.create_spray_kit("Quick Kit 7", wh, OTHER_FARM)
		with self.assertRaises(frappe.PermissionError):
			kits.kit_warehouse_options(OTHER_FARM)
		frappe.set_user(_roleless_user())
		with self.assertRaises(frappe.PermissionError):
			kits.create_spray_kit("Quick Kit 7", wh, FARM)
		self.assertFalse(frappe.db.exists("Spray Equipment Details", {"kit": "Quick Kit 7"}))
