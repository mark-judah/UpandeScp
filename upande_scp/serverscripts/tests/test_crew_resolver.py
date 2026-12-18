"""A spray is never refused for a bad crew row. Rolled back.

A handset that cannot load a plan's crew rebuilds it from the `custom_spray_team` label,
so `id` can arrive as a team name or a display name instead of an Employee. The server
resolves those (Employee name, unique active employee_name, Spray Team expansion) and
drops the rest with a warning; link validation no longer refuses the whole session.
"""

import unittest

import frappe

from upande_scp.serverscripts.spray_plan_creator import spray_session as SS


class TestCrewResolver(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		row = frappe.db.sql(
			"""SELECT name FROM `tabWork Order`
			    WHERE custom_type='Application Floor Plan' AND docstatus=1
			 ORDER BY modified DESC LIMIT 1""",
			as_dict=True,
		)
		if not row:
			self.skipTest("no floor plans on this site")
		self.wo = row[0]["name"]
		emps = frappe.db.sql(
			"""SELECT name, employee_name FROM tabEmployee e WHERE status='Active'
			    AND (SELECT COUNT(*) FROM tabEmployee x
			          WHERE x.employee_name=e.employee_name AND x.status='Active')=1
			    LIMIT 3""",
			as_dict=True,
		)
		if len(emps) < 3:
			self.skipTest("need three uniquely named active employees")
		self.a, self.b, self.c = emps
		self.team_name = "_TEST CREW TEAM"
		team = frappe.new_doc("Spray Team")
		team.team_name = self.team_name
		team.enabled = 1
		team.append("team", {"name1": self.b["name"], "role": "Pump Operator"})
		team.append("team", {"name1": self.c["name"], "role": "Sprayer"})
		team.flags.ignore_permissions = True
		team.flags.ignore_validate = True
		team.insert()
		self.before = self._crew()

	def tearDown(self):
		frappe.db.rollback()

	def _crew(self):
		return frappe.get_all(
			"Custom Spray Plan Team Member",
			filters={"parent": self.wo, "parentfield": "custom_spray_plan_team_members"},
			pluck="employee", order_by="idx asc",
		)

	def test_team_name_expands_to_its_members(self):
		rows, dropped = SS.resolve_crew([{"id": self.team_name, "name": self.team_name}])
		self.assertEqual([r["employee"] for r in rows], [self.b["name"], self.c["name"]])
		self.assertEqual(rows[0]["role"], "Pump Operator")
		self.assertEqual(dropped, [])

	def test_employee_name_resolves_to_the_employee(self):
		rows, dropped = SS.resolve_crew(
			[{"id": self.a["employee_name"], "name": self.a["employee_name"], "role": "Supervisor"}]
		)
		self.assertEqual([r["employee"] for r in rows], [self.a["name"]])
		self.assertEqual(rows[0]["role"], "Supervisor")
		self.assertEqual(dropped, [])

	def test_real_id_is_kept_and_duplicates_collapse(self):
		rows, _ = SS.resolve_crew([
			{"id": self.a["name"], "name": "x"}, {"id": self.a["employee_name"]},
		])
		self.assertEqual([r["employee"] for r in rows], [self.a["name"]])

	def test_garbage_is_dropped_not_thrown(self):
		rows, dropped = SS.resolve_crew(
			[{"id": "NO SUCH PERSON 123"}, {"id": self.a["name"]}, "junk", {}]
		)
		self.assertEqual([r["employee"] for r in rows], [self.a["name"]])
		self.assertEqual(dropped, ["NO SUCH PERSON 123"])

	def test_team_name_keeps_the_plans_own_crew_when_it_has_one(self):
		if not self.before:
			self.skipTest("plan has no crew snapshot")
		out = SS._update_work_order_team(
			self.wo, [{"id": self.team_name, "name": self.team_name}], enforce_leave=False
		)
		self.assertTrue(out["success"])
		self.assertTrue(out["kept_existing_team"])
		self.assertEqual(self._crew(), self.before)

	def test_replay_with_a_team_name_writes_the_expanded_crew(self):
		frappe.db.delete("Custom Spray Plan Team Member", {
			"parent": self.wo, "parentfield": "custom_spray_plan_team_members"})
		out = SS._update_work_order_team(
			self.wo, [{"id": self.team_name, "name": self.team_name}], enforce_leave=False
		)
		self.assertTrue(out["success"])
		self.assertEqual(self._crew(), [self.b["name"], self.c["name"]])

	def test_replay_with_partly_bad_crew_keeps_the_good_and_warns(self):
		out = SS._update_work_order_team(
			self.wo, [{"id": self.a["name"]}, {"id": "GHOST"}], enforce_leave=False
		)
		self.assertEqual(self._crew(), [self.a["name"]])
		self.assertTrue(any("GHOST" in w for w in out["crew_warnings"]))

	def test_replay_with_all_bad_crew_keeps_the_snapshot_and_never_refuses(self):
		out = SS._update_work_order_team(
			self.wo, [{"id": "GHOST"}, {"id": "ALSO GHOST"}], enforce_leave=False
		)
		self.assertTrue(out["success"])
		self.assertTrue(out["kept_existing_team"])
		self.assertEqual(self._crew(), self.before)
		self.assertGreaterEqual(len(out["crew_warnings"]), 2)

	def test_online_confirm_with_nothing_resolved_is_a_clear_error(self):
		with self.assertRaises(frappe.ValidationError) as ctx:
			SS.update_work_order_team(self.wo, [{"id": "GHOST"}])
		self.assertIn("GHOST", str(ctx.exception))
		self.assertEqual(self._crew(), self.before)
