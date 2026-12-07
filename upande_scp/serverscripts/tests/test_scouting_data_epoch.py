"""The scouting-data stamp browsers compare to drop a stale saved copy after a bulk rewrite."""

import unittest

import frappe

from upande_scp.serverscripts.common import cache_utils
from upande_scp.serverscripts.scouting import get_complete_scouting_entries as api


class TestScoutingDataEpoch(unittest.TestCase):
	def setUp(self):
		self._saved = frappe.db.get_default(cache_utils.SCOUTING_DATA_EPOCH_KEY)

	def tearDown(self):
		frappe.db.set_default(cache_utils.SCOUTING_DATA_EPOCH_KEY, self._saved or "")

	def test_a_stamp_exists_and_is_stable_between_reads(self):
		frappe.db.set_default(cache_utils.SCOUTING_DATA_EPOCH_KEY, "")
		first = api.get_scouting_data_epoch()
		self.assertTrue(first)
		self.assertEqual(api.get_scouting_data_epoch(), first)

	def test_a_bump_changes_the_stamp_and_the_server_week_cache_version(self):
		before, version = api.get_scouting_data_epoch(), cache_utils.scouting_payload_version()
		after = cache_utils.bump_scouting_data_epoch()
		self.assertNotEqual(after, before)
		self.assertEqual(api.get_scouting_data_epoch(), after)
		self.assertGreater(int(cache_utils.scouting_payload_version()), int(version))
		self.assertEqual(int(cache_utils.scouting_payload_version()), int(after))

	def test_refresh_is_for_administrators_only(self):
		frappe.set_user("Guest")
		try:
			with self.assertRaises(frappe.PermissionError):
				api.refresh_scouting_data()
		finally:
			frappe.set_user("Administrator")
