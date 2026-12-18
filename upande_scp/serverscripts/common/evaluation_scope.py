"""Scout evaluation entries never count as scouting.

An evaluator (role ``SCP Scouting Evaluator``) scouts like anyone else, and the entry is an
ordinary Scouting Entry, tagged ``is_evaluation = 1``. Those entries exist only to be
compared with a scout's own (see ``scouting/evaluation.py``). Every reader of Scouting Entry
that measures the crop or the people (heatmaps, alerts, coverage, rankings, reports, maps,
trends, quality, exports) adds one of the conditions below, so an evaluation never shifts a
number, raises an alert or counts as a scout's work.

    SQL:     f"... WHERE {evaluation_scope.sql('se')} AND ..."      -> se.is_evaluation = 0
    get_all: frappe.get_all("Scouting Entry", filters={..., **evaluation_scope.FILTER})
"""

import frappe

EVALUATOR_ROLE = "SCP Scouting Evaluator"

#: Merge into frappe.get_all / get_list / get_value filters dicts.
FILTER = {"is_evaluation": 0}


def sql(alias="se"):
	"""``alias.is_evaluation = 0``: the SQL condition (a Check column is never NULL)."""
	return f"{alias}.is_evaluation = 0" if alias else "is_evaluation = 0"


def and_sql(alias="se"):
	"""Same, with a leading `` AND `` for appending to an existing WHERE."""
	return " AND " + sql(alias)


def is_evaluator(user=None):
	"""True when the user holds the evaluator role (Administrator does not count)."""
	user = user or frappe.session.user
	if user == "Administrator":
		return False
	return EVALUATOR_ROLE in frappe.get_roles(user)
