import unittest

from upande_scp.serverscripts.spray_plan_creator.lifecycle import (
    _chemical_issued_step,
    _issue_biometric_label,
)


class TestIssueBiometricLabel(unittest.TestCase):
    def test_verified_shows_biometric_check(self):
        self.assertEqual(_issue_biometric_label("Verified"), "Biometric ✓")

    def test_pending_shows_no_biometric(self):
        self.assertEqual(_issue_biometric_label("Pending"), "No biometric")

    def test_none_shows_no_biometric(self):
        self.assertEqual(_issue_biometric_label(None), "No biometric")

    def test_failed_shows_no_biometric(self):
        self.assertEqual(_issue_biometric_label("Failed"), "No biometric")


class TestIssueBiometricLabelDocstatus(unittest.TestCase):
    def test_draft_pending_waits_on_biometric(self):
        self.assertEqual(_issue_biometric_label("Pending", 0), "Waiting on biometric")

    def test_draft_other_status_not_issued_yet(self):
        for status in (None, "", "Failed", "Verified"):
            with self.subTest(status=status):
                self.assertEqual(
                    _issue_biometric_label(status, 0), "Not issued yet (draft transfer)"
                )

    def test_submitted_verified_shows_biometric_check(self):
        self.assertEqual(_issue_biometric_label("Verified", 1), "Biometric ✓")

    def test_submitted_other_status_shows_no_biometric(self):
        for status in (None, "", "Pending", "Failed"):
            with self.subTest(status=status):
                self.assertEqual(_issue_biometric_label(status, 1), "No biometric")


class TestChemicalIssuedStep(unittest.TestCase):
    SE_NAME = "MAT-STE-2026-101556962"

    def _se(self, docstatus, biometric_status):
        return {"name": self.SE_NAME, "docstatus": docstatus, "biometric_status": biometric_status}

    def test_draft_pending_waits_on_named_person_no_actor_or_time(self):
        step = _chemical_issued_step(self._se(0, "Pending"), "Victor Kipngetich", None)
        self.assertEqual(
            step["detail"], f"Waiting on biometric · Victor Kipngetich · {self.SE_NAME}"
        )
        self.assertTrue(step["detail"].startswith("Waiting on biometric"))
        self.assertIsNone(step["actor"])
        self.assertIsNone(step["timestamp"])
        self.assertEqual(step["key"], "chemical_issued")

    def test_draft_without_status_is_not_issued_yet(self):
        step = _chemical_issued_step(self._se(0, None), None, None)
        self.assertEqual(step["detail"], f"Not issued yet (draft transfer) · {self.SE_NAME}")
        self.assertIsNone(step["actor"])
        self.assertIsNone(step["timestamp"])

    def test_draft_with_issued_transition_keeps_transition_actor_and_time(self):
        tx = {"actor_name": "Jane Store", "timestamp": "2026-12-01T08:00:00"}
        step = _chemical_issued_step(self._se(0, "Pending"), "Victor Kipngetich", tx)
        self.assertEqual(step["actor"], "Victor Kipngetich")
        self.assertEqual(step["timestamp"], "2026-12-01T08:00:00")

    def test_submitted_verified_unchanged(self):
        step = _chemical_issued_step(self._se(1, "Verified"), "Victor Kipngetich", None)
        self.assertEqual(step["detail"], f"Biometric ✓ · Victor Kipngetich · {self.SE_NAME}")
        self.assertEqual(step["actor"], "Victor Kipngetich")

    def test_no_se(self):
        step = _chemical_issued_step(None, None, None)
        self.assertIsNone(step["detail"])
        self.assertIsNone(step["actor"])
        self.assertIsNone(step["timestamp"])
