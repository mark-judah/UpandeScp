"""Scout evaluation: tagging, pairing, scoring, exclusion from every reader, permissions.

Pure tests pin the pairing and scoring rules on plain dicts. DB tests (direct runner:
``bench --site kaitet.local run-tests --module upande_scp.serverscripts.tests.test_scout_evaluation``)
build real Scouting Entries on Chepsito GH 01 in 2031 (no real data there), run
``finish_evaluation`` as a real evaluator user and roll everything back in tearDown.
"""

import importlib
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

import frappe

from upande_scp.serverscripts.common import evaluation_scope
from upande_scp.serverscripts.scouting import evaluation as EV

GH = "Chepsito GH 01 - KR"
BED = GH + " - Bed {}"
ZONE = GH + " - Bed {} - Zone {}"
DAY = "2031-06-10"
CROP = "Rose"


# ── pure: pairing ──────────────────────────────────────────────────────────


def _e(name, scout, ts, bed=None, zone=None, lat=None, lon=None, acc=None, owner=None, gh=GH, **kw):
	return {
		"name": name, "scouts_name": scout, "owner": owner or f"{scout}@x", "greenhouse": gh, "block": None,
		"bed": bed, "zone": zone, "row": kw.get("row"), "tree": kw.get("tree"), "ts": ts,
		"latitude": lat, "longitude": lon, "acc": acc,
	}


T0 = datetime(2031, 6, 10, 10, 0)


class TestPairing(unittest.TestCase):
	def test_latest_scout_at_the_same_bed_is_picked(self):
		ev = _e("EV", "E1", T0, bed="B1")
		old = _e("A", "S1", T0 - timedelta(days=2), bed="B1")
		new = _e("B", "S2", T0 - timedelta(hours=5), bed="B1")
		other = _e("C", "S3", T0 - timedelta(hours=1), bed="B2")
		got = EV.pair_entry(ev, [old, other, new], slack=15)
		self.assertEqual((got[0]["name"], got[1]), ("B", "Bed"))

	def test_entry_recorded_after_the_evaluator_is_not_a_candidate(self):
		ev = _e("EV", "E1", T0, bed="B1")
		later = _e("A", "S1", T0 + timedelta(minutes=1), bed="B1")
		self.assertIsNone(EV.pair_entry(ev, [later], slack=15))

	def test_zone_fallback_when_no_bed_matches(self):
		ev = _e("EV", "E1", T0, bed="B1", zone="Z1")
		zone = _e("A", "S1", T0 - timedelta(hours=3), bed="B2", zone="Z1")
		house = _e("B", "S2", T0 - timedelta(hours=1), bed="B3", zone="Z9")
		got = EV.pair_entry(ev, [house, zone], slack=15)
		self.assertEqual((got[0]["name"], got[1]), ("A", "Zone"))

	def test_greenhouse_fallback_picks_the_latest(self):
		ev = _e("EV", "E1", T0, bed="B1", zone="Z1")
		a = _e("A", "S1", T0 - timedelta(hours=3), bed="B2", zone="Z8")
		b = _e("B", "S2", T0 - timedelta(hours=1), bed="B3", zone="Z9")
		got = EV.pair_entry(ev, [a, b], slack=15)
		self.assertEqual((got[0]["name"], got[1]), ("B", "Greenhouse"))

	def test_other_greenhouse_never_pairs(self):
		ev = _e("EV", "E1", T0, bed="B1")
		self.assertIsNone(EV.pair_entry(ev, [_e("A", "S1", T0 - timedelta(hours=1), bed="B1", gh="Elsewhere")], slack=15))

	def test_gps_tolerance_makes_a_neighbouring_bed_the_same_bed(self):
		ev = _e("EV", "E1", T0, bed="B1", zone="Z1", lat=-0.5, lon=36.7, acc=5)
		near = _e("A", "S1", T0 - timedelta(hours=2), bed="B2", zone="Z2", lat=-0.49995, lon=36.7, acc=5)  # ~5.5 m
		got = EV.pair_entry(ev, [near], slack=15)
		self.assertEqual(got[1], "Bed")
		self.assertAlmostEqual(got[2], 5.6, delta=0.5)

	def test_gps_neighbour_outside_tolerance_falls_back(self):
		ev = _e("EV", "E1", T0, bed="B1", zone="Z1", lat=-0.5, lon=36.7, acc=5)
		far = _e("A", "S1", T0 - timedelta(hours=2), bed="B2", zone="Z2", lat=-0.499, lon=36.7, acc=5)  # ~111 m
		self.assertEqual(EV.pair_entry(ev, [far], slack=15)[1], "Greenhouse")

	def test_exact_bed_beats_a_gps_neighbour(self):
		ev = _e("EV", "E1", T0, bed="B1", lat=-0.5, lon=36.7, acc=5)
		neighbour = _e("N", "S1", T0 - timedelta(hours=1), bed="B2", lat=-0.49995, lon=36.7, acc=5)
		same = _e("S", "S2", T0 - timedelta(hours=9), bed="B1")
		self.assertEqual(EV.pair_entry(ev, [neighbour, same], slack=15)[0]["name"], "S")

	def test_evaluator_is_never_paired_with_their_own_entries(self):
		ev = _e("EV", "E1", T0, bed="B1", owner="eval@x")
		mine_by_owner = _e("A", "S9", T0 - timedelta(hours=1), bed="B1", owner="eval@x")
		mine_by_employee = _e("B", "E1", T0 - timedelta(hours=1), bed="B1", owner="someone@x")
		self.assertIsNone(EV.pair_entry(ev, [mine_by_owner, mine_by_employee], slack=15))

	def test_avocado_same_row_another_tree_is_zone_level(self):
		ev = {**_e("EV", "E1", T0, gh=None), "greenhouse": None, "block": "Blk", "row": "R1", "tree": "T1"}
		same_tree = {**_e("A", "S1", T0 - timedelta(hours=4), gh=None), "greenhouse": None, "block": "Blk", "row": "R1", "tree": "T1"}
		other_tree = {**_e("B", "S2", T0 - timedelta(hours=1), gh=None), "greenhouse": None, "block": "Blk", "row": "R1", "tree": "T2"}
		got = EV.pair_entry(ev, [other_tree, same_tree], slack=15)
		self.assertEqual((got[0]["name"], got[1]), ("A", "Bed"))
		got = EV.pair_entry(ev, [other_tree], slack=15)
		self.assertEqual((got[0]["name"], got[1]), ("B", "Zone"))


# ── pure: scoring ──────────────────────────────────────────────────────────


def _obs(*items):
	out = {}
	for kind, subject, stage, n in items:
		out.setdefault((kind, subject), {})[stage] = n
	return out


class TestSettings(unittest.TestCase):
	"""An Int field saved blank on the settings form is stored as 0. That must mean "use the
	default", not a zero-day window that pairs nothing."""

	def test_stored_zero_or_blank_falls_back_to_the_defaults(self):
		for raw in ("0", 0, "", None, "-3", "junk"):
			with patch.object(EV.zone_source, "_stored", return_value=raw):
				self.assertEqual(EV.window_days(), EV.DEFAULT_WINDOW_DAYS, raw)
				self.assertEqual(EV.stale_hours(), EV.DEFAULT_STALE_HOURS, raw)

	def test_a_set_value_is_used(self):
		with patch.object(EV.zone_source, "_stored", return_value="90"):
			self.assertEqual(EV.window_days(), 90)


class TestScoring(unittest.TestCase):
	def one(self, rows):
		self.assertEqual(len(rows), 1, rows)
		return rows[0]

	def test_equal_counts_agree_with_full_score_at_bed_level(self):
		r = self.one(EV.compare(_obs(("Pest", "Aphids", "Adult", 4)), _obs(("Pest", "Aphids", "Adult", 4)), "Bed"))
		self.assertEqual((r["outcome"], r["score"]), ("Agree", 1.0))

	def test_count_difference_formula(self):
		r = self.one(EV.compare(_obs(("Pest", "Aphids", "Adult", 2)), _obs(("Pest", "Aphids", "Adult", 4)), "Bed"))
		# agreement 1 - 2/4 = 0.5 -> 1.0 * (0.5 + 0.25)
		self.assertEqual((r["outcome"], r["score"]), ("Count differs", 0.75))

	def test_location_weights(self):
		e, s = _obs(("Pest", "Aphids", "", 3)), _obs(("Pest", "Aphids", "", 3))
		self.assertEqual(self.one(EV.compare(e, s, "Zone"))["score"], 0.7)
		self.assertEqual(self.one(EV.compare(e, s, "Greenhouse"))["score"], 0.4)

	def test_missed_by_scout_scores_zero(self):
		r = self.one(EV.compare(_obs(("Pest", "Thrips", "", 3)), {}, "Bed"))
		self.assertEqual((r["outcome"], r["score"], r["scout_count"], r["evaluator_count"]), ("Missed by scout", 0.0, 0, 3))

	def test_not_found_by_evaluator_only_on_the_same_bed(self):
		s = _obs(("Disease", "Botrytis", "", 1))
		r = self.one(EV.compare({}, s, "Bed", not_found_against={}))
		self.assertEqual((r["outcome"], r["score"]), ("Not found by evaluator", 0.0))
		self.assertEqual(EV.compare({}, s, "Zone", not_found_against={}), [])
		self.assertEqual(EV.compare({}, s, "Bed"), [])  # another evaluator entry carries it

	def test_both_found_nothing_is_no_row(self):
		self.assertEqual(EV.compare({}, {}, "Bed", not_found_against={}), [])

	def test_stage_compared_only_when_both_recorded_it(self):
		rows = EV.compare(_obs(("Pest", "Aphids", "Adult", 2)), _obs(("Pest", "Aphids", "Nymph", 2)), "Bed", {})
		self.assertEqual(sorted((r["stage"], r["outcome"]) for r in rows),
			[("Adult", "Missed by scout"), ("Nymph", "Not found by evaluator")])
		# a stage on one side only: the whole subject is compared
		r = self.one(EV.compare(_obs(("Pest", "Aphids", "", 2)), _obs(("Pest", "Aphids", "Adult", 2)), "Bed"))
		self.assertEqual((r["stage"], r["outcome"]), ("", "Agree"))

	def test_agreement_bounds(self):
		self.assertEqual(EV.agreement(0, 5), 0)
		self.assertEqual(EV.agreement(5, 5), 1)
		self.assertEqual(EV.agreement(1, 1), 1)


# ── DB ─────────────────────────────────────────────────────────────────────


def _user(email, *roles, **kw):
	if frappe.db.exists("User", email):
		frappe.delete_doc("User", email, force=True, ignore_permissions=True)
	doc = frappe.get_doc({
		"doctype": "User", "email": email, "first_name": email.split("@")[0], "send_welcome_email": 0,
		"enabled": 1, "roles": [{"role": r} for r in roles], **kw,
	})
	doc.flags.ignore_permissions = True
	doc.insert()
	return doc.name


class EvaluationCase(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		self._patches = [patch.object(frappe.db, "commit"), patch.object(frappe, "sendmail"),
			patch.object(frappe, "enqueue")]
		for p in self._patches:
			p.start()
		# rose pests / disease: the crop filter of the dashboard readers drops anything else
		self.pest, self.pest2 = "Aphids", "Thrips"
		self.disease = "Botrytis"
		for dt, n in (("Pest", self.pest), ("Pest", self.pest2), ("Plant Disease", self.disease)):
			self.assertTrue(frappe.db.exists(dt, n), f"{dt} {n} missing on this site")
		emps = frappe.get_all("Employee", filters={"status": "Active"}, pluck="name", limit=4, order_by="name")
		self.scout_a, self.scout_b, self.eval_emp, self.gm_emp = emps
		self.u_eval = _user("_ev_eval@example.com", "SCP Scouting Evaluator")
		self.u_eval2 = _user("_ev_eval2@example.com", "SCP Scouting Evaluator")
		self.u_a = _user("_ev_scout_a@example.com", "SCP Scout")
		self.u_b = _user("_ev_scout_b@example.com", "SCP Scout")
		self.u_sm = _user("_ev_sm@example.com", "System Manager")
		self.u_none = _user("_ev_none@example.com", "Sales User")
		frappe.db.set_value("Employee", self.eval_emp, "user_id", self.u_eval)
		frappe.db.set_value("Employee", self.scout_a, "user_id", self.u_a)
		frappe.db.set_value("Employee", self.scout_b, "user_id", self.u_b)
		frappe.clear_cache()

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback()
		for p in reversed(self._patches):
			p.stop()

	def entry(self, user, emp, bed, zone, day, clock, pests=(), diseases=(), lat=None, lon=None, acc=None, block_row=None):
		frappe.set_user(user)
		try:
			doc = frappe.get_doc({
				"doctype": "Scouting Entry", "scouts_name": emp, "crop_scouted": CROP, "greenhouse": GH,
				"bed": BED.format(bed), "zone": ZONE.format(*zone) if zone else None,
				"date_of_capture": day, "time_of_capture": clock, "latitude": lat, "longitude": lon,
				"gps_accuracy": acc or 0,
				"pests_scouting_entry": [{"pest": p, "stage": st, "count": n} for p, st, n in pests],
				"diseases_scouting_entry": [{"disease": d, "stage": st} for d, st in diseases],
			})
			doc.insert(ignore_permissions=True)
		finally:
			frappe.set_user("Administrator")
		return doc

	def scout_entry(self, user=None, emp=None, **kw):
		return self.entry(user or self.u_a, emp or self.scout_a, **kw)

	def evaluator_entry(self, **kw):
		return self.entry(self.u_eval, self.eval_emp, **kw)

	def finish(self, user=None, **kw):
		frappe.set_user(user or self.u_eval)
		try:
			return EV.finish_evaluation(DAY, **kw)
		finally:
			frappe.set_user("Administrator")

	def matches(self, name):
		return {(m.subject, m.stage): m for m in frappe.get_doc("Scouting Evaluation", name).matches}


class TestTagging(EvaluationCase):
	def test_evaluator_entry_is_tagged_and_filed_under_an_open_evaluation(self):
		e = self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", acc=4.5)
		e.reload()
		self.assertEqual(e.is_evaluation, 1)
		self.assertEqual(e.gps_accuracy, 4.5)
		self.assertTrue(e.scouting_evaluation)
		ev = frappe.get_doc("Scouting Evaluation", e.scouting_evaluation)
		self.assertEqual((ev.status, str(ev.date), ev.evaluator_user, ev.crop), ("Open", DAY, self.u_eval, CROP))
		# a second entry the same day joins it
		e2 = self.evaluator_entry(bed=2, zone=(2, 1), day=DAY, clock="10:05:00")
		e2.reload()
		self.assertEqual(e2.scouting_evaluation, e.scouting_evaluation)

	def test_scout_entry_is_not_tagged_even_if_the_client_says_so(self):
		frappe.set_user(self.u_a)
		doc = frappe.get_doc({
			"doctype": "Scouting Entry", "scouts_name": self.scout_a, "crop_scouted": CROP, "greenhouse": GH,
			"bed": BED.format(1), "date_of_capture": DAY, "time_of_capture": "08:00:00", "is_evaluation": 1,
		})
		doc.insert(ignore_permissions=True)
		frappe.set_user("Administrator")
		self.assertEqual(frappe.db.get_value("Scouting Entry", doc.name, "is_evaluation"), 0)

	def test_status_for_evaluator_and_others(self):
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00")
		frappe.set_user(self.u_eval)
		st = EV.my_evaluation_status()
		self.assertTrue(st["is_evaluator"])
		self.assertEqual((st["open"]["date"], st["open"]["crop"], st["open"]["entries"]), (DAY, CROP, 1))
		frappe.set_user(self.u_a)
		self.assertEqual(EV.my_evaluation_status(), {"is_evaluator": False, "open": None})

	def test_an_evaluator_entry_raises_no_alert_or_confirmation(self):
		from upande_scp.serverscripts.scouting import confirmation, cumulative_per_ha

		e = self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 9)])
		rules = {self.pest: {"stages": [], "photo_required": 1, "lab_required": 0, "features": []}}
		self.assertEqual(confirmation.matching_finds(e, rules), [])
		s = self.scout_entry(bed=1, zone=(1, 1), day=DAY, clock="08:00:00", pests=[(self.pest, "", 9)])
		self.assertEqual(len(confirmation.matching_finds(s, rules)), 1)
		block_entry = frappe.get_doc({"doctype": "Scouting Entry", "block": "Some Block", "is_evaluation": 1})
		with patch.object(frappe, "enqueue") as enq:
			cumulative_per_ha.on_scouting_entry(block_entry)
			self.assertFalse(enq.called)


class TestFinish(EvaluationCase):
	def test_agree_missed_and_not_found_numbers(self):
		self.scout_entry(bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00",
			pests=[(self.pest, "Adult", 4)], diseases=[(self.disease, "Fresh")])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00",
			pests=[(self.pest, "Adult", 4), (self.pest2, "Adult", 3)])
		out = self.finish()
		self.assertEqual(out["status"], "Finished")
		self.assertEqual(out["entries"], 1)
		# Agree 1.0, Missed 0, Not found 0
		self.assertAlmostEqual(out["overall_accuracy"], 33.3, places=1)
		self.assertEqual([s["scout"] for s in out["scouts"]], [self.scout_a])
		self.assertAlmostEqual(out["scouts"][0]["accuracy"], 33.3, places=1)
		self.assertEqual(out["scouts"][0]["items_compared"], 3)
		self.assertEqual(out["scouts"][0]["avg_time_gap_minutes"], 1560.0)
		m = self.matches(out["name"])
		self.assertEqual(m[(self.pest, "Adult")].outcome, "Agree")
		self.assertEqual(m[(self.pest, "Adult")].match_level, "Bed")
		self.assertEqual(m[(self.pest2, "Adult")].outcome, "Missed by scout")
		self.assertEqual(m[(self.disease, "Fresh")].outcome, "Not found by evaluator")
		self.assertEqual(m[(self.disease, "Fresh")].subject_type, "Disease")
		self.assertFalse(any(r.stale for r in m.values()))

	def test_count_differs_score(self):
		self.scout_entry(bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00", pests=[(self.pest, "", 4)])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 2)])
		out = self.finish()
		self.assertEqual(out["overall_accuracy"], 75.0)

	def test_latest_scout_at_the_bed_is_picked_up(self):
		self.scout_entry(user=self.u_a, emp=self.scout_a, bed=1, zone=(1, 1), day="2031-06-08", clock="08:00:00",
			pests=[(self.pest, "", 4)])
		self.scout_entry(user=self.u_b, emp=self.scout_b, bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00",
			pests=[(self.pest, "", 4)])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 4)])
		out = self.finish()
		self.assertEqual([s["scout"] for s in out["scouts"]], [self.scout_b])

	def test_zone_and_greenhouse_fallback_levels_and_weights(self):
		# zone: another bed, same zone name (as a re-labelled house would have)
		self.scout_entry(bed=2, zone=(1, 1), day="2031-06-09", clock="08:00:00", pests=[(self.pest, "", 3)])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 3)])
		m = self.matches(self.finish()["name"])
		self.assertEqual((m[(self.pest, "")].match_level, m[(self.pest, "")].score), ("Zone", 0.7))

	def test_greenhouse_level_without_gps(self):
		self.scout_entry(bed=5, zone=(5, 1), day="2031-06-09", clock="08:00:00", pests=[(self.pest, "", 3)])
		self.evaluator_entry(bed=7, zone=(7, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 3)])
		m = self.matches(self.finish()["name"])
		self.assertEqual((m[(self.pest, "")].match_level, m[(self.pest, "")].score), ("Greenhouse", 0.4))

	def test_gps_neighbour_bed_counts_as_the_same_bed(self):
		self.scout_entry(bed=2, zone=(2, 1), day="2031-06-09", clock="08:00:00", pests=[(self.pest, "", 3)],
			lat="-0.49995", lon="36.7", acc=5)
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 3)],
			lat="-0.5", lon="36.7", acc=5)
		row = self.matches(self.finish()["name"])[(self.pest, "")]
		self.assertEqual((row.match_level, row.score), ("Bed", 1.0))
		self.assertAlmostEqual(row.distance_m, 5.6, delta=0.5)
		self.assertEqual((row.evaluator_gps_accuracy, row.scout_gps_accuracy), (5, 5))

	def test_stale_when_the_recordings_are_far_apart(self):
		self.scout_entry(bed=1, zone=(1, 1), day="2031-06-05", clock="08:00:00", pests=[(self.pest, "", 3)])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 3)])
		row = self.matches(self.finish()["name"])[(self.pest, "")]
		self.assertEqual((row.stale, row.score), (1, 1.0))  # shown, not penalised
		self.assertEqual(row.time_gap_minutes, 5 * 24 * 60 + 120)

	def test_nothing_older_than_the_window_is_compared(self):
		self.scout_entry(bed=1, zone=(1, 1), day="2031-06-01", clock="08:00:00", pests=[(self.pest, "", 3)])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 3)])
		out = self.finish()
		self.assertEqual(out["scouts"], [])
		self.assertEqual(frappe.db.get_value("Scouting Evaluation", out["name"], "unpaired_entries"), 1)

	def test_finishing_twice_rescores_without_duplicating(self):
		self.scout_entry(bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00", pests=[(self.pest, "", 4)])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 4)])
		first = self.finish()
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="11:00:00", pests=[(self.pest2, "", 1)])
		second = self.finish()
		self.assertEqual(first["name"], second["name"])
		self.assertEqual(frappe.db.count("Scouting Evaluation", {"evaluator_user": self.u_eval, "date": DAY}), 1)
		doc = frappe.get_doc("Scouting Evaluation", first["name"])
		self.assertEqual((second["entries"], len(doc.scouts)), (2, 1))
		self.assertEqual(len(doc.matches), 2)
		again = self.finish()
		self.assertEqual(len(frappe.get_doc("Scouting Evaluation", first["name"]).matches), 2)
		self.assertEqual(again["overall_accuracy"], second["overall_accuracy"])

	def test_the_evaluator_is_never_compared_with_themselves(self):
		# an earlier entry of the evaluator's own employee, entered by a plain scout login
		self.scout_entry(user=self.u_a, emp=self.eval_emp, bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00",
			pests=[(self.pest, "", 4)])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 4)])
		out = self.finish()
		self.assertEqual(out["scouts"], [])

	def test_nothing_recorded_is_a_clear_error(self):
		frappe.set_user(self.u_eval)
		with self.assertRaises(frappe.ValidationError) as cm:
			EV.finish_evaluation()
		self.assertIn("Nothing recorded today to evaluate", str(cm.exception))

	def test_only_an_evaluator_can_finish(self):
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00")
		for user in (self.u_a, self.u_sm, self.u_none):
			frappe.set_user(user)
			with self.assertRaises(frappe.PermissionError):
				EV.finish_evaluation(DAY)

	def test_cells_for_the_3d_view(self):
		self.scout_entry(bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00", pests=[(self.pest, "", 8)],
			lat="-0.5", lon="36.7")
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 2)],
			lat="-0.5", lon="36.7")
		self.evaluator_entry(bed=3, zone=(3, 1), day=DAY, clock="10:10:00")  # clean visit, nothing to compare
		out = self.finish()
		frappe.set_user(self.u_sm)
		doc = EV.get_evaluation(out["name"])
		self.assertEqual(doc["subjects"], [self.pest])
		cells = {c["cell"]: c for c in doc["cells"]}
		hot = cells[ZONE.format(1, 1)]
		self.assertEqual((hot["scout_value"], hot["evaluator_value"], hot["difference"], hot["highlight"]), (8, 2, -6, True))
		self.assertEqual(hot["kind"], "Zone")
		self.assertEqual(set(hot), {"greenhouse", "cell", "kind", "x", "y", "scout_value", "evaluator_value",
			"difference", "highlight"})
		self.assertIn(ZONE.format(3, 1), cells)  # visited, nothing recorded: still a cell
		self.assertFalse(cells[ZONE.format(3, 1)]["highlight"])
		self.assertEqual(EV.get_evaluation(out["name"], subject=self.pest2)["cells"][0]["scout_value"], 0)


class TestPermissions(EvaluationCase):
	def finished(self):
		self.scout_entry(user=self.u_a, emp=self.scout_a, bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00",
			pests=[(self.pest, "", 4)])
		self.scout_entry(user=self.u_b, emp=self.scout_b, bed=2, zone=(2, 1), day="2031-06-09", clock="08:30:00",
			pests=[(self.pest, "", 4)])
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00", pests=[(self.pest, "", 4)])
		self.evaluator_entry(bed=2, zone=(2, 1), day=DAY, clock="10:10:00", pests=[(self.pest, "", 1)])
		return self.finish()["name"]

	def test_evaluator_sees_their_own_and_not_another_evaluators(self):
		name = self.finished()
		frappe.set_user(self.u_eval)
		self.assertIn(name, [r["name"] for r in EV.list_evaluations(from_date=DAY, to_date=DAY)])
		self.assertEqual(EV.get_evaluation(name)["name"], name)
		frappe.set_user(self.u_eval2)
		self.assertNotIn(name, [r["name"] for r in EV.list_evaluations(from_date=DAY, to_date=DAY)])
		with self.assertRaises(frappe.PermissionError):
			EV.get_evaluation(name)

	def test_manager_sees_everything_and_filters_work(self):
		name = self.finished()
		frappe.set_user(self.u_sm)
		rows = EV.list_evaluations(crop=CROP, from_date=DAY, to_date=DAY, scout=self.scout_a)
		self.assertEqual([r["name"] for r in rows], [name])
		self.assertEqual({s["scout"] for s in rows[0]["scouts"]}, {self.scout_a, self.scout_b})
		self.assertEqual(EV.list_evaluations(from_date=DAY, to_date=DAY, scout="no-such"), [])
		self.assertEqual([r["name"] for r in EV.list_evaluations(from_date=DAY, to_date=DAY, evaluator=self.eval_emp)], [name])
		acc = {r["scout"]: r for r in EV.scout_accuracy(crop=CROP, from_date=DAY, to_date=DAY)}
		self.assertEqual(acc[self.scout_a]["accuracy"], 100.0)
		self.assertEqual(acc[self.scout_b]["accuracy"], 62.5)  # 1.0 * (0.5 + 0.5 * (1 - 3/4))
		self.assertEqual(acc[self.scout_a]["evaluations"], 1)

	def test_a_scout_sees_only_their_own_comparison(self):
		name = self.finished()
		frappe.set_user(self.u_a)
		rows = EV.list_evaluations(from_date=DAY, to_date=DAY)
		self.assertEqual([r["name"] for r in rows], [name])
		self.assertEqual([s["scout"] for s in rows[0]["scouts"]], [self.scout_a])
		doc = EV.get_evaluation(name)
		self.assertEqual({m["scout"] for m in doc["matches"]}, {self.scout_a})
		self.assertEqual([s["scout"] for s in doc["scouts"]], [self.scout_a])
		self.assertEqual([r["scout"] for r in EV.scout_accuracy(from_date=DAY, to_date=DAY)], [self.scout_a])

	def test_a_scout_who_was_not_compared_and_strangers_see_nothing(self):
		self.scout_entry(user=self.u_a, emp=self.scout_a, bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00")
		self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00")
		name = self.finish()["name"]
		frappe.set_user(self.u_b)
		self.assertEqual(EV.list_evaluations(from_date=DAY, to_date=DAY), [])
		with self.assertRaises(frappe.PermissionError):
			EV.get_evaluation(name)
		frappe.set_user(self.u_none)
		with self.assertRaises(frappe.PermissionError):
			EV.list_evaluations()

	def test_an_open_evaluation_is_not_shown_to_the_scout(self):
		self.scout_entry(user=self.u_a, emp=self.scout_a, bed=1, zone=(1, 1), day="2031-06-09", clock="08:00:00")
		e = self.evaluator_entry(bed=1, zone=(1, 1), day=DAY, clock="10:00:00")
		frappe.set_user(self.u_a)
		self.assertEqual(EV.list_evaluations(from_date=DAY, to_date=DAY), [])


# ── exclusion from the readers ─────────────────────────────────────────────


class TestExclusion(EvaluationCase):
	def setUp(self):
		super().setUp()
		self.s = self.scout_entry(bed=1, zone=(1, 1), day=DAY, clock="08:00:00", pests=[(self.pest, "", 4)])
		self.e = self.evaluator_entry(bed=2, zone=(2, 1), day=DAY, clock="09:00:00", pests=[(self.pest, "", 40)])

	def test_the_condition_helper(self):
		self.assertEqual(evaluation_scope.sql("se"), "se.is_evaluation = 0")
		self.assertEqual(frappe.db.count("Scouting Entry", {**evaluation_scope.FILTER, "date_of_capture": DAY}), 1)
		self.assertFalse(evaluation_scope.is_evaluator("Administrator"))
		self.assertTrue(evaluation_scope.is_evaluator(self.u_eval))
		self.assertFalse(evaluation_scope.is_evaluator(self.u_a))

	def test_heatmap_reader(self):
		from upande_scp.serverscripts.scouting.get_heatmap_data import getHeatmapData

		names = {e["name"] for e in getHeatmapData(DAY, GH)["scouting_entries"]}
		self.assertEqual(names, {self.s.name})

	def test_dashboard_aggregates_where(self):
		_overview = importlib.import_module("upande_scp.serverscripts.dashboard_aggregates._overview")
		from upande_scp.serverscripts.dashboard_aggregates._common import parent_filter_conditions

		where, params = parent_filter_conditions(DAY, DAY, CROP, [GH])
		names = frappe.db.sql_list(f"SELECT se.name FROM `tabScouting Entry` se WHERE {where}", params)
		self.assertEqual(names, [self.s.name])
		obs = _overview._observation_rows(where, params)
		self.assertEqual({o["name"] for o in obs}, {self.s.name})
		self.assertEqual(sum(o["count"] or 0 for o in obs), 4)

	def test_scout_ranking_and_kpis_never_count_the_evaluator(self):
		_overview = importlib.import_module("upande_scp.serverscripts.dashboard_aggregates._overview")
		from upande_scp.serverscripts.dashboard_aggregates._common import parent_filter_conditions

		where, params = parent_filter_conditions(DAY, DAY, CROP, [GH])
		self.assertEqual(_overview._kpis(where, params)["totalScouts"], 1)
		self.assertEqual(_overview._private_sets(where, params, [])["scouts"], [self.scout_a])

	def test_alert_readers(self):
		_prevalence_rows = importlib.import_module("upande_scp.serverscripts.dashboard_aggregates._prevalence_rows")
		from upande_scp.serverscripts.dashboard_aggregates._common import parent_filter_conditions

		where, params = parent_filter_conditions(DAY, DAY, CROP, [GH])
		rows = _prevalence_rows._fetch_infested(where, params, ("pest",))
		self.assertEqual(sum(r[-1] for r in rows), 4)  # the 40 the evaluator counted never reaches an alert

	def test_scout_greeting_reader(self):
		from frappe.utils import getdate

		from upande_scp.serverscripts.scouts import greeting

		self.assertEqual(greeting._window_rows(self.eval_emp, getdate(DAY)), ())
		self.assertEqual(sum(n for _d, _g, n in greeting._window_rows(self.scout_a, getdate(DAY))), 1)

	def test_complete_entries_sync_reader(self):
		from upande_scp.serverscripts.scouting import get_complete_scouting_entries as G

		src = open(G.__file__).read()
		self.assertGreaterEqual(src.count("is_evaluation"), 3)
