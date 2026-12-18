"""An approver sends a plan Awaiting Approval back to its creator with a note.

The plan returns to Pending Submission under the same name, the note is kept on
it, the creator hears by the SCP bell and by email, and the plan shows in the
creator's drafts as sent back. A plan past approval, or one with a transfer, is
never sent back.

Real database rows, rolled back after each test: the endpoint's own commit is
patched out. Role/scope gates and the mail/bell transports are patched so only
the state change and what is said is under test.
"""

import unittest
from unittest import mock

import frappe

from upande_scp.serverscripts.spray_plan_creator import bulk
from upande_scp.serverscripts.spray_plan_creator import drafts as D
from upande_scp.serverscripts.spray_plan_ops import spray_plan_approval as A

PLANNER = "planner-sendback@example.com"


def _wo(name, state="Awaiting Approval", docstatus=1, owner=PLANNER):
	doc = frappe.get_doc({
		"doctype": "Work Order",
		"name": name,
		"owner": owner,
		"company": frappe.db.get_value("Company", {}, "name"),
		"custom_type": "Application Floor Plan",
		"custom_greenhouse": "GH-SENDBACK",
		"custom_scheduled_application_time": "2026-12-20 07:00:00",
		"workflow_state": state,
		"production_item": "TANK-MIX-T",
		"qty": 1,
	})
	doc.docstatus = docstatus
	# db_insert stamps owner with the session user unless creation is already set.
	doc.creation = doc.modified = frappe.utils.now()
	doc.owner = owner
	doc.db_insert()
	return name


class TestSendBack(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self.notify = mock.Mock(return_value=[PLANNER])
		self.sendmail = mock.Mock()
		for p in (
			mock.patch.object(A, "_ensure_approval_role"),
			mock.patch.object(A, "_ensure_wo_in_approver_scope"),
			mock.patch.object(A.crop_catalog, "crop_for_greenhouse", return_value="Avocado"),
			mock.patch("upande_scp.serverscripts.common.notifications.notify", self.notify),
			mock.patch.object(A.frappe, "sendmail", self.sendmail),
			mock.patch.object(A.frappe.db, "commit"),
		):
			p.start()
			self.addCleanup(p.stop)

	def tearDown(self):
		frappe.db.rollback()

	def _row(self, name):
		return frappe.db.get_value(
			"Work Order", name,
			["docstatus", "workflow_state", "custom_sent_back_note",
			 "custom_sent_back_by", "custom_sent_back_on"],
			as_dict=True,
		)

	def test_a_plan_awaiting_approval_goes_back_to_its_creator_as_a_draft(self):
		name = _wo("WO-SB-1")
		res = A.send_back_work_order(name, "  Lower the Movento rate, it is above label.  ")

		self.assertEqual(res["status"], "sent_back")
		row = self._row(name)
		self.assertEqual(row.docstatus, 0)
		self.assertEqual(row.workflow_state, "Pending Submission")
		self.assertEqual(row.custom_sent_back_note, "Lower the Movento rate, it is above label.")
		self.assertEqual(row.custom_sent_back_by, "Administrator")
		self.assertIsNotNone(row.custom_sent_back_on)
		self.assertTrue(frappe.db.exists("Comment", {
			"reference_doctype": "Work Order", "reference_name": name,
			"content": ("like", "Sent back by Administrator: Lower the Movento%"),
		}))

	def test_the_creator_hears_by_the_bell_and_by_email(self):
		name = _wo("WO-SB-2")
		A.send_back_work_order(name, "Add the adjuvant.")

		args, kwargs = self.notify.call_args
		self.assertEqual(args[0], [PLANNER])
		self.assertIn("sent back", args[1])
		self.assertIn("Add the adjuvant.", args[2])
		self.assertEqual(kwargs["category"], "plan")
		self.assertEqual(kwargs["link"], "#/avocado/application-plan")

		mail = self.sendmail.call_args.kwargs
		self.assertEqual(mail["recipients"], [PLANNER])
		self.assertIn("Add the adjuvant.", mail["message"])
		self.assertEqual(mail["reference_name"], name)

	def test_a_note_is_required(self):
		name = _wo("WO-SB-3")
		with self.assertRaises(frappe.ValidationError):
			A.send_back_work_order(name, "   ")
		self.assertEqual(self._row(name).workflow_state, "Awaiting Approval")

	def test_an_approved_plan_is_not_sent_back(self):
		name = _wo("WO-SB-4", state="Approved")
		res = A.send_back_work_order(name, "Too late.")
		self.assertEqual(res["status"], "skipped")
		self.assertEqual(self._row(name).workflow_state, "Approved")
		self.notify.assert_not_called()

	def test_a_plan_with_a_transfer_is_not_sent_back(self):
		name = _wo("WO-SB-5")
		real_exists = frappe.db.exists

		def exists(dt, *a, **k):
			return "MAT-STE-T" if dt == "Stock Entry" else real_exists(dt, *a, **k)

		with mock.patch.object(A.frappe.db, "exists", side_effect=exists):
			res = A.send_back_work_order(name, "Change it.")
		self.assertEqual(res["status"], "skipped")
		self.assertEqual(self._row(name).docstatus, 1)

	def test_a_mail_failure_does_not_undo_the_send_back(self):
		name = _wo("WO-SB-6")
		self.sendmail.side_effect = Exception("smtp down")
		with mock.patch.object(A.frappe, "log_error"):
			res = A.send_back_work_order(name, "Fix the team.")
		self.assertEqual(res["status"], "sent_back")
		self.assertEqual(self._row(name).workflow_state, "Pending Submission")

	def test_the_drafts_list_marks_what_was_sent_back(self):
		returned = _wo("WO-SB-7", owner="Administrator")
		plain = _wo("WO-SB-8", state="Pending Submission", docstatus=0, owner="Administrator")
		A.send_back_work_order(returned, "Wrong date.")

		with mock.patch.object(D, "_find_same_day_duplicates", return_value=[]):
			rows = {r["name"]: r for r in D.list_my_draft_plans()}
		self.assertEqual(rows[returned]["sent_back"]["note"], "Wrong date.")
		self.assertEqual(rows[returned]["sent_back"]["by"], "Administrator")
		self.assertIsNone(rows[plain]["sent_back"])

	def test_a_sent_back_draft_opens_for_editing_with_its_context(self):
		name = _wo("WO-SB-10", owner="Administrator")
		A.send_back_work_order(name, "Wrong date.")
		d = D.get_draft_plan(name)
		self.assertEqual(d["name"], name)
		self.assertEqual(d["place_kind"], "greenhouse")
		for key in ("crop", "farm", "bom_no"):
			self.assertIn(key, d)

	def test_a_sent_back_plan_can_be_submitted_again(self):
		name = _wo("WO-SB-9", owner="Administrator")
		A.send_back_work_order(name, "Wrong date.")
		with mock.patch.object(bulk.frappe.db, "commit"), \
			mock.patch("upande_scp.serverscripts.spray_plan_creator.planning_window.refusal_for_submit",
					   return_value=None), \
			mock.patch("upande_scp.serverscripts.spray_plan_creator.team_rules.refusal_for_submit",
					   return_value=None), \
			mock.patch("upande_scp.serverscripts.common.site_capabilities.has", return_value=True):
			res = bulk.submit_drafts_for_approval([name])
		self.assertEqual(res["submitted"], [name])
		row = self._row(name)
		self.assertEqual((row.docstatus, row.workflow_state), (1, "Awaiting Approval"))


if __name__ == "__main__":
	unittest.main()


class TestSendBackReleasesTheStore(unittest.TestCase):
	"""A sent-back plan no longer holds its chemicals in the store (Kapkolia Azumo,
	2026-12-17: a deleted plan kept 75 kg reserved and the store read as empty)."""

	def setUp(self):
		frappe.set_user("Administrator")
		for p in (
			mock.patch.object(A, "_ensure_approval_role"),
			mock.patch.object(A, "_ensure_wo_in_approver_scope"),
			mock.patch.object(A, "_tell_creator_sent_back"),
			mock.patch.object(A.frappe.db, "commit"),
		):
			p.start()
			self.addCleanup(p.stop)

	def tearDown(self):
		frappe.db.rollback()

	def test_the_reservation_is_recomputed_without_the_plan(self):
		from erpnext.stock.utils import get_bin

		item = frappe.db.get_value("Item", {"is_stock_item": 1, "disabled": 0}, "name")
		wh = frappe.db.get_value("Warehouse", {"is_group": 0, "disabled": 0}, "name")
		name = _wo("WO-SB-RES")
		frappe.db.set_value("Work Order", name, "status", "Not Started")
		frappe.get_doc({
			"doctype": "Work Order Item", "parent": name, "parenttype": "Work Order",
			"parentfield": "required_items", "item_code": item, "source_warehouse": wh,
			"required_qty": 75, "transferred_qty": 0,
		}).db_insert()
		b = get_bin(item, wh)
		b.update_reserved_qty_for_production()
		held = frappe.db.get_value("Bin", b.name, "reserved_qty_for_production")
		self.assertGreaterEqual(held, 75)

		A.send_back_work_order(name, "Azumo 75 kg should be about 6.25 kg.")

		after = frappe.db.get_value("Bin", b.name, "reserved_qty_for_production")
		self.assertAlmostEqual(held - after, 75, places=3)
