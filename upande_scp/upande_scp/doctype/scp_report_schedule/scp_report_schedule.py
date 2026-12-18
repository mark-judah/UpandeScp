# Copyright (c) 2026, Upande and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document


class SCPReportSchedule(Document):
	"""One scheduled report for one company and crop. See reports/scheduled_reports.py."""

	def validate(self):
		from upande_scp.serverscripts.reports import scheduled_reports as SR

		SR.validate_schedule(self)
