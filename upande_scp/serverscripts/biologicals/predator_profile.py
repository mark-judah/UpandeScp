"""One predator's profile for the web app: its stages, and the kill rate of every active ingredient on it.

The kill-rate table is `Active Ingredient Predator Impact` (a child of Active Ingredient MoA, one row per
ingredient x predator x stage). This module reads it from the predator's side and lets a manager edit it,
so the table can be kept up to date without opening each ingredient. Class 1-2 are friendly to the
predator, class 3-4 kill it (`rules.HARMFUL_CLASS`). Editing is for the General Manager.
"""

from __future__ import annotations

import frappe
from frappe.utils import flt, cint

from upande_scp.serverscripts.common import site_capabilities
from upande_scp.serverscripts.biologicals import bio_request as BR

CLASSES = ("1 - Harmless", "2 - Slightly harmful", "3 - Moderately harmful", "4 - Harmful")
#: IOBC class midpoints, used when no measured mortality is given (as in seed_impacts).
MIDPOINT = {1: 15, 2: 55, 3: 90, 4: 100}
EXPOSURES = ("Direct spray and residue", "Direct spray", "Dry residue", "Ingestion of treated prey")


def _edit_role():
	if not BR.is_manager():
		frappe.throw("Only a general manager can edit kill rates.", frappe.PermissionError)


def _read_role():
	BR.scope()


def class_number(value) -> int:
	try:
		return int(str(value or "0").strip()[0])
	except (ValueError, IndexError):
		return 0


def kind_of(cls) -> str:
	return "kills" if cls >= 3 else "friendly" if cls in (1, 2) else "unknown"


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def get_predator_profile(predator):
	_read_role()
	doc = frappe.get_doc("Predator", predator)
	impacts = frappe.db.sql(
		"""select i.parent ingredient, i.stage, i.impact_class, i.mortality_pct, i.persistence_days, i.exposure,
		          i.verified, i.source, m.kind ingredient_kind
		   from `tabActive Ingredient Predator Impact` i join `tabActive Ingredient MoA` m on m.name = i.parent
		   where i.parenttype = 'Active Ingredient MoA' and i.parentfield = 'predator_impacts' and i.predator = %s
		   order by i.impact_class desc, i.parent, i.stage""", predator, as_dict=True)
	for r in impacts:
		r["cls"] = class_number(r["impact_class"])
		r["effect"] = kind_of(r["cls"])
		r["verified"] = bool(r["verified"])
	with_rows = {r["ingredient"] for r in impacts}
	return {
		"predator": doc.name, "scientific_name": doc.scientific_name, "item": doc.item,
		"stages": [{"stage": r.stage, "reading_type": r.reading_type} for r in doc.predator_stages],
		"targets": [{"pest": r.pest, "efficacy": r.efficacy, "prey_stage": r.prey_stage} for r in doc.target_pest],
		"impacts": impacts,
		"no_data": frappe.get_all("Active Ingredient MoA", filters={"name": ["not in", sorted(with_rows) or [""]]},
		                          pluck="name", order_by="name asc", limit_page_length=0),
		"classes": list(CLASSES), "exposures": list(EXPOSURES),
		"stage_options": frappe.get_all("Stage", pluck="name", order_by="name asc", limit_page_length=0),
		"can_edit": BR.is_manager()}


def _find_row(moa, predator, stage):
	for r in moa.predator_impacts:
		if r.predator == predator and (r.stage or "") == (stage or ""):
			return r
	return None


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def save_predator_impact(predator, ingredient, impact_class, stage=None, mortality_pct=None, persistence_days=None,
                         exposure=None, source=None, verified=0):
	"""Add or change one kill-rate row: this ingredient on this predator (and stage)."""
	_edit_role()
	cls = class_number(impact_class)
	if cls not in MIDPOINT:
		frappe.throw(f"Pick a class: {', '.join(CLASSES)}.")
	if stage and stage not in frappe.get_all("Predator Stages", filters={"parent": predator}, pluck="stage"):
		frappe.throw(f"{predator} has no stage {stage}. Add the stage to the predator first.")
	mortality = flt(mortality_pct) if mortality_pct not in (None, "") else float(MIDPOINT[cls])
	if not 0 <= mortality <= 100:
		frappe.throw("Mortality is a percentage between 0 and 100.")
	moa = frappe.get_doc("Active Ingredient MoA", ingredient)
	row = _find_row(moa, predator, stage) or moa.append("predator_impacts", {"predator": predator, "stage": stage or None})
	row.update({"impact_class": CLASSES[cls - 1], "mortality_pct": mortality, "persistence_days": cint(persistence_days),
	            "exposure": exposure or row.get("exposure") or None, "source": source or row.get("source"),
	            "verified": 1 if cint(verified) else 0})
	moa.flags.ignore_permissions = True
	moa.save()
	return {"ingredient": ingredient, "predator": predator, "stage": stage or "", "impact_class": row.impact_class,
	        "mortality_pct": mortality}


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def delete_predator_impact(predator, ingredient, stage=None):
	_edit_role()
	moa = frappe.get_doc("Active Ingredient MoA", ingredient)
	row = _find_row(moa, predator, stage)
	if not row:
		return {"removed": 0}
	moa.remove(row)
	moa.flags.ignore_permissions = True
	moa.save()
	return {"removed": 1}


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def set_predator_stages(predator, stages):
	"""Make the predator's stages exactly `stages` (names from the Stage master). Existing rows keep
	their image and reading type; a stage that kill-rate rows still name cannot be removed."""
	_edit_role()
	wanted = list(dict.fromkeys(BR._list(stages)))
	for s in wanted:
		if not frappe.db.exists("Stage", s):
			frappe.throw(f"{s} is not a stage. Add it to the Stage list first.")
	doc = frappe.get_doc("Predator", predator)
	used = set(frappe.db.sql_list("""select distinct stage from `tabActive Ingredient Predator Impact`
	                                 where predator = %s and ifnull(stage, '') <> ''""", predator))
	gone = [r.stage for r in doc.predator_stages if r.stage not in wanted]
	blocked = [s for s in gone if s in used]
	if blocked:
		frappe.throw(f"Kill rates still use {', '.join(blocked)}. Remove those rows first.")
	have = {r.stage for r in doc.predator_stages}
	doc.set("predator_stages", [r for r in doc.predator_stages if r.stage in wanted])
	for s in wanted:
		if s not in have:
			doc.append("predator_stages", {"stage": s, "reading_type": "Count"})
	doc.flags.ignore_permissions = True
	doc.save()
	return {"stages": wanted}
