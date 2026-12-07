"""What kind of crop each scouted crop is, read from where it is planted.

The desk used to branch on crop *names* ("avocado" and "coffee" are grown on
blocks, everything else on greenhouses). That cannot follow a site that grows
Potato, Onion, Cabbage and Passion Fruit on pivots, and the project rule is that
crops are never classified by a name list. So the profile is derived from data:

* ``station_type`` is the most common ``warehouse_type`` of the stations that
  resolve to the crop (``common.planting``), falling back to the stations of the
  crop's farms when nothing resolves yet (a site with no ``custom_crop`` set).
* ``block_grown`` is ``station_type`` not being the greenhouse type.
* ``level_labels`` are the warehouse types of the group levels between the farm
  root and the stations, top first (``["Phase", "Section"]``, ``["Pivot"]``).
* ``primary_unit`` is what a scout records against inside a station, the most common
  across the crop's stations (``station_unit``): ``Triad`` for a block laid out as
  Hexa -> Triad (it has Triad rows), ``Tree`` for a block with Orchard Trees, ``Zone``
  for a greenhouse or any station with Zones. ``""`` when none of the crop's stations
  has a unit yet (no stations, or bare blocks not gridded yet). Crops with different
  primary units cannot share a crop group (``SCP Crop Group``).

Everything is batched: one query for the crops, one for their farms, one for the
farms' warehouses, and one per tree level for the ancestors.
"""

from __future__ import annotations

from collections import Counter

import frappe

from upande_scp.serverscripts.common import crop_scope, farm_map, planting

_MAX_DEPTH = 25


def slug(label: str) -> str:
	"""Same rule as the router's ``cropSlug``: ``Passion Fruit`` -> ``passion-fruit``."""
	return "-".join((label or "").strip().lower().split())


def _levels_above(station: str, warehouses: dict) -> list:
	"""Warehouse types of ``station``'s non-root ancestors, top first. Pure."""
	chain: list[str] = []
	seen = {station}
	name = (warehouses.get(station) or {}).get("parent_warehouse")
	for _ in range(_MAX_DEPTH):
		row = warehouses.get(name) if name else None
		if not row or name in seen:
			break
		seen.add(name)
		# The root is the farm itself, not a level inside it.
		if row.get("parent_warehouse"):
			chain.append(row.get("warehouse_type") or "")
		name = row.get("parent_warehouse")
	return [t for t in reversed(chain) if t]


UNIT_ZONE = "Zone"
UNIT_TRIAD = "Triad"
UNIT_TREE = "Tree"
UNITS = (UNIT_ZONE, UNIT_TRIAD, UNIT_TREE)


def station_unit(station: dict, triad_blocks, tree_blocks, zone_houses, greenhouse_type) -> str | None:
	"""The scouting unit inside one station. Pure.

	A Triad grid wins over trees (it replaces them as the count, as in
	``scouting_metrics.get_units_by_warehouse``); a greenhouse is always scouted by
	zone. A station with none of these (a block not gridded yet) has no unit."""
	name = station.get("name")
	if name in triad_blocks:
		return UNIT_TRIAD
	if name in tree_blocks:
		return UNIT_TREE
	if name in zone_houses or station.get("warehouse_type") == greenhouse_type:
		return UNIT_ZONE
	return None


def _most_common(items):
	return Counter(items).most_common(1)[0][0] if items else None


def build_profiles(
	crops, crop_farms, stations, resolved, warehouses, greenhouse_type, station_units=None
) -> list:
	"""Fold the loaded rows into one profile per crop. Pure.

	``crops``       [{"name", "crop_name"}]
	``crop_farms``  {crop: set(farm)}
	``stations``    [{"name", "warehouse_type", "custom_farm"}]
	``resolved``    {station: crop or None}   (planting.crops_for_stations)
	``warehouses``  {name: {"parent_warehouse", "warehouse_type"}} incl. ancestors
	``station_units`` {station: unit or None}   (``station_unit``); omitted: none known
	"""
	station_units = station_units or {}
	out = []
	for c in crops:
		name = c["name"]
		label = (c.get("crop_name") or name).strip()
		mine = [s for s in stations if resolved.get(s["name"]) == name]
		if not mine:
			farms = crop_farms.get(name) or set()
			mine = [
				s for s in stations
				if s.get("custom_farm") in farms and not resolved.get(s["name"])
			]
		station_type = _most_common([s["warehouse_type"] for s in mine]) or ""
		of_type = [s for s in mine if s["warehouse_type"] == station_type]
		level_labels = _most_common(
			[tuple(_levels_above(s["name"], warehouses)) for s in of_type]
		)
		primary_unit = _most_common(
			[u for u in (station_units.get(s["name"]) for s in mine) if u]
		) or ""
		out.append(
			{
				"crop": name,
				"label": label,
				"slug": slug(label),
				"station_type": station_type,
				"block_grown": bool(station_type) and station_type != greenhouse_type,
				"level_labels": list(level_labels or ()),
				"primary_unit": primary_unit,
			}
		)
	return out


def _stations_with(doctype: str, field: str, stations) -> set:
	"""The stations some ``doctype`` row hangs on (Triad.block, Zone.greenhouse …).
	Empty when that doctype is not installed on this site."""
	if not stations or not frappe.db.table_exists(doctype):
		return set()
	return set(
		frappe.db.sql_list(
			f"select distinct `{field}` from `tab{doctype}` where `{field}` in %(s)s",
			{"s": tuple(stations)},
		)
	)


def load_station_units(stations, greenhouse_type) -> dict:
	"""``{station: unit or None}`` in three queries, however many stations."""
	names = [s["name"] for s in stations]
	triads = _stations_with("Triad", "block", names)
	trees = _stations_with("Orchard Tree", "block", names)
	zones = _stations_with("Zone", "greenhouse", names)
	return {
		s["name"]: station_unit(s, triads, trees, zones, greenhouse_type) for s in stations
	}


def _load_ancestors(stations) -> dict:
	"""``{name: {parent_warehouse, warehouse_type}}`` for stations and ancestors."""
	out: dict = {}
	todo = {s for s in stations if s}
	for _ in range(_MAX_DEPTH):
		todo -= set(out)
		if not todo:
			break
		rows = frappe.get_all(
			"Warehouse",
			filters={"name": ["in", list(todo)]},
			fields=["name", "parent_warehouse", "warehouse_type"],
			limit_page_length=0,
		)
		for r in rows:
			out[r["name"]] = r
		todo = {r["parent_warehouse"] for r in rows if r.get("parent_warehouse")}
	return out


def compute_profiles(on_date=None) -> list:
	crops = frappe.get_all(
		"Crop Scouted", fields=["name", "crop_name"], order_by="crop_name asc", limit_page_length=0
	)
	if not crops:
		return []
	farm_rows = frappe.get_all(
		"Farm Filter",
		filters={"parenttype": "Crop Scouted"},
		fields=["parent", "farm"],
		limit_page_length=0,
		ignore_permissions=True,
	)
	crop_farms: dict = {}
	for r in farm_rows:
		if r.get("farm"):
			crop_farms.setdefault(r["parent"], set()).add(r["farm"])
	all_farms = set().union(*crop_farms.values()) if crop_farms else set()

	types = farm_map.station_types()
	stations = []
	if all_farms:
		rows = frappe.get_all(
			"Warehouse",
			filters={"custom_farm": ["in", list(all_farms)], "disabled": 0},
			fields=["name", "warehouse_type", "is_group", "custom_farm"],
			limit_page_length=0,
		)
		stations = [r for r in rows if farm_map.is_station(r, types)]
	names = [s["name"] for s in stations]
	resolved = planting.crops_for_stations(names, on_date)
	warehouses = _load_ancestors(names)
	return build_profiles(
		crops,
		crop_farms,
		stations,
		resolved,
		warehouses,
		farm_map.GREENHOUSE_TYPE,
		load_station_units(stations, farm_map.GREENHOUSE_TYPE),
	)


def primary_units(crops=None) -> dict:
	"""``{crop: primary_unit}`` ("" when not known yet), for every crop or the given
	ones. Reads every profile: a crop's stations are only known once all are
	resolved."""
	wanted = set(crops) if crops is not None else None
	return {
		p["crop"]: p.get("primary_unit") or ""
		for p in compute_profiles()
		if wanted is None or p["crop"] in wanted
	}


@frappe.whitelist()
def get_crop_profiles() -> list:
	"""[{crop, label, slug, station_type, block_grown, level_labels, primary_unit}] per
	scouted crop.

	Narrowed to the crops the user may see, like ``get_crops_with_farms``.
	"""
	allowed = crop_scope.allowed_crops(frappe.session.user)
	rows = compute_profiles()
	if allowed is None:
		return rows
	return [r for r in rows if r["crop"] in allowed]
