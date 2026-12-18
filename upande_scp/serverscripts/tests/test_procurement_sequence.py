"""The procurement cycle's strict sequence, general stores, and stage payload.

Builds its own fixtures (a configured SCP Procurement Store row, two general stores,
two items, a planner) inside the transaction and rolls everything back; the
endpoints' own `frappe.db.commit()` is switched off. Karen Roses' real farms and
cost centres are used for the MR, because a Material Request needs real accounts.

Run: bench --site kaitet.local run-tests \
        --module upande_scp.serverscripts.tests.test_procurement_sequence
"""

import unittest
from unittest import mock

import frappe

from upande_scp.serverscripts.common import crop_scope
from upande_scp.serverscripts.store import procurement as P
from upande_scp.serverscripts.store import procurement_setup as S

KR = "Karen Roses"
KL = "Kaitet Ltd."
FARM_A, FARM_B = "Kaptumbo", "Chepsito"
CHEM, FOLIAR = "_test_seq_chem", "_test_seq_foliar"
SETTINGS = S.SETTINGS


def _row(company, single=1, chem=None, fert=None, cc=None):
	frappe.db.delete("SCP Procurement Store", {"parent": SETTINGS, "company": company})
	frappe.get_doc({
		"doctype": "SCP Procurement Store", "parent": SETTINGS, "parenttype": SETTINGS,
		"parentfield": "procurement_stores", "company": company,
		"single_general_store": single, "chemical_general_store": chem,
		"fertilizer_general_store": fert, "cost_center": cc,
	}).insert(ignore_permissions=True)


def _warehouse(name, company=KR):
	wh = frappe.get_doc({"doctype": "Warehouse", "warehouse_name": name, "company": company})
	wh.flags.ignore_mandatory = True  # a general store belongs to no farm
	return wh.insert(ignore_permissions=True).name


class Base(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.rollback()
		self._commit = mock.patch.object(frappe.db, "commit", lambda *a, **k: None)
		self._commit.start()
		self.sent = []
		self._notify = mock.patch.object(
			P, "notify", side_effect=lambda users, subject, *a, **k: self.sent.append(subject) or []
		)
		self._notify.start()
		self._budgets = mock.patch.object(P, "_draft_budgets_on_approval", lambda doc: None)
		self._budgets.start()
		crop_scope.clear_cache()
		self.cycles_before = frappe.db.count(P.CYCLE)

		self.chem_wh = _warehouse("_test seq chem general")
		self.fert_wh = _warehouse("_test seq fert general")
		self.cc = frappe.db.get_value(
			"Cost Center", {"company": KR, "is_group": 0, "disabled": 0}, "name"
		)
		_row(KR, 1, self.chem_wh, self.fert_wh, self.cc)
		frappe.db.set_single_value("Buying Settings", "allow_multiple_items", 1)
		for code, group in ((CHEM, "CHEMICALS"), (FOLIAR, "Foliar Solutions")):
			frappe.get_doc({
				"doctype": "Item", "item_code": code, "item_name": code, "item_group": group,
				"stock_uom": "Kg", "is_stock_item": 1, "last_purchase_rate": 100.0,
			}).insert(ignore_permissions=True)
		if P.item_kind(FOLIAR) != "foliar" or P.item_kind(CHEM) != "chemical":
			self.skipTest("the foliar/chemical item groups are not configured on this site")

	def tearDown(self):
		frappe.set_user("Administrator")
		crop_scope.clear_cache()
		for p in (self._budgets, self._notify, self._commit):
			p.stop()
		frappe.db.rollback()

	# ─────────────────────────── fixtures ───────────────────────────
	def new_cycle(self, start="2031-03-01", end="2031-03-30", company=None):
		return P.create_cycle("_test seq cycle", start, end, company or KR)

	def requirement(self, cycle, farm, items, status="Planner Approved"):
		return frappe.get_doc({
			"doctype": P.REQUIREMENT, "cycle": cycle, "farm": farm, "company": KR,
			"status": status,
			"items": [
				{"item_code": c, "uom": "Kg", "requested_qty": q, "kind": P.item_kind(c)}
				for c, q in items
			],
		}).insert(ignore_permissions=True).name

	def approved_cycle(self):
		"""A Collecting cycle with two approved requirements (chemical 30+70, foliar 10+10)."""
		c = self.new_cycle()
		self.requirement(c, FARM_A, [(CHEM, 30), (FOLIAR, 10)])
		self.requirement(c, FARM_B, [(CHEM, 70), (FOLIAR, 10)])
		return c

	def consolidation(self):
		c = self.approved_cycle()
		P.close_collecting(c)
		return c

	def locked(self):
		c = self.consolidation()
		for l in frappe.get_doc(P.CYCLE, c).lines:
			P.finalise_line(c, l.item_code)
		return c

	def ordered(self):
		c = self.locked()
		P.create_material_request(c)
		return c

	def receive(self, cycle, qtys):
		"""A submitted Purchase Receipt against the cycle's MR (the ledger is not involved)."""
		mr = frappe.db.get_value(P.CYCLE, cycle, "material_request")
		sup = frappe.db.get_value("Supplier", {}, "name")
		pr = frappe.get_doc({
			"doctype": "Purchase Receipt", "company": KR, "supplier": sup,
			"posting_date": "2026-12-17",
			"items": [
				{"item_code": c, "qty": q, "uom": "Kg", "warehouse": self.chem_wh,
				 "rate": 1, "material_request": mr}
				for c, q in qtys.items()
			],
		}).insert(ignore_permissions=True)
		frappe.db.set_value("Purchase Receipt", pr.name, "docstatus", 1)
		pr.reload()
		return pr

	def received(self):
		c = self.ordered()
		self.receive(c, {CHEM: 120, FOLIAR: 15})
		P.mark_received(c)
		return c

	def status(self, cycle):
		return frappe.db.get_value(P.CYCLE, cycle, "status")


class TestOutOfOrder(Base):
	def refused(self, fn, *args, **kw):
		with self.assertRaises(frappe.ValidationError) as cm:
			fn(*args, **kw)
		return str(cm.exception)

	def test_nothing_works_out_of_order_while_collecting(self):
		c = self.approved_cycle()
		for fn, args in (
			(P.consolidate, (c,)),
			(P.set_reduction, (c, CHEM, "Absolute", 5)),
			(P.finalise_line, (c, CHEM)),
			(P.reopen_collecting, (c,)),
			(P.create_material_request, (c,)),
			(P.mark_received, (c,)),
			(P.publish_allocation, (c,)),
			(P.transfer_allocation, (c,)),
			(P.close_cycle, (c,)),
		):
			msg = self.refused(fn, *args)
			self.assertIn("Collecting", msg, fn.__name__)

	def test_nothing_works_out_of_order_in_consolidation(self):
		c = self.consolidation()
		req = frappe.get_all(P.REQUIREMENT, filters={"cycle": c}, pluck="name")[0]
		for fn, args in (
			(P.close_collecting, (c,)),
			(P.my_requirement, (c, "Karen")),
			(P.save_requirement, (req, [{"item_code": CHEM, "requested_qty": 1}])),
			(P.submit_requirement, (req,)),
			(P.review_requirement, (req, "approve")),
			(P.request_amendment, (req, [{"item_code": CHEM, "proposed_qty": 1}], "why")),
			(P.mark_received, (c,)),
			(P.publish_allocation, (c,)),
			(P.transfer_allocation, (c,)),
			(P.close_cycle, (c,)),
		):
			self.refused(fn, *args)

	def test_ordered_and_received_refuse_the_earlier_steps(self):
		c = self.ordered()
		for fn, args in (
			(P.close_collecting, (c,)), (P.reopen_collecting, (c,)), (P.consolidate, (c,)),
			(P.set_reduction, (c, CHEM, "Absolute", 5)), (P.finalise_line, (c, CHEM)),
			(P.create_material_request, (c,)), (P.publish_allocation, (c,)),
			(P.transfer_allocation, (c,)), (P.close_cycle, (c,)),
		):
			self.refused(fn, *args)
		self.receive(c, {CHEM: 100})
		P.mark_received(c)
		for fn, args in (
			(P.mark_received, (c,)), (P.transfer_allocation, (c,)), (P.close_cycle, (c,)),
			(P.create_material_request, (c,)), (P.reopen_collecting, (c,)),
		):
			self.refused(fn, *args)

	def test_allocated_transferred_and_closed_refuse_the_earlier_steps(self):
		c = self.received()
		P.publish_allocation(c)
		for fn, args in (
			(P.mark_received, (c,)), (P.close_cycle, (c,)), (P.create_material_request, (c,)),
			(P.set_reduction, (c, CHEM, "Absolute", 5)),
		):
			self.refused(fn, *args)
		frappe.db.set_value(P.CYCLE, c, "status", "Closed")
		for fn, args in (
			(P.publish_allocation, (c,)), (P.transfer_allocation, (c,)), (P.close_cycle, (c,)),
			(P.close_collecting, (c,)), (P.reopen_collecting, (c,)),
		):
			self.refused(fn, *args)

	def test_a_new_requirement_cannot_start_after_collecting(self):
		c = self.consolidation()
		self.assertIn("Consolidation", self.refused(P.my_requirement, c, "Karen"))

	def test_review_and_amendment_decisions_are_the_general_managers_alone(self):
		c = self.new_cycle()
		req = self.requirement(c, FARM_A, [(CHEM, 5)], status="Submitted")
		user = "_test_seq_planner@example.com"
		frappe.get_doc({
			"doctype": "User", "email": user, "first_name": "Seq", "send_welcome_email": 0,
			"roles": [{"role": "SCP Scout"}],
		}).insert(ignore_permissions=True)
		frappe.clear_cache(user=user)
		frappe.set_user(user)
		try:
			with self.assertRaises(frappe.PermissionError):
				P.review_requirement(req, "approve")
			with self.assertRaises(frappe.PermissionError):
				P.decide_amendment("anything", "grant")
			with self.assertRaises(frappe.PermissionError):
				P.close_collecting(c)
			with self.assertRaises(frappe.PermissionError):
				P.create_cycle("x", "2031-06-01", "2031-06-30", KR)
		finally:
			frappe.set_user("Administrator")


class TestCreateCycle(Base):
	def test_it_copies_the_stores_and_cost_centre_from_the_setup(self):
		doc = frappe.get_doc(P.CYCLE, self.new_cycle())
		self.assertEqual(doc.status, "Collecting")
		self.assertEqual(
			(doc.chemical_general_store, doc.fertilizer_general_store, doc.single_general_store, doc.cost_center),
			(self.chem_wh, self.fert_wh, 1, self.cc),
		)
		self.assertEqual(doc.general_store, self.chem_wh)
		self.assertTrue(any("Requirements are open" in s for s in self.sent))

	def test_the_company_is_taken_from_the_only_configured_one(self):
		with mock.patch.object(P, "visible_companies", return_value={KR}):
			c = P.create_cycle("derived", "2031-03-01", "2031-03-30")
		self.assertEqual(frappe.db.get_value(P.CYCLE, c, "company"), KR)

	def test_several_configured_companies_must_be_chosen_between(self):
		wh = _warehouse("_test seq kl general", KL)
		cc = frappe.db.get_value("Cost Center", {"company": KL, "is_group": 0, "disabled": 0}, "name")
		_row(KL, 1, wh, None, cc)
		with mock.patch.object(P, "visible_companies", return_value={KR, KL}):
			with self.assertRaises(frappe.ValidationError) as cm:
				P.create_cycle("x", "2031-03-01", "2031-03-30")
		self.assertIn("more than one company", str(cm.exception))
		self.assertIn(KR, str(cm.exception))

	def test_no_configured_company_points_at_the_setup(self):
		frappe.db.delete("SCP Procurement Store", {"parent": SETTINGS})
		with mock.patch.object(P, "visible_companies", return_value={KR, KL}):
			with self.assertRaises(frappe.ValidationError) as cm:
				P.create_cycle("x", "2031-03-01", "2031-03-30")
		self.assertIn("not set up", str(cm.exception))
		with self.assertRaises(frappe.ValidationError) as cm:
			P.create_cycle("x", "2031-03-01", "2031-03-30", KR)
		self.assertIn("not set up", str(cm.exception))

	def test_the_dates_are_checked_and_one_cycle_is_open_per_period(self):
		with self.assertRaises(frappe.ValidationError) as cm:
			P.create_cycle("x", "2031-03-30", "2031-03-01", KR)
		self.assertIn("ends before it starts", str(cm.exception))
		first = self.new_cycle("2031-03-01", "2031-03-30")
		with self.assertRaises(frappe.ValidationError) as cm:
			self.new_cycle("2031-03-20", "2031-04-10")
		self.assertIn(first, str(cm.exception))
		self.new_cycle("2031-04-01", "2031-04-30")  # next to it is fine
		frappe.db.set_value(P.CYCLE, first, "status", "Closed")
		self.new_cycle("2031-03-15", "2031-03-25")  # once closed, the period is free

	def test_companies_for_cycle_lists_unconfigured_ones_too(self):
		out = {r["company"]: r for r in P.companies_for_cycle()}
		self.assertTrue(out[KR]["configured"])
		self.assertEqual(out[KR]["general_store"], self.chem_wh)
		self.assertEqual(out[KR]["fertilizer_general_store"], self.fert_wh)
		self.assertFalse(out[KL]["configured"])


class TestCollecting(Base):
	def test_close_collecting_is_refused_while_a_requirement_is_undecided(self):
		c = self.new_cycle()
		self.requirement(c, FARM_A, [(CHEM, 5)], status="Submitted")
		with self.assertRaises(frappe.ValidationError) as cm:
			P.close_collecting(c)
		self.assertIn("waiting for your review", str(cm.exception))
		self.assertIn(FARM_A, str(cm.exception))

	def test_close_collecting_is_refused_with_nothing_approved(self):
		c = self.new_cycle()
		self.requirement(c, FARM_A, [(CHEM, 5)], status="Draft")
		with self.assertRaises(frappe.ValidationError) as cm:
			P.close_collecting(c)
		self.assertIn("nothing to consolidate", str(cm.exception))

	def test_closing_consolidates_and_tells_the_planners_who_was_left_out(self):
		c = self.approved_cycle()
		self.requirement(c, "Karen", [(CHEM, 500)], status="Draft")
		out = P.close_collecting(c)
		self.assertEqual(out["status"], "Consolidation")
		line = next(l for l in out["lines"] if l["item_code"] == CHEM)
		self.assertEqual(line["total_requested"], 100, "the draft is left out")
		self.assertTrue(any("was left out" in s for s in self.sent))
		self.assertTrue(any("Collecting is closed" in s for s in self.sent))

	def test_reopening_collecting_unlocks_the_lines_and_only_before_an_mr(self):
		c = self.locked()
		out = P.reopen_collecting(c)
		self.assertEqual(out["status"], "Collecting")
		self.assertFalse(any(l["final_approved"] for l in out["lines"]))
		P.close_collecting(c)
		for l in frappe.get_doc(P.CYCLE, c).lines:
			P.finalise_line(c, l.item_code)
		P.create_material_request(c)
		with self.assertRaises(frappe.ValidationError):
			P.reopen_collecting(c)

	def test_a_submitted_requirement_tells_the_general_manager(self):
		c = self.new_cycle()
		req = P.my_requirement(c, FARM_A)
		P.save_requirement(req["name"], [{"item_code": CHEM, "requested_qty": 5}])
		P.submit_requirement(req["name"])
		self.assertTrue(any("submitted its requirement" in s for s in self.sent))


class TestAdjust(Base):
	def test_a_line_can_be_raised_and_a_blank_or_negative_total_is_refused(self):
		c = self.consolidation()
		out = P.set_reduction(c, CHEM, "Percentage", 20)
		self.assertAlmostEqual(next(l for l in out["lines"] if l["item_code"] == CHEM)["approved_qty"], 120)
		out = P.set_reduction(c, CHEM, "Percentage", -15)
		self.assertAlmostEqual(next(l for l in out["lines"] if l["item_code"] == CHEM)["approved_qty"], 85)
		out = P.set_reduction(c, CHEM, "Absolute", 5000)
		self.assertEqual(next(l for l in out["lines"] if l["item_code"] == CHEM)["approved_qty"], 5000)
		for mode, value in (("Absolute", None), ("Absolute", -1), ("Percentage", -101)):
			with self.assertRaises(frappe.ValidationError):
				P.set_reduction(c, CHEM, mode, value)

	def test_an_increase_is_split_in_proportion_to_the_requests(self):
		c = self.consolidation()
		P.set_reduction(c, CHEM, "Percentage", 20)
		out = P._preview_allocation(c)
		line = next(l for l in out["lines"] if l["item_code"] == CHEM)
		got = {a["farm"]: a["allocated"] for a in line["allocations"]}
		self.assertGreater(got[FARM_B], got[FARM_A])
		self.assertLessEqual(sum(got.values()) + line["remainder"], 120 + 1e-6)
		self.assertGreater(sum(got.values()), 100, "the extra is distributed, not capped at the ask")

	def test_a_line_nobody_requested_cannot_be_raised(self):
		c = self.consolidation()
		doc = frappe.get_doc(P.CYCLE, c)
		line = next(l for l in doc.lines if l.item_code == CHEM)
		line.total_requested = 0
		doc.save(ignore_permissions=True)
		with self.assertRaises(frappe.ValidationError) as cm:
			P.set_reduction(c, CHEM, "Absolute", 10)
		self.assertIn("nothing was requested", str(cm.exception))

	def test_the_farms_are_told_by_how_much(self):
		c = self.consolidation()
		P.set_reduction(c, CHEM, "Percentage", 20, reason="price drop")
		rows = frappe.get_all(
			P.CHANGE, filters={"cycle": c, "what": "Approved Total"},
			fields=["farm", "qty_from", "qty_to", "reason"],
		)
		self.assertEqual({r.farm for r in rows}, {FARM_A, FARM_B})
		self.assertTrue(all((r.qty_from, r.qty_to) == (100, 120) for r in rows))


class TestMaterialRequest(Base):
	def test_every_line_must_be_locked_first(self):
		c = self.consolidation()
		with self.assertRaises(frappe.ValidationError) as cm:
			P.create_material_request(c)
		self.assertIn("Lock every line first (2 still open)", str(cm.exception))
		self.assertIn("Lock every line first (2 open)", P.get_cycle(c)["stage"]["blockers"])

	def test_one_store_is_one_row_per_item_into_the_right_store_on_the_cycle_cost_centre(self):
		c = self.locked()
		mr = frappe.get_doc("Material Request", P.create_material_request(c))
		self.assertEqual(mr.docstatus, 0)
		self.assertEqual(self.status(c), "Ordered")
		rows = {r.item_code: r for r in mr.items}
		self.assertEqual(len(mr.items), 2)
		self.assertEqual(rows[CHEM].warehouse, self.chem_wh)
		self.assertEqual(rows[FOLIAR].warehouse, self.fert_wh, "fertilizer goes to the fertilizer store")
		self.assertEqual(rows[CHEM].qty, 100)
		self.assertEqual({r.cost_center for r in mr.items}, {self.cc})
		self.assertTrue(any("Material Request is ready" in s for s in self.sent))

	def test_a_second_request_is_refused(self):
		c = self.ordered()
		with self.assertRaises(frappe.ValidationError):
			P.create_material_request(c)

	def test_with_no_general_store_it_is_a_row_per_item_and_farm_into_the_farm_stores(self):
		_row(KR, 0)
		c = self.locked()
		mr = frappe.get_doc("Material Request", P.create_material_request(c))
		self.assertEqual(len(mr.items), 4)
		by = {(r.item_code, r.warehouse) for r in mr.items}
		for farm in (FARM_A, FARM_B):
			self.assertIn((CHEM, frappe.db.get_value("Farm", farm, "custom_chemical_store")), by)
			self.assertIn((FOLIAR, frappe.db.get_value("Farm", farm, "custom_fertilizer_store")), by)

	def test_with_no_general_store_a_site_that_forbids_repeated_items_is_refused_clearly(self):
		_row(KR, 0)
		frappe.db.set_single_value("Buying Settings", "allow_multiple_items", 0)
		c = self.locked()
		with self.assertRaises(frappe.ValidationError) as cm:
			P.create_material_request(c)
		self.assertIn("Allow Item to be added multiple times", str(cm.exception))
		self.assertFalse(frappe.db.get_value(P.CYCLE, c, "material_request"))
		self.assertTrue(P.get_cycle(c)["stage"]["blockers"])

	def test_the_preview_writes_nothing(self):
		c = self.locked()
		before = frappe.db.count("Material Request")
		out = P.preview_material_request(c)
		self.assertEqual(frappe.db.count("Material Request"), before)
		self.assertEqual({r["warehouse"] for r in out["rows"]}, {self.chem_wh, self.fert_wh})
		self.assertEqual(out["blocked"], [])


class TestReceived(Base):
	def test_received_is_read_from_the_purchase_receipts_of_the_cycles_request(self):
		c = self.ordered()
		doc = frappe.get_doc(P.CYCLE, c)
		self.assertEqual(P._received_by_item(doc), {})
		self.receive(c, {CHEM: 60})
		self.receive(c, {CHEM: 40, FOLIAR: 5})
		self.assertEqual(P._received_by_item(doc), {CHEM: 100.0, FOLIAR: 5.0})
		line = next(l for l in P.get_cycle(c)["lines"] if l["item_code"] == CHEM)
		self.assertEqual((line["approved_qty"], line["received_qty"]), (100, 100))

	def test_a_draft_receipt_does_not_count(self):
		c = self.ordered()
		pr = self.receive(c, {CHEM: 60})
		frappe.db.set_value("Purchase Receipt", pr.name, "docstatus", 0)
		self.assertEqual(P._received_by_item(frappe.get_doc(P.CYCLE, c)), {})

	def test_mark_received_needs_something_received(self):
		c = self.ordered()
		with self.assertRaises(frappe.ValidationError) as cm:
			P.mark_received(c)
		self.assertIn("Nothing has been received", str(cm.exception))
		self.receive(c, {CHEM: 100})
		out = P.mark_received(c)
		self.assertEqual(out["status"], "Received")
		self.assertTrue(any("has been received" in s for s in self.sent))

	def test_the_first_submitted_receipt_moves_an_ordered_cycle_on(self):
		c = self.ordered()
		pr = self.receive(c, {CHEM: 100})
		P.on_purchase_receipt_submit(pr)
		self.assertEqual(self.status(c), "Received")
		P.on_purchase_receipt_submit(pr)  # a second receipt changes nothing
		self.assertEqual(self.status(c), "Received")

	def test_a_receipt_for_some_other_request_is_ignored(self):
		c = self.ordered()
		pr = self.receive(c, {CHEM: 100})
		frappe.db.set_value("Purchase Receipt Item", {"parent": pr.name}, "material_request", None)
		pr.reload()
		P.on_purchase_receipt_submit(pr)
		self.assertEqual(self.status(c), "Ordered")

	def test_the_allocation_follows_what_arrived(self):
		c = self.received()
		line = next(l for l in P.preview_allocation(c)["lines"] if l["item_code"] == FOLIAR)
		self.assertEqual(line["received"], 15, "a short delivery, not the 20 ordered")
		P.publish_allocation(c)
		self.assertEqual(self.status(c), "Allocated")
		self.assertTrue(any("allocation is ready" in s for s in self.sent))

	def test_with_no_general_store_there_is_no_allocation_and_received_closes(self):
		_row(KR, 0)
		c = self.ordered()
		self.receive(c, {CHEM: 100})
		P.mark_received(c)
		for fn in (P.preview_allocation, P.publish_allocation, P.transfer_allocation):
			with self.assertRaises(frappe.ValidationError):
				fn(c)
		stage = P.get_cycle(c)["stage"]
		self.assertEqual([s["key"] for s in stage["steps"]],
		                 ["collecting", "consolidation", "ordered", "received", "closed"])
		self.assertEqual(P.close_cycle(c)["status"], "Closed")


class TestTransfer(Base):
	def published(self):
		c = self.received()
		P.publish_allocation(c)
		return c

	def fake_entries(self, fail_on=None):
		calls = []

		def fake(doc, farm, rows):
			if fail_on is not None and len(calls) == fail_on:
				raise frappe.ValidationError("not enough stock")
			calls.append((farm, [a.item_code for a in rows]))
			return f"SE-FAKE-{len(calls)}"

		return calls, fake

	def test_publish_is_refused_once_any_row_has_moved(self):
		c = self.published()
		name = frappe.get_all("Chemical Procurement Allocation", filters={"parent": c}, pluck="name")[0]
		frappe.db.set_value("Chemical Procurement Allocation", name, "transferred", 1)
		with self.assertRaises(frappe.ValidationError) as cm:
			P.publish_allocation(c)
		self.assertIn("already been transferred", str(cm.exception))

	def test_publishing_again_before_any_transfer_is_fine(self):
		c = self.published()
		self.assertEqual(P.publish_allocation(c)["status"], "Allocated")

	def test_a_failure_part_way_is_recorded_and_the_retry_moves_only_the_rest(self):
		c = self.published()
		calls, fake = self.fake_entries(fail_on=2)
		with mock.patch.object(P, "_make_transfer_entry", fake):
			with self.assertRaises(frappe.ValidationError):
				P.transfer_allocation(c)
		self.assertEqual(len(calls), 2)
		self.assertEqual(self.status(c), "Allocated")
		done = frappe.get_all(
			"Chemical Procurement Allocation", filters={"parent": c, "transferred": 1},
			fields=["farm", "item_code", "stock_entry"],
		)
		self.assertEqual(len(done), 2, "the two finished entries are saved")
		self.assertTrue(all(r.stock_entry.startswith("SE-FAKE") for r in done))

		calls2, fake2 = self.fake_entries()
		with mock.patch.object(P, "_make_transfer_entry", fake2):
			out = P.transfer_allocation(c)
		self.assertEqual(len(calls2), 2, "only the farms not yet moved are moved")
		moved_before = {(r.farm, r.item_code) for r in done}
		self.assertFalse(moved_before & {(f, i) for f, items in calls2 for i in items})
		self.assertEqual(out["status"], "Transferred")
		self.assertEqual(self.status(c), "Transferred")
		self.assertFalse(frappe.db.count(
			"Chemical Procurement Allocation", {"parent": c, "transferred": 0, "allocated_qty": (">", 0)}
		))

	def test_a_farm_gets_one_entry_per_kind_and_the_cycle_then_closes(self):
		c = self.published()
		calls, fake = self.fake_entries()
		with mock.patch.object(P, "_make_transfer_entry", fake):
			P.transfer_allocation(c)
		kinds = {(farm, tuple(items)) for farm, items in calls}
		self.assertEqual(kinds, {(FARM_A, (CHEM,)), (FARM_A, (FOLIAR,)), (FARM_B, (CHEM,)), (FARM_B, (FOLIAR,))})
		self.assertEqual(P.close_cycle(c)["status"], "Closed")
		self.assertEqual(P.get_cycle(c)["stage"]["steps"][-1]["state"], "done")


class TestReviewFixes(Base):
	"""The ways a cycle could get stuck, double-count or double-move (review 2026-12-17)."""

	def test_an_order_purchasing_will_not_buy_can_be_taken_back(self):
		c = self.ordered()
		mr = frappe.db.get_value(P.CYCLE, c, "material_request")
		out = P.cancel_order(c)
		self.assertEqual(out["status"], "Consolidation")
		self.assertFalse(frappe.db.exists("Material Request", mr), "the draft MR is deleted")
		self.assertFalse(frappe.db.get_value(P.CYCLE, c, "material_request"))
		self.assertTrue(all(not l.final_approved for l in frappe.get_doc(P.CYCLE, c).lines))
		for l in frappe.get_doc(P.CYCLE, c).lines:
			P.finalise_line(c, l.item_code)
		P.create_material_request(c)
		self.assertEqual(self.status(c), "Ordered", "it can be raised again")

	def test_a_submitted_order_must_be_cancelled_by_purchasing_first(self):
		c = self.ordered()
		mr = frappe.db.get_value(P.CYCLE, c, "material_request")
		frappe.db.set_value("Material Request", mr, "docstatus", 1)
		with self.assertRaises(frappe.ValidationError) as cm:
			P.cancel_order(c)
		self.assertIn("Ask purchasing to cancel it first", str(cm.exception))
		frappe.db.set_value("Material Request", mr, "docstatus", 2)
		self.assertEqual(P.cancel_order(c)["status"], "Consolidation")
		self.assertTrue(frappe.db.exists("Material Request", mr), "a cancelled MR is left alone")

	def test_an_order_with_stock_received_cannot_be_taken_back(self):
		c = self.ordered()
		self.receive(c, {CHEM: 10})
		with self.assertRaises(frappe.ValidationError) as cm:
			P.cancel_order(c)
		self.assertIn("already been received", str(cm.exception))

	def test_a_farm_with_no_store_holds_the_cycle_with_a_blocker_until_it_is_mapped(self):
		c = self.received()
		with mock.patch.object(P, "store_for", lambda farm, item: None if farm == FARM_B else self.fert_wh):
			P.publish_allocation(c)
			_calls, fake = TestTransfer.fake_entries(self)
			with mock.patch.object(P, "_make_transfer_entry", fake):
				out = P.transfer_allocation(c)
		self.assertEqual(out["status"], "Allocated")
		self.assertTrue(out["skipped"])
		self.assertTrue(any(FARM_B in b for b in P.get_cycle(c)["stage"]["blockers"]))
		# The farm's store is mapped afterwards: the next transfer picks it up.
		with mock.patch.object(P, "store_for", lambda farm, item: self.fert_wh):
			_calls, fake = TestTransfer.fake_entries(self)
			with mock.patch.object(P, "_make_transfer_entry", fake):
				out = P.transfer_allocation(c)
		self.assertEqual(out["status"], "Transferred")
		self.assertEqual(out["skipped"], [])

	def test_a_republish_starts_from_the_credits_the_first_publish_used(self):
		frappe.db.set_single_value(SETTINGS, "allocation_balancing_enabled", 1)
		c = self.received()
		first = P.publish_allocation(c)
		rows = lambda: sorted(
			(r.item_code, r.farm, r.credit_in, r.allocated_qty)
			for r in frappe.get_all(
				"Chemical Procurement Allocation", filters={"parent": c},
				fields=["item_code", "farm", "credit_in", "allocated_qty"],
			)
		)
		before = rows()
		P.publish_allocation(c)
		P.publish_allocation(c)
		self.assertEqual(rows(), before, "publishing again does not feed the cycle's own credits back in")
		self.assertTrue(first)

	def test_two_transfers_at_once_lock_the_cycle_row(self):
		c = self.published_for_lock()
		seen = []
		real = frappe.db.get_value

		def spy(*a, **k):
			if a and a[0] == P.CYCLE and k.get("for_update"):
				seen.append(a[1])
			return real(*a, **k)

		_calls, fake = TestTransfer.fake_entries(self)
		with mock.patch.object(frappe.db, "get_value", spy), \
				mock.patch.object(P, "_make_transfer_entry", fake):
			P.transfer_allocation(c)
		self.assertIn(c, seen)

	def published_for_lock(self):
		c = self.received()
		P.publish_allocation(c)
		return c

	def test_a_receipt_hook_failure_never_fails_the_receipt_and_leaves_the_cycle_untouched(self):
		c = self.ordered()
		with mock.patch.object(P, "_move_to_received", side_effect=RuntimeError("boom")):
			pr = self.receive(c, {CHEM: 10})
			P.on_purchase_receipt_submit(pr)
		self.assertEqual(self.status(c), "Ordered")


class TestPracticePurge(Base):
	def test_a_practice_run_planners_are_still_editing_is_not_purged(self):
		c = P.create_cycle("_test practice purge", "2031-05-01", "2031-05-30", KR, practice=1)
		req = self.requirement(c, FARM_A, [(CHEM, 5)], status="Draft")
		old = "2020-01-01 00:00:00"
		frappe.db.sql(f"UPDATE `tab{P.CYCLE}` SET modified=%s WHERE name=%s", (old, c))
		self.assertEqual(P.purge_stale_practice_cycles(), 0)
		self.assertTrue(frappe.db.exists(P.CYCLE, c))
		frappe.db.sql(f"UPDATE `tab{P.REQUIREMENT}` SET modified=%s WHERE name=%s", (old, req))
		self.assertEqual(P.purge_stale_practice_cycles(), 1)
		self.assertFalse(frappe.db.exists(P.CYCLE, c))


class TestStage(Base):
	def test_the_steps_and_what_each_status_waits_on(self):
		c = self.new_cycle()
		st = P.get_cycle(c)["stage"]
		self.assertEqual(st["status"], "Collecting")
		self.assertEqual(
			[(s["key"], s["label"], s["state"]) for s in st["steps"]],
			[("collecting", "Collecting", "current"), ("consolidation", "Consolidation", "todo"),
			 ("ordered", "Ordered", "todo"), ("received", "Received", "todo"),
			 ("allocated", "Allocated", "todo"), ("transferred", "Transferred", "todo"),
			 ("closed", "Closed", "todo")],
		)
		self.assertTrue(st["waiting_on"] and st["next_action"])
		self.assertIn("No requirement is approved yet", st["blockers"])

	def test_undecided_requirements_are_a_blocker(self):
		c = self.new_cycle()
		self.requirement(c, FARM_A, [(CHEM, 1)], status="Submitted")
		self.requirement(c, FARM_B, [(CHEM, 1)], status="Amendment Requested")
		self.assertIn("2 requirements are waiting for your review", P.get_cycle(c)["stage"]["blockers"])

	def test_done_current_todo_follow_the_status(self):
		states = lambda status: [s["state"] for s in P.step_states(status, True)]
		self.assertEqual(states("Ordered"), ["done", "done", "current", "todo", "todo", "todo", "todo"])
		self.assertEqual(states("Closed"), ["done"] * 7)

	def test_a_received_cycle_says_what_comes_next(self):
		c = self.received()
		self.assertEqual(P.get_cycle(c)["stage"]["next_action"], "Publish the allocation.")
		self.assertEqual(P.get_cycle(c)["stage"]["blockers"], [])


class TestLeavesTheSiteUnchanged(Base):
	def test_rolled_back_cycle_count(self):
		self.consolidation()
		frappe.db.rollback()
		self.assertEqual(frappe.db.count(P.CYCLE), self.cycles_before)


class TestKeeperRunsTheDistribution(Base):
	"""The general store's keeper sees every farm's share and posts the transfer —
	and nothing else of the cycle is theirs."""

	def keeper(self, email, store):
		frappe.get_doc({
			"doctype": "User", "email": email, "first_name": "Keeper", "send_welcome_email": 0,
			"roles": [{"role": "SCP Chemical Store Keeper"}],
		}).insert(ignore_permissions=True)
		frappe.get_doc({
			"doctype": "Farm Store Keeper", "parent": FARM_A, "parenttype": "Farm",
			"parentfield": "store_keepers", "user": email, "warehouse": store,
		}).db_insert()
		frappe.clear_cache(user=email)
		return email

	def published(self):
		c = self.received()
		P.publish_allocation(c)
		return c

	def test_the_general_store_keeper_is_told_and_may_transfer(self):
		k = self.keeper("_test_seq_keeper@example.com", self.chem_wh)
		self.sent.clear()
		c = self.published()
		self.assertTrue(any("allocation ready to transfer" in s for s in self.sent))
		frappe.set_user(k)
		try:
			d = P.get_cycle(c)
			self.assertEqual((d["can_transfer"], d["keeps_store"]), (1, 1))
			farms = {a["farm"] for l in P.preview_allocation(c)["lines"] for a in l["allocations"]}
			self.assertEqual(farms, {FARM_A, FARM_B}, "the keeper hands out every farm's share")
			with mock.patch.object(P, "_make_transfer_entry", lambda doc, farm, rows: "SE-FAKE"):
				self.assertEqual(P.transfer_allocation(c)["status"], "Transferred")
			# Only the distribution: the cycle's other steps stay the GM's.
			with self.assertRaises(frappe.PermissionError):
				P.close_cycle(c)
			with self.assertRaises(frappe.PermissionError):
				P.publish_allocation(c)
		finally:
			frappe.set_user("Administrator")

	def test_a_keeper_of_another_store_may_not_transfer(self):
		other = _warehouse("_test seq farm store")
		k = self.keeper("_test_seq_other_keeper@example.com", other)
		c = self.published()
		frappe.set_user(k)
		try:
			self.assertEqual(P.get_cycle(c)["can_transfer"], 0) if frappe.db.get_value(P.CYCLE, c, "company") else None
			with self.assertRaises(frappe.PermissionError):
				P.transfer_allocation(c)
		finally:
			frappe.set_user("Administrator")
