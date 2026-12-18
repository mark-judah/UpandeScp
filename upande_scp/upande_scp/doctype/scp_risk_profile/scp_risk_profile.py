# Copyright (c) 2026, Upande and contributors
# For license information, please see license.txt

import re

import frappe
from frappe.model.document import Document

NEEDS_PEST = ("Trap catches, outdoor", "Trap catches, indoor", "Scouting incidence", "Spray interval")


class SCPRiskProfile(Document):
	def validate(self):
		seen = set()
		for p in self.parameters:
			p.code = re.sub(r"[^a-z0-9_]+", "_", (p.code or "").strip().lower()).strip("_")
			if not p.code:
				frappe.throw(f"Row {p.idx}: give the parameter a code.")
			if p.code in seen:
				frappe.throw(f"Row {p.idx}: the code {p.code} is used twice.")
			seen.add(p.code)
			if p.source in NEEDS_PEST and not (p.pest or self.target_pest):
				frappe.throw(f"Row {p.idx} ({p.label}): {p.source} needs a pest, on the row or the profile's target pest.")
			if p.source == "Disease incidence" and not p.disease:
				frappe.throw(f"Row {p.idx} ({p.label}): Disease incidence needs a disease.")
		if (self.low_max or 0) >= (self.medium_max or 0):
			frappe.throw("'Low up to' must be below 'Medium up to'.")
