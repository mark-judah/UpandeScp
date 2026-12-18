"""Zero tolerance: the per-crop flag, the photo it requires (handset contract and
server refusal), the alert that carries the photo, and the settings round trip.

DB tests; everything rolls back, nothing is mailed (``frappe.sendmail`` is patched)."""
import unittest
from unittest.mock import patch

import frappe

from upande_scp.serverscripts.scouting import capture_settings as CS
from upande_scp.serverscripts.scouting import zero_tolerance as Z
from upande_scp.serverscripts.tests.test_pest_confirmation import PestConfirmationCase

CROP = "Rose"


class ZeroToleranceCase(PestConfirmationCase):
    def setUp(self):
        super().setUp()
        self.filter = self.mark(self.pest, 1)
        self.mark(self.other, 0)

    def mark(self, pest, value):
        name = frappe.db.get_value("Pest Filter", {"crop_scouted": CROP, "pest": pest})
        if not name:
            doc = frappe.get_doc({"doctype": "Pest Filter", "crop_scouted": CROP, "pest": pest})
            doc.insert(ignore_permissions=True)
            name = doc.name
        frappe.db.set_value("Pest Filter", name, Z.FLAG, value)
        return name

    def entry(self, tag, rows, **extra):
        """Sync an entry through the real endpoint; returns the raw first result."""
        from types import SimpleNamespace
        from upande_scp.serverscripts.mobile import create_scouting_entry as CSE

        body = {
            "client_id": f"{CROP}-zt|{tag}", "scouts_name": self.user, "greenhouse": self.gh, "bed": self.bed,
            "latitude": "-0.1", "longitude": "35.1", "accuracy": 3, "crop_scouted": CROP,
            "date_of_capture": "2026-06-01", "time_of_capture": "08:00:00",
            "pests_scouting_entry": rows, **extra,
        }
        frappe.local.request = SimpleNamespace(get_json=lambda: body)
        frappe.local.response = frappe._dict()
        with patch.object(CSE, "get_zone_from_coordinates",
                          return_value=(self.zone, 0.9, {"distance": "0.1", "buffer": "0.5", "fallback": False})):
            CSE.createScoutingEntry()
        return frappe.local.response["data"][0]

    def find(self, count=1):
        return [{"pest": self.pest, "stage": "Adult", "count": count}]


class TestFlag(ZeroToleranceCase):
    def test_schema_has_the_flag_on_both_filters(self):
        for dt in ("Pest Filter", "Disease Filter"):
            self.assertEqual(frappe.get_meta(dt).get_field(Z.FLAG).fieldtype, "Check")

    def test_flagged_is_per_crop_and_per_pest(self):
        got = Z.flagged(CROP)
        self.assertIn(self.pest, got["pest"])
        self.assertNotIn(self.other, got["pest"])
        self.assertEqual(Z.flagged("No Such Crop"), {"pest": set(), "disease": set()})

    def test_the_handset_payload_carries_the_crops_names(self):
        self.assertIn(self.pest, CS.as_payload(CROP)["zero_tolerance"]["pests"])
        self.assertNotIn(self.other, CS.as_payload(CROP)["zero_tolerance"]["pests"])
        self.assertEqual(CS.as_payload(None)["zero_tolerance"], {"pests": [], "diseases": []})


class TestRefusal(ZeroToleranceCase):
    def test_flagged_find_without_a_declared_photo_is_refused_when_the_app_enforced_it(self):
        res = self.entry("no-photo", self.find(), photo_subjects=[], zt_enforced=[self.pest])
        self.assertEqual(res["status"], "error")
        self.assertEqual(res["code"], "zero_tolerance_photo_required")
        self.assertFalse(res["retry"])
        self.assertIn(self.pest, res["message"])
        self.assertFalse(frappe.db.exists("Scouting Entry Metadata", {"client_id": f"{CROP}-zt|no-photo"}))

    def test_flagged_find_with_a_declared_photo_is_accepted_and_opens_an_alert(self):
        res = self.entry("photo", self.find(), photo_subjects=[self.pest], zt_enforced=[self.pest])
        self.assertEqual(res["status"], "success")
        alert = frappe.get_doc(Z.DOCTYPE, {"scouting_entry": res["name"]})
        self.assertEqual((alert.observation, alert.status, alert.kind), (self.pest, Z.AWAITING, "Pest"))
        self.assertEqual(alert.crop, CROP)

    def test_a_pest_not_flagged_is_unaffected(self):
        res = self.entry("other", [{"pest": self.other, "stage": "Adult", "count": 4}],
                         photo_subjects=[], zt_enforced=[self.pest])
        self.assertEqual(res["status"], "success")
        self.assertFalse(frappe.db.exists(Z.DOCTYPE, {"scouting_entry": res["name"]}))

    def test_a_zero_count_is_not_a_find(self):
        res = self.entry("zero", self.find(0), photo_subjects=[], zt_enforced=[self.pest])
        self.assertEqual(res["status"], "success")
        self.assertFalse(frappe.db.exists(Z.DOCTYPE, {"scouting_entry": res["name"]}))

    def test_offline_queue_from_an_older_app_is_accepted_not_lost(self):
        res = self.entry("old-app", self.find())  # no declaration at all
        self.assertEqual(res["status"], "success")
        self.assertEqual(frappe.db.get_value(Z.DOCTYPE, {"scouting_entry": res["name"]}, "status"), Z.AWAITING)

    def test_a_flag_newer_than_the_handsets_cache_is_accepted_not_lost(self):
        res = self.entry("stale", self.find(), photo_subjects=[], zt_enforced=[])
        self.assertEqual(res["status"], "success")

    def test_the_flag_off_means_no_requirement_even_if_the_app_still_enforces(self):
        self.mark(self.pest, 0)
        res = self.entry("off", self.find(), photo_subjects=[], zt_enforced=[self.pest])
        self.assertEqual(res["status"], "success")
        self.assertFalse(frappe.db.exists(Z.DOCTYPE, {"scouting_entry": res["name"]}))

    def test_an_evaluators_entry_carries_no_duty(self):
        with patch("upande_scp.serverscripts.common.evaluation_scope.is_evaluator", return_value=True), \
                patch("upande_scp.serverscripts.scouting.evaluation.is_evaluator", return_value=True):
            res = self.entry("eval", self.find(), photo_subjects=[], zt_enforced=[self.pest])
        self.assertEqual(res["status"], "success")
        self.assertFalse(frappe.db.exists(Z.DOCTYPE, {"scouting_entry": res["name"]}))

    def test_a_resend_does_not_open_a_second_alert(self):
        first = self.entry("dup", self.find(), photo_subjects=[self.pest], zt_enforced=[self.pest])
        again = self.entry("dup", self.find(), photo_subjects=[self.pest], zt_enforced=[self.pest])
        self.assertEqual(again["status"], "duplicate")
        self.assertEqual(frappe.db.count(Z.DOCTYPE, {"scouting_entry": first["name"]}), 1)


class TestAlert(ZeroToleranceCase):
    def test_the_photo_sends_an_instant_alert_that_carries_it(self):
        res = self.entry("alert", self.find(2), photo_subjects=[self.pest], zt_enforced=[self.pest])
        self.photo("alert", client_id=f"{CROP}-zt|alert", pest=self.pest, stage="Adult", observation_kind="pest")
        # the upload's own client id is the entry's: the alert for it went out with the picture
        alert = frappe.get_doc(Z.DOCTYPE, {"scouting_entry": res["name"]})
        self.assertEqual(alert.status, Z.WITH_PHOTO)
        self.assertTrue(alert.photo)
        zt_mail = [c for c in self.sendmail.call_args_list if "ZERO TOLERANCE" in c.kwargs.get("subject", "")]
        self.assertEqual(len(zt_mail), 1)
        self.assertIn(self.pest, zt_mail[0].kwargs["subject"])
        self.assertIn(alert.photo, zt_mail[0].kwargs["message"])
        self.assertIn("mgr@example.com", zt_mail[0].kwargs["recipients"])

    def test_no_photo_within_the_grace_sends_without_one_then_a_follow_up_with_it(self):
        res = self.entry("late", self.find(), photo_subjects=[self.pest], zt_enforced=[self.pest])
        name = frappe.db.get_value(Z.DOCTYPE, {"scouting_entry": res["name"]})
        self.assertEqual(Z.sweep()["sent"], 0)  # still inside the grace
        frappe.db.set_value(Z.DOCTYPE, name, "creation", frappe.utils.add_to_date(None, minutes=-30))
        self.assertEqual(Z.sweep()["sent"], 1)
        self.assertEqual(frappe.db.get_value(Z.DOCTYPE, name, "status"), Z.WITHOUT_PHOTO)
        first = self.sendmail.call_args_list[-1].kwargs
        self.assertIn("None attached", first["message"])
        self.photo("late", client_id=f"{CROP}-zt|late", pest=self.pest, stage="Adult", observation_kind="pest")
        self.assertEqual(frappe.db.get_value(Z.DOCTYPE, name, "status"), Z.WITH_PHOTO)
        self.assertIn("Photo received", self.sendmail.call_args_list[-1].kwargs["subject"])
        self.assertEqual(Z.sweep()["sent"], 0)  # nothing left waiting

    def test_the_photo_of_an_unflagged_pest_raises_no_zero_tolerance_alert(self):
        self.entry("quiet", [{"pest": self.other, "stage": "Adult", "count": 2}])
        self.photo("quiet", client_id=f"{CROP}-zt|quiet", pest=self.other, stage="Adult", observation_kind="pest")
        self.assertFalse([c for c in self.sendmail.call_args_list
                          if "ZERO TOLERANCE" in c.kwargs.get("subject", "")])


class TestPhotosSwitchedOff(ZeroToleranceCase):
    def setUp(self):
        super().setUp()
        frappe.db.set_single_value(Z.CS.SETTINGS if hasattr(Z, "CS") else "Scouting and Crop Protection Settings",
                                   "allow_scout_photos", 0)
        frappe.db.sql("DELETE FROM tabSingles WHERE doctype=%s AND field='allow_scout_photos'",
                      "Scouting and Crop Protection Settings")
        frappe.db.sql("INSERT INTO tabSingles (doctype, field, value) VALUES (%s, 'allow_scout_photos', '0')",
                      "Scouting and Crop Protection Settings")

    def test_a_zero_tolerance_photo_is_accepted_when_photos_are_off(self):
        self.entry("off-zt", self.find(), photo_subjects=[self.pest], zt_enforced=[self.pest])
        got = self.photo("off-zt", client_id=f"{CROP}-zt|off-zt", pest=self.pest, stage="Adult", observation_kind="pest")
        self.assertEqual(got["status"], "ok")

    def test_another_pests_photo_is_still_refused_when_photos_are_off(self):
        self.entry("off-other", [{"pest": self.other, "stage": "Adult", "count": 1}])
        got = self.photo("off-other", client_id=f"{CROP}-zt|off-other", pest=self.other, stage="Adult",
                         observation_kind="pest")
        self.assertEqual(got["status"], "refused")

    def test_a_photo_before_its_entry_waits_instead_of_being_refused(self):
        got = self.photo("never", client_id=f"{CROP}-zt|never", pest=self.pest, stage="Adult", observation_kind="pest")
        self.assertEqual(got["status"], "pending")


class TestSettings(ZeroToleranceCase):
    def test_settings_list_the_crops_rows_and_save_a_change(self):
        got = Z.get_zero_tolerance_settings()
        crop = next(c for c in got["crops"] if c["crop"] == CROP)
        row = next(p for p in crop["pests"] if p["name"] == self.other)
        self.assertEqual(row["zero_tolerance"], 0)
        Z.save_zero_tolerance_settings([{"kind": "pest", "row": row["row"], "zero_tolerance": 1}])
        self.assertIn(self.other, Z.flagged(CROP)["pest"])
        Z.save_zero_tolerance_settings([{"kind": "pest", "row": row["row"], "zero_tolerance": 0}])
        self.assertNotIn(self.other, Z.flagged(CROP)["pest"])

    def test_a_route_crop_limits_the_list(self):
        got = Z.get_zero_tolerance_settings(CROP)
        self.assertEqual([c["crop"] for c in got["crops"]], [CROP])

    def test_an_unknown_row_is_refused(self):
        with self.assertRaises(frappe.ValidationError):
            Z.save_zero_tolerance_settings([{"kind": "pest", "row": "nope", "zero_tolerance": 1}])

    def test_a_scout_may_not_save(self):
        with patch.object(frappe, "get_roles", return_value=["SCP Scout"]):
            with self.assertRaises(frappe.PermissionError):
                Z.save_zero_tolerance_settings([])

    def test_endpoints_are_whitelisted(self):
        for fn in (Z.get_zero_tolerance_settings, Z.save_zero_tolerance_settings):
            self.assertIn(fn, frappe.whitelisted)


if __name__ == "__main__":
    unittest.main()
