"""Whitelisted endpoints for the unified Scouting and Crop Protection Settings page.

The page consolidates four areas that were previously edited in Frappe
Desk only:

  1. Scouting and Crop Protection Settings (the Single doctype) — IRAC/FRAC windows, weather
     thresholds, default expense account, allowed farms, exclude keywords.
  2. Map Settings — global default lat/lon/zoom + per-farm coordinates
     (Map Settings.farm_coordinates).
  3. Chemicals — Item rows curated to chemical / fertilizer groups, with
     per-item rate range, IRAC / FRAC / GHS codes, active ingredients,
     and per-chemical target list (custom_targets child table).
  4. Targets — read-only list of Pests + Plant Diseases, used by the
     Chemicals tab when picking what a chemical treats.
  5. Scouting capture — whether a scout may photograph what they find and
     write a comment, and the highest count one observation may carry. Three
     fields on the same Single, read on the handset's side through
     ``serverscripts.scouting.capture_settings`` (pieces 5–6).

All endpoints are gated to General Manager / System Manager via
``_require_admin`` from ``admin.py``.
"""
from __future__ import annotations

import json

import frappe

from upande_scp.serverscripts.reports import report_sender
from upande_scp.serverscripts.common.cache_utils import K_AFP_WAREHOUSES, invalidate
from upande_scp.serverscripts.scouting import capture_settings
from upande_scp.serverscripts.common import crew_availability
from upande_scp.serverscripts.reports import schedule as report_schedule
from upande_scp.serverscripts.common.crop_protection import (
    chemical_groups,
    foliar_groups,
    get_chemical,
    get_foliar,
)

from .admin import _require_admin


# ──────────────────────────────────────────────────────────────────────
# Bundle: one call to populate every tab on first load.
# ──────────────────────────────────────────────────────────────────────


@frappe.whitelist()
def get_settings_bundle() -> dict:
    _require_admin()

    settings = frappe.get_single("Scouting and Crop Protection Settings")
    allowed_farms = [
        {"farm": r.farm} for r in (settings.allowed_farms or [])
    ]
    exclude_keywords = [
        {"keyword": r.keyword} for r in (settings.exclude_keywords or [])
    ]
    # Which warehouse types a scout can be sent to. Empty means the code's own
    # fallback (Greenhouse, Block) applies — surfaced as-is so the page shows
    # what is really configured rather than pretending the default was chosen.
    station_warehouse_types = [
        {"warehouse_type": r.warehouse_type}
        for r in (settings.station_warehouse_types or [])
    ]

    map_settings = frappe.get_single("Map Settings")
    farm_coords = [
        {
            "farm": r.farm,
            "lat": r.lat,
            "lon": r.lon,
            "default_zoom": r.default_zoom,
        }
        for r in (map_settings.farm_coordinates or [])
    ]

    farms = frappe.get_all(
        "Farm",
        fields=["name"],
        order_by="name",
    )

    return {
        "spray_plan": {
            "intro_note": settings.intro_note or "",
            "irac_rotation_window_days": settings.irac_rotation_window_days or 0,
            "frac_rotation_window_days": settings.frac_rotation_window_days or 0,
            "weather_wind_green_max_kmh": settings.weather_wind_green_max_kmh or 0,
            "weather_wind_red_min_kmh": settings.weather_wind_red_min_kmh or 0,
            "weather_rain_green_max_pct": settings.weather_rain_green_max_pct or 0,
            "weather_rain_red_min_pct": settings.weather_rain_red_min_pct or 0,
            "weather_temp_green_min_c": settings.weather_temp_green_min_c or 0,
            "weather_temp_green_max_c": settings.weather_temp_green_max_c or 0,
            "weather_temp_red_max_c": settings.weather_temp_red_max_c or 0,
            "weather_temp_red_min_c": settings.weather_temp_red_min_c or 0,
            "default_chemical_expense_account": settings.default_chemical_expense_account or "",
            "default_chemical_difference_account": settings.default_chemical_difference_account or "",
            "spray_raw_chemical_account": settings.spray_raw_chemical_account or "",
            "spray_tank_mix_account": settings.spray_tank_mix_account or "",
            "spray_expense_account": settings.spray_expense_account or "",
            "stamp_transfer_cost_center": int(settings.stamp_transfer_cost_center or 0),
            "bypass_owner_check": int(settings.bypass_owner_check or 0),
            "allow_submit_without_biometric": int(settings.allow_submit_without_biometric or 0),
            "auto_cancel_enabled": int(settings.auto_cancel_enabled or 0),
            "auto_cancel_apply_to_backlog": int(settings.auto_cancel_apply_to_backlog or 0),
            "auto_cancel_dormant_days": settings.auto_cancel_dormant_days or 3,
            "reservation_window_days": settings.reservation_window_days or 5,
            "auto_cancel_activated_on": str(settings.auto_cancel_activated_on or ""),
            # The deadline the whole postponement flow turns on, plus the two bounds
            # around it. Read back with the defaults the server itself falls back to,
            # so the editor never shows a blank that behaves as 10:00.
            "allocation_balancing_enabled": int(
                settings.allocation_balancing_enabled or 0
            ),
            "spray_cutoff_time": str(settings.spray_cutoff_time or "10:00:00"),
            "postponement_max_days": settings.postponement_max_days or 7,
            "postponement_grace_minutes": int(settings.postponement_grace_minutes or 0),
            # Crew availability. Blank reads back as Warn — the same default
            # crew_availability.normalise_mode applies when enforcing.
            "crew_leave_check": crew_availability.normalise_mode(settings.get("crew_leave_check")),
            "crew_require_checkin": int(settings.get("crew_require_checkin") or 0),
            # Blank reads back as Warn (role check) / Off (check-in check), the defaults
            # each consumer applies, so the page never shows a blank that behaves otherwise.
            "spray_supervisor_role_check": crew_availability.normalise_mode(
                settings.get("spray_supervisor_role_check")
            ),
            # Blank reads back as Block, the default team_rules.team_mode applies.
            "spray_plan_requires_team": (
                crew_availability.normalise_mode(settings.get("spray_plan_requires_team"))
                if (settings.get("spray_plan_requires_team") or "").strip()
                else "Block"
            ),
            "spray_checkin_check": (
                crew_availability.normalise_mode(settings.get("spray_checkin_check"))
                if (settings.get("spray_checkin_check") or "").strip()
                else "Off"
            ),
            "loaning_enabled": int(settings.loaning_enabled or 0),
            "loaning_depletion_pct": settings.loaning_depletion_pct or 15,
            "loaning_timeout_hours": settings.loaning_timeout_hours or 72,
            "progress_email_enabled": int(settings.progress_email_enabled or 0),
            "progress_email_hour": settings.progress_email_hour if settings.progress_email_hour is not None else 18,
            "report_email_account": settings.get("report_email_account") or "",
            "spray_records_email_enabled": int(settings.get("spray_records_email_enabled") if settings.get("spray_records_email_enabled") is not None else 1),
            "spray_records_email_day": settings.get("spray_records_email_day") or "Monday",
            "avocado_scout_email_enabled": int(settings.get("avocado_scout_email_enabled") if settings.get("avocado_scout_email_enabled") is not None else 1),
            "avocado_scout_email_day": settings.get("avocado_scout_email_day") or "Monday",
            # Every report email's frequency / day / time (defaults = the old crons).
            **report_schedule.schedule_bundle(),
            # Blank/unknown reads back as "labels" so the editor shows the
            # scan-required state whenever the setting isn't explicitly "tick",
            # matching spray_session.get_scan_verification_method.
            "csu_scan_verification": (
                "tick"
                if (settings.csu_scan_verification or "").strip().lower() == "tick"
                else "labels"
            ),
            # Scout capture (pieces 5–6). Read through capture_settings, never
            # off `settings`: a loaded Single casts a missing Check to 0, which
            # would show the GM "off" for a switch that is on.
            **capture_settings.as_settings(),
            capture_settings.GREETINGS_FIELD: int(capture_settings.greetings_enabled()),
            # Pests that can be caught on a trap, for the Traps switches.
            "trap_pests": capture_settings.trap_pest_choices(),
            "trap_photo_rules": [
                {"pest": p, "photo_required": int(req)}
                for p, req in capture_settings.trap_photo_rules().items()
            ],
            "allowed_farms": allowed_farms,
            "report_sender_accounts": [
                {"company": r.company, "email_account": r.email_account}
                for r in (settings.get("report_sender_accounts") or [])
            ],
            "exclude_keywords": exclude_keywords,
            "station_warehouse_types": station_warehouse_types,
        },
        "map_settings": {
            "lat": map_settings.lat or 0,
            "lon": map_settings.lon or 0,
            "default_zoom": map_settings.default_zoom or 0,
            "farm_coordinates": farm_coords,
        },
        "farms": [f["name"] for f in farms],
    }


# ──────────────────────────────────────────────────────────────────────
# Scouting and Crop Protection Settings (Single).
# ──────────────────────────────────────────────────────────────────────


@frappe.whitelist()
def save_spray_plan_settings(payload) -> dict:
    """Save Scouting and Crop Protection Settings + allowed_farms + exclude_keywords in one go.

    ``payload`` is the same shape ``get_settings_bundle`` returns under
    ``spray_plan``.
    """
    _require_admin()
    if isinstance(payload, str):
        payload = frappe.parse_json(payload)

    settings = frappe.get_single("Scouting and Crop Protection Settings")
    scalar_fields = [
        "intro_note",
        "irac_rotation_window_days", "frac_rotation_window_days",
        "weather_wind_green_max_kmh", "weather_wind_red_min_kmh",
        "weather_rain_green_max_pct", "weather_rain_red_min_pct",
        "weather_temp_green_min_c", "weather_temp_green_max_c",
        "weather_temp_red_max_c", "weather_temp_red_min_c",
        "default_chemical_expense_account",
        "default_chemical_difference_account",
        "spray_raw_chemical_account",
        "spray_tank_mix_account",
        "spray_expense_account",
        "stamp_transfer_cost_center",
        "bypass_owner_check",
        "allow_submit_without_biometric",
        "auto_cancel_enabled",
        "auto_cancel_apply_to_backlog",
        "auto_cancel_dormant_days",
        "reservation_window_days",
        "allocation_balancing_enabled",
        "spray_cutoff_time",
        "postponement_max_days",
        "postponement_grace_minutes",
        "crew_leave_check",
        "crew_require_checkin",
        "spray_supervisor_role_check",
        "spray_plan_requires_team",
        "spray_checkin_check",
        "loaning_enabled",
        "loaning_depletion_pct",
        "loaning_timeout_hours",
        "progress_email_enabled",
        "progress_email_hour",
        "report_email_account",
        "spray_records_email_enabled",
        "spray_records_email_day",
        "avocado_scout_email_enabled",
        "avocado_scout_email_day",
        # Only "labels" / "tick" are valid; the field is a Select, so Frappe
        # rejects anything else on save rather than letting a bad value through
        # and silently dropping the CSU scan check.
        "csu_scan_verification",
        # Scout capture (pieces 5–6), validated just below before anything is set.
        "allow_scout_photos",
        "allow_scout_comments",
        "max_count_per_observation",
        capture_settings.GREETINGS_FIELD,
    ]
    # A bad max count saves nothing (it throws before any field is set); the
    # switches are stored as 0 / 1. `capture_explicit` tells the Single's
    # validate which capture fields this save set on purpose, so its
    # unset-means-default guard never overrides the GM.
    if capture_settings.MAX_COUNT_FIELD in payload:
        payload[capture_settings.MAX_COUNT_FIELD] = capture_settings.clean_max_count(
            payload[capture_settings.MAX_COUNT_FIELD]
        )
    for f in (capture_settings.PHOTOS_FIELD, capture_settings.COMMENTS_FIELD, capture_settings.GREETINGS_FIELD):
        if f in payload:
            payload[f] = 1 if frappe.utils.cint(payload[f]) else 0
    settings.flags.capture_explicit = {f for f in capture_settings.DEFAULTS if f in payload}
    if "crew_leave_check" in payload:
        payload["crew_leave_check"] = crew_availability.normalise_mode(payload["crew_leave_check"])
    if "spray_supervisor_role_check" in payload:
        payload["spray_supervisor_role_check"] = crew_availability.normalise_mode(
            payload["spray_supervisor_role_check"]
        )
    if "spray_plan_requires_team" in payload:
        raw = (payload["spray_plan_requires_team"] or "").strip()
        payload["spray_plan_requires_team"] = crew_availability.normalise_mode(raw) if raw else "Block"
    if "spray_checkin_check" in payload:
        raw = (payload["spray_checkin_check"] or "").strip()
        payload["spray_checkin_check"] = crew_availability.normalise_mode(raw) if raw else "Off"
    if "crew_require_checkin" in payload:
        payload["crew_require_checkin"] = 1 if frappe.utils.cint(payload["crew_require_checkin"]) else 0
    if "report_email_account" in payload:
        payload["report_email_account"] = _clean_report_account(payload["report_email_account"])
    for f in scalar_fields:
        if f in payload:
            settings.set(f, payload[f])
    if report_schedule.SCHEDULE_FIELD in payload:
        settings.set(
            report_schedule.SCHEDULE_FIELD,
            json.dumps(report_schedule.clean_schedule(payload[report_schedule.SCHEDULE_FIELD])),
        )

    # Stamp the going-forward cutoff the first time auto-cancel is enabled.
    # Once stamped it never moves, so toggling the feature off and on again
    # keeps the original cutoff (plans created before first-enable stay in the
    # "backlog" bucket).
    if settings.auto_cancel_enabled and not settings.auto_cancel_activated_on:
        settings.auto_cancel_activated_on = frappe.utils.now_datetime()

    # Rebuild child tables from scratch — simpler than diffing and the
    # set is small. The cache invalidator hooked to "Spray Plan Allowed
    # Farm" / "Spray Plan Exclude Keyword" still fires on the implicit
    # delete + insert, so the warehouse cache rebuilds.
    if "allowed_farms" in payload:
        settings.set("allowed_farms", [])
        for r in payload.get("allowed_farms") or []:
            farm = (r.get("farm") if isinstance(r, dict) else r) or ""
            if farm:
                settings.append("allowed_farms", {"farm": farm})

    if "report_sender_accounts" in payload:
        settings.set("report_sender_accounts", [])
        seen = set()
        for r in payload.get("report_sender_accounts") or []:
            company = ((r.get("company") if isinstance(r, dict) else "") or "").strip()
            account = _clean_report_account(r.get("email_account") if isinstance(r, dict) else "")
            if not company or not account:
                continue
            if company in seen:
                frappe.throw(f"Sending account: {company} appears more than once.")
            seen.add(company)
            settings.append("report_sender_accounts", {"company": company, "email_account": account})

    if "exclude_keywords" in payload:
        settings.set("exclude_keywords", [])
        for r in payload.get("exclude_keywords") or []:
            kw = (r.get("keyword") if isinstance(r, dict) else r) or ""
            if kw:
                settings.append("exclude_keywords", {"keyword": kw})

    if capture_settings.TRAP_RULES_FIELD in payload:
        settings.set(capture_settings.TRAP_RULES_FIELD, [])
        for r in capture_settings.clean_trap_rules(payload[capture_settings.TRAP_RULES_FIELD]):
            settings.append(capture_settings.TRAP_RULES_FIELD, r)

    if "station_warehouse_types" in payload:
        settings.set("station_warehouse_types", [])
        for r in payload.get("station_warehouse_types") or []:
            wt = (r.get("warehouse_type") if isinstance(r, dict) else r) or ""
            if wt:
                settings.append("station_warehouse_types", {"warehouse_type": wt})

    settings.save(ignore_permissions=True)
    # Bust the AFP warehouse cache so the picker reflects the new
    # allowed-farms / exclude-keywords / station-type set immediately.
    invalidate(K_AFP_WAREHOUSES)
    return {"ok": True}


def _clean_report_account(name) -> str | None:
    """Blank, or an Email Account that can send — anything else throws."""
    name = (name or "").strip()
    if not name:
        return None
    if not frappe.db.get_value("Email Account", name, "enable_outgoing"):
        frappe.throw(f"Email Account {name} does not exist or has outgoing email turned off.")
    return name


@frappe.whitelist()
def get_report_email_accounts() -> dict:
    """Outgoing Email Accounts with how many emails each sent in the last hour,
    for picking the account SCP emails go out from."""
    _require_admin()
    return report_sender.account_rates()


# ──────────────────────────────────────────────────────────────────────
# Map Settings + per-farm coordinates.
# ──────────────────────────────────────────────────────────────────────


@frappe.whitelist()
def save_farm_coordinates(payload) -> dict:
    _require_admin()
    if isinstance(payload, str):
        payload = frappe.parse_json(payload)

    settings = frappe.get_single("Map Settings")
    for f in ("lat", "lon", "default_zoom"):
        if f in payload:
            settings.set(f, payload[f])

    if "farm_coordinates" in payload:
        settings.set("farm_coordinates", [])
        for r in payload.get("farm_coordinates") or []:
            if not r.get("farm"):
                continue
            settings.append("farm_coordinates", {
                "farm": r["farm"],
                "lat": r.get("lat") or 0,
                "lon": r.get("lon") or 0,
                "default_zoom": r.get("default_zoom") or 0,
            })

    settings.save(ignore_permissions=True)
    return {"ok": True}


# ──────────────────────────────────────────────────────────────────────
# Targets (Pests + Plant Diseases) — read-only catalog.
# ──────────────────────────────────────────────────────────────────────


@frappe.whitelist()
def list_targets() -> dict:
    """Return pests + plant diseases for the chemical target picker."""
    _require_admin()
    pests = frappe.get_all(
        "Pest",
        fields=["name", "common_name", "scientific_name", "pests_legend_color"],
        order_by="name",
    ) if frappe.db.table_exists("Pest") else []
    diseases = frappe.get_all(
        "Plant Disease",
        fields=["name", "common_name", "disease_legend_color"],
        order_by="name",
    ) if frappe.db.table_exists("Plant Disease") else []
    return {"pests": pests, "diseases": diseases}


# ──────────────────────────────────────────────────────────────────────
# Codes (IRAC / FRAC / GHS) — read-only lookups.
# ──────────────────────────────────────────────────────────────────────


@frappe.whitelist()
def list_codes() -> dict:
    """Return all IRAC / FRAC / GHS codes for the multi-select pickers."""
    _require_admin()
    def _all(doctype: str) -> list[dict]:
        if not frappe.db.table_exists(doctype):
            return []
        return frappe.get_all(doctype, fields=["name"], order_by="name")
    # Active Ingredient is a child table (free-text per row), not a master
    # catalog — the UI builds the list with a plain text input rather than
    # picking from a fixed set.
    return {
        "irac": _all("IRAC Code"),
        "frac": _all("FRAC Code"),
        "ghs": _all("GHS Code"),
    }


# ──────────────────────────────────────────────────────────────────────
# Chemicals (Item rows curated to Chemical / Fertilizer groups).
# ──────────────────────────────────────────────────────────────────────


def _kind_of(item_group: str) -> str:
    # Foliar groups (fertilizers) are badged "fertilizer"; everything else
    # configured is a chemical. Config-driven via the settings group lists.
    return "fertilizer" if item_group in set(foliar_groups()) else "chemical"


@frappe.whitelist()
def list_chemicals(
    query: str = "",
    page: int = 1,
    page_size: int = 50,
    only_enabled: int = 0,
    kind: str = "",
) -> dict:
    """List Item rows in chemical / fertilizer item groups.

    Supports search across name + item_name + description. ``only_enabled``
    filters to ``disabled = 0``. Returns ``{items, total, page, page_size}``
    with the per-row custom fields the Chemicals tab needs to render.
    """
    _require_admin()
    try:
        page = max(1, int(page))
        page_size = max(1, min(int(page_size), 200))
    except (TypeError, ValueError):
        page, page_size = 1, 50

    q = (query or "").strip()
    like = f"%{q.lower()}%" if q else "%"

    params: dict = {"like": like}
    where = ["item_group IN %(groups)s"]

    # Group set is the configured chemical/foliar Item Groups (see the
    # Scouting and Crop Protection Settings "Chemicals" tab).
    kind = (kind or "").lower()
    if kind == "fertilizer":
        groups = foliar_groups()
    elif kind == "chemical":
        groups = chemical_groups()
    else:
        groups = chemical_groups() + foliar_groups()
    if not groups:
        return {"items": [], "total": 0, "page": page, "page_size": page_size}
    params["groups"] = tuple(groups)

    if q:
        where.append(
            "(LOWER(name) LIKE %(like)s OR LOWER(item_name) LIKE %(like)s"
            " OR LOWER(COALESCE(description, '')) LIKE %(like)s)"
        )
    if int(only_enabled or 0):
        where.append("disabled = 0")
    where_clause = " AND ".join(where)

    total = frappe.db.sql(
        f"SELECT COUNT(*) FROM `tabItem` WHERE {where_clause}",
        params,
    )[0][0]

    offset = (page - 1) * page_size
    params["limit"] = page_size
    params["offset"] = offset
    rows = frappe.db.sql(
        f"""SELECT name AS item_code,
                   item_name,
                   item_group,
                   stock_uom,
                   disabled
              FROM `tabItem`
             WHERE {where_clause}
             ORDER BY item_name ASC
             LIMIT %(limit)s OFFSET %(offset)s""",
        params,
        as_dict=True,
    )

    # Chemical metadata comes entirely from the Chemical/Foliar sidecar — every
    # chemical/fertilizer item has one (see the crop-protection migration).
    for r in rows:
        code = r["item_code"]
        r["enabled"] = not r["disabled"]
        r["kind"] = _kind_of(r.get("item_group") or "")
        # The Chemical/Foliar sidecar is authoritative for chemical metadata.
        sidecar = get_chemical(code) or get_foliar(code)
        r["retired"] = int(sidecar.get("retired") or 0) if sidecar else 0
        r["custom_type"] = sidecar.type if sidecar else None
        r["custom_toxicity"] = sidecar.toxicity if sidecar else None
        r["custom_lower_rate_limit"] = sidecar.default_lower_rate_limit if sidecar else 0
        r["custom_upper_rate_limit"] = sidecar.default_upper_rate_limit if sidecar else 0
        r["crop_rates"] = _crop_rate_rows(code)
        r["custom_low_stock_threshold"] = sidecar.low_stock_threshold if sidecar else 0
        r["custom_reentry_interval_hrs"] = sidecar.reentry_interval_hrs if sidecar else 0
        r["custom_frac_moa"] = sidecar.frac_moa if sidecar else None
        r["custom_irac_moa"] = sidecar.irac_moa if sidecar else None
        r["custom_ghs_description"] = sidecar.ghs_description if sidecar else None
        r["irac"] = [x.code for x in (sidecar.irac or []) if x.code] if sidecar else []
        r["frac"] = [x.code for x in (sidecar.frac or []) if x.code] if sidecar else []
        r["ghs"] = [x.code for x in (sidecar.ghs or []) if x.code] if sidecar else []
        r["targets"] = [
            {"pest": x.pest or "", "disease": x.disease or ""}
            for x in (sidecar.default_targets or [])
        ] if sidecar else []
        r["active_ingredients"] = [
            x.ingredient for x in (sidecar.active_ingredients or []) if x.ingredient
        ] if sidecar else []
        r["custom_fairtrade_hml"] = sidecar.get("fairtrade_hml") if sidecar else None
        r["custom_phi_days"] = sidecar.get("phi_days") if sidecar else None
        r["active_ingredient_rows"] = [
            {"ingredient": x.ingredient or x.active_ingredient,
             "concentration": x.concentration or 0,
             "unit": x.concentration_unit or ""}
            for x in (sidecar.active_ingredients or []) if (x.ingredient or x.active_ingredient)
        ] if sidecar else []

    return {
        "items": rows,
        "total": int(total),
        "page": page,
        "page_size": page_size,
    }


@frappe.whitelist()
def save_chemical(item_code: str, payload) -> dict:
    """Save the editable fields on a single Item.

    ``payload`` may include any of:
      * ``enabled``    -> writes ``disabled = !enabled``
      * ``lower_rate_limit`` / ``upper_rate_limit`` (Float)
      * ``frac_moa`` / ``irac_moa`` / ``ghs_description`` (text)
      * ``irac`` / ``frac`` / ``ghs`` (lists of code names)
      * ``targets`` (list of ``{pest, disease}`` dicts; exactly one set per row)
      * ``active_ingredients`` (list of ``{active_ingredient, concentration, uom}``)
    """
    _require_admin()
    if isinstance(payload, str):
        payload = frappe.parse_json(payload)

    if not frappe.db.exists("Item", item_code):
        frappe.throw(f"Item '{item_code}' not found.", title="Unknown chemical")

    # enabled/disabled is a stock concern -> always stays on the Item.
    if "enabled" in payload:
        frappe.db.set_value("Item", item_code, "disabled", 0 if payload.get("enabled") else 1)

    # Write metadata to the authoritative record: the Spray Product sidecar when
    # present, else the Item (items predating the sidecar).
    product = frappe.db.get_value("Spray Product", {"item": item_code}, "name")
    if product:
        _save_product_fields(frappe.get_doc("Spray Product", product), payload)
    else:
        _save_legacy_item_fields(frappe.get_doc("Item", item_code), payload)

    return {"ok": True, "item_code": item_code}


def _crop_rate_rows(item_code):
    return [
        {"crop": x.crop or "", "basis": x.basis or "Water",
         "lower_rate_limit": x.lower_rate_limit or 0,
         "upper_rate_limit": x.upper_rate_limit or 0,
         "per_qty": x.per_qty or 0, "per_uom": x.per_uom or "", "rate_line": x.rate_line or ""}
        for x in frappe.get_all(
            "Spray Product Crop Rate",
            filters={"parent": item_code, "parenttype": "Spray Product"},
            fields=["crop", "basis", "lower_rate_limit", "upper_rate_limit",
                    "per_qty", "per_uom", "rate_line"],
            order_by="idx asc",
        )
    ]


def _save_product_fields(doc, payload):
    """Write the editor payload to a Spray Product (rate limits map to the
    record's ``default_*`` fields; targets to ``default_targets``)."""
    rate_map = {
        "lower_rate_limit": "default_lower_rate_limit",
        "upper_rate_limit": "default_upper_rate_limit",
        "reentry_interval_hrs": "reentry_interval_hrs",
        "low_stock_threshold": "low_stock_threshold",
    }
    for src, dst in rate_map.items():
        if src in payload:
            doc.set(dst, payload[src] or 0)
    for fld in ("frac_moa", "irac_moa", "ghs_description", "type", "toxicity", "fairtrade_hml"):
        if fld in payload:
            doc.set(fld, payload[fld] or "")
    if "phi_days" in payload:
        doc.set("phi_days", payload["phi_days"] or 0)
    for payload_key in ("irac", "frac", "ghs"):
        if payload_key in payload:
            doc.set(payload_key, [])
            for code in payload.get(payload_key) or []:
                if code:
                    doc.append(payload_key, {"code": code})
    if "crop_rates" in payload:
        doc.set("crop_rates", [])
        for row in payload.get("crop_rates") or []:
            if not isinstance(row, dict):
                continue
            lower = frappe.utils.flt(row.get("lower_rate_limit"))
            upper = frappe.utils.flt(row.get("upper_rate_limit"))
            if not (lower or upper):
                continue
            doc.append("crop_rates", {
                "crop": row.get("crop") or None,
                "basis": "Hectarage" if row.get("basis") == "Hectarage" else "Water",
                "lower_rate_limit": lower,
                "upper_rate_limit": upper,
                "per_qty": frappe.utils.flt(row.get("per_qty")),
                "per_uom": row.get("per_uom") or None,
            })
    if "targets" in payload:
        doc.set("default_targets", [])
        for row in payload.get("targets") or []:
            if not isinstance(row, dict):
                continue
            pest = (row.get("pest") or "").strip()
            disease = (row.get("disease") or "").strip()
            if pest or disease:
                doc.append("default_targets", {"pest": pest, "disease": disease})
    if "active_ingredients" in payload:
        # Keep each existing row's concentration/link (a names-only save used to wipe
        # them); a row object from the editor may also carry concentration + unit.
        keep = {}
        for old in doc.active_ingredients or []:
            keep[(old.ingredient or old.active_ingredient or "").strip().lower()] = old.as_dict()
        doc.set("active_ingredients", [])
        for row in payload.get("active_ingredients") or []:
            if not row:
                continue
            ing = (row.strip() if isinstance(row, str)
                   else (row.get("ingredient") or "").strip())
            if not ing:
                continue
            new = {"ingredient": ing}
            old = keep.get(ing.lower())
            if old:
                for k in ("active_ingredient", "concentration", "concentration_unit"):
                    if old.get(k):
                        new[k] = old[k]
            if isinstance(row, dict):
                if row.get("concentration") not in (None, ""):
                    new["concentration"] = frappe.utils.flt(row.get("concentration"))
                if "unit" in row:
                    new["concentration_unit"] = row.get("unit") or None
            doc.append("active_ingredients", new)
    doc.save(ignore_permissions=True)


def _save_legacy_item_fields(item, payload):
    """Legacy write path for items with no sidecar (e.g. fertilizers)."""
    for fld in ("lower_rate_limit", "upper_rate_limit",
                "reentry_interval_hrs", "low_stock_threshold"):
        if fld in payload:
            item.set(f"custom_{fld}", payload[fld] or 0)
    for fld in ("frac_moa", "irac_moa", "ghs_description", "type", "toxicity"):
        if fld in payload:
            item.set(f"custom_{fld}", payload[fld] or "")
    # The link column on every Code Filter child table is named ``code``.
    for payload_key, fieldname in (
        ("irac", "custom_irac"),
        ("frac", "custom_frac"),
        ("ghs",  "custom_ghs"),
    ):
        if payload_key in payload:
            item.set(fieldname, [])
            for code in payload.get(payload_key) or []:
                if code:
                    item.append(fieldname, {"code": code})
    if "targets" in payload:
        item.set("custom_targets", [])
        for row in payload.get("targets") or []:
            pest = (row.get("pest") or "").strip() if isinstance(row, dict) else ""
            disease = (row.get("disease") or "").strip() if isinstance(row, dict) else ""
            if pest or disease:
                item.append("custom_targets", {"pest": pest, "disease": disease})
    if "active_ingredients" in payload:
        item.set("custom_active_ingredients", [])
        for row in payload.get("active_ingredients") or []:
            ing = (row.strip() if isinstance(row, str)
                   else (row.get("ingredient") or "").strip()) if row else ""
            if ing:
                item.append("custom_active_ingredients", {"ingredient": ing})
    item.flags.ignore_validate_update_after_submit = True
    item.save(ignore_permissions=True)


@frappe.whitelist()
def get_crop_settings(crop: str) -> dict:
    """The spray-plan settings in force for one crop, and what they inherit.

    Returns the site defaults, the effective values, the list of keys this crop
    overrides, and the farms the crop is grown on. The page needs all four: it
    has to show the number in force, say whether it came from this crop or from
    the site, and scope the per-farm tabs to the farms that are actually this
    crop's.
    """
    _require_admin()
    from upande_scp.serverscripts.spray_plan_creator import crop_settings

    resolved = crop_settings.resolve(crop)
    resolved["overridable"] = crop_settings.OVERRIDABLE
    resolved["farms"] = _farms_for_crop(crop)
    return resolved


@frappe.whitelist()
def save_crop_settings(crop: str, payload: str) -> dict:
    """Replace this crop's overrides with exactly what the page sent.

    Replace rather than merge: the page shows every overridable setting and
    which are overridden, so what it sends is the complete intent. Merging would
    make a cleared field unclearable — the one thing the editor most needs to be
    able to do, since clearing is how you go back to the site default.
    """
    _require_admin()
    from upande_scp.serverscripts.spray_plan_creator import crop_settings

    values = frappe.parse_json(payload) or {}
    return crop_settings.replace_overrides(crop, values)


def _farms_for_crop(crop: str) -> list:
    """Farms this crop is grown on. See `crop_settings.farms_for_crop` — one
    definition, so the Settings tabs and the Access roster cannot disagree."""
    from upande_scp.serverscripts.spray_plan_creator import crop_settings

    return crop_settings.farms_for_crop(crop)
