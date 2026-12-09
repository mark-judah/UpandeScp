"""Turn an ``SCP Greenhouse Layout`` into the greenhouse's core ``Bed`` and ``Zone`` rows.

The geometry is ``geo.greenhouse_layout`` (pure). This module reads the declared
layout and the greenhouse's outline (``Warehouse.custom_location``), and writes:

- one ``Bed`` per bed side, ``bed`` numbered through the greenhouse (the core Bed
  is named ``{greenhouse} - Bed {n}``), with SCP's partition fields on it
  (``custom_partition``, ``custom_partition_bed``, ``custom_bed_side``,
  ``custom_bed_label``), its length, width and area, and the partition's variety;
- one ``Zone`` per zone, its geometry the 2-point line the maps already read.

Generating again updates in place, by number. Beds or zones the new layout no
longer has are removed only when nothing points at them (scouting entries, sprayer
logs, metadata); anything still referenced is kept and reported, never deleted.
"""

from __future__ import annotations

import json

import frappe
from frappe.utils import flt, now_datetime

from upande_scp.serverscripts.geo import greenhouse_layout as GL

DOCTYPE = "SCP Greenhouse Layout"
ROLES = ("System Manager", "SCP General Manager")
#: Above this many zones Generate runs in the background (the web request would time out).
BACKGROUND_ABOVE = 1500
#: What points at a Bed or a Zone; a row still referenced is never deleted.
BED_REFS = (("Scouting Entry", "bed"),)
ZONE_REFS = (
	("Scouting Entry", "zone"),
	("Scouting Entry Metadata", "calculated_zone"),
	("Scouting Entry Metadata", "selected_zone"),
	("Sprayer GPS Log", "zone"),
)


def _require_role():
	if frappe.session.user == "Administrator":
		return
	if not set(frappe.get_roles()) & set(ROLES):
		frappe.throw("Only an SCP General Manager can lay out a greenhouse.", frappe.PermissionError)


def layout_of(doc) -> GL.Layout:
	pgap = doc.get("partition_gap")
	return GL.Layout(
		entrance=doc.get("entrance") or "",
		a_side=doc.get("a_side") or "Left",
		path_along=doc.get("path_along") or "Long side",
		side_margin=flt(doc.get("side_margin")),
		centre_path_width=flt(doc.get("centre_path_width")),
		bed_length=flt(doc.get("bed_length")),
		bed_width=flt(doc.get("bed_width")),
		bed_gap=flt(doc.get("bed_gap")),
		entrance_space=flt(doc.get("entrance_space")),
		end_space=flt(doc.get("end_space")),
		# A blank Float reads as 0; only a value someone typed overrides the bed gap.
		partition_gap=flt(pgap) if pgap not in (None, "") and flt(pgap) > 0 else None,
		zones_per_side=int(doc.get("zones_per_side") or 0),
		use_partitions=bool(doc.get("use_partitions")),
		partitions=[
			GL.Partition(p.get("partition_name") or "", int(p.get("beds") or 0), p.get("variety") or None)
			for p in (doc.get("partitions") or [])
		],
	)


def outline_of(greenhouse: str):
	"""The greenhouse's outline from its Location, or None."""
	raw = frappe.db.get_value("Warehouse", greenhouse, "custom_location")
	if not raw:
		return None
	try:
		return json.loads(raw) if isinstance(raw, str) else raw
	except ValueError:
		return None


def _plan(doc) -> GL.Result:
	outline = outline_of(doc.greenhouse)
	if not outline:
		frappe.throw(
			f"{doc.greenhouse} has no outline yet. Draw it (or paste its GeoJSON) in the "
			"warehouse's Location first.",
			title="No outline",
		)
	try:
		return GL.plan(outline, layout_of(doc))
	except GL.LayoutError as e:
		frappe.throw(str(e), title="Layout does not fit")


def check(doc) -> None:
	"""On save: a layout that cannot fit refuses to save. A greenhouse with no outline
	yet may still be declared; it is refused at Generate instead."""
	if not doc.get("partitions") or not outline_of(doc.greenhouse):
		return
	_plan(doc)


def _check_structure(greenhouse: str) -> None:
	"""Core's Bed and Zone refuse a greenhouse whose farm is not set up for beds and
	zones; say so before writing anything instead of failing on the first row."""
	farm, kind = frappe.db.get_value("Warehouse", greenhouse, ["custom_farm", "warehouse_type"]) or (None, None)
	if not farm:
		frappe.throw(f"{greenhouse} is not on a farm. Set its Farm first.", title="No farm")
	if kind != "Greenhouse":
		frappe.throw(f"{greenhouse} must have the warehouse type Greenhouse.", title="Not a greenhouse")
	have = set(frappe.get_all("Farm Type Item", filters={"parenttype": "Farm", "parent": farm}, pluck="farm_type"))
	missing = [t for t in ("Has Beds", "Has Zones") if t not in have]
	if missing:
		frappe.throw(
			f"Farm {farm} needs {' and '.join(missing)} in its Farm Type before beds and "
			"zones can be laid out.",
			title="Farm not set up for beds",
		)


def _summary(result: GL.Result) -> dict:
	return {
		"bed_sides": len(result.beds),
		"zones": sum(len(b.zones) for b in result.beds),
		"length": result.length,
		"width": result.width,
		"used": result.used,
		"spare": result.spare,
		"first": [b.label for b in result.beds[:2]],
		"last": [b.label for b in result.beds[-2:]],
	}


@frappe.whitelist()
def preview_layout(greenhouse: str) -> dict:
	"""What Generate would write, without writing: counts, the fit, and the bed-side
	lines as GeoJSON for a map."""
	frappe.has_permission(DOCTYPE, "read", greenhouse, throw=True)
	result = _plan(frappe.get_doc(DOCTYPE, greenhouse))
	return {**_summary(result), "geojson": GL.preview(result)}


@frappe.whitelist()
def generate_layout(greenhouse: str, now: int = 0) -> dict:
	"""Write the greenhouse's beds and zones from its layout. Large greenhouses run in
	the background; the layout's Status and Last result say how it went."""
	_require_role()
	doc = frappe.get_doc(DOCTYPE, greenhouse)
	result = _plan(doc)
	_check_structure(doc.greenhouse)
	summary = _summary(result)
	if not int(now) and summary["zones"] > BACKGROUND_ABOVE:
		doc.db_set({"status": "Generating", "last_result": "Queued."})
		frappe.enqueue(
			"upande_scp.serverscripts.geo.greenhouse_layout_api._generate_job",
			queue="long", timeout=3600, greenhouse=greenhouse,
			job_id=f"scp_layout::{greenhouse}", deduplicate=True,
		)
		return {**summary, "queued": True}
	return {**summary, **_generate(doc, result), "queued": False}


def _generate_job(greenhouse: str):
	doc = frappe.get_doc(DOCTYPE, greenhouse)
	try:
		_generate(doc, _plan(doc))
		frappe.db.commit()
	except Exception:
		frappe.db.rollback()
		frappe.log_error(frappe.get_traceback(), f"Greenhouse layout: {greenhouse}")
		frappe.db.set_value(DOCTYPE, greenhouse, {"status": "Failed",
												  "last_result": "Failed; see the Error Log."})
		frappe.db.commit()


def _referenced(refs, names) -> set:
	if not names:
		return set()
	hit = set()
	for dt, field in refs:
		if frappe.db.table_exists(dt) and frappe.db.has_column(dt, field):
			hit |= set(frappe.get_all(dt, filters={field: ("in", list(names))}, pluck=field, distinct=True))
	return hit


def _set(doc, values: dict) -> bool:
	changed = False
	for k, v in values.items():
		if doc.meta.has_field(k) and doc.get(k) != v:
			doc.set(k, v)
			changed = True
	return changed


def _generate(doc, result: GL.Result) -> dict:
	gh = doc.greenhouse
	farm = frappe.db.get_value("Warehouse", gh, "custom_farm")
	existing = {
		int(r.bed): r.name
		for r in frappe.get_all("Bed", filters={"greenhouse": gh, "unit_type": "Bed"}, fields=["name", "bed"])
		if r.bed is not None
	}
	made = {"beds_created": 0, "beds_updated": 0, "zones_created": 0, "zones_updated": 0}
	keep_beds = set()
	for side in result.beds:
		name = existing.get(side.number)
		bed = frappe.get_doc("Bed", name) if name else frappe.new_doc("Bed")
		values = {
			"greenhouse": gh, "unit_type": "Bed", "bed": side.number, "farm": farm,
			"bed_length": side.length, "bed_width": side.width,
			"bed_area": round(side.length * side.width, 3),
			"custom_partition": side.partition or None,
			"custom_partition_bed": side.partition_bed,
			"custom_bed_side": side.side or None,
			"custom_bed_label": side.label,
		}
		if side.variety:
			values["variety"] = side.variety
		if bed.is_new():
			_set(bed, values)
			bed.insert(ignore_permissions=True)
			made["beds_created"] += 1
		elif _set(bed, values):
			bed.save(ignore_permissions=True)
			made["beds_updated"] += 1
		keep_beds.add(bed.name)
		made.update(_write_zones(bed.name, gh, farm, side, made))

	stale_beds = set(existing.values()) - keep_beds
	kept_beds = _referenced(BED_REFS, stale_beds)
	stale_zones = set(frappe.get_all("Zone", filters={"bed": ("in", list(stale_beds))}, pluck="name")) if stale_beds else set()
	kept_zones = _referenced(ZONE_REFS, stale_zones)
	for z in stale_zones - kept_zones:
		frappe.delete_doc("Zone", z, ignore_permissions=True, force=True)
	for b in stale_beds - kept_beds:
		if not frappe.db.exists("Zone", {"bed": b}):
			frappe.delete_doc("Bed", b, ignore_permissions=True, force=True)
		else:
			kept_beds.add(b)

	from upande_scp.serverscripts.common import cache_utils as C
	C.invalidate(C.K_BEDS_AND_ZONES_V2, C.K_ZONE_COUNT_BY_BED, C.K_BED_COUNT_BY_GH)

	zones = sum(len(b.zones) for b in result.beds)
	note = (
		f"{len(result.beds)} bed sides, {zones} zones: {made['beds_created']} beds and "
		f"{made['zones_created']} zones made, {made['beds_updated']} beds and "
		f"{made['zones_updated']} zones updated."
	)
	if kept_beds or kept_zones:
		note += (f" Kept {len(kept_beds)} beds and {len(kept_zones)} zones the layout no longer "
				 "has, because scouting or spray records point at them.")
	doc.db_set({
		"status": "Generated", "last_result": note, "beds_generated": len(result.beds),
		"zones_generated": zones, "generated_on": now_datetime(), "spare_length": result.spare,
	})
	return {**made, "kept_beds": sorted(kept_beds), "kept_zones": len(kept_zones), "note": note}


def _write_zones(bed: str, gh: str, farm: str | None, side: GL.BedSide, made: dict) -> dict:
	existing = {int(r.zone): r for r in frappe.get_all(
		"Zone", filters={"bed": bed}, fields=["name", "zone", "geojson"]) if r.zone is not None}
	for i in range(1, len(side.zones) + 1):
		gj = json.dumps(GL.zone_geojson(side, i))
		row = existing.pop(i, None)
		if row is None:
			z = frappe.new_doc("Zone")
			_set(z, {"bed": bed, "zone": i, "greenhouse": gh, "farm": farm, "geojson": gj})
			z.insert(ignore_permissions=True)
			made["zones_created"] += 1
		elif (row.geojson if isinstance(row.geojson, str) else json.dumps(row.geojson)) != gj:
			frappe.db.set_value("Zone", row.name, "geojson", gj, update_modified=True)
			made["zones_updated"] += 1
	# Zones past the new count on this bed: removed when nothing points at them.
	extra = {r.name for r in existing.values()}
	for z in extra - _referenced(ZONE_REFS, extra):
		frappe.delete_doc("Zone", z, ignore_permissions=True, force=True)
	return made
