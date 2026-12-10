"""Notification levels settings endpoints. Validation is pure; the round trip
needs the site (and the ``notification_levels`` child table, migrated by the core work)."""
import unittest

import frappe

from upande_scp.serverscripts.notify import levels as L
from upande_scp.serverscripts.notify import settings_api as S


def row(t="sprayed", **kw):
    return {"notification_type": t, **kw}


class TestValidation(unittest.TestCase):
    def bad(self, **kw):
        with self.assertRaises(Exception):
            S.clean_rows([row(**kw)])

    def test_rejects_bad_input(self):
        self.bad(daily_time="25:00")
        self.bad(weekly_time="7:00")
        self.bad(weekly_day="Funday")
        self.bad(monthly_day="29")
        self.bad(monthly_day="0")
        with self.assertRaises(Exception):
            S.clean_rows([row("nope")])
        with self.assertRaises(Exception):
            S.clean_rows([row(), row()])

    def test_accepts_good_input_and_fills_defaults(self):
        out = S.clean_rows([row("per_ha_alert", weekly_day="Friday", monthly_day="last", daily_time="06:30")])
        self.assertEqual(out[0]["weekly_day"], "Friday")
        self.assertEqual(out[0]["monthly_day"], "last")
        self.assertEqual(out[0]["daily_time"], "06:30")
        self.assertEqual(out[0]["weekly"], 1)  # the type's default carries through


class TestRoundTrip(unittest.TestCase):
    def setUp(self):
        frappe.set_user("Administrator")
        if not frappe.db.table_exists(L.CHILD):
            self.skipTest("notification_levels child table not migrated yet")

    def test_save_then_get(self):
        crops = frappe.get_all("Crop Scouted", pluck="name", limit=2)
        if len(crops) < 2:
            self.skipTest("needs two Crop Scouted records")
        crop, other_crop = crops
        try:
            rows = S.get_levels(crop)
            self.assertEqual([r["notification_type"] for r in rows], list(L.TYPES))
            rows[2].update(instant=1, daily=0)
            saved = S.save_levels(crop, [{k: v for k, v in r.items() if k != "label"} for r in rows])
            self.assertEqual(saved[2]["instant"], 1)
            self.assertEqual(saved[2]["daily"], 0)
            other = S.get_levels(other_crop)
            self.assertEqual(other[2]["daily"], L.DEFAULTS[other[2]["notification_type"]]["daily"])
        finally:
            frappe.db.rollback()
