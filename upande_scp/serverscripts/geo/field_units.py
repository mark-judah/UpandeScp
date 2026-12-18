"""What SCP holds under a Production Unit: its blocks' Hexas / Rows / Beds and their Triads,
Trees and Zones, and when they were last scouted. Read live through the links that already exist,
never stored on the unit:

    Production Unit -> block / greenhouse Warehouse (Production Unit.warehouse, or the warehouse's
    custom_production_unit) -> Bed (unit_type Hexa / Row / Bed; Bed.greenhouse) ->
    Triad (Triad.row) / Orchard Tree (Orchard Tree.row) / Zone (Zone.bed)

A group unit (a Pivot, a Phase) covers every unit under it. The Production Unit form shows this
as its "Field units" card (public/js/production_unit.js).
"""

import frappe

from upande_scp.serverscripts.geo.block_outline import raw_outline

_PU = "Production Unit"
MAX_BLOCK_ROWS = 60


def _units_under(name):
	"""The unit and every unit below it: [(name, warehouse)]."""
	lft, rgt = frappe.db.get_value(_PU, name, ["lft", "rgt"]) or (None, None)
	if lft is None or rgt is None:
		return [(name, frappe.db.get_value(_PU, name, "warehouse"))]
	return frappe.db.sql(
		"select name, warehouse from `tabProduction Unit` where lft >= %s and rgt <= %s order by lft",
		(lft, rgt),
	)


def _warehouses(units):
	"""{warehouse: production unit} for the units, by either link."""
	out = {wh: pu for pu, wh in units if wh}
	if frappe.db.has_column("Warehouse", "custom_production_unit"):
		names = [pu for pu, _wh in units]
		for wh, pu in frappe.db.sql(
			"select name, custom_production_unit from `tabWarehouse` where custom_production_unit in %(u)s",
			{"u": tuple(names)},
		):
			out.setdefault(wh, pu)
	return out


def _count_by(sql, whs):
	return {k: int(n) for k, n in frappe.db.sql(sql, {"w": tuple(whs)})}


def summarize(production_unit: str) -> dict:
	whs = _warehouses(_units_under(production_unit))
	blocks = sorted(whs)
	if not blocks:
		return {"production_unit": production_unit, "blocks": [], "totals": {}, "has_units": False}
	beds = {}
	for wh, kind, n in frappe.db.sql(
		"select greenhouse, unit_type, count(*) from `tabBed` where greenhouse in %(w)s group by 1, 2",
		{"w": tuple(blocks)},
	):
		beds.setdefault(wh, {})[kind or "Bed"] = int(n)
	triads = _count_by("select block, count(*) from `tabTriad` where block in %(w)s group by 1", blocks)
	trees = _count_by("select block, count(*) from `tabOrchard Tree` where block in %(w)s group by 1", blocks)
	zones = _count_by("select greenhouse, count(*) from `tabZone` where greenhouse in %(w)s group by 1", blocks)
	last = {}
	for wh, d, n in frappe.db.sql(
		"""select coalesce(nullif(block, ''), greenhouse) wh, max(date_of_capture), count(*)
		   from `tabScouting Entry`
		   where is_evaluation = 0 and docstatus < 2 and (block in %(w)s or greenhouse in %(w)s)
		   group by 1""",
		{"w": tuple(blocks)},
	):
		last[wh] = (d, int(n))
	rows, totals = [], {"hexas": 0, "rows": 0, "beds": 0, "triads": 0, "trees": 0, "zones": 0, "entries": 0}
	for wh in blocks:
		b = beds.get(wh, {})
		raw, source = raw_outline(wh)
		r = {
			"warehouse": wh,
			"production_unit": whs[wh],
			"hexas": b.get("Hexa", 0),
			"rows": b.get("Row", 0),
			"beds": b.get("Bed", 0),
			"triads": triads.get(wh, 0),
			"trees": trees.get(wh, 0),
			"zones": zones.get(wh, 0),
			"last_scouted": last.get(wh, (None, 0))[0],
			"entries": last.get(wh, (None, 0))[1],
			"outline": source,  # "Warehouse", "Production Unit" or None
		}
		for k in totals:
			totals[k] += r[k]
		rows.append(r)
	dates = [r["last_scouted"] for r in rows if r["last_scouted"]]
	totals["last_scouted"] = max(dates) if dates else None
	totals["blocks"] = len(rows)
	totals["without_outline"] = sum(1 for r in rows if not r["outline"])
	crop = None
	try:
		from upande_scp.serverscripts.common import planting

		crops = [c for c in (planting.crops_for_stations(blocks) or {}).values() if c]
		crop = max(set(crops), key=crops.count) if crops else None
	except Exception:
		crop = None
	return {
		"production_unit": production_unit,
		"blocks": rows[:MAX_BLOCK_ROWS],
		"more_blocks": max(len(rows) - MAX_BLOCK_ROWS, 0),
		"totals": totals,
		"crop": crop,
		"has_units": any(totals[k] for k in ("hexas", "rows", "beds", "triads", "trees", "zones")),
	}


@frappe.whitelist()
def get_field_units(production_unit: str) -> dict:
	"""The "Field units" card of a Production Unit (see module doc)."""
	frappe.has_permission(_PU, "read", production_unit, throw=True)
	return summarize(production_unit)
