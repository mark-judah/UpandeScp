"""Band switches: each of low / moderate / high can be switched off per row, so
the judging skips it. Pure rules, no frappe — runs under plain pytest."""

import unittest

from upande_scp.serverscripts.common import threshold_bands as B


class TestIsOn(unittest.TestCase):
    def test_missing_means_default(self):
        self.assertTrue(B.is_on(None))
        self.assertTrue(B.is_on(""))
        self.assertFalse(B.is_on(None, default=False))

    def test_stored_values(self):
        self.assertTrue(B.is_on(1))
        self.assertFalse(B.is_on(0))
        self.assertFalse(B.is_on("0"))
        self.assertTrue(B.is_on(True))


class TestEffectiveBands(unittest.TestCase):
    def test_default_is_todays_behaviour(self):
        self.assertEqual(B.effective_bands(10, 20, 30), (10.0, 20.0, 30.0))
        self.assertEqual(B.effective_bands(10, 20, 30, None, None, None), (10.0, 20.0, 30.0))

    def test_off_band_is_zeroed_and_value_not_judged(self):
        low, mod, high = B.effective_bands(10, 20, 30, 1, 0, 1)
        self.assertEqual((low, mod, high), (10.0, 0.0, 30.0))
        self.assertEqual(B.band_of(25, low, mod, high), "low")   # skips the moderate cut
        self.assertEqual(B.band_of(30, low, mod, high), "high")

    def test_top_band_only(self):
        bands = B.effective_bands(10, 20, 30, 0, 0, 1)
        self.assertEqual(B.band_of(29, *bands), "")
        self.assertEqual(B.band_of(30, *bands), "high")

    def test_all_off_turns_the_measure_off(self):
        bands = B.effective_bands(10, 20, 30, 0, 0, 0)
        self.assertFalse(B.is_configured(*bands))
        self.assertIsNone(B.band_of(99, *bands))

    def test_misordered_values_do_not_matter_when_off(self):
        # Moderate (50) sits above High (30): invalid while on, fine once switched off.
        self.assertFalse(B.bands_ascending(*B.effective_bands(10, 50, 30)))
        self.assertTrue(B.bands_ascending(*B.effective_bands(10, 50, 30, 1, 0, 1)))

    def test_middle_only(self):
        bands = B.effective_bands(10, 20, 30, 0, 1, 0)
        self.assertEqual(B.band_of(20, *bands), "moderate")
        self.assertEqual(B.band_of(500, *bands), "moderate")
        self.assertEqual(B.band_of(19, *bands), "")


class TestAlertLine(unittest.TestCase):
    def test_high_only_is_the_old_single_line(self):
        self.assertEqual(B.alert_line(0, 0, 12), 12.0)

    def test_highest_enabled_of_moderate_high(self):
        self.assertEqual(B.alert_line(0, 8, 0), 8.0)
        self.assertEqual(B.alert_line(0, 8, 12), 12.0)

    def test_low_alone_raises_nothing(self):
        self.assertEqual(B.alert_line(5, 0, 0), 0.0)

    def test_action_follows_the_band(self):
        bands = B.effective_bands(5, 8, 12, 1, 1, 0)
        self.assertEqual(B.action_for(B.band_of(9, *bands), "Good"), B.ALARMING)
        self.assertIsNone(B.action_for(B.band_of(6, *bands), "Good"))


if __name__ == "__main__":
    unittest.main()
