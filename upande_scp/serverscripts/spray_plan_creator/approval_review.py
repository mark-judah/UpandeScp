"""Approval-page review endpoint with IRAC/FRAC resistance warnings."""
from __future__ import annotations

import frappe
from frappe.utils import add_days, flt, get_datetime, now_datetime

from upande_scp.serverscripts.spray_plan_creator.quantities import absolute_to_rate
from upande_scp.serverscripts.common import crop_catalog
from upande_scp.serverscripts.common.spray_rates import (
    line_basis,
    pick_row,
    place_kind_of,
    rate_from_quantity,
    rate_unit,
    rates_for,
    rate_status as rate_status_for,
    WATER,
)
from upande_scp.serverscripts.spray_compliance import context as C


@frappe.whitelist()
def get_approval_review(wo_name: str) -> dict:
    wo = frappe.get_doc("Work Order", wo_name)
    if wo.custom_type != "Application Floor Plan":
        frappe.throw("This endpoint only supports Application Floor Plan work orders.")

    settings = frappe.get_single("Scouting and Crop Protection Settings")
    irac_window = settings.irac_rotation_window_days or 14
    frac_window = settings.frac_rotation_window_days or 21

    # A product's codes = its linked ingredients' codes + hand-entered ones (spec D9).
    crop = crop_catalog.crop_for_greenhouse(wo.custom_greenhouse)
    area_m2 = flt(wo.custom_area) * 10000.0
    water_l = flt(wo.custom_water_volume)
    place_kind = place_kind_of(wo.custom_greenhouse)
    products = C.load_products([r.item_code for r in wo.required_items or []])
    mix = _ingredients(wo)
    chemicals = []
    for r in (wo.required_items or []):
        item_exists = frappe.db.exists("Item", r.item_code)
        lower = upper = None

        product = products.get(r.item_code) or {}
        irac_codes = list(product.get("irac") or [])
        frac_codes = list(product.get("frac") or [])

        # Rate limits live on the product's rate rows, in the row's own unit (stock UOM
        # per an amount of water or area). required_qty is the absolute, so derive the rate
        # on the same row and conversion the planner used (spray_rates.pick_row: blocks prefer an
        # Area row, greenhouses a Water row).
        basis = line_basis(r.get("custom_rate_basis"), crop, place_kind)
        row = pick_row(rates_for(r.item_code, crop), basis) if item_exists else None
        if row:
            rate = rate_from_quantity(r.required_qty, row, area_m2, water_l)
            lower, upper = row["lower"] or None, row["upper"] or None
            unit = rate_unit(row["basis"], row["per_qty"], row["per_uom"])
        else:
            rate = absolute_to_rate(r.required_qty, wo.custom_water_volume)
            # absolute_to_rate gives per 1000 L, or the plain tank amount with no water
            unit = rate_unit(WATER, 1000, "Litre") if water_l > 0 else None
        rate_status = rate_status_for(r.item_code, crop, r.required_qty, area_m2, water_l, basis=basis) if row else "ok"
        if rate is None:
            rate = flt(r.required_qty)
            unit = None

        warnings: list[dict] = []
        for irac_code in irac_codes:
            warnings += _detect_resistance_warnings(
                wo.custom_greenhouse, exclude_wo=wo.name,
                code_kind="irac", code_value=irac_code,
                window_days=irac_window,
            )
        for frac_code in frac_codes:
            warnings += _detect_resistance_warnings(
                wo.custom_greenhouse, exclude_wo=wo.name,
                code_kind="frac", code_value=frac_code,
                window_days=frac_window,
            )

        chemicals.append({
            "item_code": r.item_code,
            "item_name": r.item_name,
            "application_rate": rate,
            "stock_uom": r.stock_uom,
            # What the rate is measured against: "per 1000 Litre of water", "per Hectare
            # of area"; None when the rate is the plain tank amount.
            "rate_basis": basis,
            "rate_unit": unit,
            "rate_limits": {"lower": lower, "upper": upper} if (lower or upper) else None,
            "rate_status": rate_status,
            "irac_codes": irac_codes,
            "frac_codes": frac_codes,
            # Convenience single-value aliases (first code, for backwards compat)
            "irac_code": irac_codes[0] if irac_codes else None,
            "frac_code": frac_codes[0] if frac_codes else None,
            "resistance_warnings": warnings,
            # Active ingredients with the amount this plan uses and `ytd`: used in this greenhouse so far this year.
            "ingredients": (mix.get(r.item_code) or {}).get("ingredients", []),
        })

    # Group rotation is reported by the spray check (`compliance`), not here.
    plan_warnings: list[str] = []
    rate_violations = sum(1 for c in chemicals if c["rate_status"] != "ok")
    if rate_violations:
        plan_warnings.append(f"{rate_violations} rate out-of-range")

    return {
        "work_order": {
            "name": wo.name,
            "greenhouse": wo.custom_greenhouse,
            "scheduled_date": wo.custom_scheduled_application_time,
            "classification": wo.custom_classification,
            "preventive_reason": wo.custom_preventive_reason,
            "weather_snapshot": frappe.parse_json(wo.custom_weather_snapshot or "null"),
            "team_members": [
                {"employee": m.employee, "employee_name": m.employee_name, "role": m.role}
                for m in (wo.custom_spray_plan_team_members or [])
            ],
            "targets": (wo.custom_targets or "").split("\n") if wo.custom_targets else [],
        },
        "chemicals": chemicals,
        "plan_warnings": plan_warnings,
        "compliance": _compliance(wo),
    }


CHECK_FAILED = "Check failed"


def _ingredients(wo) -> dict:
    """Active ingredients of each row, with year-to-date use in the greenhouse. Never blocks the review."""
    try:
        from upande_scp.serverscripts.spray_compliance.active_ingredients import mix_ingredients
        return mix_ingredients(
            [{"item_code": r.item_code, "qty": r.required_qty, "uom": r.stock_uom} for r in wo.required_items or []],
            wo.get("custom_area"), wo.custom_greenhouse, wo.custom_scheduled_application_time, wo.name)
    except Exception:
        frappe.log_error(frappe.get_traceback(), f"Approval review – ingredients: {wo.name}")
        return {}


def _compliance(wo) -> dict:
    """The spray check for the review. If it cannot run, the review still
    loads and says so; approval refuses the plan separately (fail closed)."""
    try:
        return _run_compliance(wo)
    except Exception:
        frappe.log_error(frappe.get_traceback(), f"Approval review – spray check: {wo.name}")
        return {
            "status": CHECK_FAILED,
            "message": "The spray check could not run for this plan. It cannot be approved until it does.",
            "violations": [], "coverage": [], "overrides": [],
            "blocking": True, "needs_override": False, "can_override": False,
        }


def _run_compliance(wo) -> dict:
    from upande_scp.serverscripts.spray_compliance import api, engine as E
    result = E.check_mix(C.context_for_wo(wo), api.stored_overrides(wo))
    result["overrides"] = [
        {"rule": r.rule, "subject": r.subject, "reason": r.reason, "overridden_by": r.overridden_by,
         "overridden_on": str(r.overridden_on), "honoured": api.override_counts(r)}
        for r in wo.get("custom_spray_rule_overrides") or []
    ]
    result["can_override"] = api.can_override()
    return result


def _detect_resistance_warnings(
    greenhouse: str | None, *, exclude_wo: str,
    code_kind: str, code_value: str,
    window_days: int,
) -> list[dict]:
    """Check for prior WOs in the given window on the same greenhouse using the same code.

    A prior product's codes are read the same way as the plan's own
    (``context.load_products``: linked ingredients + hand-entered rows)."""
    if not greenhouse or not code_value:
        return []
    cutoff = add_days(now_datetime(), -window_days)
    rows = frappe.db.sql(
        """SELECT wo.name AS wo,
                  wo.custom_scheduled_application_time AS sched,
                  wi.item_code AS item_code,
                  item.item_name AS item_name
           FROM `tabWork Order` wo
           INNER JOIN `tabWork Order Item` wi ON wi.parent = wo.name
           INNER JOIN `tabItem` item ON item.name = wi.item_code
           WHERE wo.custom_greenhouse = %(gh)s
             AND wo.name != %(ex)s
             AND wo.custom_type = 'Application Floor Plan'
             AND wo.workflow_state IN %(st)s
             AND wo.custom_scheduled_application_time >= %(cut)s
           ORDER BY wo.custom_scheduled_application_time DESC, wo.name, wi.idx""",
        {"gh": greenhouse, "ex": exclude_wo, "st": C.ACTIVE_STATES, "cut": cutoff},
        as_dict=True,
    )
    products = C.load_products({r["item_code"] for r in rows})
    r = next((r for r in rows if code_value in (products.get(r["item_code"]) or {}).get(code_kind, [])), None)
    if not r:
        return []
    sched = get_datetime(r["sched"]) if r["sched"] else None
    days_ago = (now_datetime() - sched).days if sched else None
    return [{
        "kind": code_kind,
        "code": code_value,
        "severity": "warning",
        "message": (
            f"{code_kind.upper()} {code_value} used {days_ago} day(s) ago on this greenhouse "
            f"({r['wo']}, '{r['item_name']}')"
        ),
        "prior_wo": r["wo"],
        "days_ago": days_ago,
    }]
