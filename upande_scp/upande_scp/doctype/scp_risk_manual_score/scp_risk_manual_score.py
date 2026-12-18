# Copyright (c) 2026, Upande and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document


class SCPRiskManualScore(Document):
	"""One staff-entered value for one greenhouse, parameter and ISO week."""

	def validate(self):
		if not self.farm and self.greenhouse:
			self.farm = frappe.db.get_value("Warehouse", self.greenhouse, "custom_farm")
		if not 1 <= int(self.iso_week or 0) <= 53:
			frappe.throw("ISO week must be 1 to 53.")
