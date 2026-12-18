"""Practice cycles: a full rehearsal that posts nothing to ERPNext and deletes cleanly.

Reuses the fixtures of test_procurement_sequence (a configured one-store company, two
general stores, a chemical and a foliar item). Every test snapshots the ERPNext document
counts and the credit ledger and asserts a practice run leaves them alone.

Run: bench --site kaitet.local run-tests \
        --module upande_scp.serverscripts.tests.test_procurement_practice
"""

import json
from unittest import mock

import frappe
from frappe.utils import add_days, now_datetime

from upande_scp.serverscripts.finance import budgets as B
from upande_scp.serverscripts.store import procurement as P
from upande_scp.serverscripts.tests.test_procurement_sequence import (
	CHEM, FARM_A, FARM_B, FOLIAR, KR, Base,
)

ERP = ("Material Request", "Stock Entry", "Budget", "Purchase Receipt", P.CREDIT)
OWN = (P.CYCLE, P.REQUIREMENT, P.AMENDMENT, P.CHANGE)


def counts(doctypes=ERP):
	return {dt: frappe.db.count(dt) for dt in doctypes}


class PracticeBase(Base):
	def setUp(self):
		super().setUp()
		self.erp_before = counts()
		self.own_before = counts(OWN)

	def assertNothingPosted(self):
		self.assertEqual(counts(), self.erp_before, "a practice run must post nothing to ERPNext")

	def practice(self, start="2031-03-01", end="2031-03-30"):
		"""A Collecting practice cycle with two approved, tagged requirements."""
		c = P.create_cycle("_test practice", start, end, KR, practice=1)
		for farm, items in ((FARM_A, [(CHEM, 30), (FOLIAR, 10)]), (FARM_B, [(CHEM, 70), (FOLIAR, 10)])):
			name = self.requirement(c, farm, items)
			frappe.db.set_value(P.REQUIREMENT, name, "is_practice", 1)
		return c

	def locked_practice(self):
		c = self.practice()
		P.close_collecting(c)
		for l in frappe.get_doc(P.CYCLE, c).lines:
			P.finalise_line(c, l.item_code)
		return c

	def ordered_practice(self):
		c = self.locked_practice()
		P.create_material_request(c)
		return c

	def received_practice(self, received=None):
		c = self.ordered_practice()
		P.simulate_delivery(c, received)
		return c

	def published_practice(self, received=None):
		c = self.received_practice(received)
		P.publish_allocation(c)
		return c


class TestPracticeRun(PracticeBase):
	def test_a_full_practice_run_creates_no_erpnext_document(self):
		c = self.practice()
		self.assertEqual(P.get_cycle(c)["is_practice"], 1)
		self.assertIn(c, [x["name"] for x in P.list_cycles() if x["is_practice"]])

		P.close_collecting(c)
		for l in frappe.get_doc(P.CYCLE, c).lines:
			P.finalise_line(c, l.item_code)

		out = P.create_material_request(c)
		self.assertTrue(out["simulated"])
		self.assertIsNone(out["material_request"])
		self.assertEqual(out["preview"]["cycle"], c)
		self.assertTrue(out["preview"]["rows"])
		self.assertEqual(frappe.db.get_value(P.CYCLE, c, "status"), "Ordered")
		self.assertFalse(frappe.db.get_value(P.CYCLE, c, "material_request"))

		P.simulate_delivery(c)
		self.assertEqual(frappe.db.get_value(P.CYCLE, c, "status"), "Received")
		P.publish_allocation(c)
		self.assertEqual(frappe.db.get_value(P.CYCLE, c, "status"), "Allocated")
		out = P.transfer_allocation(c)
		self.assertTrue(out["simulated"])
		self.assertEqual(out["status"], "Transferred")
		self.assertEqual(P.close_cycle(c)["status"], "Closed")
		self.assertNothingPosted()

	def test_the_simulated_order_previews_what_a_real_one_would_raise(self):
		c = self.locked_practice()
		expected = P.preview_material_request(c)
		out = P.create_material_request(c)
		self.assertEqual(out["preview"]["rows"], expected["rows"])
		self.assertEqual(out["preview"]["total"], expected["total"])
		self.assertNothingPosted()

	def test_simulate_delivery_defaults_to_what_was_ordered(self):
		c = self.ordered_practice()
		cyc = P.simulate_delivery(c)
		got = {l["item_code"]: l for l in cyc["lines"]}
		self.assertEqual(got[CHEM]["received_qty"], got[CHEM]["approved_qty"])
		self.assertEqual(got[FOLIAR]["received_qty"], got[FOLIAR]["approved_qty"])
		self.assertEqual(cyc["status"], "Received")
		self.assertNothingPosted()

	def test_a_short_delivery_is_split_on_what_arrived(self):
		c = self.published_practice({CHEM: 50})
		lines = {l["item_code"]: l for l in P.get_cycle(c)["lines"]}
		self.assertEqual(lines[CHEM]["received_qty"], 50)
		self.assertEqual(lines[CHEM]["approved_qty"], 100)
		self.assertEqual(lines[FOLIAR]["received_qty"], 20, "an item left out receives what was ordered")
		given = sum(
			a["allocated_qty"] for a in P.get_cycle(c)["allocations"] if a["item_code"] == CHEM
		)
		self.assertLessEqual(given, 50)
		self.assertGreater(given, 0)
		self.assertNothingPosted()

	def test_simulate_delivery_is_for_practice_ordered_cycles_only(self):
		real = self.ordered()
		with self.assertRaises(frappe.ValidationError):
			P.simulate_delivery(real)
		c = self.locked_practice()
		with self.assertRaises(frappe.ValidationError):
			P.simulate_delivery(c)  # not Ordered yet
		P.create_material_request(c)
		with self.assertRaises(frappe.ValidationError):
			P.simulate_delivery(c, {"_no_such_item": 1})
		with self.assertRaises(frappe.ValidationError):
			P.simulate_delivery(c, {CHEM: -1})

	def test_mark_received_is_refused_on_practice(self):
		c = self.ordered_practice()
		with self.assertRaises(frappe.ValidationError) as cm:
			P.mark_received(c)
		self.assertIn("Simulate delivery", str(cm.exception))

	def test_the_ordered_stage_tells_a_practice_cycle_to_simulate(self):
		c = self.ordered_practice()
		stage = P.get_cycle(c)["stage"]
		self.assertEqual(stage["blockers"], [])
		self.assertIn("Simulate delivery", stage["next_action"])

	def test_transfer_is_simulated_with_no_stock_entry(self):
		c = self.published_practice()
		with mock.patch.object(P, "_make_transfer_entry", side_effect=AssertionError("posted")):
			out = P.transfer_allocation(c)
		self.assertEqual(out["status"], "Transferred")
		by_farm = {(e["farm"], e["items"][0]["item_code"]) for e in out["entries"]}
		self.assertEqual(by_farm, {(FARM_A, CHEM), (FARM_A, FOLIAR), (FARM_B, CHEM), (FARM_B, FOLIAR)})
		for e in out["entries"]:
			self.assertTrue(e["from_warehouse"] and e["to_warehouse"] is not None)
			self.assertEqual(set(e["items"][0]), {"item_code", "qty", "uom"})
		rows = frappe.get_all(
			"Chemical Procurement Allocation", filters={"parent": c, "allocated_qty": (">", 0)},
			fields=["transferred", "stock_entry"],
		)
		self.assertTrue(rows and all(r.transferred and not r.stock_entry for r in rows))
		self.assertNothingPosted()

	def test_balanced_mode_never_writes_the_credit_ledger(self):
		with mock.patch.object(P, "allocation_mode", return_value=P.MODE_BALANCED):
			self.published_practice({CHEM: 50})
		self.assertNothingPosted()  # includes the credit count

	def test_a_practice_run_records_its_changes_tagged(self):
		c = self.published_practice()
		rows = frappe.get_all(P.CHANGE, filters={"cycle": c}, pluck="is_practice")
		self.assertTrue(rows and all(rows))

	def test_a_practice_cycle_ignores_the_overlap_rule_and_does_not_block_real_ones(self):
		a = self.practice()
		b = P.create_cycle("_test practice 2", "2031-03-05", "2031-03-20", KR, practice=1)
		self.assertNotEqual(a, b)
		real = P.create_cycle("_test real", "2031-03-10", "2031-03-25", KR)
		self.assertFalse(frappe.db.get_value(P.CYCLE, real, "is_practice"))
		with self.assertRaises(frappe.ValidationError):
			P.create_cycle("_test real 2", "2031-03-12", "2031-03-14", KR)

	def test_practice_notices_are_prefixed(self):
		self._notify.stop()
		sent = []
		with mock.patch.object(P, "_notify", side_effect=lambda u, subject, *a, **k: sent.append(subject) or []):
			c = self.practice()
			P.notify(["x@example.com"], "A requirement was submitted", ref_doctype=P.CYCLE, ref_name=c)
			P.notify(["x@example.com"], "About a real thing", ref_doctype=P.CYCLE, ref_name=self.new_cycle("2031-07-01", "2031-07-30"))
		self._notify.start()
		self.assertEqual(sent[1], "Practice: A requirement was submitted")
		self.assertEqual(sent[-1], "About a real thing")
		self.assertNotIn("Practice: About a real thing", sent)
		self.assertTrue(sent[0].startswith("Practice: "), "the stage notice from create_cycle too")


class TestPracticeGuards(PracticeBase):
	def test_every_erpnext_writing_path_is_guarded_by_the_flag(self):
		"""Hard-fail if a practice run reaches any ERPNext writer."""
		boom = AssertionError("a practice cycle reached an ERPNext writer")
		with mock.patch.object(P, "_make_transfer_entry", side_effect=boom), \
		     mock.patch.object(P, "_write_credits", side_effect=boom), \
		     mock.patch.object(P, "_draft_budgets_on_approval", side_effect=boom), \
		     mock.patch.object(P, "_warn_over_budget", side_effect=boom), \
		     mock.patch.object(P, "_restamp_mr_rows", side_effect=boom), \
		     mock.patch.object(B, "draft_budgets", side_effect=boom), \
		     mock.patch.object(P, "_move_from_pool", side_effect=boom):
			with mock.patch.object(P, "allocation_mode", return_value=P.MODE_BALANCED):
				c = self.published_practice({CHEM: 60})
			P.transfer_allocation(c)
			P.close_cycle(c)
		self.assertNothingPosted()

	def test_draft_budgets_does_nothing_for_a_practice_cycle(self):
		c = self.locked_practice()
		out = B.draft_budgets(c)
		self.assertEqual(out["rows"], [])
		self.assertNothingPosted()

	def test_a_real_cycle_still_cannot_use_the_practice_endpoints(self):
		c = self.new_cycle()
		with self.assertRaises(frappe.ValidationError):
			P.end_practice(c)
		with self.assertRaises(frappe.ValidationError):
			P.simulate_delivery(c)
		self.assertTrue(frappe.db.exists(P.CYCLE, c))

	def test_a_real_cycle_still_returns_its_material_request_name(self):
		c = self.locked()
		name = P.create_material_request(c)
		self.assertIsInstance(name, str)
		self.assertTrue(frappe.db.exists("Material Request", name))


class TestEndPractice(PracticeBase):
	def test_ending_practice_deletes_everything_tied_to_it(self):
		c = self.published_practice({CHEM: 50})
		req = frappe.get_all(P.REQUIREMENT, filters={"cycle": c}, pluck="name")[0]
		amend = frappe.get_doc({
			"doctype": P.AMENDMENT, "requirement": req, "farm": FARM_A, "cycle": c,
			"status": "Pending", "reason": "x", "is_practice": 1,
			"items": [{"item_code": CHEM, "current_qty": 30, "proposed_qty": 40, "uom": "Kg"}],
		}).insert(ignore_permissions=True).name
		logs = []
		for dt, n in ((P.CYCLE, c), (P.REQUIREMENT, req), (P.AMENDMENT, amend)):
			logs.append(frappe.get_doc({
				"doctype": "Notification Log", "for_user": "Administrator", "type": "Alert",
				"subject": "Practice: x", "document_type": dt, "document_name": n,
			}).insert(ignore_permissions=True).name)
		other = frappe.get_doc({
			"doctype": "Notification Log", "for_user": "Administrator", "type": "Alert",
			"subject": "Not ours", "document_type": "User", "document_name": "Administrator",
		}).insert(ignore_permissions=True).name

		out = P.end_practice(c)["deleted"]
		self.assertEqual(out[P.CYCLE], 1)
		self.assertEqual(out[P.REQUIREMENT], 2)
		self.assertEqual(out[P.AMENDMENT], 1)
		self.assertGreaterEqual(out[P.CHANGE], 1)
		self.assertEqual(out["Notification Log"], 3)
		self.assertEqual(counts(OWN), self.own_before)
		self.assertFalse(frappe.db.exists("Notification Log", {"name": ("in", logs)}))
		self.assertTrue(frappe.db.exists("Notification Log", other))
		self.assertFalse(frappe.db.exists("Chemical Procurement Allocation", {"parent": c}))
		self.assertNothingPosted()

	def test_ending_practice_is_refused_on_a_real_cycle_and_changes_nothing(self):
		c = self.consolidation()
		with self.assertRaises(frappe.ValidationError) as cm:
			P.end_practice(c)
		self.assertIn("real cycle", str(cm.exception))
		self.assertEqual(frappe.db.count(P.REQUIREMENT), self.own_before[P.REQUIREMENT] + 2)

	def test_ending_practice_is_the_general_managers_alone(self):
		c = self.practice()
		with mock.patch.object(P, "_is_gm", return_value=False):
			with self.assertRaises(frappe.PermissionError):
				P.end_practice(c)

	def test_purge_deletes_stale_practice_cycles_only(self):
		stale = self.practice("2031-04-01", "2031-04-30")
		fresh = self.practice("2031-05-01", "2031-05-30")
		real = self.new_cycle("2031-06-01", "2031-06-30")
		old = add_days(now_datetime(), -(P.PRACTICE_DAYS + 1))
		frappe.db.set_value(P.CYCLE, stale, "modified", old, update_modified=False)
		frappe.db.set_value(P.CYCLE, real, "modified", old, update_modified=False)
		# Its requirements must be idle too: a run planners are still editing is kept.
		frappe.db.sql(
			f"UPDATE `tab{P.REQUIREMENT}` SET modified=%s WHERE cycle=%s", (old, stale)
		)
		self.assertEqual(P.purge_stale_practice_cycles(), 1)
		self.assertFalse(frappe.db.exists(P.CYCLE, stale))
		self.assertFalse(frappe.db.exists(P.REQUIREMENT, {"cycle": stale}))
		self.assertTrue(frappe.db.exists(P.CYCLE, fresh))
		self.assertTrue(frappe.db.exists(P.CYCLE, real), "a real cycle is never purged")

	def test_the_purge_is_on_the_daily_schedule(self):
		from upande_scp import hooks

		self.assertIn(
			"upande_scp.serverscripts.store.procurement.purge_stale_practice_cycles",
			hooks.scheduler_events["daily"],
		)


class TestExclusions(PracticeBase):
	def test_consumption_vs_allocation_ignores_practice(self):
		c = self.published_practice()
		self.assertEqual(P.consumption_vs_allocation(c), [])
		real = self.received()
		P.publish_allocation(real)
		self.assertTrue(P.consumption_vs_allocation(real))

	def test_insights_last_approved_ignores_practice_cycles(self):
		self.published_practice()
		out = P.insights(FARM_A, json.dumps([CHEM]))
		self.assertIsNone(out["items"][CHEM]["last_approved"])

	def test_budgets_and_finance_cycle_lists_ignore_practice(self):
		fy = frappe.db.get_value("Fiscal Year", {}, ["name", "year_start_date"], as_dict=True)
		start = str(fy.year_start_date)
		pr = self.practice(start, start)
		frappe.db.set_value(P.CYCLE, pr, "status", "Ordered")
		real = P.create_cycle("_test real", start, start, KR)
		frappe.db.set_value(P.CYCLE, real, "status", "Ordered")
		names = B._fy_cycles(KR, fy.name, real)
		self.assertIn(real, names)
		self.assertNotIn(pr, names)

	def test_pool_status_credits_are_untouched(self):
		before = frappe.db.count(P.CREDIT)
		with mock.patch.object(P, "allocation_mode", return_value=P.MODE_BALANCED):
			self.published_practice({CHEM: 50})
		self.assertEqual(frappe.db.count(P.CREDIT), before)

