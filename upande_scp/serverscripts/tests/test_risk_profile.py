"""Greenhouse risk profile: the sheet's arithmetic, the derived parameters, manual scores,
recipient scoping by company and crop, and the workbook / PDF.

Integration tests run on the site's data and roll back every write; mail is mocked.
"""
import io
import unittest
from datetime import date
from unittest import mock

import frappe

from upande_scp.serverscripts.common import crop_scope
from upande_scp.serverscripts.reports import scheduled_reports as SR
from upande_scp.serverscripts.risk import data as D
from upande_scp.serverscripts.risk import render as R
from upande_scp.serverscripts.risk import report as RP
from upande_scp.serverscripts.risk import scoring as S
from upande_scp.serverscripts.risk import seed

# The farm's "GH Risk Profiling - Yr 2026" sheet: (weight, [GH 1, GH 2, GH 3, GH 4] as entered).
# The location row is blank on the sheet (None = not assessed).
SHEET = [
    (7, [7, 0, 7, 7]), (7, [0, 0, 7, 0]), (5, [0, 1, 1, 0]), (1, [1, 1, 1, 0]), (1, [0, 1, 1, 0]),
    (7, [1, 0, 7, 0]), (1, [0, 0, 1, 0]), (5, [None] * 4), (1, [1, 0, 1, 0]), (1, [1, 0, 1, 0]),
    (7, [0, 0, 7, 0]), (7, [0, 0, 7, 0]), (7, [1, 0, 7, 0]), (7, [1, 0, 7, 0]),
]


class TestSheetArithmetic(unittest.TestCase):
    def test_total_risk_score_is_the_sum_of_the_columns(self):
        totals = [S.total(col[i] for _, col in SHEET if col[i] is not None) for i in range(4)]
        self.assertEqual(totals, [13, 3, 55, 7])  # =SUM(D5:D18) .. =SUM(G5:G18)

    def test_bands_on_the_sheets_totals(self):
        self.assertEqual([S.band(t) for t in (13, 3, 55, 7)], [S.HIGH, S.LOW, S.HIGH, S.HIGH])
        self.assertEqual([S.band(t) for t in (0, 3, 4, 6, 7)], [S.LOW, S.LOW, S.MEDIUM, S.MEDIUM, S.HIGH])

    def test_farm_score_is_the_sum_of_the_row_averages(self):
        cols = [[v if v is None else float(v) for v in col] for _, col in SHEET]
        self.assertAlmostEqual(S.farm_score(cols), 19.5)  # =SUM(X5:X18) of the AVERAGE(D:W) cells
        self.assertIsNone(S.farm_average([None] * 4))  # the blank location row: not a #DIV/0!

    def test_a_parameter_scores_its_weight_at_the_threshold(self):
        self.assertEqual(S.points(0, 7), 0)
        self.assertEqual(S.points(1, 7), 7)
        self.assertEqual(S.points(40, 5), 5)  # "1>= = 5": any count at or above 1
        self.assertEqual(S.points(None, 7), 0)  # not assessed
        self.assertEqual(S.points(3, 2, threshold=5), 0)
        self.assertEqual(S.points(0.2, 2, threshold=0), 2)  # threshold 0 = any value above zero

    def test_max_ten_note_is_available_as_a_scaled_basis(self):
        self.assertEqual(S.scaled(55, 64), 8.6)
        self.assertEqual(S.band_of_total(55, 64, S.BASIS_SCALED), S.HIGH)
        self.assertEqual(S.band_of_total(13, 64, S.BASIS_SCALED), S.LOW)  # 2.0 of 10
        self.assertEqual(S.band_of_total(13, 64, S.BASIS_POINTS), S.HIGH)  # the sheet as it stands

    def test_seeded_weights_total_the_sheets_64(self):
        self.assertEqual(sum(w for _, _, _, _, w, _ in seed.SHEET), 64)
        self.assertEqual(len(seed.SHEET), 14)

    def test_numbering_groups_integrity_a_b_c(self):
        params = [{"group": "G"}, {"group": "G"}, {"group": "G"}, {"group": ""}, {"group": ""}]
        self.assertEqual(D.numbering(params), [("1", "a)"), ("", "b)"), ("", "c)"), ("2", ""), ("3", "")])

    def test_week_helpers(self):
        self.assertEqual(D.week_range(2026, 42), (date(2026, 10, 12), date(2026, 10, 18)))
        self.assertEqual(D.parse_week("2026-W07"), (2026, 7))
        self.assertEqual(D.short_label("Karen GH 01 - KR"), "GH 01")


class RiskCase(unittest.TestCase):
    def setUp(self):
        frappe.set_user("Administrator")
        self.addCleanup(frappe.db.rollback)
        crop_scope.clear_cache()
        if not frappe.db.exists("Crop Scouted", "Rose"):
            self.skipTest("no Rose crop")
        seed.seed_profile("Rose")
        self.profile = seed.PROFILE_NAME
        self.farm = "Torongo"
        self.houses = [g["name"] for g in D.greenhouses(self.farm)]
        if not self.houses:
            self.skipTest("no Torongo houses")


class TestProfileAndDerived(RiskCase):
    def test_profile_is_seeded_from_the_sheet(self):
        p = D.get_profile(self.profile)
        self.assertEqual(len(p["parameters"]), 14)
        self.assertEqual((p["low_max"], p["medium_max"]), (3, 6))
        by = {x["code"]: x for x in p["parameters"]}
        self.assertEqual(by["doors"]["weight"], 7)
        self.assertEqual(by["roof"]["weight"], 5)
        self.assertEqual(by["fcm_trap_inside"]["source"], D.SRC_TRAP_IN)
        # The pest comes from a field (scientific name), not a hard-coded common name.
        self.assertEqual(frappe.db.get_value("Pest", p["target_pest"], "scientific_name"), seed.FCM_SCIENTIFIC)

    def test_seeding_twice_changes_nothing(self):
        self.assertIsNone(seed.seed_profile("Rose"))

    def test_trap_catches_match_an_independent_count(self):
        start, end = date(2026, 10, 12), date(2026, 10, 18)
        pest = D.get_profile(self.profile)["target_pest"]
        for loc in ("Indoor", "Outdoor"):
            got = D.trap_catches(pest, self.farm, start, end, loc)
            want = frappe.db.sql(
                """SELECT COALESCE(NULLIF(t.greenhouse,''), se.greenhouse), SUM(tse.count)
                     FROM `tabTrap Scouting Entry` tse JOIN `tabScouting Entry` se ON se.name = tse.parent
                     JOIN `tabTrap` t ON t.name = tse.trap
                    WHERE tse.pest=%s AND se.is_evaluation=0 AND se.date_of_capture BETWEEN %s AND %s
                      AND t.farm=%s AND COALESCE(NULLIF(tse.location,''), t.location) = %s
                    GROUP BY 1""", (pest, start, end, self.farm, loc))
            self.assertEqual(got, {g: float(n) for g, n in want if g})

    def test_grid_scores_derived_rows_and_leaves_manual_unassessed(self):
        g = D.build_grid(self.profile, self.farm, 2026, 42)
        self.assertEqual([x["name"] for x in g["greenhouses"]], self.houses)
        rows = {r["code"]: r for r in g["rows"]}
        self.assertTrue(all(c["value"] is None for c in rows["doors"]["cells"].values()))
        out = rows["fcm_trap_outside"]
        for gh, c in out["cells"].items():
            self.assertEqual(c["points"], 1.0 if c["value"] >= 1 else 0.0)
        # a house's total is the sum of its points and its band follows the total
        for gh, t in g["totals"].items():
            self.assertEqual(t["total"], sum(r["cells"][gh]["points"] for r in g["rows"]))
            self.assertEqual(t["band"], S.band(t["total"], 3, 6))
        self.assertEqual(sum(g["counts"].values()), len(self.houses))

    def test_spray_interval_uses_products_that_target_the_pest(self):
        gh, other = self.houses[0], self.houses[1]
        end = date(2026, 10, 18)
        fake = [
            {"doc": "X1", "date": date(2026, 10, 16), "location": gh, "label": "FCM Product", "source": "Logsheet", "qty": 1},
            {"doc": "X2", "date": date(2026, 10, 17), "location": other, "label": "Other Product", "source": "Logsheet", "qty": 1},
        ]
        with mock.patch.object(D, "products_targeting", return_value={"fcm product"}), \
                mock.patch("upande_scp.serverscripts.reports.spray_records_email.raw_applications", return_value=fake):
            gaps = D.days_since_spray("FCM", end)
            g = D.build_grid(self.profile, self.farm, 2026, 42)
        self.assertEqual(gaps, {gh: 2})
        cells = {r["code"]: r for r in g["rows"]}["fcm_spray_interval"]["cells"]
        self.assertEqual(cells[gh]["points"], 0.0)  # sprayed within the week
        self.assertEqual(cells[other]["points"], 1.0)  # a product not aimed at the pest does not count

    def test_manual_scores_feed_the_grid_and_clear(self):
        gh = self.houses[0]
        with mock.patch("frappe.db.commit"):
            RP.save_manual("Rose", self.farm, "2026-W42", [
                {"greenhouse": gh, "parameter": "doors", "value": 1},
                {"greenhouse": gh, "parameter": "roof", "value": 0},
            ])
        g = D.build_grid(self.profile, self.farm, 2026, 42)
        rows = {r["code"]: r for r in g["rows"]}
        self.assertEqual(rows["doors"]["cells"][gh]["points"], 7)
        self.assertEqual(rows["roof"]["cells"][gh]["points"], 0)
        self.assertEqual(g["totals"][gh]["unassessed"], 7)  # 9 manual parameters, 2 entered
        mg = RP.manual_grid("Rose", self.farm, "2026-W42")
        self.assertEqual({p["code"] for p in mg["parameters"]}, {"doors", "porch_curtains_nets", "roof", "location",
                                                                    "helicoverpa_intake", "fcm_harvest", "intake_qc",
                                                                    "grading_qc", "airport"})
        self.assertEqual(mg["greenhouses"][0]["values"]["doors"], 1.0)
        RP.save_manual("Rose", self.farm, "2026-W42", [{"greenhouse": gh, "parameter": "doors", "value": None}])
        self.assertIsNone(RP.manual_grid("Rose", self.farm, "2026-W42")["greenhouses"][0]["values"]["doors"])

    def test_manual_save_refuses_foreign_parameters(self):
        with self.assertRaises(frappe.ValidationError):
            RP.save_manual("Rose", self.farm, "2026-W42", [{"greenhouse": self.houses[0], "parameter": "nope", "value": 1}])


class TestRenderers(RiskCase):
    def test_workbook_mirrors_the_sheet(self):
        from openpyxl import load_workbook

        g = D.build_grid(self.profile, self.farm, 2026, 42)
        wb = load_workbook(io.BytesIO(R.workbook_bytes([g])))
        ws = wb[self.farm]
        self.assertIn("RISK PROFILING", ws["B1"].value.upper())
        self.assertEqual([ws.cell(3, c).value for c in (1, 2, 3)], ["Sr No", "Parameter", "Criteria"])
        self.assertEqual(ws.cell(3, 4 + len(self.houses)).value, "Farm Score")
        labels = [ws.cell(r, 2).value for r in range(4, 24)]
        self.assertIn("Doors status & functionality", labels)
        self.assertTrue(any(ws.cell(r, 3).value == "0 = 0, 1\u2265 = 7" for r in range(4, 24)))
        total_row = next(r for r in range(4, 30) if ws.cell(r, 3).value == "Total Risk Score")
        first = self.houses[0]
        self.assertEqual(ws.cell(total_row, 4).value, g["totals"][first]["total"])
        self.assertEqual(ws.cell(total_row + 1, 4).value, g["totals"][first]["band"])
        self.assertIn(self.farm[:20] + " observed", wb.sheetnames)

    def test_pdf_and_email_generate(self):
        g = D.build_grid(self.profile, self.farm, 2026, 42)
        pdf = R.pdf_bytes([g])
        self.assertTrue(pdf.startswith(b"%PDF"))
        html = R.pdf_html([g])
        self.assertIn("Poppins", html)
        self.assertNotIn("border-left", html)  # no accent strips
        mail = R.email_html([g])
        self.assertIn(self.farm, mail)
        self.assertIn("risk", mail)

    def test_download_endpoints_set_the_response(self):
        RP.download_xlsx("Rose", self.farm, "2026-W42")
        self.assertTrue(frappe.local.response.filename.endswith(".xlsx"))
        self.assertTrue(frappe.local.response.filecontent[:2] == b"PK")
        RP.download_pdf("Rose", self.farm, "2026-W42")
        self.assertTrue(frappe.local.response.filecontent.startswith(b"%PDF"))


class TestScheduleAndRecipients(unittest.TestCase):
    def setUp(self):
        frappe.set_user("Administrator")
        self.addCleanup(frappe.db.rollback)
        crop_scope.clear_cache()
        if not (frappe.db.exists("Crop Scouted", "Rose") and frappe.db.exists("Company", "Karen Roses")
                and frappe.db.exists("Company", "Kaitet Ltd.")):
            self.skipTest("needs the roses and Kaitet Ltd. companies")
        seed.seed_profile("Rose")
        self.role = "SCP General Manager"
        self.rose_user = self._person("risk.rose@example.com", "Karen Roses")
        self.avo_user = self._person("risk.avo@example.com", "Kaitet Ltd.")
        crop_scope.clear_cache()

    def _person(self, email, company):
        user = frappe.get_doc({"doctype": "User", "email": email, "first_name": email.split("@")[0], "enabled": 1,
                               "send_welcome_email": 0, "roles": [{"role": self.role}]}).insert(ignore_permissions=True)
        # Raw insert, as upande_core's test fixtures do: Employee carries site validations
        # and an after_insert script that have nothing to do with this.
        name = f"_RISK-EMP-{frappe.generate_hash(length=8)}"
        frappe.db.sql(
            """INSERT INTO `tabEmployee` (name, creation, modified, modified_by, owner, docstatus, idx,
                   employee_name, first_name, user_id, company, status, date_of_joining, date_of_birth, employee_number)
               VALUES (%(n)s, now(), now(), 'Administrator', 'Administrator', 0, 0, %(l)s, %(l)s, %(u)s, %(c)s,
                   'Active', '2020-01-01', '1990-01-01', %(n)s)""",
            {"n": name, "l": email.split("@")[0], "u": user.name, "c": company})
        return email

    def test_roses_report_goes_to_the_roses_company_only(self):
        farms = SR.report_farms("Karen Roses", "Rose")
        self.assertTrue(farms and all(frappe.db.get_value("Farm", f, "company") == "Karen Roses" for f in farms))
        got = SR.recipients("Karen Roses", "Rose", [self.role], farms)
        self.assertIn(self.rose_user, got)
        self.assertNotIn(self.avo_user, got)

    def test_other_company_and_crop_reach_nobody_for_roses(self):
        # The avocado company grows no roses: no farms, and its staff may not see Rose anyway.
        self.assertEqual(SR.report_farms("Kaitet Ltd.", "Rose"), [])
        self.assertNotIn(self.avo_user, SR.recipients("Kaitet Ltd.", "Rose", [self.role], []))
        # Even asked for under the roses company, a user not allowed the crop is dropped.
        with mock.patch.object(crop_scope, "allowed_crops", return_value={"Avocado"}):
            self.assertEqual(SR.recipients("Karen Roses", "Rose", [self.role], ["Torongo"]), [])

    def test_extra_users_and_roster_roles(self):
        got = SR.recipients("Karen Roses", "Rose", [], ["Torongo"], include_rosters=False, extra_users=[self.avo_user])
        self.assertEqual(got, [self.avo_user])
        self.assertEqual(SR.recipients("Karen Roses", "Rose", [], ["Torongo"], include_rosters=False), [])

    def _schedule(self, **kw):
        doc = frappe.get_doc({"doctype": SR.DOCTYPE, "company": "Karen Roses", "crop": "Rose", "report": "risk_profile",
                              "enabled": 1, "frequency": "Weekly", "weekdays": "Monday", "send_time": "07:00",
                              "roles": [{"role": self.role}], **kw})
        return doc.insert(ignore_permissions=True)

    def test_schedule_validation(self):
        doc = self._schedule()
        self.assertEqual((doc.frequency, doc.weekdays, doc.send_time), ("Weekly", "Monday", "07:00"))
        with self.assertRaises((frappe.ValidationError, frappe.DuplicateEntryError)):
            self._schedule()  # the same company + crop + report twice
        with self.assertRaises(frappe.ValidationError):
            frappe.get_doc({"doctype": SR.DOCTYPE, "company": "Karen Roses", "crop": "Avocado", "report": "risk_profile"}).insert(
                ignore_permissions=True)  # no risk profile for avocado
        with self.assertRaises(frappe.ValidationError):
            frappe.get_doc({"doctype": SR.DOCTYPE, "company": "Karen Roses", "crop": "Rose", "report": "no_such"}).insert(
                ignore_permissions=True)

    def test_run_due_sends_once_per_slot(self):
        from datetime import datetime

        from upande_scp.serverscripts.reports.schedule import EAT

        doc = self._schedule(extra_users=[{"user": self.rose_user}])
        monday = datetime(2026, 12, 14, 7, 5, tzinfo=EAT)
        with mock.patch("frappe.sendmail") as send, mock.patch("frappe.db.commit"), mock.patch("frappe.db.rollback"):
            first = SR.run_due(monday)
            second = SR.run_due(monday)
            tuesday = SR.run_due(datetime(2026, 12, 15, 7, 5, tzinfo=EAT))
        self.assertEqual(first, [f"risk_profile:Karen Roses:Rose"])
        self.assertEqual(second, [])
        self.assertEqual(tuesday, [])
        kw = send.call_args.kwargs
        self.assertIn(self.rose_user, kw["recipients"])
        self.assertNotIn(self.avo_user, kw["recipients"])
        self.assertEqual({a["fname"].rsplit(".", 1)[1] for a in kw["attachments"]}, {"xlsx", "pdf"})
        self.assertIn("week 50", kw["subject"])  # the week before Monday 14 Dec is ISO week 50

    def test_settings_api(self):
        opts = SR.schedule_options()
        self.assertIn("risk_profile", [r["key"] for r in opts["reports"]])
        self.assertIn("Rose", next(r for r in opts["reports"] if r["key"] == "risk_profile")["crops"])
        self.assertIn("Torongo", opts["farms"]["Karen Roses"]["Rose"])
        with mock.patch("frappe.db.commit"):
            row = SR.save_schedule({"company": "Karen Roses", "crop": "Rose", "report": "risk_profile", "enabled": 1,
                                    "frequency": "Weekly", "weekdays": ["Tuesday"], "time": "08:30",
                                    "roles": [self.role], "farms": ["Torongo"], "include_farm_rosters": 1})
        self.assertEqual((row["weekdays"], row["time"], row["farms"]), (["Tuesday"], "08:30", ["Torongo"]))
        self.assertTrue(row["next_send"])
        again = SR.save_schedule({"name": row["name"], "enabled": 0, "frequency": "Daily", "time": "06:00", "roles": []})
        self.assertEqual((again["enabled"], again["frequency"], again["roles"]), (0, "Daily", []))
        prev = SR.preview_recipients("Karen Roses", "Rose", [self.role], ["Torongo"])
        self.assertIn(self.rose_user, prev["recipients"])
        SR.delete_schedule(row["name"])
        self.assertEqual(SR.list_schedules(), [])
