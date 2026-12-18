"""Fill the Procurement stores setting from the old `General Chemical Store - <abbr>` warehouses.

Procurement used to find the general store by that name. It is now a setting; this seeds a row
for each company that already has such a warehouse, unless the company already has a row.
Safe to run twice.
"""

import frappe

PREFIX = "General Chemical Store"
SETTINGS = "Scouting and Crop Protection Settings"


def execute():
	if not frappe.db.exists("DocType", "SCP Procurement Store"):
		return
	have = set(frappe.get_all(
		"SCP Procurement Store",
		filters={"parenttype": SETTINGS, "parentfield": "procurement_stores"},
		pluck="company",
	))
	idx = len(have)
	has_cc = frappe.db.has_column("Warehouse", "custom_cost_center")
	for company, abbr in frappe.get_all("Company", fields=["name", "abbr"], as_list=True):
		if company in have:
			continue
		wh = f"{PREFIX} - {abbr}"
		if not frappe.db.exists("Warehouse", wh):
			continue
		cc = frappe.db.get_value("Warehouse", wh, "custom_cost_center") if has_cc else None
		# Written as child rows directly rather than by saving the Settings: a save
		# re-validates every link and rule on the whole Single, and one stale value
		# anywhere in it must not fail a migrate on a live site.
		idx += 1
		frappe.get_doc({
			"doctype": "SCP Procurement Store",
			"parent": SETTINGS,
			"parenttype": SETTINGS,
			"parentfield": "procurement_stores",
			"idx": idx,
			"company": company,
			"single_general_store": 1,
			"chemical_general_store": wh,
			"fertilizer_general_store": wh,
			"cost_center": cc or None,
		}).db_insert()
		have.add(company)
