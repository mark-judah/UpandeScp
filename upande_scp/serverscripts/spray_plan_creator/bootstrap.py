"""Spray Plan Creator page bootstrap endpoint."""
from __future__ import annotations

import frappe
from upande_scp.serverscripts.common import site_capabilities

from upande_scp.serverscripts.common import crop_catalog, crop_scope
from upande_scp.serverscripts.common.tank_mix import tank_mix_item_group
from upande_scp.serverscripts.scouting import thresholds_check
from frappe.utils import flt

from upande_scp.serverscripts.geo.warehouse_filter import (
    is_greenhouse_allowed,
    load_settings,
)

from .scope import _resolve_user_scope
from .validation import match_cost_center


@frappe.whitelist()
@site_capabilities.requires("spraying")
def fetch_creator_bootstrap(crop: str | None = None) -> dict:
    """Everything the creator page needs, for one crop when `crop` is given.

    With a crop, farms are the user's creator farms intersected with the crop's
    farms the user may see (spec D3); greenhouses, blocks, kits, teams, tank
    mixes and farm stores follow those farms; the target catalogs are the
    crop's Pest/Disease Filter rows. Without a crop: today's behaviour.
    """
    user = frappe.session.user
    crop = crop_catalog.resolve_crop(crop)
    scope = _resolve_user_scope(user)
    if crop:
        scope = _narrow_to_crop(scope, crop, user)

    if not scope["farms"]:
        return _empty_bootstrap()

    farms = scope["farms"]
    warehouse_names = [w["name"] for w in scope["warehouses"]]

    # Apply the Scouting and Crop Protection Settings exclude-keyword filter on top of the
    # farm-scoped greenhouses so CSU / IPM / phase / tunnel rooms don't
    # appear in the picker. The "allowed farms" check is folded in below
    # by overriding with the user's actual farm scope.
    _, exclude_lower = load_settings()
    farms_lower = tuple((f or "").lower() for f in farms)
    filtered_ghs = [
        gh for gh in scope["greenhouses"]
        if is_greenhouse_allowed(
            gh["name"], farms_lower, exclude_lower,
            has_farm=bool(gh.get("custom_farm")),
        )
    ]
    greenhouses = _enrich_greenhouses(filtered_ghs)

    # Blocks, for the crops grown on them — avocado and coffee. Deliberately NOT run
    # through `is_greenhouse_allowed`: that filter enforces the `GH <N>` naming
    # convention and the tunnel/phase/ipm/csu exclusions, which are facts about
    # greenhouses. An orchard block is named `AIRSTRIP BLK 10 - KL` and would be
    # rejected by every one of those rules.
    #
    # `custom_area_ha` rides along because it is the whole point: a block is planned as
    # one unit and its area comes off the warehouse, where roses sum `Bed.bed__area`
    # instead. On Lokitela all 78 blocks carry it (213.27 ha) while all 1,872 of its
    # rows have no area at all, so summing units the rose way would yield zero.
    blocks = _enrich_blocks([
        w for w in scope["warehouses"]
        if (w.get("warehouse_type") or "") == "Block" and w.get("custom_farm")
    ])

    # Kits live in `Spray Equipment Details` (child table), NOT `Spray Kit` (which doesn't exist here).
    # The source data has literal duplicate rows (same kit + same warehouse repeated 3x), so we
    # deduplicate by (kit, warehouse) tuple before returning.
    kits = []
    if frappe.db.table_exists("Spray Equipment Details") and warehouse_names:
        rows = frappe.get_all(
            "Spray Equipment Details",
            filters={"warehouse": ["in", warehouse_names]},
            fields=["kit", "warehouse"],
        )
        seen: set[tuple[str, str]] = set()
        for r in rows:
            key = (r.get("kit") or "", r.get("warehouse") or "")
            if key in seen or not key[0]:
                continue
            seen.add(key)
            r["custom_farm"] = frappe.db.get_value("Warehouse", r["warehouse"], "custom_farm")
            kits.append(r)

    # Spray teams are matched by farm-name substring on the team_name —
    # custom_farm is unreliable (not all teams have it populated; the
    # backfill only covered teams with a clean WO history). Convention
    # at Upande is to prefix the team name with the farm (e.g.
    # "CHEPSITO CSU 1" belongs to the "Chepsito" farm).
    spray_teams = []
    if farms:
        name_clauses = " OR ".join(["LOWER(name) LIKE %s"] * len(farms))
        like_params = [f"%{(f or '').lower()}%" for f in farms]
        # A team made from the plan form carries its farm but not necessarily
        # the farm's name, so a team whose own farm is one of these is included too.
        rows = frappe.db.sql(
            f"""SELECT name, custom_farm FROM `tabSpray Team`
                WHERE enabled = 1 AND (({name_clauses}) OR custom_farm IN %s)""",
            [*like_params, tuple(farms)],
            as_dict=True,
        )
        # De-dupe in case a team name matches multiple allowed farms.
        seen = set()
        for row in rows:
            if row["name"] in seen:
                continue
            seen.add(row["name"])
            spray_teams.append(row)
    for t in spray_teams:
        # JOIN onto Employee so the picker can show real names alongside the
        # Employee ID (== payroll number). Coalesce avoids dropping rows when
        # the Employee row was renamed or deleted out from under the team.
        t["members"] = frappe.db.sql(
            """SELECT std.name1 AS employee,
                      COALESCE(emp.employee_name, std.name1) AS employee_name,
                      emp.designation AS designation,
                      std.role AS role
                 FROM `tabSpray Team Details` std
                 LEFT JOIN `tabEmployee` emp ON emp.name = std.name1
                WHERE std.parent = %s
                ORDER BY std.idx""",
            (t["name"],),
            as_dict=True,
        )

    # BOMs are NOT farm-scoped in the picker. The www form has always
    # shown every active Chemical Mix BOM regardless of farm, so the
    # React creator does the same — the operator can pick any BOM and
    # the per-row chemical-warehouse selector handles the actual
    # source restriction farm-side.
    bom_filters = {
        "custom_item_group": tank_mix_item_group(),
        "is_active": 1,
        "docstatus": 1,
    }
    tank_mixes = frappe.get_all(
        "BOM",
        filters=bom_filters,
        fields=["name", "item_name"] + (["custom_farm"] if frappe.db.has_column("BOM", "custom_farm") else []),
        order_by="modified desc",
    )
    # A mix carrying a product with no registered target is never offered.
    from upande_scp.serverscripts.spray_compliance.context import boms_with_untargeted

    skip = boms_with_untargeted([t.name for t in tank_mixes])
    tank_mixes = [t for t in tank_mixes if t.name not in skip]
    if crop:
        # A mix pinned to a farm outside this crop's farms is not offered; the
        # unpinned majority stays available.
        farm_set = set(farms)
        tank_mixes = [t for t in tank_mixes if not t.get("custom_farm") or t.get("custom_farm") in farm_set]

    rate_limits = _fetch_rate_limits(crop)

    if crop:
        # The crop's own lists: empty stays empty, never the whole catalog.
        pest_catalog = [{"name": n} for n in sorted(crop_catalog.pests_for_crop(crop))]
        disease_catalog = [{"name": n} for n in sorted(crop_catalog.diseases_for_crop(crop))]
    else:
        pest_catalog = frappe.get_all("Pest", fields=["name"], order_by="name") \
            if frappe.db.table_exists("Pest") else []
        # Disease catalog is `Plant Disease`, not `Disease`.
        disease_catalog = frappe.get_all("Plant Disease", fields=["name"], order_by="name") \
            if frappe.db.table_exists("Plant Disease") else []
    # Active, non-group Cost Centers — drives the override picker on the
    # ApplicationPlan page. Returns all companies so the picker can show
    # cross-company options when the operator overrides intentionally.
    # `custom_farm` is deliberately not selected: it's an unowned Custom Field
    # (no app declares it), so it is absent on freshly provisioned sites and
    # the read 1054'd the whole bootstrap. Nothing populates it either.
    cost_centers = frappe.get_all(
        "Cost Center",
        filters={"disabled": 0, "is_group": 0},
        fields=["name", "company"],
        order_by="name asc",
    )

    farm_store_rows = frappe.get_all(
        "Farm",
        filters={"name": ["in", farms]} if crop else None,
        fields=["name", "custom_chemical_store", "custom_fertilizer_store"],
    )
    farm_stores = {
        r["name"]: {
            "chemical_store": r.get("custom_chemical_store"),
            "fertilizer_store": r.get("custom_fertilizer_store"),
        }
        for r in farm_store_rows
    }

    settings = frappe.get_single("Scouting and Crop Protection Settings")
    return {
        "scope": {"farms": farms, "allowed_warehouses": scope["warehouses"]},
        "greenhouses": greenhouses,
        "blocks": blocks,
        "kits": kits,
        "spray_teams": spray_teams,
        "tank_mixes": tank_mixes,
        "rate_limits": rate_limits,
        "pest_catalog": pest_catalog,
        "disease_catalog": disease_catalog,
        "cost_centers": cost_centers,
        "farm_stores": farm_stores,
        # Open spray actions per greenhouse/block (thresholds D7) — the picker's
        # "Spray advised" / "Scout first" badges and "Create curative plan".
        "alerts": thresholds_check.creator_alerts(
            [g["name"] for g in greenhouses] + [b["name"] for b in blocks]
        ),
        "weather_settings": {
            "wind_green_max_kmh": settings.weather_wind_green_max_kmh,
            "wind_red_min_kmh":   settings.weather_wind_red_min_kmh,
            "rain_green_max_pct": settings.weather_rain_green_max_pct,
            "rain_red_min_pct":   settings.weather_rain_red_min_pct,
            "temp_green_min_c":   settings.weather_temp_green_min_c,
            "temp_green_max_c":   settings.weather_temp_green_max_c,
            "temp_red_max_c":     settings.weather_temp_red_max_c,
            "temp_red_min_c":     settings.weather_temp_red_min_c,
        },
        "irac_window_days": settings.irac_rotation_window_days or 14,
        "frac_window_days": settings.frac_rotation_window_days or 21,
    }


def _empty_bootstrap() -> dict:
    return {
        "scope": {"farms": [], "allowed_warehouses": []},
        "greenhouses": [], "blocks": [], "kits": [], "spray_teams": [], "tank_mixes": [],
        "rate_limits": {}, "pest_catalog": [], "disease_catalog": [],
        "cost_centers": [], "farm_stores": {}, "alerts": {},
        "weather_settings": {}, "irac_window_days": 14, "frac_window_days": 21,
    }


def _narrow_to_crop(scope: dict, crop: str, user: str) -> dict:
    """Creator farms intersected with `crop_scope.scoped_farms(crop, user)`."""
    allowed = crop_scope.scoped_farms(crop, user)
    if allowed is None:
        return scope
    farms = [f for f in scope["farms"] if f in allowed]
    keep = set(farms)
    warehouses = [w for w in scope["warehouses"] if w.get("custom_farm") in keep]
    return {
        "farms": farms,
        "warehouses": warehouses,
        "greenhouses": [w for w in warehouses if (w.get("warehouse_type") or "") == "Greenhouse"],
    }


def _fetch_rate_limits(crop: str | None = None) -> dict:
    """Build {item_code: {lower, upper}} per 1000 L from the Spray Product records.

    The page seeds the tank-mix dose input with these (its column is "Dose / 1000 L")
    and validates against them. Resolution matches `spray_rates.rates_for`: the
    crop's own Water row, then a Water row with no crop, then the product's
    default limits. A row set per another amount (e.g. per 100 L) is rescaled.
    Reading only the defaults left a product with per-crop rates and no default
    with an empty dose box on that crop's page.
    """
    from upande_scp.serverscripts.common.spray_rates import WATER, WATER_UNIT_L, per_unit

    products = frappe.get_all(
        "Spray Product",
        filters={"disabled": 0},
        fields=["name", "item", "default_lower_rate_limit", "default_upper_rate_limit"],
        limit_page_length=0,
    )
    item_of = {p.name: p.item for p in products if p.item}

    # name -> (rank, lower, upper); rank 0 = this crop, 1 = no crop. First row by idx wins.
    picked: dict = {}
    rows = frappe.get_all(
        "Spray Product Crop Rate",
        filters={"parenttype": "Spray Product", "parentfield": "crop_rates"},
        fields=["parent", "crop", "basis", "per_qty", "per_uom", "lower_rate_limit", "upper_rate_limit"],
        order_by="parent asc, idx asc",
        limit_page_length=0,
    )
    for r in rows:
        if r.parent not in item_of or (r.basis or WATER) != WATER:
            continue
        if r.crop and r.crop != crop:
            continue
        lower, upper = flt(r.lower_rate_limit), flt(r.upper_rate_limit)
        if not (lower or upper):
            continue
        rank = 0 if r.crop else 1
        if r.parent in picked and picked[r.parent][0] <= rank:
            continue
        try:
            per_base = per_unit(WATER, r.per_qty, r.per_uom)[2]
        except Exception:
            continue
        if not per_base:
            continue
        k = WATER_UNIT_L / per_base
        picked[r.parent] = (rank, lower * k, upper * k)

    out: dict = {}
    for p in products:
        if not p.item:
            continue
        if p.name in picked:
            _rank, lower, upper = picked[p.name]
        else:
            lower, upper = flt(p.default_lower_rate_limit), flt(p.default_upper_rate_limit)
        if lower or upper:
            out[p.item] = {"lower": lower or None, "upper": upper or None}
    return out


def _enrich_greenhouses(greenhouses: list[dict]) -> list[dict]:
    """Attach latitude/longitude from Map Settings.farm_coordinates if present.

    Falls back to None when no coords are configured for a farm so the weather
    feature can degrade gracefully without blocking the page.
    """
    out: list[dict] = []
    has_coords = frappe.db.table_exists("Farm Map Coordinate")
    for gh in greenhouses:
        record = {
            "name": gh["name"],
            "custom_farm": gh.get("custom_farm"),
            "latitude": None,
            "longitude": None,
            "cost_center": match_cost_center(gh["name"]),
        }
        if has_coords and gh.get("custom_farm"):
            row = frappe.db.get_value(
                "Farm Map Coordinate",
                {"parent": "Map Settings", "farm": gh["custom_farm"]},
                ["lat", "lon"],
                as_dict=True,
            )
            if row:
                record["latitude"] = row.get("lat")
                record["longitude"] = row.get("lon")
        out.append(record)
    return out


def _enrich_blocks(blocks: list[dict]) -> list[dict]:
    """Blocks in the same shape as greenhouses, plus their area.

    Same keys as `_enrich_greenhouses` so the planner can treat a block as a unit
    without a second code path — only `area_ha` is extra, and only because a block
    knows its own area where a greenhouse has to have its beds summed.
    """
    if not blocks:
        return []
    areas = {}
    for row in frappe.get_all(
        "Warehouse",
        filters={"name": ["in", [b["name"] for b in blocks]]},
        fields=["name", "custom_area_ha"],
    ):
        areas[row["name"]] = flt(row.get("custom_area_ha"))

    out: list[dict] = []
    for b in _enrich_greenhouses(blocks):
        b["area_ha"] = areas.get(b["name"]) or 0
        out.append(b)
    return out
