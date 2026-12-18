"""Mark the pests/diseases that were stood in for "zero tolerance" with a 0.01 line.

The per-ha alert reads 0 as "off", so "alert on any" was set as 0.01 per ha. Zero
tolerance is now its own flag on the Pest Filter / Disease Filter row, so a row
whose line is exactly that stand-in (above 0, at most 0.01) is flagged. The line
itself is left as it was: the per-ha alert keeps working until a manager clears it.
Runs once; a row already flagged is untouched.
"""
import frappe

STAND_IN = 0.01


def execute():
    for doctype in ("Pest Filter", "Disease Filter"):
        if not (frappe.db.has_column(doctype, "zero_tolerance")
                and frappe.db.has_column(doctype, "cumulative_per_ha_threshold")):
            continue
        frappe.db.sql(
            f"""UPDATE `tab{doctype}` SET zero_tolerance = 1
                WHERE IFNULL(zero_tolerance, 0) = 0
                  AND cumulative_per_ha_threshold > 0 AND cumulative_per_ha_threshold <= %s""",
            (STAND_IN,),
        )
