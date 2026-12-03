"""Year-to-date active ingredient used in a greenhouse.

For the sprays approved or later in this greenhouse since 1 January (up to the plan's own
spray time), each ingredient's amount is worked out exactly as the plan's own amounts are
(`active_ingredients.ai_amount`): the floor plan's stock-UoM quantity times the recorded
concentration. An ingredient with no concentration, or a unit that does not fit, adds nothing
and is counted in `unknown` so the screen can say the total is partial.
"""

from __future__ import annotations

import frappe
from frappe.utils import get_datetime, now_datetime

from . import active_ingredients as AI
from . import ingredients as ING


def ingredient_key(row: dict) -> str:
	return ING.normalise(row.get("active_ingredient") or row.get("name") or "")


def year_start(when):
	return get_datetime(when).replace(month=1, day=1, hour=0, minute=0, second=0, microsecond=0)


def ytd_rows(greenhouse, when=None, exclude_wo=None) -> list[dict]:
	"""[{wo, item_code, qty, uom, when}] of approved-or-later sprays this year, before `when`."""
	if not greenhouse:
		return []
	from . import context as C
	when = get_datetime(when) if when else now_datetime()
	return frappe.db.sql(
		"""select wo.name wo, wi.item_code, wi.required_qty qty, wi.stock_uom uom,
		          wo.custom_scheduled_application_time `when`
		   from `tabWork Order` wo join `tabWork Order Item` wi on wi.parent = wo.name
		   where wo.custom_greenhouse = %(gh)s and wo.custom_type = 'Application Floor Plan'
		     and wo.workflow_state in %(st)s and wo.name != %(ex)s
		     and wo.custom_scheduled_application_time >= %(a)s and wo.custom_scheduled_application_time < %(b)s""",
		{"gh": greenhouse, "st": C.ACTIVE_STATES, "ex": exclude_wo or "", "a": year_start(when), "b": when},
		as_dict=True)


def sum_ytd(rows, by_item) -> dict:
	"""{key: {amount, unit, sprays, unknown}}. `by_item` = ingredients.load_ingredients."""
	out: dict = {}
	seen: dict = {}
	for r in rows:
		uom, factor = AI._uom_factor(r["item_code"], r["uom"])
		for i in by_item.get(r["item_code"], []):
			key = ingredient_key(i)
			if not key:
				continue
			a = AI.ai_amount(r["qty"], uom, i["concentration"], i["concentration_unit"], factor)
			slot = out.setdefault(key, {"amount": 0.0, "unit": None, "sprays": 0, "unknown": 0})
			seen.setdefault(key, set())
			if a["status"] != "ok":
				slot["unknown"] += 1
				continue
			if slot["unit"] not in (None, a["amount_unit"]):
				slot["unknown"] += 1  # a different kind of unit (g vs CFU) is never added
				continue
			slot["unit"] = a["amount_unit"]
			slot["amount"] += a["amount"]
			if r["wo"] not in seen[key]:
				seen[key].add(r["wo"])
				slot["sprays"] += 1
	return out


def ytd_for_greenhouse(greenhouse, when=None, exclude_wo=None) -> dict:
	rows = ytd_rows(greenhouse, when, exclude_wo)
	return sum_ytd(rows, AI.load_ingredients({r["item_code"] for r in rows}))
