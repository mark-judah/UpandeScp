"""Retire spray products nobody uses, and bring them back.

A site accumulates far more Spray Products than its farms ever spray. This finds the
ones that are dead weight and sets ``Spray Product.retired`` so they stop being offered
in the Application Plan product pickers. Nothing is deleted: the Item, the Spray Product
(rates, codes, targets), stock, BOMs, Work Orders and every past plan or report keep
working, because ``crop_protection.get_spray_product`` and the reads by item code ignore
``retired`` on purpose. Only the places a product is *offered* skip it.

What counts as "sprayed"
------------------------
A Work Order (the Application Plan) line for the product on a submitted Work Order that
was really applied: the line has consumed stock, or the order is Completed. Plus a Spray
Application Logsheet pesticide row. The date is the order's planned date (the date
manufacture/issue are posted on) capped at today, or the logsheet date.

Rules, each recorded as the reason on the row
---------------------------------------------
* not sprayed in the last ``days`` days (default 365)
* a Foliar that has never been on any plan (not cancelled)

Never retired, whatever the rules say
-------------------------------------
* a product on a plan that is still open (Draft / Not Started / In Process)
* a product whose Item was created inside the window (no chance to be used yet)
* a product with stock on hand in any warehouse (``skip_in_stock``, default on)

Per farm: product lists are not per farm here (a product is offered to every farm), so a
product is retired only when it has not been sprayed on ANY farm. The per-farm last-used
dates are returned so the reviewer can see where a product was last used.
"""
from __future__ import annotations

import json

import frappe
from frappe.utils import add_days, cint, flt, getdate, nowdate

from upande_scp.serverscripts.common.cache_utils import K_CHEMICALS_LIST, invalidate

from .admin import _require_admin

PRODUCT = "Spray Product"
OPEN_STATUSES = ("Draft", "Not Started", "In Process")


def _usage(codes: list[str]) -> dict[str, dict]:
	"""Per item: last sprayed date/farm, per-farm last sprayed, plan counts, open plan."""
	if not codes:
		return {}
	today = getdate(nowdate())
	out: dict[str, dict] = {
		c: {"last_sprayed": None, "last_farm": None, "by_farm": {}, "plans": 0, "open": 0}
		for c in codes
	}

	def _note(code, when, farm):
		u = out[code]
		if when is None:
			return
		when = min(getdate(when), today)
		if farm and (farm not in u["by_farm"] or when > u["by_farm"][farm]):
			u["by_farm"][farm] = when
		if u["last_sprayed"] is None or when > u["last_sprayed"]:
			u["last_sprayed"] = when
			u["last_farm"] = farm

	rows = frappe.db.sql(
		"""SELECT woi.item_code, wo.docstatus, wo.status, wo.planned_start_date,
		          woi.consumed_qty, w.custom_farm AS farm
		   FROM `tabWork Order Item` woi
		   JOIN `tabWork Order` wo ON wo.name = woi.parent
		   LEFT JOIN `tabWarehouse` w
		          ON w.name = COALESCE(NULLIF(wo.custom_greenhouse, ''), NULLIF(wo.fg_warehouse, ''))
		   WHERE wo.docstatus < 2 AND woi.item_code IN %(codes)s""",
		{"codes": tuple(codes)},
		as_dict=True,
	)
	for r in rows:
		u = out[r.item_code]
		u["plans"] += 1
		if r.status in OPEN_STATUSES:
			u["open"] += 1
		if r.docstatus == 1 and (flt(r.consumed_qty) > 0 or r.status == "Completed"):
			_note(r.item_code, r.planned_start_date, r.farm)

	# Logsheet rows name the product by item_name or item_code.
	names = {}
	for r in frappe.get_all(
		"Item", filters={"name": ["in", codes]}, fields=["name", "item_name"], limit_page_length=0
	):
		names[r.name] = r.name
		if r.item_name:
			names.setdefault(r.item_name, r.name)
	farm_col = "s.farm" if frappe.db.has_column("Spray Application Logsheet", "farm") else "NULL"
	logs = frappe.db.sql(
		f"""SELECT p.pesticide_name, s.date, {farm_col} AS farm
		    FROM `tabSpray Application Pesticide` p
		    JOIN `tabSpray Application Logsheet` s ON s.name = p.parent
		    WHERE s.docstatus < 2 AND IFNULL(p.pesticide_name, '') <> ''""",
		as_dict=True,
	)
	for r in logs:
		code = names.get(r.pesticide_name)
		if code:
			_note(code, r.date, r.farm)
	return out


def _in_stock(codes: list[str]) -> dict[str, float]:
	if not codes:
		return {}
	rows = frappe.db.sql(
		"""SELECT item_code, SUM(actual_qty) q FROM `tabBin`
		   WHERE item_code IN %(codes)s GROUP BY item_code HAVING SUM(actual_qty) > 0""",
		{"codes": tuple(codes)},
		as_dict=True,
	)
	return {r.item_code: float(r.q) for r in rows}


def review(days: int = 365, skip_in_stock: bool = True) -> dict:
	"""Compute what would be retired. Read-only."""
	days = cint(days) or 365
	cutoff = getdate(add_days(nowdate(), -days))
	products = frappe.get_all(
		PRODUCT,
		filters={"retired": 0, "disabled": 0},
		fields=["name", "item", "category", "product_name"],
		limit_page_length=0,
	)
	codes = [p.item for p in products]
	item_info = {
		r.name: r
		for r in frappe.get_all(
			"Item",
			filters={"name": ["in", codes]} if codes else {"name": ""},
			fields=["name", "item_name", "creation"],
			limit_page_length=0,
		)
	}
	usage = _usage(codes)
	stock = _in_stock(codes)

	retire, kept = [], {"used": 0, "open_plan": 0, "recent": 0, "in_stock": 0}
	for p in products:
		u = usage[p.item]
		last = u["last_sprayed"]
		item = item_info.get(p.item)
		if last and last >= cutoff:
			kept["used"] += 1
			continue
		if u["open"]:
			kept["open_plan"] += 1
			continue
		if item and getdate(item.creation) >= cutoff:
			kept["recent"] += 1
			continue
		if skip_in_stock and p.item in stock:
			kept["in_stock"] += 1
			continue
		if p.category == "Foliar" and not u["plans"]:
			reason = "Foliar never included in any plan"
		elif last:
			reason = f"Not sprayed in {days} days (last sprayed {last})"
		else:
			reason = f"Never sprayed (none in {days} days)"
		retire.append({
			"item": p.item,
			"item_name": (item.item_name if item else None) or p.product_name or p.item,
			"type": p.category,
			"last_used": str(last) if last else None,
			"last_used_farm": u["last_farm"],
			"farms_used": {f: str(d) for f, d in sorted(u["by_farm"].items())},
			"plans": u["plans"],
			"stock": stock.get(p.item, 0),
			"reason": reason,
		})
	retire.sort(key=lambda r: (r["type"], r["item_name"] or ""))
	by_type: dict[str, int] = {}
	for r in retire:
		by_type[r["type"]] = by_type.get(r["type"], 0) + 1
	return {
		"days": days,
		"cutoff": str(cutoff),
		"total_active": len(products),
		"to_retire": len(retire),
		"by_type": by_type,
		"kept": kept,
		"items": retire,
	}


@frappe.whitelist()
def retire_unused_products(dry_run=1, days: int = 365, skip_in_stock=1, items=None) -> dict:
	"""List (dry_run, the default) or retire the spray products nobody uses.

	``items``: optional list of item codes to apply to (a subset the reviewer ticked);
	anything not in the computed list is ignored, so a stale tab cannot retire a product
	that has been used since.
	"""
	_require_admin()
	result = review(days, bool(cint(skip_in_stock)))
	result["dry_run"] = bool(cint(dry_run))
	result["retired"] = 0
	if result["dry_run"]:
		return result
	if isinstance(items, str):
		items = json.loads(items) if items.strip() else None
	wanted = set(items) if items else None
	today = nowdate()
	n = 0
	for r in result["items"]:
		if wanted is not None and r["item"] not in wanted:
			continue
		frappe.db.set_value(
			PRODUCT, r["item"],
			{"retired": 1, "retired_on": today, "retired_reason": r["reason"]},
			update_modified=False,
		)
		n += 1
	frappe.db.commit()
	invalidate(K_CHEMICALS_LIST)
	result["retired"] = n
	return result


@frappe.whitelist()
def list_retired_products(query: str = "") -> list[dict]:
	_require_admin()
	filters: dict = {"retired": 1}
	if (query or "").strip():
		filters["product_name"] = ["like", f"%{query.strip()}%"]
	return frappe.get_all(
		PRODUCT,
		filters=filters,
		fields=["item", "product_name as item_name", "category as type", "retired_on", "retired_reason as reason"],
		order_by="product_name",
		limit_page_length=0,
	)


@frappe.whitelist()
def restore_product(items) -> dict:
	"""Un-retire one item or a list of them. Back in the pickers immediately."""
	_require_admin()
	if isinstance(items, str):
		try:
			items = json.loads(items)
		except ValueError:
			items = [items]
	if isinstance(items, str):
		items = [items]
	n = 0
	for code in items or []:
		if frappe.db.exists(PRODUCT, {"item": code, "retired": 1}):
			frappe.db.set_value(
				PRODUCT, code, {"retired": 0, "retired_on": None, "retired_reason": None},
				update_modified=False,
			)
			n += 1
	frappe.db.commit()
	invalidate(K_CHEMICALS_LIST)
	return {"restored": n}
