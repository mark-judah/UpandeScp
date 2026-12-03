"""Create the Pest Confirmation workflow (states, actions, transitions). Idempotent.

Scouting Entry itself turns submittable through its doctype JSON on migrate; existing rows
keep docstatus 0 and are deliberately not touched (millions of rows). Every reader treats
docstatus 0 and 1 alike.
"""
from upande_scp.serverscripts.scouting import confirmation


def execute() -> None:
    confirmation.ensure_workflow()
