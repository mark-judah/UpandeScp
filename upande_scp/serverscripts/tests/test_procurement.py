"""The procurement cycle's requirements, review, adjustment, credits and pool requests.

What these protect, in order of how much damage getting them wrong would do:

* **A final figure is not changed.** Both the "no edit" guard and the
  re-consolidation path, because the second is the sneaky one: a settled number
  quietly moving when new requirements arrive.
* **Rejection routes through an amendment**, not free editing.
* **Every change is logged AND announced**, with the amount and the actor.
* **Credits carry between cycles** and reconcile with the pool.
* **A budget cut is not a debt**, and an increase is split like a cut.

Every test builds its own fixtures (a configured general-store setting, two stores, two
items) inside a transaction that is rolled back; `frappe.db.commit` is switched off.
The step order itself is proved in `test_procurement_sequence`.

Run: bench --site <site> run-tests \
        --module upande_scp.serverscripts.tests.test_procurement
"""

import unittest
from contextlib import contextmanager

import frappe

from upande_scp.serverscripts.store import procurement as P
from upande_scp.serverscripts.tests import test_procurement_sequence as seq

SETTINGS = "Scouting and Crop Protection Settings"
ITEM_A = seq.CHEM
ITEM_B = seq.FOLIAR
POOL_KEEPER = "_test_scp_pool_keeper@example.com"


@contextmanager
def balancing(on: bool):
    """Switch the GM's balancing setting for one test (rolled back with the test).

    Explicit in every test that depends on it: the default is the simple split, and a
    credit test that silently relied on the old behaviour would pass for the wrong
    reason once the default changed.
    """
    frappe.db.set_single_value(SETTINGS, "allocation_balancing_enabled", 1 if on else 0)
    yield


class TestProcurement(seq.Base):
    def setUp(self):
        super().setUp()
        self.company = seq.KR
        self.farms = [seq.FARM_A, seq.FARM_B]
        self.cycle = self.new_cycle()

    # ─────────────────────────── helpers ────────────────────────────

    def _requirement(self, farm, items, approve=True):
        req = P.my_requirement(self.cycle, farm)
        P.save_requirement(req["name"], items)
        P.submit_requirement(req["name"])
        if approve:
            P.review_requirement(req["name"], "approve")
        return req["name"]

    def _fresh_requirements(self):
        """Two farms asking for ITEM_A, so consolidation has something to sum."""
        self._requirement(self.farms[0], [{"item_code": ITEM_A, "requested_qty": 30}])
        self._requirement(self.farms[1], [{"item_code": ITEM_A, "requested_qty": 70}])

    def _consolidate(self):
        """Close collecting (which consolidates), with a 10-unit allocation step so the
        rounding arithmetic in these tests is easy to follow; returns the cycle."""
        out = P.close_collecting(self.cycle)
        frappe.db.set_value(
            "Chemical Procurement Cycle Item", {"parent": self.cycle}, "allocation_step", 10
        )
        return P.get_cycle(self.cycle)

    def _publish(self, received):
        """Publish what arrived: the Purchase Receipts are stood in for by `received`."""
        frappe.db.set_value(P.CYCLE, self.cycle, "status", "Received")
        from unittest import mock

        with mock.patch.object(P, "_received_by_item", lambda d: dict(received)):
            return P.publish_allocation(self.cycle)

    # ───────────────────── requirements + review 1 ──────────────────

    def test_a_requirement_is_created_once_per_farm_and_cycle(self):
        a = P.my_requirement(self.cycle, self.farms[0])
        b = P.my_requirement(self.cycle, self.farms[0])
        self.assertEqual(a["name"], b["name"], "a second call must not fork a new draft")

    def test_an_empty_requirement_cannot_be_submitted(self):
        req = P.my_requirement(self.cycle, self.farms[0])
        P.save_requirement(req["name"], [])
        with self.assertRaises(frappe.ValidationError):
            P.submit_requirement(req["name"])

    def test_an_approved_requirement_cannot_be_edited_directly(self):
        """The core structural rule: past review, editing goes through amendment."""
        name = self._requirement(self.farms[0], [{"item_code": ITEM_A, "requested_qty": 10}])
        with self.assertRaises(frappe.ValidationError) as cm:
            P.save_requirement(name, [{"item_code": ITEM_A, "requested_qty": 999}])
        self.assertIn("amendment", str(cm.exception).lower())

    def test_a_rejection_needs_a_reason(self):
        req = P.my_requirement(self.cycle, self.farms[1])
        P.save_requirement(req["name"], [{"item_code": ITEM_A, "requested_qty": 5}])
        P.submit_requirement(req["name"])
        with self.assertRaises(frappe.ValidationError):
            P.review_requirement(req["name"], "reject")
        out = P.review_requirement(req["name"], "reject", "too much for the block")
        self.assertEqual(out["status"], "Rejected")
        self.assertEqual(out["rejection_reason"], "too much for the block")

    # ─────────────────────────── amendments ─────────────────────────

    def test_a_granted_amendment_applies_the_figure_and_logs_it(self):
        name = self._requirement(self.farms[0], [{"item_code": ITEM_A, "requested_qty": 40}])
        amd = P.request_amendment(
            name, [{"item_code": ITEM_A, "proposed_qty": 25}], "block was replanted, needs less",
        )
        self.assertEqual(frappe.db.get_value(P.REQUIREMENT, name, "status"), "Amendment Requested")
        P.decide_amendment(amd, "grant")

        row = frappe.db.get_value(
            "Chemical Purchase Requirement Item",
            {"parent": name, "item_code": ITEM_A}, "requested_qty",
        )
        self.assertEqual(row, 25)
        # A granted amendment goes back for review rather than to Draft: the numbers
        # are settled, what's needed is the confirmation.
        self.assertEqual(frappe.db.get_value(P.REQUIREMENT, name, "status"), "Submitted")

        change = frappe.get_all(
            P.CHANGE,
            filters={"cycle": self.cycle, "item_code": ITEM_A, "what": "Amendment Granted"},
            fields=["qty_from", "qty_to", "changed_by"],
        )
        self.assertTrue(change, "granting an amendment must leave an audit row")
        self.assertEqual((change[-1].qty_from, change[-1].qty_to), (40.0, 25.0))

    def test_an_amendment_is_decided_once(self):
        name = self._requirement(self.farms[1], [{"item_code": ITEM_A, "requested_qty": 12}])
        amd = P.request_amendment(name, [{"item_code": ITEM_A, "proposed_qty": 8}], "less")
        P.decide_amendment(amd, "decline", "keep the original")
        with self.assertRaises(frappe.ValidationError):
            P.decide_amendment(amd, "grant")

    def test_an_amendment_needs_a_reason_and_a_line(self):
        name = self._requirement(self.farms[0], [{"item_code": ITEM_A, "requested_qty": 3}])
        with self.assertRaises(frappe.ValidationError):
            P.request_amendment(name, [{"item_code": ITEM_A, "proposed_qty": 1}], "")
        with self.assertRaises(frappe.ValidationError):
            P.request_amendment(name, [], "because")

    # ─────────────────── consolidation + the adjustment ─────────────

    def test_consolidation_sums_only_approved_requirements(self):
        self._fresh_requirements()
        # A draft must not count towards the budget.
        draft = P.my_requirement(self.cycle, "Karen")
        P.save_requirement(draft["name"], [{"item_code": ITEM_A, "requested_qty": 500}])

        cycle = self._consolidate()
        line = next(l for l in cycle["lines"] if l["item_code"] == ITEM_A)
        self.assertEqual(line["total_requested"], 100)
        self.assertEqual(line["approved_qty"], 100, "no adjustment means no change")

    def test_both_adjustment_modes_resolve_to_a_quantity(self):
        self._fresh_requirements()
        self._consolidate()

        cycle = P.set_reduction(self.cycle, ITEM_A, "Absolute", 80)
        self.assertEqual(next(l for l in cycle["lines"] if l["item_code"] == ITEM_A)["approved_qty"], 80)
        cycle = P.set_reduction(self.cycle, ITEM_A, "Percentage", -25)
        self.assertEqual(next(l for l in cycle["lines"] if l["item_code"] == ITEM_A)["approved_qty"], 75, "25% off 100")
        cycle = P.set_reduction(self.cycle, ITEM_A, "Percentage", 25)
        self.assertEqual(next(l for l in cycle["lines"] if l["item_code"] == ITEM_A)["approved_qty"], 125, "25% on 100")

    def test_an_increase_is_split_across_the_farms_not_capped_at_the_request(self):
        """Raising a line above what was asked used to be clamped back to the ask."""
        self._fresh_requirements()
        self._consolidate()
        cycle = P.set_reduction(self.cycle, ITEM_A, "Absolute", 5000)
        line = next(l for l in cycle["lines"] if l["item_code"] == ITEM_A)
        self.assertEqual(line["approved_qty"], 5000)
        out = P._preview_allocation(self.cycle)
        pl = next(l for l in out["lines"] if l["item_code"] == ITEM_A)
        got = {a["farm"]: a["allocated"] for a in pl["allocations"]}
        self.assertAlmostEqual(got[self.farms[0]] + got[self.farms[1]] + pl["remainder"], 5000, places=6)
        self.assertAlmostEqual(got[self.farms[1]] / got[self.farms[0]], 70 / 30, places=1)

    def test_an_adjustment_notifies_every_affected_farms_planners(self):
        self._fresh_requirements()
        self._consolidate()
        P.set_reduction(self.cycle, ITEM_A, "Absolute", 60, reason="budget")
        rows = frappe.get_all(
            P.CHANGE,
            filters={"cycle": self.cycle, "what": "Approved Total"},
            fields=["farm", "qty_from", "qty_to", "reason", "changed_by"],
        )
        recent = [r for r in rows if r.qty_to == 60]
        self.assertEqual({r.farm for r in recent}, set(self.farms[:2]), "both requesting farms must be told")
        self.assertTrue(all(r.reason == "budget" for r in recent))
        self.assertTrue(all(r.changed_by for r in recent), "a change needs an author")

    def test_a_final_figure_is_locked(self):
        self._fresh_requirements()
        self._consolidate()
        P.set_reduction(self.cycle, ITEM_A, "Absolute", 90)
        P.finalise_line(self.cycle, ITEM_A)
        with self.assertRaises(frappe.ValidationError) as cm:
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 10)
        self.assertIn("final", str(cm.exception).lower())

    def test_reconsolidating_does_not_move_a_final_figure(self):
        """The subtle one: the totals refresh and the settled number holds."""
        self._fresh_requirements()
        self._consolidate()
        P.set_reduction(self.cycle, ITEM_A, "Absolute", 90)
        P.finalise_line(self.cycle, ITEM_A)
        # A requirement approved behind the GM's back raises the total.
        self.requirement(self.cycle, "Karen", [(ITEM_A, 400)])
        cycle = P.consolidate(self.cycle)
        line = next(l for l in cycle["lines"] if l["item_code"] == ITEM_A)
        self.assertEqual(line["approved_qty"], 90, "a final figure must not drift")
        self.assertTrue(line["final_approved"])
        self.assertEqual(line["total_requested"], 500, "the request total must still refresh")

    # ───────────────────── allocation + credits ─────────────────────

    def test_the_preview_splits_by_request_and_writes_nothing(self):
        self._fresh_requirements()
        self._consolidate()
        P.set_reduction(self.cycle, ITEM_A, "Absolute", 100)

        out = P._preview_allocation(self.cycle)
        line = next(l for l in out["lines"] if l["item_code"] == ITEM_A)
        got = {a["farm"]: a["allocated"] for a in line["allocations"]}
        self.assertEqual(got.get(self.farms[1]), 70)
        self.assertEqual(got.get(self.farms[0]), 30)
        self.assertEqual(frappe.db.count(P.CREDIT, {"item_code": ITEM_A}), 0, "a preview must not write credits")

    def test_publishing_writes_credits_that_reconcile_with_the_pool(self):
        with balancing(True):
            self._fresh_requirements()
            self._consolidate()
            # 33 with a 10 g step: 3 whole steps to split between a 30/70 ask, so
            # there is a real residue to carry.
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 33)
            self._publish({ITEM_A: 33})

            cycle = P.get_cycle(self.cycle)
            line = next(l for l in cycle["lines"] if l["item_code"] == ITEM_A)
            credits = frappe.get_all(P.CREDIT, filters={"item_code": ITEM_A}, fields=["farm", "credit_qty"])
            self.assertTrue(credits, "an unmeasurable residue must be carried")
            self.assertAlmostEqual(
                sum(c.credit_qty for c in credits), line["remainder"], places=6,
                msg="the credits must account for exactly what is left in the pool",
            )

    def test_a_carried_credit_is_spent_in_the_next_cycle(self):
        with balancing(True):
            self._fresh_requirements()
            self._consolidate()
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 33)
            self._publish({ITEM_A: 33})
            carried = P.credits_for(ITEM_A)
            self.assertTrue(carried)

            # Stand in for the NEXT cycle: an unpublished cycle reads the ledger. (The
            # same cycle once Allocated reuses the credit_in it published with, so a
            # re-publish cannot feed its own credits back in.)
            frappe.db.set_value(P.CYCLE, self.cycle, "status", "Received")
            second = P._preview_allocation(self.cycle, received={ITEM_A: 100})
            line = next(l for l in second["lines"] if l["item_code"] == ITEM_A)
            by_farm = {a["farm"]: a for a in line["allocations"]}
            for farm, credit in carried.items():
                if farm in by_farm:
                    self.assertAlmostEqual(
                        by_farm[farm]["credit_in"], credit, places=6,
                        msg="the next split must start from the carried credit",
                    )

    def test_a_budget_cut_is_not_carried_as_a_debt(self):
        """The credit is the ROUNDING residue, never the size of the cut.

        30/70 cut from 100 to 50 with a 10 g step: shares are 15 and 35, which
        round to 10 and 40. The farm asking 30 lost 15 g to the budget and a
        further 5 g to the step, and only the 5 is owed.
        """
        with balancing(True):
            self._fresh_requirements()
            self._consolidate()
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 50)
            self._publish({ITEM_A: 50})

            carried = P.credits_for(ITEM_A)
            small, big = self.farms[0], self.farms[1]
            self.assertAlmostEqual(carried.get(small, 0.0), 5.0, places=6)
            self.assertAlmostEqual(carried.get(big, 0.0), -5.0, places=6)
            for farm, qty in carried.items():
                self.assertLess(abs(qty), 10.0, f"{farm} carries {qty}: a cut being repaid, not a rounding residue")

    def test_publishing_logs_each_allocation(self):
        self._fresh_requirements()
        self._consolidate()
        P.set_reduction(self.cycle, ITEM_A, "Absolute", 100)
        self._publish({ITEM_A: 100})
        rows = frappe.get_all(
            P.CHANGE, filters={"cycle": self.cycle, "what": "Allocation", "item_code": ITEM_A},
            fields=["farm", "qty_to"],
        )
        self.assertEqual({r.farm for r in rows}, set(self.farms[:2]))

    def test_the_pool_view_pairs_stock_with_who_is_owed_it(self):
        with balancing(True):
            self._fresh_requirements()
            self._consolidate()
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 33)
            self._publish({ITEM_A: 33})
            pool = P.pool_status(self.company)
            self.assertIn("credits", pool)
            self.assertEqual(pool["store"], self.chem_wh)
            self.assertTrue(
                any(c["item_code"] == ITEM_A for c in pool["credits"]),
                "the keeper must be able to see what the pool owes",
            )

    # ────────────────────── the mode the GM chooses ────────────────────

    def test_the_simple_split_is_what_runs_by_default(self):
        """30/70 of 50 at a 10 g step: 10 and 30, and the indivisible 10 stays put."""
        with balancing(False):
            self._fresh_requirements()
            self._consolidate()
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 50)
            out = P._preview_allocation(self.cycle)
            self.assertEqual(out["mode"], "simple")
            line = next(l for l in out["lines"] if l["item_code"] == ITEM_A)
            got = {a["farm"]: a["allocated"] for a in line["allocations"]}
            self.assertEqual(got[self.farms[0]], 10)
            self.assertEqual(got[self.farms[1]], 30)
            self.assertAlmostEqual(line["remainder"], 10)
            self.assertEqual(line["carried_forward"], {})

    def test_the_simple_split_writes_no_credits(self):
        with balancing(False):
            self._fresh_requirements()
            self._consolidate()
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 33)
            self._publish({ITEM_A: 33})
            self.assertEqual(frappe.db.count(P.CREDIT, {"item_code": ITEM_A}), 0, "simple mode owes nobody anything")

    def test_switching_balancing_off_does_not_wipe_the_existing_ledger(self):
        """`_write_credits` deletes any farm absent from the map, so publishing in
        simple mode with an empty map would erase credits earned while balancing was on."""
        with balancing(True):
            self._fresh_requirements()
            self._consolidate()
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 33)
            self._publish({ITEM_A: 33})
            earned = P.credits_for(ITEM_A)
        self.assertTrue(earned, "no credits to protect, so the test proves nothing")

        with balancing(False):
            self._publish({ITEM_A: 33})
            after = P.credits_for(ITEM_A)
        self.assertEqual(
            {k: round(v, 6) for k, v in after.items()},
            {k: round(v, 6) for k, v in earned.items()},
            "a simple-mode publish must leave the ledger exactly as it was",
        )

    def test_a_farm_that_got_nothing_still_gets_a_row(self):
        with balancing(False):
            self._fresh_requirements()
            self._consolidate()
            # 5 of a 10 g step: neither farm's share reaches one step.
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 5)
            self._publish({ITEM_A: 5})
            rows = frappe.get_all(
                "Chemical Procurement Allocation",
                filters={"parent": self.cycle, "item_code": ITEM_A},
                fields=["farm", "requested_qty", "allocated_qty"],
            )
        self.assertEqual({r.farm for r in rows}, set(self.farms[:2]), "both farms asked, so both are accounted for")
        self.assertTrue(all(r.allocated_qty == 0 for r in rows))

    def test_the_mode_used_is_recorded_against_the_change(self):
        with balancing(False):
            self._fresh_requirements()
            self._consolidate()
            P.set_reduction(self.cycle, ITEM_A, "Absolute", 50)
            self._publish({ITEM_A: 50})
        reasons = frappe.get_all(
            P.CHANGE, filters={"cycle": self.cycle, "what": "Allocation", "item_code": ITEM_A}, pluck="reason",
        )
        self.assertTrue(reasons)
        self.assertTrue(all("simple" in (r or "") for r in reasons))

    # ───────────────────────── permissions ─────────────────────────

    def test_only_the_gm_consolidates_adjusts_and_publishes(self):
        user = "_test_scp_proc_planner@example.com"
        frappe.get_doc({
            "doctype": "User", "email": user, "first_name": "planner", "send_welcome_email": 0,
            "roles": [{"role": "SCP Scout"}],
        }).insert(ignore_permissions=True)
        frappe.clear_cache(user=user)
        frappe.set_user(user)
        try:
            for fn, args in (
                (P.close_collecting, (self.cycle,)),
                (P.consolidate, (self.cycle,)),
                (P.set_reduction, (self.cycle, ITEM_A, "Absolute", 1)),
                (P.finalise_line, (self.cycle, ITEM_A)),
                (P.publish_allocation, (self.cycle,)),
            ):
                with self.assertRaises(frappe.PermissionError):
                    fn(*args)
        finally:
            frappe.set_user("Administrator")

    def test_the_material_request_is_raised_once_with_one_row_per_chemical(self):
        self._fresh_requirements()
        self._consolidate()
        P.set_reduction(self.cycle, ITEM_A, "Absolute", 40)
        P.finalise_line(self.cycle, ITEM_A)
        mr = P.create_material_request(self.cycle)
        self.assertEqual(frappe.db.get_value("Material Request", mr, "docstatus"), 0, "left as a draft for purchasing")
        self.assertEqual(frappe.db.count("Material Request Item", {"parent": mr}), 1)
        with self.assertRaises(frappe.ValidationError):
            P.create_material_request(self.cycle)


class TestPoolRequests(seq.Base):
    """Drawing on the general store's shared pool.

    The one that matters is reservation: two planners must not both be approved
    for the same last kilo, because the keeper has already said yes by the time
    the stock ledger objects.
    """

    def setUp(self):
        super().setUp()
        self.company = seq.KR
        self.farms = [seq.FARM_A, seq.FARM_B]
        self.store = P.general_store_for(self.company)

    def test_a_request_names_the_pool_and_not_a_lender_farm(self):
        out = P.request_from_pool(
            self.farms[0], [{"item_code": ITEM_B, "requested_qty": 5}], "short this week"
        )
        doc = frappe.get_doc(P.TRANSFER_REQUEST, out["name"])
        self.assertTrue(doc.from_general_store)
        self.assertEqual(doc.lender_warehouse, self.store)
        self.assertFalse(doc.lender_farm, "a pool draw has no lender farm")
        self.assertEqual(doc.workflow_state, "Pending Approval")

    def test_asking_for_more_than_the_pool_holds_is_reported_not_refused(self):
        """The keeper may know stock is arriving; a planner should be able to ask."""
        out = P.request_from_pool(
            self.farms[0], [{"item_code": ITEM_B, "requested_qty": 10 ** 6}]
        )
        self.assertIn(ITEM_B, out["over_available"])
        self.assertTrue(frappe.db.exists(P.TRANSFER_REQUEST, out["name"]))

    def test_an_empty_request_is_refused(self):
        with self.assertRaises(frappe.ValidationError):
            P.request_from_pool(self.farms[0], [])

    def test_approved_but_unmoved_stock_is_reserved_against_the_next_request(self):
        """Set up an approved line by hand (no real stock to move), then check the
        availability arithmetic sees it."""
        out = P.request_from_pool(
            self.farms[0], [{"item_code": ITEM_B, "requested_qty": 4}]
        )
        doc = frappe.get_doc(P.TRANSFER_REQUEST, out["name"])
        doc.items[0].status = "Approved"
        doc.items[0].approved_qty = 4
        doc.flags.ignore_mandatory = True
        doc.save(ignore_permissions=True)

        self.assertEqual(
            P._reserved_from_pool(self.store, ITEM_B), 4.0,
            "an approved, unmoved line must count as promised",
        )
        # A second request now sees less available than raw on-hand.
        avail = P.pool_availability(self.company, [ITEM_B])["items"][ITEM_B]
        self.assertEqual(avail["reserved"], 4.0)
        self.assertAlmostEqual(avail["available"], avail["on_hand"] - 4.0)

    def test_a_transferred_line_stops_being_reserved(self):
        """Once the stock has actually moved it is out of the pool, and counting it
        as promised as well would hide it twice."""
        out = P.request_from_pool(
            self.farms[0], [{"item_code": ITEM_B, "requested_qty": 4}]
        )
        doc = frappe.get_doc(P.TRANSFER_REQUEST, out["name"])
        doc.items[0].status = "Approved"
        doc.items[0].approved_qty = 4
        doc.flags.ignore_mandatory = True
        doc.save(ignore_permissions=True)
        # Stamped straight onto the row: the point is the availability query, and
        # borrowing a real Stock Entry would tie the test to this site's stock.
        se = frappe.db.get_value("Stock Entry", {"docstatus": 1}, "name")
        if not se:
            self.skipTest("no submitted Stock Entry on this site to reference")
        frappe.db.set_value(
            "Chemical Transfer Request Item", doc.items[0].name, "stock_entry", se,
            update_modified=False,
        )
        self.assertEqual(P._reserved_from_pool(self.store, ITEM_B), 0.0)

    def test_only_the_stores_keeper_decides(self):
        out = P.request_from_pool(
            self.farms[0], [{"item_code": ITEM_B, "requested_qty": 1}]
        )
        user = None
        for candidate in frappe.get_all(
            "Has Role",
            filters={"role": "SCP Spray Plan Creator", "parenttype": "User"},
            pluck="parent", limit_page_length=60,
        ):
            if candidate == "Administrator":
                continue
            if set(frappe.get_roles(candidate)) & P.ELEVATED:
                continue
            if frappe.db.exists("Farm Store Keeper", {"warehouse": self.store,
                                                      "user": candidate}):
                continue
            user = candidate
            break
        if not user:
            self.skipTest("no planner who is not also the general store keeper")

        frappe.set_user(user)
        try:
            with self.assertRaises(frappe.PermissionError):
                P.decide_pool_request(
                    out["name"], [{"item_code": ITEM_B, "status": "Approved"}]
                )
        finally:
            frappe.set_user("Administrator")

    def test_approving_more_than_is_free_is_refused(self):
        first = P.request_from_pool(
            self.farms[0], [{"item_code": ITEM_B, "requested_qty": 3}]
        )
        doc = frappe.get_doc(P.TRANSFER_REQUEST, first["name"])
        doc.items[0].status = "Approved"
        doc.items[0].approved_qty = 3
        doc.flags.ignore_mandatory = True
        doc.save(ignore_permissions=True)

        second = P.request_from_pool(
            self.farms[1], [{"item_code": ITEM_B, "requested_qty": 3}]
        )
        with self.assertRaises(frappe.ValidationError) as cm:
            P.decide_pool_request(
                second["name"], [{"item_code": ITEM_B, "status": "Approved"}]
            )
        self.assertIn("promised", str(cm.exception).lower())

    def test_rejecting_every_line_rejects_the_request(self):
        out = P.request_from_pool(
            self.farms[0], [{"item_code": ITEM_B, "requested_qty": 2}]
        )
        res = P.decide_pool_request(
            out["name"],
            [{"item_code": ITEM_B, "status": "Rejected"}],
            reason="keeping it for the sprayers",
        )
        self.assertEqual(res["state"], "Rejected")
        self.assertEqual(
            frappe.db.get_value(P.TRANSFER_REQUEST, out["name"], "rejected_reason"),
            "keeping it for the sprayers",
        )

    def test_a_pool_request_is_visible_to_the_general_store_keeper(self):
        """Row-level visibility: the keeper has no lender farm to match on.

        A keeper row is created for the test rather than skipping when the site has
        none — nobody keeps the general store on kaitet yet, and skipping would
        leave the clause that makes pool requests visible completely unproven.
        """
        from upande_scp.serverscripts.spray_plan_creator import loaning_v2 as L

        # Both real store keepers on kaitet also hold System Manager, and an
        # elevated user short-circuits the query to "" — which would prove nothing.
        # So the test brings its own plain user.
        user = POOL_KEEPER
        if not frappe.db.exists("User", user):
            frappe.get_doc({
                "doctype": "User", "email": user, "first_name": "scp-pool-keeper",
                "send_welcome_email": 0, "enabled": 1,
            }).insert(ignore_permissions=True)

        if not frappe.db.exists("Farm Store Keeper", {"warehouse": self.store, "user": user}):
            row = frappe.get_doc({
                "doctype": "Farm Store Keeper",
                "parent": "Scouting and Crop Protection Settings",
                "parenttype": "Scouting and Crop Protection Settings",
                "parentfield": "general_store_keepers",
                "user": user,
                "warehouse": self.store,
            })
            row.flags.ignore_links = True
            row.insert(ignore_permissions=True)
        clause = L.permission_query(user)
        self.assertIn("from_general_store", clause)
        self.assertIn(self.store, clause)
        self.assertTrue(
            P._keeper_of(self.store, user),
            "the keeper of the store must be recognised as its decider",
        )
