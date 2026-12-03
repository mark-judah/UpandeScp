"""A new site (Altura) logged three SCP errors every day that were not errors:
sensors with no greenhouse outlines to sit in, a daily report reading a table the site
does not have, and an empty report recipient group. None of them may write an Error Log."""

from unittest import mock

import frappe
import unittest

from upande_scp.serverscripts.common import condensation
from upande_scp.serverscripts.reports import report_recipients, send_daily_scouting_report


def _errors():
	return frappe.db.count("Error Log")


class TestNewSiteNoise(unittest.TestCase):
	def test_sensors_with_no_greenhouse_outlines_place_nothing(self):
		with mock.patch.object(condensation, "sensors_available", return_value=True), \
			mock.patch.object(condensation, "greenhouse_outlines", return_value={}), \
			mock.patch.object(condensation, "_sensor_rows") as rows:
			counts = condensation.map_sensors(nearest_m=50)
		rows.assert_not_called()
		self.assertEqual(sum(counts.values()), 0)

	def test_unplaced_sensor_saves_a_zero_distance(self):
		row = frappe._dict(deveui="TEST-NOSITE-1", latitude=0, longitude=0, sensor_site=None)
		saved = {}

		class Doc:
			def __init__(self, d):
				saved.update(d)

			def insert(self, **kwargs):
				return self

		with mock.patch.object(condensation, "sensors_available", return_value=True), \
			mock.patch.object(condensation, "greenhouse_outlines", return_value={"GH": [[[0, 0], [1, 0], [1, 1]]]}), \
			mock.patch.object(condensation, "_sensor_rows", return_value=[row]), \
			mock.patch.object(condensation.frappe.db, "get_table_columns", return_value=["deveui"]), \
			mock.patch.object(condensation.frappe.db, "exists", return_value=False), \
			mock.patch.object(condensation.frappe, "get_doc", side_effect=Doc):
			counts = condensation.map_sensors(nearest_m=50)
		self.assertEqual(counts["no_gps"], 1)
		self.assertEqual(saved["distance_m"], 0)
		self.assertEqual(saved["method"], "no GPS")

	def test_daily_report_skips_a_table_the_site_lacks(self):
		before = _errors()
		tables = send_daily_scouting_report.CHILD_TABLES + [("No Such Scouting Table", "Nothing")]
		with mock.patch.object(send_daily_scouting_report, "CHILD_TABLES", tables):
			data = send_daily_scouting_report._collect(frappe.utils.today())
		self.assertEqual(_errors(), before)
		self.assertIsInstance(data, dict)

	def test_empty_recipient_group_is_not_an_error(self):
		before = _errors()
		with mock.patch.object(report_recipients, "_email_group_emails", return_value=[]), \
			mock.patch.object(report_recipients, "_role_emails", return_value=["it@example.com"]):
			self.assertEqual(report_recipients.report_recipients(), ["it@example.com"])
		self.assertEqual(_errors(), before)
