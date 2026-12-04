"""Spray kits made from the plan form (the "+" next to Kit).

A kit is a row of the single ``Spray Equipment`` doctype (``Spray Equipment Details``:
a kit name and the Work In Progress warehouse its issues go to). The plan form needs
one picked, and a farm that has none yet is otherwise stuck. Same access as the farm's
spray teams (``sprayers.api.scope``): General Managers on the farms they see,
supervisors and plan creators on their rostered farms.
"""
from __future__ import annotations

import frappe

from upande_scp.serverscripts.sprayers import api as teams_api

SINGLE = "Spray Equipment"
TABLE = "equipment"


def _farm_warehouses(farm: str) -> list[dict]:
	return frappe.get_all(
		"Warehouse",
		filters={"custom_farm": farm, "disabled": 0, "is_group": 0},
		fields=["name", "warehouse_type"],
		order_by="name asc",
		limit_page_length=0,
	)


@frappe.whitelist()
def kit_warehouse_options(farm: str, crop: str | None = None) -> dict:
	"""{warehouses: [name], default}: the farm's warehouses a kit can issue to.

	``default`` is the warehouse the farm's existing kits use most (so the second
	kit lands beside the first), else none; nothing is guessed from a name.
	"""
	sc = teams_api.scope(crop)
	teams_api._assert_farm(sc, farm)
	names = [w["name"] for w in _farm_warehouses(farm)]
	used: dict[str, int] = {}
	if names and frappe.db.table_exists("Spray Equipment Details"):
		for r in frappe.get_all(
			"Spray Equipment Details", filters={"warehouse": ["in", names]}, fields=["warehouse"]
		):
			used[r.warehouse] = used.get(r.warehouse, 0) + 1
	default = max(used, key=used.get) if used else None
	return {"warehouses": names, "default": default}


@frappe.whitelist(methods=["POST"])
def create_spray_kit(kit_name: str, warehouse: str, farm: str, crop: str | None = None) -> dict:
	"""Add a kit to the Spray Equipment list. Returns ``{kit, warehouse, custom_farm}``."""
	sc = teams_api.scope(crop)
	name = " ".join((kit_name or "").split())
	if not name:
		frappe.throw("Give the kit a name.")
	if not farm:
		frappe.throw("Pick the farm the kit belongs to.")
	teams_api._assert_farm(sc, farm)
	if not warehouse:
		frappe.throw("Pick the warehouse the kit issues to.")
	wh = frappe.db.get_value(
		"Warehouse", warehouse, ["custom_farm", "disabled", "is_group"], as_dict=True
	)
	if not wh:
		frappe.throw(f"Warehouse {warehouse} does not exist.")
	if wh.custom_farm != farm or wh.disabled or wh.is_group:
		frappe.throw(f"Warehouse {warehouse} is not a usable warehouse of {farm}.")
	taken = frappe.db.sql(
		"SELECT kit FROM `tabSpray Equipment Details` WHERE LOWER(kit) = %s LIMIT 1", name.lower()
	)
	if taken:
		frappe.throw(f"A spray kit named {taken[0][0]} already exists.")
	doc = frappe.get_doc(SINGLE)
	doc.append(TABLE, {"kit": name, "warehouse": warehouse})
	doc.save(ignore_permissions=True)
	return {"kit": name, "warehouse": warehouse, "custom_farm": farm}
