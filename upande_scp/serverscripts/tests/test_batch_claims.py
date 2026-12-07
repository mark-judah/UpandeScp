"""Batch claims: a plan's transferred batches are its own until it mixes.

Run: bench --site kaitet.local run-tests --module upande_scp.serverscripts.tests.test_batch_claims
"""

import threading
import time
import unittest

import frappe

from upande_scp.serverscripts.spray_plan_creator import batch_claims as BC
from upande_scp.serverscripts.spray_plan_creator import transfer_batches as TB


class TestClaimArithmetic(unittest.TestCase):
	def test_claim_is_transferred_less_mixed_per_plan_and_batch(self):
		lots = [
			{"work_order": "WO-A", "batch_no": "B1", "qty": 1.2},
			{"work_order": "WO-B", "batch_no": "B1", "qty": 1.0},
			{"work_order": "WO-B", "batch_no": "B2", "qty": 0.5},
		]
		used = [
			{"work_order": "WO-A", "batch_no": "B1", "qty": 0.2},
			{"work_order": "WO-B", "batch_no": "B2", "qty": 0.5},  # mixed in full -> released
			{"work_order": "WO-B", "batch_no": "B9", "qty": 3.0},  # never transferred: claims nothing
		]
		got = BC.outstanding(lots, used)
		self.assertEqual(got, {("WO-A", "B1"): 1.0, ("WO-B", "B1"): 1.0})

	def test_by_batch_leaves_out_the_plan_itself(self):
		claims = {("WO-A", "B1"): 1.0, ("WO-B", "B1"): 0.5}
		self.assertEqual(BC.by_batch(claims, exclude_wo="WO-A"), {"B1": [{"work_order": "WO-B", "qty": 0.5}]})

	def test_an_entry_may_take_only_what_is_left_above_the_claims(self):
		# B1 had 2.0, others claim 1.5: taking 0.5 leaves 1.5 (fine), taking 0.6 leaves 1.4 (refused)
		self.assertEqual(BC.blocked_takes({"B1": 0.5}, {"B1": 1.5}, {"B1": 1.5}), [])
		bad = BC.blocked_takes({"B1": 0.6}, {"B1": 1.4}, {"B1": 1.5})
		self.assertEqual([b["batch_no"] for b in bad], ["B1"])
		# a batch nobody claims is free to take
		self.assertEqual(BC.blocked_takes({"B2": 5.0}, {"B2": 0.0}, {}), [])

	def test_a_plans_own_planned_qty_is_always_its_to_take(self):
		# B1 holds 10, over-committed: this plan and another each planned 6. This plan transfers
		# first: it may take its own 6 (4 left); the other plan is then short of stock, not both refused.
		self.assertEqual(BC.blocked_takes({"B1": 6}, {"B1": 4}, {"B1": 6}, own={"B1": 6}), [])
		# past its own planned qty it must fit in what the claims leave free: B1 holds 10, others
		# claim 6 (4 free), this plan planned 2 -> it may take 2 + 4 = 6, not 7
		self.assertEqual(BC.blocked_takes({"B1": 6}, {"B1": 4}, {"B1": 6}, own={"B1": 2}), [])
		self.assertEqual(len(BC.blocked_takes({"B1": 7}, {"B1": 3}, {"B1": 6}, own={"B1": 2})), 1)

	def test_holders_text_names_the_plan_and_its_greenhouse(self):
		self.assertEqual(
			BC.holders_text([{"work_order": "MFG-WO-1", "greenhouse": "Torongo GH 05 - KR", "qty": 1.2}]),
			"MFG-WO-1 (Torongo GH 05 - KR) 1.2",
		)


class TestTheTorongoIncident(unittest.TestCase):
	"""28 Nov 2026, Torongo CSU Phase 1, Revus: GH 08's mix took 0.46 of the batch transferred for
	GH 05, and GH 05 then could not mix. With claims, GH 08 is refused instead."""

	def test_gh08_cannot_take_gh05s_batch(self):
		# GH 08 transferred 0.98 of ROSE-00681, but that batch's total is broken (usable 0 here);
		# SBR6G holds 1.2, all of it transferred for (claimed by) GH 05.
		available, reserved = TB.without_claims({"ROSE-00681": 0.0, "SBR6G": 1.2}, {"SBR6G": 1.2})
		plan = TB.plan_item(0.98, [{"batch_no": "ROSE-00681", "qty": 0.98}], available, ["SBR6G", "ROSE-00681"])
		self.assertEqual(reserved, ["SBR6G"])
		self.assertAlmostEqual(plan["short"], 0.98)  # refused: nothing of GH 05's is taken
		self.assertEqual(plan["pieces"], [])

	def test_unclaimed_leftovers_are_still_usable(self):
		available, _ = TB.without_claims({"SBR6G": 1.5}, {"SBR6G": 1.2})
		plan = TB.plan_item(0.3, [], available, ["SBR6G"])
		self.assertAlmostEqual(plan["short"], 0.0)
		self.assertAlmostEqual(plan["pieces"][0]["qty"], 0.3)


class TestTheLockSerialisesSavers(unittest.TestCase):
	"""Two connections claiming the same item in the same store: the second waits for the first
	to commit, then its locking read sees what the first wrote (no lost update)."""

	def test_second_saver_waits_and_then_sees_the_first(self):
		row = frappe.db.sql("SELECT item_code, warehouse FROM `tabBin` LIMIT 1", as_dict=True)
		if not row:
			self.skipTest("no Bin rows")
		item, wh = row[0].item_code, row[0].warehouse
		site = frappe.local.site
		events = []
		first_has_lock = threading.Event()

		def first():
			frappe.init(site=site)
			frappe.connect()
			try:
				BC.lock_stock(item, wh)
				events.append(("first locked", time.monotonic()))
				first_has_lock.set()
				time.sleep(1.0)
				events.append(("first commits", time.monotonic()))
				frappe.db.commit()
			finally:
				frappe.destroy()

		def second():
			first_has_lock.wait(5)
			frappe.init(site=site)
			frappe.connect()
			try:
				frappe.db.sql("SELECT 1")  # take a snapshot before the lock, as a request would
				BC.lock_stock(item, wh)
				events.append(("second locked", time.monotonic()))
				frappe.db.commit()
			finally:
				frappe.destroy()

		a, b = threading.Thread(target=first), threading.Thread(target=second)
		a.start()
		b.start()
		a.join(15)
		b.join(15)
		order = [e[0] for e in sorted(events, key=lambda e: e[1])]
		self.assertEqual(order, ["first locked", "first commits", "second locked"])


if __name__ == "__main__":
	unittest.main()
