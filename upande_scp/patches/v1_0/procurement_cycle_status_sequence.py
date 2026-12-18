"""Move existing Chemical Procurement Cycles onto the strict status sequence.

Draft / Planner Review -> Collecting, GM Review -> Consolidation, Approved -> Ordered.
A Percentage adjustment used to be the size of a cut (25 = cut 25%); it is now a signed
change (-25 = cut 25%), so every existing Percentage value is negated. Cycles that predate
the per-cycle store fields get them from their general store (one general store, as it was).
Runs after the sync, so the new columns exist. Not repeatable: the negation is a one-off,
which the patch log guarantees.
"""

import frappe

STATUS_MAP = {
	"Draft": "Collecting",
	"Planner Review": "Collecting",
	"GM Review": "Consolidation",
	"Approved": "Ordered",
}


def execute():
	if not frappe.db.exists("DocType", "Chemical Procurement Cycle"):
		return
	for old, new in STATUS_MAP.items():
		frappe.db.sql(
			"UPDATE `tabChemical Procurement Cycle` SET status = %s WHERE status = %s", (new, old)
		)
	frappe.db.sql(
		"""UPDATE `tabChemical Procurement Cycle Item`
		   SET reduction_value = -reduction_value
		   WHERE reduction_mode = 'Percentage' AND reduction_value != 0"""
	)
	frappe.db.sql(
		"""UPDATE `tabChemical Procurement Cycle`
		   SET chemical_general_store = general_store,
		       fertilizer_general_store = general_store,
		       single_general_store = 1
		   WHERE IFNULL(general_store, '') != '' AND IFNULL(chemical_general_store, '') = ''"""
	)
	# Every cycle before this change ran through a general store (the old flow had no
	# other mode), even where none was found at the time. Without this an old cycle with
	# a blank store would read as no-store mode and could never transfer or close.
	frappe.db.sql(
		"""UPDATE `tabChemical Procurement Cycle` SET single_general_store = 1
		   WHERE IFNULL(chemical_general_store, '') = ''"""
	)
