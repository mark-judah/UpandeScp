"""A block's outline: the warehouse's own, else its Production Unit's.

SCP draws a block from ``Warehouse.custom_raw_geojson``. A site that also runs upande_production
keeps each planted block as a Production Unit with its own ``geojson`` and a ``warehouse`` link
(and SCP's ``Warehouse.custom_production_unit`` links the other way). When the warehouse has no
outline, the Production Unit's is used, so a block mapped in production is drawn, and can be cut
into Hexas, without copying its polygon into the warehouse. The warehouse's own outline always
wins; nothing is written.

Readers: the blocks layer of every map (geo_builders.build_blocks_geojson), the Hexa grid
(regenerate_hexa_grid._block_outline, also the lattice origin), the orchard grid, and the field
map's data version (field_geo), so an outline added on a Production Unit reaches the browser.
"""

import json

import frappe

_PU = "Production Unit"


def has_production_units() -> bool:
	"""Whether upande_production's Production Unit (with an outline) is installed here."""
	return bool(frappe.db.exists("DocType", _PU)) and frappe.db.has_column(_PU, "geojson")


def as_collection(raw):
	"""A FeatureCollection dict from a stored outline (FeatureCollection, Feature or bare
	geometry, as text or parsed), or None when it is blank or unreadable."""
	if not raw:
		return None
	try:
		g = json.loads(raw) if isinstance(raw, str) else raw
	except (TypeError, ValueError):
		return None
	if not isinstance(g, dict):
		return None
	if g.get("type") == "FeatureCollection":
		return g if g.get("features") else None
	if g.get("type") == "Feature":
		return {"type": "FeatureCollection", "features": [g]} if g.get("geometry") else None
	if g.get("coordinates"):
		return {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {}, "geometry": g}]}
	return None


def production_unit_outlines(blocks) -> dict:
	"""``{block warehouse: Production Unit geojson text}`` for the named warehouses whose unit has
	an outline. A unit is found by ``Production Unit.warehouse`` or by the warehouse's
	``custom_production_unit``. Empty when production is not installed."""
	blocks = [b for b in (blocks or []) if b]
	if not blocks or not has_production_units():
		return {}
	out = {}
	for name, wh, geo in frappe.db.sql(
		"select name, warehouse, geojson from `tabProduction Unit`"
		" where warehouse in %(b)s and ifnull(geojson, '') != ''",
		{"b": tuple(blocks)},
	):
		out.setdefault(wh, geo)
	if frappe.db.has_column("Warehouse", "custom_production_unit"):
		missing = [b for b in blocks if b not in out]
		if missing:
			for wh, geo in frappe.db.sql(
				"select w.name, pu.geojson from `tabWarehouse` w"
				" join `tabProduction Unit` pu on pu.name = w.custom_production_unit"
				" where w.name in %(b)s and ifnull(pu.geojson, '') != ''",
				{"b": tuple(missing)},
			):
				out.setdefault(wh, geo)
	return out


def raw_outline(block):
	"""The outline text of one block: the warehouse's own, else its Production Unit's, else None.
	Returns ``(raw, source)`` with source "Warehouse" or "Production Unit"."""
	raw = frappe.db.get_value("Warehouse", block, "custom_raw_geojson")
	if raw and as_collection(raw):
		return raw, "Warehouse"
	pu = production_unit_outlines([block]).get(block)
	if pu and as_collection(pu):
		return pu, "Production Unit"
	return None, None


def fill_outlines(rows, field="custom_raw_geojson", name="name"):
	"""In place: give every warehouse row with a blank ``field`` its Production Unit's outline.
	Returns the names that were filled."""
	blank = [r[name] for r in rows if not as_collection(r.get(field))]
	pu = production_unit_outlines(blank)
	filled = []
	for r in rows:
		if r[name] in pu and not as_collection(r.get(field)):
			r[field] = pu[r[name]]
			filled.append(r[name])
	return filled


def production_unit_stamp(farm=None) -> str:
	"""Changes when a Production Unit outline does (for the field map's data version)."""
	if not has_production_units():
		return ""
	row = frappe.db.sql(
		"select count(*), max(modified) from `tabProduction Unit`"
		" where ifnull(geojson, '') != '' and (%(f)s = '' or farm = %(f)s)",
		{"f": farm or ""},
	)[0]
	return f"{row[0]}|{row[1]}"
