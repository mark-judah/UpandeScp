"""Notification levels: defaults, row normalising, windows and due checks (pure), plus
the event log, instant gating, summaries and claims (site)."""
import json
import unittest
from datetime import datetime, timedelta
from unittest import mock

import frappe

from upande_scp.serverscripts.notify import digest, events, levels as L

EAT = L.EAT


def at(y, m, d, hh=0, mm=0):
    return datetime(y, m, d, hh, mm, tzinfo=EAT)


class TestDefaults(unittest.TestCase):
    def test_every_type_has_a_default_row_of_the_full_shape(self):
        for t in L.TYPES:
            self.assertEqual(set(L.DEFAULT_ROW) | {"crop", "notification_type"}, set(L.default_row("Roses", t)))

    def test_defaults_match_the_spec_table(self):
        d = L.DEFAULTS
        self.assertEqual([t for t in L.TYPES if d[t]["instant"]], ["reentry_cleared", "lab_confirmation", "zero_tolerance"])
        self.assertEqual(d["pest_photo"]["instant"], 0)
        self.assertEqual((d["sprayed"]["daily"], d["sprayed"]["daily_time"]), (1, "18:00"))
        self.assertEqual((d["condensation"]["hourly"], d["condensation"]["daily"]), (1, 0))
        for t in ("pest_photo", "unidentified_photo"):
            self.assertEqual((d[t]["daily"], d[t]["daily_time"]), (1, "17:00"))
        for t in ("per_ha_alert", "threshold_alert"):
            self.assertEqual((d[t]["weekly"], d[t]["weekly_day"], d[t]["weekly_time"], d[t]["daily"]), (1, "Monday", "07:00", 0))
        for t in L.TYPES:
            self.assertEqual((d[t]["email"], d[t]["text"], d[t]["whatsapp"], d[t]["monthly"]), (1, 0, 0, 0))

    def test_normalise_cleans_junk_and_takes_defaults(self):
        r = L.normalise({"daily": "1", "daily_time": "25:99", "weekly_day": "Funday", "monthly_day": "31"}, "sprayed", "Roses")
        self.assertEqual((r["daily"], r["daily_time"], r["weekly_day"], r["monthly_day"]), (1, "18:00", "Monday", "1"))
        self.assertEqual(L.normalise({"monthly_day": "LAST"}, "sprayed")["monthly_day"], "last")
        self.assertEqual(L.normalise({"monthly_day": 28}, "sprayed")["monthly_day"], "28")

    def test_time_values_from_a_time_column(self):
        self.assertEqual(L.parse_time(timedelta(hours=7, minutes=5)), "07:05")
        self.assertEqual(L.parse_time("17:30:00"), "17:30")


class TestWindows(unittest.TestCase):
    def test_first_send_looks_back_one_period(self):
        now = at(2026, 12, 14, 7, 0)
        self.assertEqual(L.window("hourly", None, now)[0], at(2026, 12, 14, 6, 0))
        self.assertEqual(L.window("daily", None, now)[0], at(2026, 12, 13, 7, 0))
        self.assertEqual(L.window("weekly", None, now)[0], at(2026, 12, 7, 7, 0))
        self.assertEqual(L.window("monthly", None, now)[0], at(2026, 11, 14, 7, 0))

    def test_monthly_lookback_clamps_a_short_month(self):
        self.assertEqual(L.window("monthly", None, at(2026, 3, 31, 7))[0], at(2026, 2, 28, 7))

    def test_window_runs_since_the_last_send_and_ends_now(self):
        now = at(2026, 12, 14, 7)
        last = at(2026, 12, 12, 7)
        self.assertEqual(L.window("daily", last, now), (last, now))
        self.assertEqual(L.window("daily", last.replace(tzinfo=None), now), (last, now))   # naive = EAT

    def test_a_last_send_in_the_future_falls_back_to_a_period(self):
        now = at(2026, 12, 14, 7)
        self.assertEqual(L.window("daily", now + timedelta(hours=3), now)[0], now - timedelta(days=1))


class TestDue(unittest.TestCase):
    def row(self, **kw):
        return L.normalise({"instant": 0, **kw}, "sprayed", "Roses")

    def test_daily_sends_at_its_time_once_a_day(self):
        r = self.row(daily=1, daily_time="18:00")
        self.assertTrue(L.due(r, "daily", None, at(2026, 12, 10, 18, 10)))
        self.assertFalse(L.due(r, "daily", None, at(2026, 12, 10, 17, 50)))
        self.assertFalse(L.due(r, "daily", at(2026, 12, 10, 18, 0), at(2026, 12, 10, 18, 15)))
        self.assertFalse(L.due(r, "daily", None, at(2026, 12, 10, 20, 30)))   # past grace

    def test_weekly_on_its_weekday(self):
        r = self.row(weekly=1, weekly_day="Monday", weekly_time="07:00")
        self.assertTrue(L.due(r, "weekly", None, at(2026, 12, 14, 7, 5)))     # a Monday
        self.assertFalse(L.due(r, "weekly", None, at(2026, 12, 15, 7, 5)))

    def test_monthly_day_and_last(self):
        r = self.row(monthly=1, monthly_day="15", monthly_time="08:00")
        self.assertTrue(L.due(r, "monthly", None, at(2026, 12, 15, 8, 0)))
        self.assertFalse(L.due(r, "monthly", None, at(2026, 12, 14, 8, 0)))
        last = self.row(monthly=1, monthly_day="last", monthly_time="08:00")
        self.assertTrue(L.due(last, "monthly", None, at(2026, 2, 28, 8, 0)))
        self.assertTrue(L.due(last, "monthly", None, at(2026, 12, 31, 8, 0)))
        self.assertFalse(L.due(last, "monthly", None, at(2026, 12, 30, 8, 0)))

    def test_hourly_waits_close_to_an_hour(self):
        r = self.row(hourly=1)
        self.assertTrue(L.due(r, "hourly", None, at(2026, 12, 10, 11)))
        self.assertTrue(L.due(r, "hourly", at(2026, 12, 10, 10, 0, ), at(2026, 12, 10, 10, 59)))
        self.assertFalse(L.due(r, "hourly", at(2026, 12, 10, 10, 30), at(2026, 12, 10, 11, 0)))

    def test_an_unticked_level_or_email_off_is_never_due(self):
        self.assertFalse(L.due(self.row(daily=0), "daily", None, at(2026, 12, 10, 18, 5)))
        self.assertFalse(L.due(self.row(daily=1, email=0), "daily", None, at(2026, 12, 10, 18, 5)))


class TestFigures(unittest.TestCase):
    def test_status(self):
        self.assertEqual(digest.figure_status(10, 10), "above")
        self.assertEqual(digest.figure_status(8, 10), "near")
        self.assertEqual(digest.figure_status(2, 10), "below")
        self.assertEqual(digest.figure_status(None, 10), "none")
        self.assertEqual(digest.figure_status(5, 0), "none")


# ── site ────────────────────────────────────────────────────────────────────

CROP = "Rose"


class SiteCase(unittest.TestCase):
    def setUp(self):
        frappe.set_user("Administrator")
        if not frappe.db.exists("Crop Scouted", CROP):
            self.skipTest("no Rose crop on this site")
        self.addCleanup(frappe.db.rollback)
        for p in (mock.patch("frappe.db.commit"),):
            p.start()
            self.addCleanup(p.stop)
        frappe.db.delete(events.DOCTYPE)
        frappe.db.sql("DELETE FROM `tabSCP Notification Level`")
        frappe.db.set_single_value(levels_settings(), "notification_last_sent", "{}")
        self.sent = []

    def tick(self, ntype, **cols):
        doc = frappe.get_doc(levels_settings(), levels_settings())
        doc.append("notification_levels", {"crop": CROP, "notification_type": ntype, **cols})
        doc.flags.ignore_permissions = True
        doc.flags.ignore_mandatory = True
        doc.save()


def levels_settings():
    return L.SETTINGS


class TestRecord(SiteCase):
    def rec(self, ntype="sprayed", **kw):
        return events.record(ntype, CROP, title="t", farm=None, place="GH 1", recipients=["a@x.io"],
                             send_instant=lambda: self.sent.append(ntype), **kw)

    def test_default_off_instant_writes_a_row_and_sends_nothing(self):
        res = self.rec("sprayed")
        self.assertEqual(self.sent, [])
        self.assertEqual(frappe.db.get_value(events.DOCTYPE, res["name"], "instant_sent"), 0)

    def test_instant_default_on_sends_and_marks(self):
        res = self.rec("reentry_cleared")
        self.assertEqual(self.sent, ["reentry_cleared"])
        self.assertEqual(frappe.db.get_value(events.DOCTYPE, res["name"], "instant_sent"), 1)

    def test_ticking_instant_for_the_crop_sends(self):
        self.tick("sprayed", instant=1, email=1)
        self.rec("sprayed")
        self.assertEqual(self.sent, ["sprayed"])

    def test_a_failing_instant_leaves_instant_sent_zero_and_the_event_stays(self):
        def boom():
            raise RuntimeError("smtp down")
        with mock.patch("frappe.log_error"):
            res = events.record("reentry_cleared", CROP, title="t", recipients=["a@x.io"], send_instant=boom)
        self.assertEqual(frappe.db.get_value(events.DOCTYPE, res["name"], "instant_sent"), 0)

    def test_stores_crop_recipients_and_payload(self):
        res = events.record("sprayed", CROP, title="t", recipients=["b@x.io", "a@x.io", "a@x.io"], payload={"k": 1})
        row = frappe.db.get_value(events.DOCTYPE, res["name"], ["crop", "recipients", "payload"], as_dict=True)
        self.assertEqual(row.crop, CROP)
        self.assertEqual(json.loads(row.recipients), ["a@x.io", "b@x.io"])
        self.assertEqual(json.loads(row.payload), {"k": 1})

    def test_no_crop_still_sends_as_before(self):
        events.record("sprayed", None, title="t", send_instant=lambda: self.sent.append("x"))
        self.assertEqual(self.sent, ["x"])

    def test_unknown_type_is_refused(self):
        with self.assertRaises(ValueError):
            events.record("nope", CROP, title="t")


class TestSummaries(SiteCase):
    def setUp(self):
        super().setUp()
        self.mails = []
        for p in (
            mock.patch.object(digest, "_render", side_effect=self._render),
            mock.patch("frappe.sendmail", side_effect=lambda **kw: self.mails.append(kw)),
            mock.patch.object(digest, "enabled_emails", side_effect=lambda a: set(a) - {"gone@x.io"}),
            mock.patch.object(digest, "week_figures", return_value=[]),
        ):
            p.start()
            self.addCleanup(p.stop)
        self.renders = []

    def _render(self, **kw):
        self.renders.append(kw)
        return f"subj {kw['level']}", "<p>x</p>"

    def ev(self, ntype, when, recipients=("a@x.io",), instant=0):
        name = events.record(ntype, CROP, title=f"{ntype} {when}", place="GH 1", recipients=list(recipients),
                             occurred_at=when.replace(tzinfo=None))["name"]
        frappe.db.set_value(events.DOCTYPE, name, "instant_sent", instant)
        return name

    def test_hourly_one_email_per_person_with_a_section_per_type(self):
        self.tick("sprayed", hourly=1)
        self.ev("sprayed", at(2026, 12, 10, 10, 20))
        self.ev("sprayed", at(2026, 12, 10, 10, 40), recipients=("a@x.io", "b@x.io"))
        self.ev("condensation", at(2026, 12, 10, 10, 30))      # condensation defaults to hourly
        done = digest.send_level("hourly", at(2026, 12, 10, 11, 0), crops=[CROP])
        self.assertEqual(sorted(done), [f"{CROP}|condensation|hourly", f"{CROP}|sprayed|hourly"])
        self.assertEqual(sorted(m["recipients"][0] for m in self.mails), ["a@x.io", "b@x.io"])
        a = next(r for r in self.renders if r["recipient"] == "a@x.io")
        self.assertEqual([s["type"] for s in a["sections"]], ["sprayed", "condensation"])
        self.assertEqual(len(a["sections"][0]["events"]), 2)

    def test_hourly_with_no_events_sends_nothing(self):
        self.tick("sprayed", hourly=1)
        digest.send_level("hourly", at(2026, 12, 10, 11, 0), crops=[CROP])
        self.assertEqual(self.mails, [])

    def test_a_claimed_daily_slot_is_not_sent_twice(self):
        self.ev("sprayed", at(2026, 12, 10, 12, 0))
        now = at(2026, 12, 10, 18, 5)
        self.assertIn(f"{CROP}|sprayed|daily", digest.send_level("daily", now, crops=[CROP]))
        self.assertEqual(len(self.mails), 1)
        # (commit is mocked here, so a not-due rollback can undo other types' stamps; sprayed is the one under test)
        self.assertNotIn(f"{CROP}|sprayed|daily", digest.send_level("daily", at(2026, 12, 10, 18, 20), crops=[CROP]))
        self.assertEqual(len(self.mails), 1)

    def test_a_failed_send_is_logged_and_the_slot_is_not_retried(self):
        self.ev("sprayed", at(2026, 12, 10, 12, 0))
        with mock.patch("frappe.sendmail", side_effect=RuntimeError("down")), mock.patch("frappe.log_error") as log:
            digest.send_level("daily", at(2026, 12, 10, 18, 5), crops=[CROP])
            self.assertTrue(log.called)
            digest.send_level("daily", at(2026, 12, 10, 18, 20), crops=[CROP])
        self.assertEqual(self.mails, [])

    def test_the_window_is_since_the_last_send(self):
        self.ev("sprayed", at(2026, 12, 9, 12, 0))
        self.ev("sprayed", at(2026, 12, 10, 12, 0))
        digest.send_level("daily", at(2026, 12, 10, 18, 5), crops=[CROP])          # first: a day back
        self.assertEqual(len(self.renders[0]["sections"][0]["events"]), 1)
        self.ev("sprayed", at(2026, 12, 11, 9, 0))
        digest.send_level("daily", at(2026, 12, 11, 18, 5), crops=[CROP])
        self.assertEqual(len(self.renders[1]["sections"][0]["events"]), 1)

    def test_already_sent_instants_are_included_and_marked(self):
        self.ev("sprayed", at(2026, 12, 10, 12, 0), instant=1)
        self.ev("sprayed", at(2026, 12, 10, 13, 0), instant=0)
        digest.send_level("daily", at(2026, 12, 10, 18, 5), crops=[CROP])
        self.assertEqual([e["already_sent"] for e in self.renders[0]["sections"][0]["events"]], [True, False])

    def test_a_switched_off_lower_level_does_not_remove_events_from_a_higher_one(self):
        # sprayed: instant off, hourly off (defaults), weekly on
        self.tick("sprayed", weekly=1, weekly_day="Monday", weekly_time="07:00", daily=0)
        self.ev("sprayed", at(2026, 12, 9, 12, 0))
        digest.send_level("weekly", at(2026, 12, 14, 7, 5), crops=[CROP])
        self.assertEqual(len(self.renders[0]["sections"][0]["events"]), 1)

    def test_a_disabled_user_is_dropped_and_others_kept(self):
        self.ev("sprayed", at(2026, 12, 10, 12, 0), recipients=("gone@x.io", "a@x.io"))
        digest.send_level("daily", at(2026, 12, 10, 18, 5), crops=[CROP])
        self.assertEqual([m["recipients"] for m in self.mails], [["a@x.io"]])

    def test_the_week_figures_ride_on_one_section_only(self):
        figs = [{"block": "B1", "farm": "F", "observation": "Mites", "per_ha": 9, "threshold_per_ha": 10, "status": "near"}]
        self.ev("per_ha_alert", at(2026, 12, 9, 12, 0))
        self.ev("threshold_alert", at(2026, 12, 9, 13, 0))
        with mock.patch.object(digest, "week_figures", return_value=figs), \
                mock.patch.object(digest, "week_report", return_value=None):
            digest.send_level("weekly", at(2026, 12, 14, 7, 5), crops=[CROP])
        secs = self.renders[0]["sections"]
        self.assertEqual([(s["type"], bool(s["figures"])) for s in secs], [("per_ha_alert", True), ("threshold_alert", False)])


    def test_the_weekly_report_goes_to_the_farm_with_no_alert_that_week(self):
        figs = [{"block": "B1", "farm": "F", "observation": "Mites", "per_ha": 0.4, "threshold_per_ha": 1, "status": "below"}]
        with mock.patch.object(digest, "week_figures", return_value=figs), \
                mock.patch.object(digest, "week_report", return_value={"farm": "F"}), \
                mock.patch.object(digest, "farm_recipients", return_value={"m@x.io": {"F"}}), \
                mock.patch("frappe.db.get_value", return_value=None):
            digest.send_level("weekly", at(2026, 12, 14, 7, 5), crops=[CROP])
        self.assertEqual([m["recipients"] for m in self.mails], [["m@x.io"]])
        secs = self.renders[0]["sections"]
        self.assertEqual([(s["type"], s["events"], bool(s.get("report"))) for s in secs], [("per_ha_alert", [], True)])

    def test_no_figures_and_no_alerts_sends_nothing_weekly(self):
        digest.send_level("weekly", at(2026, 12, 14, 7, 5), crops=[CROP])
        self.assertEqual(self.mails, [])

class TestRetention(SiteCase):
    def test_events_older_than_400_days_are_deleted(self):
        now = datetime(2026, 12, 10, 12, 0)
        old = events.record("sprayed", CROP, title="old", occurred_at=now - timedelta(days=401))["name"]
        new = events.record("sprayed", CROP, title="new", occurred_at=now - timedelta(days=399))["name"]
        events.purge_old(now)
        self.assertFalse(frappe.db.exists(events.DOCTYPE, old))
        self.assertTrue(frappe.db.exists(events.DOCTYPE, new))
