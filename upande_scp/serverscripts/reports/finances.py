"""Crop-protection finances — what was spent on chemicals and foliars, and on
what it was spent, over a period. Ported from mona (roadmap item 9).

Cost is the ACTUAL value of product consumed: the submitted Stock Entry lines'
``amount`` (qty x valuation at posting), not the work-order plan.

COUNT EACH UNIT ONCE, WHERE IT LEAVES THE STORE FOR USE (F2):

  * ``Material Transfer for Manufacture`` (kaitet's "CSU Chemical Transfer")
    — store into the CSU, against a work order.
  * ``Material Issue`` — issued straight from a store.
  * kaitet's ``Chemical Spray`` is a Material Issue. It counts only when its
    source is not a WIP area (CSU): product in a CSU was already counted on the
    transfer that put it there. The same holds for any issue out of a CSU.

Excluded: ``Chemical Loaning`` (farm-to-farm move), ``Chemical Mixing`` and
``Manufacture`` (tank-mix internals that consume what the transfer already
counted), ``Material Transfer`` and ``Material Receipt``.

Only lines whose Item sits in a configured crop-protection group count. On
kaitet.local the Chemical Spray lines issue the tank-mix item (group "Chemical
Mix") out of the greenhouse, so they fall out on the group filter — which is
correct: that mix's value is the chemicals already counted on the transfer.

ATTRIBUTION IS A CONVENTION, NOT A MEASUREMENT. One tank is sprayed at one
rate; nothing in the data says how much of a mixed dose was "for" which pest.
Where a product's own targets pin the cost down, the cell is ``attributed``;
otherwise it is divided equally across the plan's targets and marked ``split``.
Foliars never borrow the plan's pest/disease targets: a foliar with no matching
target lands in ``Nutrition``.

Zero-valuation lines (F5) count as 0 and are listed under ``no_valuation`` so a
missing cost is visible instead of silently cheap.
"""

from __future__ import annotations

import re

import frappe
from upande_scp.serverscripts.common import site_capabilities
from frappe.utils import flt, now_datetime

from upande_scp.serverscripts.common import crop_catalog, crop_protection, crop_scope

FINANCE_ROLES = ("SCP General Manager", "System Manager", "SCP CEO")
NUTRITION = "Nutrition"
UNATTRIBUTED = "Unattributed"
UNASSIGNED_FARM = "Unassigned"

CONSUMPTION_PURPOSES = ("Material Transfer for Manufacture", "Material Issue")
#: Custom types that never count, whatever purpose a site maps them to.
EXCLUDED_TYPES = frozenset({"Chemical Loaning", "Chemical Mixing", "Manufacture", "Material Receipt"})

_SQL = """
	SELECT se.name AS stock_entry, se.posting_date, se.stock_entry_type, se.purpose,
	       sed.s_warehouse, sed.item_code, sed.transfer_qty AS qty, sed.stock_uom,
	       sed.amount, sed.cost_center,
	       i.item_group, i.item_name,
	       wo.custom_greenhouse AS greenhouse, wo.custom_targets AS targets,
	       gh.custom_farm AS gh_farm, sw.custom_farm AS src_farm,
	       se.owner AS issued_by, iu.full_name AS issued_by_name,
	       sed.material_request, {requested_by} AS requested_by
	FROM `tabStock Entry` se
	JOIN `tabStock Entry Detail` sed ON sed.parent = se.name
	JOIN `tabItem` i ON i.name = sed.item_code
	LEFT JOIN `tabWork Order` wo ON wo.name = se.work_order
	LEFT JOIN `tabWarehouse` gh ON gh.name = wo.custom_greenhouse
	LEFT JOIN `tabWarehouse` sw ON sw.name = sed.s_warehouse
	LEFT JOIN `tabUser` iu ON iu.name = se.owner
	LEFT JOIN `tabMaterial Request` mr ON mr.name = sed.material_request
	WHERE se.docstatus = 1
	  AND se.purpose IN %(purposes)s
	  AND se.posting_date BETWEEN %(f)s AND %(t)s
	  AND i.item_group IN %(groups)s
	ORDER BY se.posting_date, se.name, sed.idx
"""


def _requested_by_sql() -> str:
	"""Who raised the Material Request, where the site records it (a custom field); else NULL.
	Not every site has the field — naming a missing column fails the whole report."""
	for field in ("custom_employee_name", "custom_requested_by"):
		if frappe.db.has_column("Material Request", field):
			return f"mr.{field}"
	return "NULL"


def _ensure_finance_role() -> None:
	user = frappe.session.user
	if user == "Administrator" or set(FINANCE_ROLES) & set(frappe.get_roles(user)):
		return
	frappe.throw(
		"Crop-protection finances requires the SCP General Manager role.",
		frappe.PermissionError,
	)


def _counted(line, is_wip) -> bool:
	"""F2: does this line record product leaving the store for use?"""
	if line.get("stock_entry_type") in EXCLUDED_TYPES:
		return False
	purpose = line.get("purpose")
	if purpose in ("Material Transfer for Manufacture", "Material Issue"):
		# Out of a CSU it was already counted on the transfer into it, so a
		# CSU-to-CSU transfer or a spray out of a CSU is not counted again.
		return not is_wip(line.get("s_warehouse"))
	return False


def _attribute(kind, product_targets, plan_targets):
	"""(buckets, is_split) — see the module docstring.

	"No plan targets" is decided FIRST, for every kind: a line issued straight
	from the store has no greenhouse and no target, and inventing a Nutrition
	bucket for it would file it under a greenhouse that never received it.
	"""
	if not plan_targets:
		return [], False
	relevant = [t for t in plan_targets if t in product_targets]
	if relevant:
		return relevant, False
	if kind == "foliar":
		return [NUTRITION], False
	return list(plan_targets), True


def _new_cell():
	return {"value": 0.0, "attributed": 0.0, "split": 0.0, "split_items": set()}


def _build(
	lines, *, pests, diseases, product_targets, classify, is_wip, farm_scope=None, farm=None, collect=None
) -> dict:
	"""Fold stock lines into the report. Pure apart from the injected lookups.

	``farm_scope``: None = no restriction; a set = only these farms. A line's
	farm is its work order greenhouse's farm, else its source store's farm.

	``collect``: optional dict the matrix and transfer-list endpoints pass to get
	the per-line facts of every counted line (``collect["lines"]``) and every farm
	in scope before the farm filter (``collect["farms"]``). The report itself is
	unchanged by it, which is what keeps those views reconciled with this one.
	"""
	valid = set(pests) | set(diseases)
	names: dict = {}
	data: dict = {}  # farm -> (greenhouse, kind) -> target -> cell
	unattributed: dict = {}  # (farm, cost_center, kind, material_request, issued_by) -> entry
	foliar_gh: dict = {}  # (farm, greenhouse) -> {value, items: code -> {value, qty, uom}}
	untargeted: dict = {}
	no_valuation: list = []
	per_target: dict = {}  # target -> {value, attributed, split, houses}
	totals_by_kind = {"chemical": 0.0, "foliar": 0.0}

	for r in lines:
		if not _counted(r, is_wip):
			continue
		f = r.get("gh_farm") or r.get("src_farm") or UNASSIGNED_FARM
		if farm_scope is not None and f not in farm_scope:
			continue
		if collect is not None:
			collect.setdefault("farms", set()).add(f)
		if farm and f != farm:
			continue

		code = r["item_code"]
		kind = classify(r.get("item_group")) or "chemical"
		amount = flt(r.get("amount"))

		# Only real pests/diseases — plans also record husbandry ops like
		# "Re-bending" in custom_targets, which are not a spend target.
		plan_targets = []
		for t in (r.get("targets") or "").split("\n"):
			t = t.strip()
			if t and t in valid and t not in plan_targets:
				plan_targets.append(t)

		if collect is not None:
			# _attribute gives no buckets exactly when there are no plan targets.
			collect.setdefault("lines", []).append({
				"farm": f,
				"stock_entry": r.get("stock_entry"),
				"posting_date": str(r.get("posting_date") or ""),
				"s_warehouse": r.get("s_warehouse"),
				"greenhouse": r.get("greenhouse"),
				"item_code": code,
				"item_name": r.get("item_name") or code,
				"kind": kind,
				"qty": flt(r.get("qty")),
				"uom": r.get("stock_uom"),
				"amount": amount,
				"unaccounted": not plan_targets or not r.get("greenhouse"),
				"material_request": r.get("material_request") or None,
				"issued_by": r.get("issued_by") or None,
				"issued_by_name": r.get("issued_by_name") or r.get("issued_by") or None,
			})
		if not amount:
			no_valuation.append({
				"stock_entry": r.get("stock_entry"),
				"posting_date": str(r.get("posting_date") or ""),
				"item_code": code,
				"item_name": r.get("item_name") or code,
				"kind": kind,
				"qty": flt(r.get("qty")),
				"uom": r.get("stock_uom"),
				"greenhouse": r.get("greenhouse"),
				"farm": f,
			})
			continue

		names[code] = r.get("item_name") or code
		totals_by_kind[kind] = totals_by_kind.get(kind, 0.0) + amount

		ptargets = product_targets(code)
		if not ptargets:
			u = untargeted.setdefault(
				code, {"item_code": code, "item_name": names[code], "kind": kind, "value": 0.0}
			)
			u["value"] += amount

		# Foliar per greenhouse: every foliar line that reached a known greenhouse, whatever its
		# targets (a foliar without a matching target still went to that house).
		if kind == "foliar" and r.get("greenhouse"):
			fg = foliar_gh.setdefault((f, r["greenhouse"]), {"value": 0.0, "items": {}})
			fg["value"] += amount
			it = fg["items"].setdefault(code, {"value": 0.0, "qty": 0.0, "uom": r.get("stock_uom")})
			it["value"] += amount
			it["qty"] += flt(r.get("qty"))

		buckets, is_split = _attribute(kind, ptargets, plan_targets)
		if not buckets or not r.get("greenhouse"):
			mr = r.get("material_request") or ""
			who = r.get("issued_by") or ""
			key = (f, r.get("cost_center") or UNATTRIBUTED, kind, mr, who)
			u = unattributed.setdefault(key, {
				"value": 0.0,
				"issued_by_name": r.get("issued_by_name") or who,
				"requested_by": r.get("requested_by") or "",
				"stock_entries": set(),
			})
			u["value"] += amount
			u["stock_entries"].add(r.get("stock_entry"))
			continue

		share = amount / len(buckets)
		row = data.setdefault(f, {}).setdefault((r["greenhouse"], kind), {})
		for b in buckets:
			cell = row.setdefault(b, _new_cell())
			cell["value"] += share
			if is_split:
				cell["split"] += share
				cell["split_items"].add(code)
			else:
				cell["attributed"] += share
			if b in valid:
				pt = per_target.setdefault(b, {"value": 0.0, "attributed": 0.0, "split": 0.0, "houses": set()})
				pt["value"] += share
				pt["split" if is_split else "attributed"] += share
				pt["houses"].add(r["greenhouse"])

	# ---- shape the payload -------------------------------------------
	farms_out = []
	for f in sorted(data):
		rows = data[f]
		targets = sorted({t for cells in rows.values() for t in cells}, key=lambda t: (t == NUTRITION, t))
		target_totals = dict.fromkeys(targets, 0.0)
		rows_out = []
		for (greenhouse, kind) in sorted(rows):
			cells = rows[(greenhouse, kind)]
			costs = {}
			for t in targets:
				c = cells.get(t)
				costs[t] = {
					"value": round(c["value"], 2) if c else 0.0,
					"attributed": round(c["attributed"], 2) if c else 0.0,
					"split": round(c["split"], 2) if c else 0.0,
					"split_items": sorted(c["split_items"]) if c else [],
				}
				if c:
					target_totals[t] += c["value"]
			rows_out.append({
				"greenhouse": greenhouse,
				"kind": kind,
				"costs": costs,
				"total": round(sum(c["value"] for c in cells.values()), 2),
			})
		farms_out.append({
			"farm": f,
			"targets": targets,
			"rows": rows_out,
			"target_totals": {t: round(v, 2) for t, v in target_totals.items()},
			"total": round(sum(target_totals.values()), 2),
		})

	target_sum = sum(p["value"] for p in per_target.values())
	cost_per_target = sorted(
		(
			{
				"target": t,
				"kind": "pest" if t in pests else "disease",
				"value": round(p["value"], 2),
				"attributed": round(p["attributed"], 2),
				"split": round(p["split"], 2),
				"share": round(p["value"] / target_sum, 4) if target_sum else 0.0,
				"houses": len(p["houses"]),
			}
			for t, p in per_target.items()
		),
		key=lambda x: (-x["value"], x["target"]),
	)

	unattributed_out = sorted(
		(
			{
				"farm": fm,
				"cost_center": cc,
				"kind": k,
				"value": round(u["value"], 2),
				# who/what it came through: the Material Request (if any) and who issued it out
				"material_request": mr or None,
				"requested_by": u["requested_by"] or None,
				"issued_by": who or None,
				"issued_by_name": u["issued_by_name"] or None,
				"stock_entries": sorted(u["stock_entries"]),
			}
			for (fm, cc, k, mr, who), u in unattributed.items()
		),
		key=lambda x: (-x["value"], x["farm"], x["material_request"] or "", x["issued_by"] or ""),
	)

	def _rollup(field, label_field=None):
		acc: dict = {}
		for u in unattributed_out:
			key = u[field] or ""
			a = acc.setdefault(key, {field: u[field], "value": 0.0, "stock_entries": set()})
			if label_field:
				a[label_field] = u[label_field]
			a["value"] += u["value"]
			a["stock_entries"].update(u["stock_entries"])
		return sorted(
			({**a, "value": round(a["value"], 2), "stock_entries": len(a["stock_entries"])} for a in acc.values()),
			key=lambda x: -x["value"],
		)

	foliar_by_greenhouse = sorted(
		(
			{
				"farm": fm,
				"greenhouse": gh,
				"value": round(fg["value"], 2),
				"items": sorted(
					(
						{
							"item_code": c,
							"item_name": names.get(c, c),
							"value": round(i["value"], 2),
							"qty": round(i["qty"], 3),
							"uom": i["uom"],
						}
						for c, i in fg["items"].items()
					),
					key=lambda x: -x["value"],
				),
			}
			for (fm, gh), fg in foliar_gh.items()
		),
		key=lambda x: (x["farm"], -x["value"], x["greenhouse"]),
	)
	untargeted_out = sorted(
		({**u, "value": round(u["value"], 2)} for u in untargeted.values()),
		key=lambda x: -x["value"],
	)

	return {
		"as_of": now_datetime().isoformat(timespec="seconds"),
		"currency": frappe.db.get_default("currency") or "KES",
		# item_code -> item_name, sent once rather than repeated on every cell.
		"item_names": names,
		"farms": farms_out,
		"cost_per_target": cost_per_target,
		"unattributed": unattributed_out,
		"unattributed_by_mr": _rollup("material_request", "requested_by"),
		"unattributed_by_issuer": _rollup("issued_by", "issued_by_name"),
		"foliar_by_greenhouse": foliar_by_greenhouse,
		"untargeted_items": untargeted_out,
		"no_valuation": no_valuation,
		"totals_by_kind": {k: round(v, 2) for k, v in totals_by_kind.items()},
		"grand_total": round(
			sum(fo["total"] for fo in farms_out) + sum(u["value"] for u in unattributed_out), 2
		),
	}


def _wip_matcher():
	"""`is_wip_area` with the keyword list read once, not once per line."""
	from upande_scp.serverscripts.spray_plan_creator.crop_settings import wip_keywords

	# Letter-bounded, not \b: "CSU1" and "CSU_2" match, "Focus Store" still does not.
	patterns = [
		re.compile(rf"(?<![A-Za-z]){re.escape(w)}(?![A-Za-z])", re.IGNORECASE) for w in wip_keywords()
	]
	return lambda name: any(p.search(name or "") for p in patterns)


def _target_lookup():
	cache: dict = {}

	def lookup(code):
		if code not in cache:
			names = set()
			for t in crop_protection.get_product_targets(code):
				if t.get("pest"):
					names.add(t["pest"])
				if t.get("disease"):
					names.add(t["disease"])
			cache[code] = names
		return cache[code]

	return lookup


UNACCOUNTED_KEY = "__unaccounted__"
#: Sentinel for "stock entries with no material request / no issuer" in the transfer list filters.
NONE_KEY = "__none__"
MAX_PAGE_SIZE = 200


def _page_args(page, page_size, default_size=25) -> tuple[int, int]:
	page = max(1, int(page or 1))
	size = int(page_size or default_size)
	return page, max(1, min(size, MAX_PAGE_SIZE))


def _run(from_date, to_date, farm, crop, collect=None) -> dict:
	"""Load the lines and fold them — the one path every finance view goes through."""
	canon = crop_catalog.resolve_crop(crop) if crop else ""
	farm_scope = crop_scope.scoped_farms(canon or None)

	groups = crop_protection.product_groups()
	lines = []
	if groups:
		# No configured groups: `IN ()` is a syntax error, and an unconfigured
		# site genuinely has nothing to report.
		lines = frappe.db.sql(
			_SQL.format(requested_by=_requested_by_sql()),
			{"f": from_date, "t": to_date, "groups": groups, "purposes": CONSUMPTION_PURPOSES},
			as_dict=True,
		)

	return _build(
		lines,
		pests=set(frappe.get_all("Pest", pluck="name")),
		diseases=set(frappe.get_all("Plant Disease", pluck="name")),
		product_targets=_target_lookup(),
		classify=crop_protection.classify_item_group,
		is_wip=_wip_matcher(),
		farm_scope=farm_scope,
		farm=farm or None,
		collect=collect,
	)


@frappe.whitelist()
@site_capabilities.requires("finances")
def chemical_cost_by_target(
	from_date: str, to_date: str, farm: str | None = None, crop: str | None = None
) -> dict:
	"""Greenhouse x target crop-protection spend for the period.

	``crop`` (the route crop) limits the farms to that crop's, intersected with
	the farms the user may see (piece 1 crop scoping).
	"""
	_ensure_finance_role()
	return _run(from_date, to_date, farm, crop)


# ---------------------------------------------------------------------------
# Chemicals matrix: item x greenhouse
# ---------------------------------------------------------------------------
def _matrix(lines, *, page=1, page_size=25, query=None) -> dict:
	"""Item x greenhouse matrix over the counted lines of ``_build``.

	Cost is each line's stock-entry ``amount``, so the grand total is the report's
	grand total. A line that cannot be pinned to a greenhouse (no work order, or a
	plan with no pest/disease) lands in the Unaccounted column. Rows are paged on
	the server; column and grand totals always cover every row, not just the page.
	"""
	page, size = _page_args(page, page_size)
	cols: dict = {}
	items: dict = {}
	for ln in lines:
		key = UNACCOUNTED_KEY if ln["unaccounted"] else ln["greenhouse"]
		col = cols.setdefault(key, {"key": key, "label": key if key != UNACCOUNTED_KEY else "Unaccounted",
			"farm": None if key == UNACCOUNTED_KEY else ln["farm"], "value": 0.0, "qty": 0.0})
		it = items.setdefault(ln["item_code"], {
			"item_code": ln["item_code"], "item_name": ln["item_name"], "kind": ln["kind"],
			"uom": ln["uom"], "value": 0.0, "qty": 0.0, "cells": {},
		})
		cell = it["cells"].setdefault(key, {"value": 0.0, "qty": 0.0})
		for target in (cell, it, col):
			target["value"] += ln["amount"]
			target["qty"] += ln["qty"]

	ordered = sorted(
		(c for k, c in cols.items() if k != UNACCOUNTED_KEY), key=lambda c: (c["farm"] or "", c["label"])
	)
	if UNACCOUNTED_KEY in cols:
		ordered.append(cols[UNACCOUNTED_KEY])

	rows = sorted(items.values(), key=lambda i: (-i["value"], i["item_name"]))
	q = (query or "").strip().lower()
	if q:
		rows = [i for i in rows if q in i["item_name"].lower() or q in i["item_code"].lower()]
	total_rows = len(rows)
	# Totals cover the search too, so the footer always adds up what is listed.
	grand = sum(i["value"] for i in rows)
	col_totals = {c["key"]: 0.0 for c in ordered}
	col_qty = {c["key"]: 0.0 for c in ordered}
	for i in rows:
		for k, c in i["cells"].items():
			col_totals[k] += c["value"]
			col_qty[k] += c["qty"]

	def _r(c):
		return {"value": round(c["value"], 2), "qty": round(c["qty"], 3)}

	page_rows = rows[(page - 1) * size : page * size]
	return {
		"columns": [{**{k: c[k] for k in ("key", "label", "farm")},
			"value": round(col_totals[c["key"]], 2), "qty": round(col_qty[c["key"]], 3)} for c in ordered],
		"rows": [{
			"item_code": i["item_code"], "item_name": i["item_name"], "kind": i["kind"], "uom": i["uom"],
			**_r(i), "cells": {k: _r(c) for k, c in i["cells"].items()},
		} for i in page_rows],
		"grand_total": round(grand, 2),
		"unaccounted_total": round(col_totals.get(UNACCOUNTED_KEY, 0.0), 2),
		"total_rows": total_rows,
		"page": page,
		"page_size": size,
	}


@frappe.whitelist()
@site_capabilities.requires("finances")
def chemical_matrix(
	from_date: str,
	to_date: str,
	farm: str | None = None,
	crop: str | None = None,
	page: int = 1,
	page_size: int = 25,
	query: str | None = None,
) -> dict:
	"""Chemicals and foliars by greenhouse: how much was spent, where, and what is unaccounted."""
	_ensure_finance_role()
	collect: dict = {}
	report = _run(from_date, to_date, farm, crop, collect)
	out = _matrix(collect.get("lines", []), page=page, page_size=page_size, query=query)
	out.update({
		"currency": report["currency"],
		"farm_options": sorted(collect.get("farms", set())),
		"report_grand_total": report["grand_total"],
	})
	return out


# ---------------------------------------------------------------------------
# Unaccounted transfers (stock-entry level) and the stock entry modal
# ---------------------------------------------------------------------------
def _transfer_rows(lines, *, material_request=None, issued_by=None) -> list:
	"""The unaccounted lines folded to one row per stock entry, newest first."""
	acc: dict = {}
	for ln in lines:
		if not ln["unaccounted"]:
			continue
		mr, who = ln["material_request"], ln["issued_by"]
		if material_request is not None and (mr or NONE_KEY) != material_request:
			continue
		if issued_by is not None and (who or NONE_KEY) != issued_by:
			continue
		a = acc.setdefault(ln["stock_entry"], {
			"stock_entry": ln["stock_entry"], "posting_date": ln["posting_date"],
			"from_warehouse": ln["s_warehouse"], "farm": ln["farm"],
			"material_request": mr, "issued_by": who, "issued_by_name": ln["issued_by_name"],
			"value": 0.0, "items": 0,
		})
		a["value"] += ln["amount"]
		a["items"] += 1
	return sorted(
		({**a, "value": round(a["value"], 2)} for a in acc.values()),
		key=lambda a: (a["posting_date"], a["stock_entry"]),
		reverse=True,
	)


@frappe.whitelist()
@site_capabilities.requires("finances")
def unattributed_transfers(
	from_date: str,
	to_date: str,
	farm: str | None = None,
	crop: str | None = None,
	material_request: str | None = None,
	issued_by: str | None = None,
	page: int = 1,
	page_size: int = 25,
) -> dict:
	"""The unaccounted stock entries, one row each, paged on the server.

	``material_request`` / ``issued_by`` narrow the list; ``"__none__"`` means "none recorded".
	"""
	_ensure_finance_role()
	page, size = _page_args(page, page_size)
	collect: dict = {}
	_run(from_date, to_date, farm, crop, collect)
	rows = _transfer_rows(
		collect.get("lines", []), material_request=material_request or None, issued_by=issued_by or None
	)
	return {
		"rows": rows[(page - 1) * size : page * size],
		"total": len(rows),
		"total_value": round(sum(r["value"] for r in rows), 2),
		"page": page,
		"page_size": size,
	}


@frappe.whitelist()
@site_capabilities.requires("finances")
def stock_entry_detail(name: str) -> dict:
	"""What a stock entry moved out, and when: for the unaccounted views' modal."""
	_ensure_finance_role()
	if not name or not frappe.db.exists("Stock Entry", {"name": name, "docstatus": 1}):
		frappe.throw("Stock Entry not found.", frappe.DoesNotExistError)
	se = frappe.db.get_value(
		"Stock Entry",
		name,
		["name", "posting_date", "posting_time", "creation", "owner", "stock_entry_type", "purpose",
		 "from_warehouse", "to_warehouse", "work_order", "remarks", "total_amount"],
		as_dict=True,
	)
	items = frappe.get_all(
		"Stock Entry Detail",
		filters={"parent": name, "parenttype": "Stock Entry"},
		fields=["item_code", "item_name", "qty", "uom", "transfer_qty", "stock_uom", "basic_rate",
			"valuation_rate", "amount", "s_warehouse", "t_warehouse", "material_request"],
		order_by="idx",
	)
	mrs = sorted({i["material_request"] for i in items if i.get("material_request")})
	owner_name = frappe.db.get_value("User", se.owner, "full_name") or se.owner
	return {
		"name": se.name,
		"posting_date": str(se.posting_date or ""),
		"posting_time": str(se.posting_time or ""),
		"created": str(se.creation or ""),
		"stock_entry_type": se.stock_entry_type,
		"purpose": se.purpose,
		"from_warehouse": se.from_warehouse,
		"to_warehouse": se.to_warehouse,
		"work_order": se.work_order,
		"remarks": se.remarks,
		"made_by": se.owner,
		"made_by_name": owner_name,
		"material_requests": mrs,
		"currency": frappe.db.get_default("currency") or "KES",
		"total": round(sum(flt(i["amount"]) for i in items), 2),
		"items": [{
			"item_code": i["item_code"], "item_name": i["item_name"], "qty": flt(i["qty"]), "uom": i["uom"],
			"rate": flt(i["valuation_rate"] or i["basic_rate"]), "amount": flt(i["amount"]),
			"from_warehouse": i["s_warehouse"], "to_warehouse": i["t_warehouse"],
		} for i in items],
	}
