"""Remove the temporary Material Request "Employee Name" field added on live (2026-12-01) so the
finance report ran before its fix could be deployed. The fixed report no longer needs the field.

Only the field carrying the ``[scp-temporary]`` marker is removed: a site where
``custom_employee_name`` is a real field (another app's, with data) keeps it. Idempotent.
"""
import frappe

NAME = "Material Request-custom_employee_name"
MARKER = "[scp-temporary]"


def execute() -> None:
    if not frappe.db.exists("Custom Field", NAME):
        return
    if MARKER not in (frappe.db.get_value("Custom Field", NAME, "description") or ""):
        return
    frappe.delete_doc("Custom Field", NAME, ignore_permissions=True, force=True)
    frappe.clear_cache(doctype="Material Request")
