"""Pest confirmation, submittable Scouting Entry and the pest photo emails.

DB tests, direct runner (bench console). Everything rolls back in tearDown:
``frappe.db.commit`` is patched out, ``frappe.sendmail`` is patched so nothing is
ever sent, and the photo file save is faked like test_scout_capture does.
"""
import io
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import frappe
from frappe.utils import add_to_date, now_datetime

from upande_scp.serverscripts.scouting import confirmation as C

CLIENT = "_test-pest-confirm|2026-06-01|08:00:00"


class _Upload:
    def __init__(self):
        self.filename = "x.jpg"
        self.stream = io.BytesIO(b"\xff\xd8jpeg")


class PestConfirmationCase(unittest.TestCase):
    def setUp(self):
        frappe.set_user("Administrator")
        self._patches = [patch.object(frappe.db, "commit"), patch.object(frappe, "sendmail"),
                         patch.object(frappe, "publish_realtime")]
        _c, self.sendmail, _p = (p.start() for p in self._patches)
        zone, bed, gh = frappe.db.sql(
            "SELECT z.name, z.bed, b.greenhouse FROM tabZone z JOIN tabBed b ON b.name = z.bed LIMIT 1")[0]
        self.zone, self.bed, self.gh = zone, bed, gh
        self.user = frappe.db.get_value("Employee", {"status": "Active", "user_id": ["like", "%@%"]}, "user_id")
        pests = frappe.get_all("Pest", pluck="name", limit_page_length=3)
        self.pest, self.other = pests[0], pests[1]
        self.saved = []
        self._save = patch("frappe.utils.file_manager.save_file", side_effect=self._fake_save)
        self._save.start()
        self._mail_files = patch(
            "upande_scp.serverscripts.scouting.pest_mail.embeddable_urls",
            side_effect=lambda entry, urls: list(urls))
        self._mail_files.start()
        self._rcpt = patch(
            "upande_scp.serverscripts.scouting.pest_mail.recipients_for", return_value=["mgr@example.com"])
        self._rcpt.start()
        self._url = patch("upande_scp.serverscripts.scouting.pest_mail.get_url", return_value="https://scp.example.com")
        self._url.start()
        # Hooks are read from the bench's own checkout, not this worktree: register
        # the doc_events this change adds so the tests see them.
        hooks = frappe.get_doc_hooks()
        self._prev_hooks = getattr(frappe.local, "doc_events_hooks", None)
        frappe.local.doc_events_hooks = {**hooks, C.DOCTYPE: {
            "on_update": ["upande_scp.serverscripts.scouting.confirmation.on_assignment_update"]}}
        self._prev = (getattr(frappe.local, "request", None), getattr(frappe.local, "form_dict", None))

    def tearDown(self):
        frappe.local.doc_events_hooks = self._prev_hooks
        self._url.stop()
        self._rcpt.stop()
        self._mail_files.stop()
        self._save.stop()
        frappe.local.request, frappe.local.form_dict = self._prev
        frappe.db.rollback()
        for p in reversed(self._patches):
            p.stop()
        frappe.set_user("Administrator")

    def _fake_save(self, fname, content, dt, dn, is_private=1):
        url = f"/private/files/{fname}"
        n = len(self.saved) + 1
        frappe.db.sql(
            """INSERT INTO tabFile (name, creation, modified, owner, modified_by, docstatus, idx,
                   file_name, file_url, attached_to_doctype, attached_to_name, is_private, is_folder)
               VALUES (%s, NOW(), NOW(), 'Administrator', 'Administrator', 0, 0, %s, %s, %s, %s, %s, 0)""",
            (f"_TEST-FILE-PC-{n}", fname, url, dt, dn, is_private))
        self.saved.append(fname)
        return frappe._dict(file_url=url)

    # helpers
    def rule(self, pest=None, stages=(), photo=1, lab=1, features=("Dark head", "Two white bars"), enabled=1):
        doc = frappe.get_doc({
            "doctype": C.RULE, "pest": pest or self.pest, "enabled": enabled,
            "photo_required": photo, "lab_required": lab,
            "stages": [{"stage": s} for s in stages],
            "features": [{"feature": f, "description": f"look for {f}"} for f in features],
        })
        doc.insert(ignore_permissions=True)
        return doc

    def sync(self, tag, pests):
        from upande_scp.serverscripts.mobile import create_scouting_entry as CSE
        entry = {
            "client_id": f"{CLIENT}|{tag}", "scouts_name": self.user, "greenhouse": self.gh, "bed": self.bed,
            "latitude": "-0.1", "longitude": "35.1", "accuracy": 3, "crop_scouted": "Rose",
            "date_of_capture": "2026-06-01", "time_of_capture": "08:00:00",
            "pests_scouting_entry": pests,
        }
        frappe.local.request = SimpleNamespace(get_json=lambda: entry)
        frappe.local.response = frappe._dict()
        with patch.object(CSE, "get_zone_from_coordinates",
                          return_value=(self.zone, 0.9, {"distance": "0.1", "buffer": "0.5", "fallback": False})):
            CSE.createScoutingEntry()
        result = frappe.local.response["data"][0]
        self.assertEqual(result["status"], "success", result)
        return result

    def photo(self, tag, **form):
        from upande_scp.serverscripts.mobile import pest_image as PI
        form.setdefault("client_id", f"{CLIENT}|{tag}")
        frappe.local.form_dict = frappe._dict(form)
        frappe.local.request = SimpleNamespace(files={"file": _Upload()})
        frappe.local.response = frappe._dict()
        PI.attach_scouting_photo()
        return frappe.local.response.get("data")

    def post_json(self, fn, body):
        frappe.local.request = SimpleNamespace(get_json=lambda silent=False: body)
        frappe.local.response = frappe._dict()
        fn()
        return frappe.local.response["data"]

    def docstatus(self, entry):
        return frappe.db.get_value("Scouting Entry", entry, "docstatus")


class TestRules(PestConfirmationCase):
    def test_rules_endpoint_shape(self):
        self.rule(stages=())
        frappe.local.response = frappe._dict()
        C.get_confirmation_rules()
        got = frappe.local.response["data"][self.pest]
        self.assertEqual(got["photo_required"], True)
        self.assertEqual(got["lab_required"], True)
        self.assertEqual(got["stages"], [])
        self.assertEqual(got["features"][0], {"feature": "Dark head", "description": "look for Dark head"})

    def test_disabled_rule_is_not_served_or_matched(self):
        self.rule(enabled=0)
        frappe.local.response = frappe._dict()
        C.get_confirmation_rules()
        self.assertNotIn(self.pest, frappe.local.response["data"])

    def test_endpoints_are_whitelisted(self):
        for fn in (C.get_confirmation_rules, C.get_my_confirmations, C.submit_confirmation,
                   C.verify_confirmation, C.get_confirmations_for_review):
            self.assertIn(fn, frappe.whitelisted)

    def test_workflow_has_the_four_states_and_role_gated_transitions(self):
        C.ensure_workflow()
        wf = frappe.get_doc("Workflow", C.WORKFLOW)
        self.assertEqual({s.state for s in wf.states}, {C.PENDING, C.AWAITING, C.VERIFIED, C.REJECTED})
        by_action = {}
        for t in wf.transitions:
            by_action.setdefault(t.action, set()).add(t.allowed)
        self.assertIn("SCP Scout", by_action["Submit Lab Check"])
        self.assertNotIn("SCP Scout", by_action["Verify"])
        self.assertIn("SCP General Manager", by_action["Reject"])


class TestSync(PestConfirmationCase):
    def test_entry_without_a_find_is_submitted_on_sync(self):
        res = self.sync("plain", [{"pest": self.other, "stage": "Adult", "count": 2}])
        self.assertEqual(self.docstatus(res["name"]), 1)
        self.assertIsNone(res["confirmation"])

    def test_entry_with_a_find_stays_draft_and_gets_an_assignment(self):
        self.rule()
        res = self.sync("find", [{"pest": self.pest, "stage": "Adult", "count": 3}])
        self.assertEqual(self.docstatus(res["name"]), 0)
        self.assertTrue(res["confirmation"])
        pc = frappe.get_doc(C.DOCTYPE, res["confirmation"])
        self.assertEqual((pc.status, pc.pest, pc.stage, pc.scouting_entry), (C.PENDING, self.pest, "Adult", res["name"]))
        self.assertEqual([f.feature for f in pc.features], ["Dark head", "Two white bars"])
        self.assertEqual(pc.greenhouse, self.gh)

    def test_a_zero_count_row_is_not_a_find(self):
        self.rule()
        res = self.sync("zero", [{"pest": self.pest, "stage": "Adult", "count": 0}])
        self.assertEqual(self.docstatus(res["name"]), 1)

    def test_a_stage_limited_rule_ignores_other_stages(self):
        stage = frappe.db.get_value("Stage", {}, "name")
        self.rule(stages=(stage,))
        res = self.sync("stage", [{"pest": self.pest, "stage": "NoSuchStage", "count": 3}])
        self.assertIsNone(res["confirmation"])
        self.assertEqual(self.docstatus(res["name"]), 1)

    def test_resending_the_same_entry_is_a_duplicate_not_a_second_assignment(self):
        self.rule()
        first = self.sync("dup", [{"pest": self.pest, "stage": "Adult", "count": 3}])
        from upande_scp.serverscripts.mobile import create_scouting_entry as CSE
        entry_client = f"{CLIENT}|dup"
        frappe.local.request = SimpleNamespace(get_json=lambda: {
            "client_id": entry_client, "scouts_name": self.user, "greenhouse": self.gh, "bed": self.bed,
            "latitude": "-0.1", "longitude": "35.1", "crop_scouted": "Rose",
            "date_of_capture": "2026-06-01", "time_of_capture": "08:00:00",
            "pests_scouting_entry": [{"pest": self.pest, "stage": "Adult", "count": 3}]})
        frappe.local.response = frappe._dict()
        CSE.createScoutingEntry()
        self.assertEqual(frappe.local.response["data"][0]["status"], "duplicate")
        self.assertEqual(frappe.db.count(C.DOCTYPE, {"scouting_entry": first["name"]}), 1)

    def test_submitted_entries_still_take_photo_rows(self):
        res = self.sync("subphoto", [{"pest": self.other, "stage": "Adult", "count": 2}])
        got = self.photo("subphoto", pest=self.other, stage="Adult", photo_id="a")
        self.assertEqual(got["status"], "ok")
        self.assertEqual(self.docstatus(res["name"]), 1)
        self.assertEqual(frappe.db.count("Scouting Entry Photo", {"parent": res["name"]}), 1)


class TestConfirmationFlow(PestConfirmationCase):
    def setUp(self):
        super().setUp()
        self.rule()
        self.res = self.sync("flow", [{"pest": self.pest, "stage": "Adult", "count": 3}])
        self.pc = self.res["confirmation"]

    def submit(self, cid="c1", features=("Dark head",), notes="Looked under the scope"):
        return self.post_json(C.submit_confirmation, {
            "name": self.pc, "client_id": cid, "features_present": list(features),
            "lab_notes": notes, "photo_client_ids": []})

    def test_my_confirmations_lists_it_with_the_contract_keys(self):
        frappe.local.response = frappe._dict()
        C.get_my_confirmations()
        [row] = [r for r in frappe.local.response["data"] if r["name"] == self.pc]
        self.assertEqual(set(row), {"name", "scouting_entry", "pest", "stage", "greenhouse", "bed", "block",
                                    "captured_on", "photo_required", "lab_required", "features", "status", "photos"})
        self.assertEqual(row["status"], "Pending")
        self.assertEqual(row["captured_on"], "2026-06-01 08:00:00")

    def test_photo_required_blocks_until_the_photo_arrives(self):
        got = self.submit()
        self.assertEqual(got["status"], "error")
        self.assertTrue(got["retry"])
        self.assertEqual(frappe.db.get_value(C.DOCTYPE, self.pc, "status"), C.PENDING)

    def test_lab_check_moves_to_awaiting_and_mails_managers_with_the_photo(self):
        self.photo("flow", pest=self.pest, stage="Adult", photo_id="p1")
        got = self.submit()
        self.assertEqual((got["status"], got["state"]), ("success", C.AWAITING))
        pc = frappe.get_doc(C.DOCTYPE, self.pc)
        self.assertEqual([(f.feature, f.present) for f in pc.features], [("Dark head", 1), ("Two white bars", 0)])
        self.assertEqual(pc.lab_notes, "Looked under the scope")
        self.sendmail.assert_called_once()
        kw = self.sendmail.call_args.kwargs
        self.assertEqual(kw["recipients"], ["mgr@example.com"])
        # the photo sits in the message body, not as an attachment
        self.assertIsNone(kw["attachments"])
        self.assertEqual(kw["message"].count("<img embed="), 1)
        self.assertIn("Verify", kw["subject"])
        self.assertEqual(self.docstatus(self.res["name"]), 0)

    def test_submit_is_idempotent_on_client_id(self):
        self.photo("flow", pest=self.pest, stage="Adult", photo_id="p1")
        self.submit("same")
        again = self.submit("same")
        self.assertEqual(again["status"], "duplicate")
        self.sendmail.assert_called_once()

    def test_lab_required_wants_a_finding_or_a_note(self):
        self.photo("flow", pest=self.pest, stage="Adult", photo_id="p1")
        got = self.submit(features=(), notes="")
        self.assertEqual(got["status"], "error")

    def test_verify_submits_the_entry(self):
        self.photo("flow", pest=self.pest, stage="Adult", photo_id="p1")
        self.submit()
        frappe.local.response = frappe._dict()
        out = C.verify_confirmation(self.pc, "Verified", "Yes, FCM")
        self.assertEqual(out["status"], "Verified")
        self.assertEqual(self.docstatus(self.res["name"]), 1)
        pc = frappe.get_doc(C.DOCTYPE, self.pc)
        self.assertEqual((pc.status, pc.verified_by, pc.verdict_note), ("Verified", "Administrator", "Yes, FCM"))

    def test_reject_also_closes_the_entry_and_keeps_the_verdict(self):
        self.photo("flow", pest=self.pest, stage="Adult", photo_id="p1")
        self.submit()
        C.verify_confirmation(self.pc, "Rejected", "Not FCM")
        self.assertEqual(self.docstatus(self.res["name"]), 1)
        self.assertEqual(frappe.db.get_value(C.DOCTYPE, self.pc, "status"), "Rejected")

    def test_cannot_verify_before_the_lab_check(self):
        with self.assertRaises(frappe.ValidationError):
            C.verify_confirmation(self.pc, "Verified", "")

    def test_review_list_shows_ticked_features_notes_and_photos(self):
        self.photo("flow", pest=self.pest, stage="Adult", photo_id="p1")
        self.submit()
        frappe.local.response = frappe._dict()
        C.get_confirmations_for_review()
        [row] = [r for r in frappe.local.response["data"] if r["name"] == self.pc]
        self.assertEqual(row["lab_notes"], "Looked under the scope")
        self.assertEqual([f["present"] for f in row["features"]], [True, False])
        self.assertEqual(len(row["photos"]), 1)

    def test_a_scout_cannot_verify(self):
        scout = frappe.db.get_value("User", {"name": ["like", "%@%"], "enabled": 1}, "name")
        with patch.object(frappe, "get_roles", return_value=["SCP Scout"]):
            with self.assertRaises(frappe.PermissionError):
                C.verify_confirmation(self.pc, "Verified", "")

    def test_two_finds_close_the_entry_only_when_both_are_decided(self):
        self.rule(pest=self.other)
        res = self.sync("two", [{"pest": self.pest, "stage": "Adult", "count": 1},
                                {"pest": self.other, "stage": "Adult", "count": 1}])
        self.assertEqual(frappe.db.count(C.DOCTYPE, {"scouting_entry": res["name"]}), 2)
        names = frappe.get_all(C.DOCTYPE, filters={"scouting_entry": res["name"]}, pluck="name")
        for n in names:
            frappe.db.set_value(C.DOCTYPE, n, "status", C.AWAITING)
        C.verify_confirmation(names[0], "Verified", "")
        self.assertEqual(self.docstatus(res["name"]), 0)
        C.verify_confirmation(names[1], "Verified", "")
        self.assertEqual(self.docstatus(res["name"]), 1)


class TestObservationPhotoEmail(PestConfirmationCase):
    def setUp(self):
        super().setUp()
        # These tests are about the photo email: Instant ticked for pest photos (off by default).
        p = patch("upande_scp.serverscripts.notify.events.instant_wanted", return_value=True)
        p.start()
        self.addCleanup(p.stop)

    def run_mail(self):
        from upande_scp.serverscripts.scouting import pest_mail
        return pest_mail.notify_observation_photos(now=add_to_date(now_datetime(), minutes=10))

    def test_one_email_per_pest_with_every_photo(self):
        res = self.sync("mail", [{"pest": self.other, "stage": "Egg", "count": 4}])
        self.photo("mail", pest=self.other, stage="Egg", photo_id="a", caption="eggs on the underside")
        self.photo("mail", pest=self.other, stage="Egg", photo_id="b")
        rows = frappe.get_all("Scouting Entry Photo", filters={"parent": res["name"]},
                              fields=["subject", "stage", "kind", "notice"])
        self.assertEqual({(r.subject, r.stage, r.kind, r.notice) for r in rows},
                         {(self.other, "Egg", "Pest", "Pending")})
        self.assertEqual(self.run_mail(), {"sent": 1, "skipped": 0})
        kw = self.sendmail.call_args.kwargs
        self.assertIsNone(kw["attachments"])
        self.assertEqual(kw["message"].count("<img embed="), 2)
        self.assertEqual(kw["recipients"], ["mgr@example.com"])
        self.assertIn(self.other, kw["subject"])
        self.assertIn("eggs on the underside", kw["message"])
        self.assertEqual(self.run_mail(), {"sent": 0, "skipped": 0})
        self.assertEqual(self.sendmail.call_count, 1)

    def test_a_fresh_photo_waits_for_its_siblings(self):
        self.sync("wait", [{"pest": self.other, "stage": "Egg", "count": 1}])
        self.photo("wait", pest=self.other, stage="Egg", photo_id="a")
        from upande_scp.serverscripts.scouting import pest_mail
        self.assertEqual(pest_mail.notify_observation_photos(), {"sent": 0, "skipped": 0})
        self.sendmail.assert_not_called()

    def test_general_trap_and_unidentified_photos_are_not_mailed_here(self):
        self.sync("quiet", [{"pest": self.other, "stage": "Egg", "count": 1}])
        self.photo("quiet", subject="General", photo_id="g")
        self.photo("quiet", pest=self.other, trap="Trap 1", photo_id="t")
        self.photo("quiet", pest="Unidentified pest", photo_id="u")
        self.sendmail.reset_mock()
        self.assertEqual(self.run_mail(), {"sent": 0, "skipped": 0})
        self.sendmail.assert_not_called()

    def test_a_disease_photo_is_mailed_too(self):
        disease = frappe.db.get_value("Plant Disease", {}, "name")
        if not disease:
            self.skipTest("no disease master")
        self.sync("dis", [{"pest": self.other, "stage": "Egg", "count": 1}])
        got = self.photo("dis", disease=disease, observation_kind="disease", photo_id="d")
        self.assertEqual(got["status"], "ok", got)
        self.assertEqual(self.run_mail(), {"sent": 1, "skipped": 0})

    def test_no_audience_marks_it_skipped_and_does_not_retry(self):
        self.sync("nobody", [{"pest": self.other, "stage": "Egg", "count": 1}])
        self.photo("nobody", pest=self.other, stage="Egg", photo_id="a")
        with patch("upande_scp.serverscripts.scouting.pest_mail.recipients_for", return_value=[]):
            self.assertEqual(self.run_mail(), {"sent": 0, "skipped": 1})
        self.assertEqual(self.run_mail(), {"sent": 0, "skipped": 0})


class TestConfirmationPhotosAndTraps(PestConfirmationCase):
    def test_a_conf_photo_attaches_to_the_assignments_entry_without_the_entry_client_id(self):
        self.rule()
        res = self.sync("conf", [{"pest": self.pest, "stage": "Adult", "count": 3}])
        pc = res["confirmation"]
        got = self.photo("x", client_id=f"conf-{pc}-1", photo_id=f"conf-{pc}-1", subject="whatever")
        self.assertEqual(got["status"], "ok", got)
        [row] = frappe.get_all("Scouting Entry Photo", filters={"parent": res["name"]},
                               fields=["subject", "stage", "kind", "notice"])
        self.assertEqual((row.subject, row.stage, row.kind, row.notice), (self.pest, "Adult", "Pest", ""))
        frappe.local.response = frappe._dict()
        C.get_my_confirmations()
        [mine] = [r for r in frappe.local.response["data"] if r["name"] == pc]
        self.assertEqual(len(mine["photos"]), 1)
        # and the lab check goes through with the same ids
        out = self.post_json(C.submit_confirmation, {
            "name": pc, "client_id": "k1", "features_present": ["Dark head"], "lab_notes": None,
            "photo_client_ids": [f"conf-{pc}-1"]})
        self.assertEqual(out["status"], "success", out)

    def test_an_unknown_conf_id_keeps_the_old_pending_answer(self):
        got = self.photo("x", client_id="conf-PCF-2000-99999-1", subject="General", photo_id="p")
        self.assertEqual(got, {"status": "pending"})

    def test_a_trap_entry_with_only_predators_and_no_gps_is_accepted(self):
        from upande_scp.serverscripts.mobile import create_scouting_entry as CSE
        predator = frappe.db.get_value("Predator", {}, "name")
        if not predator:
            self.skipTest("no predator master")
        entry = {
            "client_id": f"{CLIENT}|trap", "scouts_name": self.user, "greenhouse": self.gh,
            "crop_scouted": "Rose", "date_of_capture": "2026-06-01", "time_of_capture": "08:00:00",
            "trap_scouting_entry": [],
            "predators_scouting_entry": [{"predator": predator, "plant_section": None, "stage": "Adult", "count": 2}],
        }
        frappe.local.request = SimpleNamespace(get_json=lambda: entry)
        frappe.local.response = frappe._dict()
        CSE.createScoutingEntry()
        res = frappe.local.response["data"][0]
        self.assertEqual(res["status"], "success", res)
        self.assertEqual(frappe.db.count("Predators Scouting Entry", {"parent": res["name"]}), 1)
