"""Biological request / duty / year-to-date logic.

Pure tests (no site):

    cd apps/upande_scp && ../../env/bin/python -m pytest upande_scp/serverscripts/tests/test_biological_planning.py -q -k "not DB"

The `DB` class needs the Biological Request / Duty doctypes migrated, so it skips itself on a site
that has not been migrated yet. Run it like the other site tests (a console session, rolled back):

    bench --site kaitet.local console   # then run unittest on test_biological_planning.TestBiologicalFlowDB
"""

import unittest
from unittest import mock

import frappe
from frappe.utils import add_days, nowdate

from upande_scp.serverscripts.biologicals import bio_request as BR
from upande_scp.serverscripts.biologicals import duties as D
from upande_scp.serverscripts.spray_compliance import active_ingredients as AI
from upande_scp.serverscripts.spray_compliance import rules as R
from upande_scp.serverscripts.spray_compliance import ytd as Y


class TestSplitQuantity(unittest.TestCase):
	def test_whole_units_stay_whole(self):
		self.assertEqual(BR.split_quantity(5, 2), [3.0, 2.0])
		self.assertEqual(BR.split_quantity(2, 3), [1.0, 1.0, 0.0])
		self.assertEqual(BR.split_quantity(7, 1), [7.0])

	def test_fractions_add_back_up(self):
		parts = BR.split_quantity(1.5, 3)
		self.assertEqual(len(parts), 3)
		self.assertAlmostEqual(sum(parts), 1.5, places=6)


class TestApplicatorKpis(unittest.TestCase):
	def duty(self, who, status, planned, on_time=0, qty=2, gh="GH1"):
		return {"applicator": who, "applicator_name": who.upper(), "status": status, "planned_date": planned,
		        "on_time": on_time, "quantity": qty, "greenhouse": gh, "farm": "F1",
		        "issued_at": f"{planned} 10:00:00" if status == "Issued" else None}

	def test_totals_and_rows(self):
		duties = [self.duty("a", "Issued", "2026-12-01", 1), self.duty("a", "Issued", "2026-12-01", 0, gh="GH2"),
		          self.duty("a", "Scheduled", "2026-12-02"), self.duty("b", "Scheduled", "2026-12-10"),
		          self.duty("b", "Cancelled", "2026-12-01")]
		k, rows = D.applicator_kpis(duties, today="2026-12-05")
		self.assertEqual((k["assigned"], k["issued"], k["on_time"], k["on_time_pct"], k["overdue"]), (4, 2, 1, 50, 1))
		self.assertEqual((k["quantity"], k["places"], k["applicators"]), (4.0, 2, 2))
		a = rows[0]
		self.assertEqual((a["employee"], a["assigned"], a["issued"], a["overdue"], a["places"]), ("a", 3, 2, 1, 2))
		self.assertEqual(rows[1]["assigned"], 1)  # the cancelled duty is not counted

	def test_assigned_splits_into_issued_pending_and_overdue(self):
		duties = [self.duty("a", "Issued", "2026-12-01", 1), self.duty("a", "Scheduled", "2026-12-04"),
		          self.duty("a", "Scheduled", "2026-12-05"), self.duty("a", "Scheduled", "2026-12-09")]
		k, rows = D.applicator_kpis(duties, today="2026-12-05")
		self.assertEqual((k["issued"], k["pending"], k["overdue"]), (1, 2, 1))
		self.assertEqual(k["assigned"], k["issued"] + k["pending"] + k["overdue"])
		self.assertEqual((rows[0]["pending"], rows[0]["overdue"]), (2, 1))

	def test_last_activity_places_and_rank(self):
		duties = [self.duty("a", "Issued", "2026-12-01", 1), self.duty("a", "Issued", "2026-12-03", 1, gh="GH2"),
		          self.duty("b", "Issued", "2026-12-02", 0), self.duty("c", "Scheduled", "2026-12-10")]
		k, rows = D.applicator_kpis(duties, today="2026-12-05")
		self.assertEqual(k["last_activity"], "2026-12-03 10:00:00")
		a = rows[0]
		self.assertEqual((a["employee"], a["rank"], a["last_activity"]), ("a", 1, "2026-12-03 10:00:00"))
		self.assertEqual([p["place"] for p in a["place_list"]], ["GH1", "GH2"])
		self.assertEqual(a["farms"], ["F1"])
		self.assertEqual([r["rank"] for r in rows], [1, 2, None])  # nothing issued: not ranked

	def test_nothing_issued_has_no_percentage(self):
		k, rows = D.applicator_kpis([self.duty("a", "Scheduled", "2026-12-10")], today="2026-12-05")
		self.assertIsNone(k["on_time_pct"])
		self.assertIsNone(rows[0]["on_time_pct"])

	def test_on_time_is_issued_on_or_before_the_planned_day(self):
		self.assertTrue(D.is_on_time("2026-12-05 17:30:00", "2026-12-05"))
		self.assertFalse(D.is_on_time("2026-12-06 00:10:00", "2026-12-05"))


class TestSuggestions(unittest.TestCase):
	ALERT = {"name": "SA-1", "kind": "Pest", "observation": "Spidermites", "warehouse": "GH1", "farm": "F",
	         "stage": "", "alert_type": "Hot spot", "section_label": "Bed 3", "action": "Stay alert", "band": "High",
	         "value": 12, "unit": "%"}

	def preds(self, pest, stage=None):
		return [{"predator": "Phyto", "item": "Phyto item", "item_name": "Phyto", "uom": "BOT", "efficacy": "3",
		         "prey_stage": ""}] if pest == "Spidermites" else []

	def test_pest_alert_with_a_predator_becomes_a_suggestion(self):
		with mock.patch.object(BR, "predators_for_pest", self.preds):
			rows = BR.suggestion_rows([self.ALERT, {**self.ALERT, "name": "SA-2", "observation": "Thrips"},
			                           {**self.ALERT, "name": "SA-3", "kind": "Disease"}])
		self.assertEqual([r["alert"] for r in rows], ["SA-1"])
		self.assertEqual(rows[0]["predators"][0]["predator"], "Phyto")
		self.assertEqual(rows[0]["section_label"], "Bed 3")
		self.assertIsNone(rows[0]["requested_on"])

	def test_already_requested_is_flagged(self):
		with mock.patch.object(BR, "predators_for_pest", self.preds):
			rows = BR.suggestion_rows([self.ALERT], {("GH1", "Phyto"): "2026-12-02"})
		self.assertEqual(rows[0]["requested_on"], "2026-12-02")


class TestYearToDate(unittest.TestCase):
	def test_amounts_add_per_ingredient_and_never_mix_units(self):
		by_item = {"A": [{"name": "Abamectin", "active_ingredient": "Abamectin", "concentration": 18.0, "concentration_unit": "g/L"}],
		           "B": [{"name": "abamectin", "active_ingredient": None, "concentration": 10.0, "concentration_unit": "g/L"},
		                 {"name": "Bt", "active_ingredient": None, "concentration": 1e9, "concentration_unit": "CFU/g"}],
		           "C": [{"name": "Mystery", "active_ingredient": None, "concentration": None, "concentration_unit": None}]}
		rows = [{"wo": "W1", "item_code": "A", "qty": 2, "uom": "Litre"}, {"wo": "W2", "item_code": "B", "qty": 1, "uom": "Litre"},
		        {"wo": "W3", "item_code": "C", "qty": 1, "uom": "Litre"}]
		with mock.patch.object(AI, "_uom_factor", lambda item, uom: (uom, 1.0)):
			out = Y.sum_ytd(rows, by_item)
		self.assertAlmostEqual(out["abamectin"]["amount"], 2 * 18 + 10)
		self.assertEqual((out["abamectin"]["unit"], out["abamectin"]["sprays"]), ("g", 2))
		self.assertEqual(out["mystery"]["unknown"], 1)
		self.assertEqual(out["mystery"]["amount"], 0.0)

	def test_year_starts_on_1_january(self):
		self.assertEqual(str(Y.year_start("2026-12-03 09:15:00")), "2026-01-01 00:00:00")


class TestWarningNamesStage(unittest.TestCase):
	def test_stage_specific_rate_names_the_stage(self):
		imp = {"ingredient": "Abamectin", "predator": "PP", "stage": "Eggs", "cls": 4, "mortality": 90.0, "persistence": 7,
		       "verified": False}
		ctx = {"mix": ["X"], "products": {"X": {"name": "Vertimec", "impacts": [imp]}},
		       "predators": [{"predator": "PP", "stage": "Eggs", "qty": 1, "when": "2026-12-04 00:00:00", "source": "requested"}]}
		msg = R.predator_harm(ctx)[0]["message"]
		self.assertIn("harmful to PP (Eggs)", msg)
		self.assertIn("about 90% mortality", msg)
		self.assertIn("requested 2026-12-04", msg)


def _migrated():
	return bool(getattr(frappe.local, "site", None)) and frappe.db.table_exists("Biological Request") \
		and frappe.db.table_exists("Biological Duty")


@unittest.skipUnless(getattr(frappe.local, "site", None), "needs a site")
class TestBiologicalFlowDB(unittest.TestCase):
	"""Request -> approval (Material Transfer) -> duty -> scan -> release, with the offline replay."""

	GH = "Karen GH 01 - KR"

	@classmethod
	def setUpClass(cls):
		if not _migrated():
			raise unittest.SkipTest("Biological Request / Duty doctypes are not migrated on this site")
		from upande_scp.serverscripts.biologicals import seed_impacts, seed_predators
		frappe.set_user("Administrator")
		cls.farm = frappe.db.get_value("Warehouse", cls.GH, "custom_farm")
		cls.store = BR.stores.primary_store(cls.farm, "chemical")
		cls.item = frappe.db.get_value("Predator", "Phytoseiulus", "item")
		cls.emp = frappe.db.get_value("Employee", {"status": "Active", "company": frappe.db.get_value("Warehouse", cls.GH, "company")}, "name")

	def _stock(self, qty=10):
		from upande_scp.serverscripts.tests.test_biological_release import _receipt
		_receipt(self.item, self.store, qty, 5)

	def test_full_flow(self):
		self._stock()
		made = BR.create_request(self.GH, nowdate(), [{"item_code": self.item, "quantity": 4, "stage": "Adult"}], [self.emp])
		req = frappe.get_doc("Biological Request", made["name"])
		self.assertEqual(req.status, "Pending Approval")
		from upande_scp.serverscripts.spray_compliance import context as C
		seen = [e for e in C.load_predators(self.GH, frappe.utils.now_datetime(), 14) if e["source"] == "requested"]
		self.assertTrue(seen)
		before = frappe.db.get_value("Bin", {"item_code": self.item, "warehouse": self.GH}, "actual_qty") or 0
		BR.approve_request(req.name)
		req.reload()
		self.assertEqual(req.status, "Transferred")
		self.assertEqual(frappe.db.get_value("Stock Entry", req.transfer_entry, "purpose"), "Material Transfer")
		self.assertEqual((frappe.db.get_value("Bin", {"item_code": self.item, "warehouse": self.GH}, "actual_qty") or 0) - before, 4)
		duty = frappe.get_all("Biological Duty", filters={"request": req.name}, pluck="name")[0]
		with mock.patch.object(BR, "_employee", return_value=self.emp):
			bad = D.issue_biological_duty(duty, "WRONG", "c-1", None, None)
			self.assertEqual(bad["status"], "error")
			ok = D.issue_biological_duty(duty, duty, "c-1", None, None)
			self.assertEqual(ok["status"], "success")
			again = D.issue_biological_duty(duty, duty, "c-1", None, None)
			self.assertEqual((again["status"], again["release"]), ("duplicate", ok["release"]))
			mine = D.get_my_biological_duties()
		self.assertEqual(mine[0]["status"], "Issued")
		rel = frappe.get_doc("Biological Release", ok["release"])
		self.assertEqual((rel.released_by, rel.duty, rel.request, rel.store), (self.emp, duty, req.name, self.GH))
		self.assertEqual(frappe.db.get_value("Stock Entry", rel.stock_entry, "purpose"), "Material Issue")
		self.assertEqual(frappe.db.get_value("Biological Request", req.name, "status"), "Issued")

	def tearDown(self):
		frappe.db.rollback()
