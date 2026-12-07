"""Create the SCP CEO role: sees every farm, crop and its scouting whatever company the person sits
in (crop_scope.BYPASS_ROLES), plus the finance, personnel, coverage and schedule views. It approves,
configures and runs stores nothing. Idempotent.
"""
import frappe


def execute() -> None:
    if frappe.db.exists("Role", "SCP CEO"):
        return
    frappe.get_doc({
        "doctype": "Role",
        "role_name": "SCP CEO",
        "desk_access": 1,
        "is_custom": 1,
    }).insert(ignore_permissions=True)
