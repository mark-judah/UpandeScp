"""Each instant sender files its notice in the event log with crop, farm and recipients."""
import json
import unittest
from types import SimpleNamespace
from unittest import mock

import frappe

from upande_scp.serverscripts.notify import events


class SenderCase(unittest.TestCase):
    def setUp(self):
        frappe.set_user("Administrator")
        self.addCleanup(frappe.db.rollback)
        for p in (mock.patch("frappe.db.commit"), mock.patch("frappe.sendmail")):
            self.__dict__.setdefault("m", []).append(p.start())
            self.addCleanup(p.stop)
        frappe.db.delete(events.DOCTYPE)

    def last(self, ntype):
        rows = frappe.get_all(events.DOCTYPE, filters={"notification_type": ntype},
                              fields=["crop", "farm", "recipients", "place", "ref_name", "instant_sent"])
        self.assertEqual(len(rows), 1, rows)
        return rows[0]


class TestReentry(SenderCase):
    def test_announce_records_one_event_per_crop_and_mails_once(self):
        from upande_scp.serverscripts.spray_plan_creator import reentry as R

        wo = SimpleNamespace(name="WO-X", owner="Administrator", get=lambda k, d=None: None)
        with mock.patch.object(R, "_recipients", return_value=(["u@x.io"], ["u@x.io"])), \
             mock.patch.object(R, "_email_for", return_value="u@x.io"), \
             mock.patch.object(R, "_send_email", return_value=["u@x.io"]) as send, \
             mock.patch.object(R.N, "notify", return_value=["u@x.io"]), \
             mock.patch("upande_scp.serverscripts.notify.events.crops_for_houses", return_value=["Rose", "Avocado"]):
            R._announce(wo, "Farm A", "Safe to re-enter", "GH 1 is safe", ["GH 1 - KR"], "reentry_cleared")
        rows = frappe.get_all(events.DOCTYPE, filters={"notification_type": "reentry_cleared"},
                              fields=["crop", "farm", "recipients", "instant_sent"], order_by="crop")
        self.assertEqual([r.crop for r in rows], ["Avocado", "Rose"])
        self.assertEqual({r.farm for r in rows}, {"Farm A"})
        self.assertEqual(json.loads(rows[0].recipients), ["u@x.io"])
        send.assert_called_once()     # Instant is on by default for re-entry: one mail, two crops

    def test_sprayed_is_not_mailed_by_default(self):
        from upande_scp.serverscripts.spray_plan_creator import reentry as R

        wo = SimpleNamespace(name="WO-X", owner="Administrator", get=lambda k, d=None: None)
        with mock.patch.object(R, "_recipients", return_value=(["u@x.io"], ["u@x.io"])), \
             mock.patch.object(R, "_email_for", return_value="u@x.io"), \
             mock.patch.object(R, "_send_email", return_value=["u@x.io"]) as send, \
             mock.patch.object(R.N, "notify", return_value=[]), \
             mock.patch("upande_scp.serverscripts.notify.events.crops_for_houses", return_value=["Rose"]):
            R._announce(wo, "Farm A", "Sprayed", "GH 1 sprayed", ["GH 1 - KR"], "sprayed")
        send.assert_not_called()
        self.assertEqual(self.last("sprayed").instant_sent, 0)


class TestThresholdAlert(SenderCase):
    def test_records_with_recipients(self):
        from upande_scp.serverscripts.scouting import thresholds_check as TC

        finding = {"crop": "Rose", "warehouse": "GH 1 - KR", "observation": "Mites", "iso_week": "2026-W50",
                   "stage": "", "value": 40.0, "unit": "%"}
        with mock.patch("upande_scp.serverscripts.notify.events.emails_for_users", return_value=["u@x.io"]):
            TC._record_alert("SA-1", finding, "Alarming", ["u@x.io"], "subj", "body", None)
        row = self.last("threshold_alert")
        self.assertEqual((row.crop, row.ref_name, row.place), ("Rose", "SA-1", "GH 1 - KR"))
        self.assertEqual(json.loads(row.recipients), ["u@x.io"])


class TestCondensation(SenderCase):
    def test_records_and_mails_nothing_by_default_hourly(self):
        from upande_scp.serverscripts.common import condensation as C

        alert = SimpleNamespace(name="CA-1", min_spread=1.5)
        run = {"hours": 3.0, "start": __import__("datetime").datetime(2026, 12, 10, 1), "end": __import__("datetime").datetime(2026, 12, 10, 4), "max_rh": 97}
        with mock.patch("upande_scp.serverscripts.scouting.cumulative_per_ha.recipients_for_farm", return_value=["u@x.io"]), \
             mock.patch.object(C, "scout_users", return_value=[]), \
             mock.patch("upande_scp.serverscripts.notify.events.crops_for_houses", return_value=["Rose"]):
            C._notify(alert, None, "GH 1 - KR", run)
        row = self.last("condensation")
        self.assertEqual((row.crop, row.place, row.instant_sent), ("Rose", "GH 1", 0))
        self.assertEqual(json.loads(row.recipients), ["u@x.io"])
        frappe.sendmail.assert_not_called()


class TestPestMail(SenderCase):
    def test_verification_request_records_and_mails_instantly(self):
        from upande_scp.serverscripts.scouting import pest_mail as P

        doc = SimpleNamespace(scouting_entry="SCE-1", pest="Mites", stage="", features=[], scout_name="S", lab_notes="",
                              name="PC-1", get=lambda k, d=None: d)
        place = {"warehouse": "GH 1 - KR", "farm": "Farm A", "crop_scouted": "Rose"}
        with mock.patch.object(P, "place_of", return_value=place), \
             mock.patch.object(P, "recipients_for", return_value=["u@x.io"]), \
             mock.patch.object(P, "file_attachments", return_value=[]), \
             mock.patch.object(P, "_send") as send, \
             mock.patch("upande_scp.serverscripts.notify.events.crop_of_entry", return_value="Rose"):
            self.assertTrue(P.send_verification_request(doc, []))
        send.assert_called_once()
        row = self.last("lab_confirmation")
        self.assertEqual((row.crop, row.farm, row.instant_sent), ("Rose", "Farm A", 1))
