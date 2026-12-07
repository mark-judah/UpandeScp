"""
scouting_metrics_api.py
=======================
Whitelisted, cached HTTP wrappers around ``scouting_metrics``. The dashboard
and any other UI consumer should call these endpoints so the raw SQL lives in
exactly one place.

Invalidation is driven by ``cache_utils.invalidate_on_change`` (hooked via
``hooks.py`` on Zone / Bed / Warehouse / Farm / Trap doc events), so the TTL
is mostly a safety net — edits flush immediately.
"""

import frappe
from upande_scp.serverscripts.common import site_capabilities

from upande_scp.serverscripts.common.tank_mix import tank_mix_item_group

from upande_scp.serverscripts.common import crop_catalog, crop_scope
from upande_scp.serverscripts.common import farm_map
from upande_scp.serverscripts.common.place_filter import parse_names

from upande_scp.serverscripts.scouting import scouting_metrics
from upande_scp.serverscripts.common.cache_utils import (
    K_CROPS_SCOUTED,
    K_MAP_SETTINGS,
    K_SM_BEDS_BY_GH,
    K_SM_FARMS_AND_GHS,
    K_SM_FARMS_AND_WHS,
    K_SM_SEVERITY_THRESHOLDS,
    K_SM_TRAPS_BY_GH,
    K_SM_UNITS_BY_WH,
    K_SM_ZONES_BY_GH,
    TTL_LONG,
    TTL_MEDIUM,
    get_or_set,
)


@frappe.whitelist()
def get_farms_and_greenhouses():
    """{farm: [greenhouse_name, ...]} — active greenhouses only."""
    return get_or_set(
        K_SM_FARMS_AND_GHS,
        scouting_metrics.get_farms_and_greenhouses,
        ttl=TTL_MEDIUM,
    )


def _build_map_settings():
    """Read Map Settings + its child Farm Map Coordinate rows into a flat
    dict the SPA can fly the map to.

    Returns:
        {
          lat, lon, default_zoom: float — the global fallback view,
          farms: { farm_name: { lat, lon, zoom, bounds? } } — per-farm views; ``bounds``
            [west, south, east, north] of the farm's mapped blocks, when it has any
        }
    """
    doc = frappe.get_doc("Map Settings", "Map Settings")
    farms = {}
    for row in (doc.get("farm_coordinates") or []):
        farm = (row.farm or "").strip()
        if not farm:
            continue
        if row.lat in (None, 0) and row.lon in (None, 0):
            continue
        farms[farm] = {
            "lat": float(row.lat or 0),
            "lon": float(row.lon or 0),
            "zoom": float(row.default_zoom or doc.default_zoom or 16),
        }
    # A farm with no row here starts at the middle of its mapped blocks, so a map never
    # opens on a hard-coded place far from the farm (an empty Map Settings is the norm).
    # Every farm with mapped blocks also carries their bounds, so a block map can open framed on
    # the farm instead of flying in from elsewhere.
    for farm, b in _farm_block_bounds().items():
        if farm not in farms:
            farms[farm] = {"lat": (b[1] + b[3]) / 2, "lon": (b[0] + b[2]) / 2, "zoom": float(doc.default_zoom or 15)}
        farms[farm]["bounds"] = list(b)
    lat, lon = float(doc.lat or 0), float(doc.lon or 0)
    if not (lat or lon) and farms:
        first = farms[sorted(farms)[0]]
        lat, lon = first["lat"], first["lon"]
    return {
        "lat": lat,
        "lon": lon,
        "default_zoom": float(doc.default_zoom or 16),
        "farms": farms,
    }


def _coords(node):
    """Every [lng, lat] pair in a GeoJSON geometry / feature / collection."""
    if isinstance(node, dict):
        if node.get("type") == "FeatureCollection":
            for f in node.get("features") or []:
                yield from _coords(f)
        elif node.get("type") == "Feature":
            yield from _coords(node.get("geometry"))
        else:
            yield from _coords(node.get("coordinates"))
    elif isinstance(node, list):
        if len(node) >= 2 and all(isinstance(v, (int, float)) for v in node[:2]):
            yield node[0], node[1]
        else:
            for n in node:
                yield from _coords(n)


def _farm_block_bounds() -> dict:
    """{farm: (west, south, east, north)} of the farm's mapped warehouses: their ``custom_location``
    or, where that is blank, the surveyed outline in ``custom_raw_geojson`` (sites differ in which
    one their blocks carry)."""
    import json

    cols = [c for c in ("custom_location", "custom_raw_geojson") if frappe.db.has_column("Warehouse", c)]
    if not frappe.db.has_column("Warehouse", "custom_farm") or not cols:
        return {}
    shape = "coalesce(" + ", ".join(f"nullif(`{c}`, '')" for c in cols) + ")"
    rows = frappe.db.sql(
        f"select custom_farm, {shape} from `tabWarehouse`"
        f" where disabled = 0 and ifnull(custom_farm, '') != '' and {shape} is not null"
    )
    boxes: dict = {}
    for farm, text in rows:
        try:
            pts = list(_coords(json.loads(text)))
        except (TypeError, ValueError):
            continue
        pts = [(x, y) for x, y in pts if -180 <= x <= 180 and -90 <= y <= 90 and (x or y)]
        if not pts:
            continue
        b = boxes.setdefault(farm, [180.0, 90.0, -180.0, -90.0])
        for x, y in pts:
            b[0], b[1], b[2], b[3] = min(b[0], x), min(b[1], y), max(b[2], x), max(b[3], y)
    return {f: tuple(b) for f, b in boxes.items()}


@frappe.whitelist()
def get_map_settings():
    """Cached Map Settings payload for the React SPA's fly-to logic.

    Cache invalidates automatically when ``Map Settings`` or
    ``Farm Map Coordinate`` rows are saved (see ``cache_utils._DOC_INVALIDATIONS``).
    """
    return get_or_set(K_MAP_SETTINGS, _build_map_settings, ttl=TTL_LONG)


@frappe.whitelist()
def get_farms_and_warehouses(crop=None):
    """{farm: [warehouse_name, ...]} — greenhouses *and* blocks (active only).

    Used by the scouting dashboard so block-based farms (orchards) appear alongside
    greenhouse-based farms in the Farm dropdown.

    **Filtered after the cache, never inside it.** The payload is memoised under one
    site-wide key, so narrowing it before `get_or_set` would store the first caller's
    scope and serve it to everyone — the exact shape of bug this gate exists to prevent.
    """
    farms = get_or_set(
        K_SM_FARMS_AND_WHS,
        scouting_metrics.get_farms_and_warehouses,
        ttl=TTL_MEDIUM,
    ) or {}
    # One crop or a crop group's several (the union of their farms).
    crops = crop_catalog.resolve_crops(crop) or None
    allowed = crop_scope.scoped_farms(crops, frappe.session.user)
    if allowed is None:
        return farms
    return {f: whs for f, whs in farms.items() if f in allowed}


@frappe.whitelist()
def get_units_by_warehouse():
    """{warehouse: {type: greenhouse|block, count, farm}} — pressure denominator."""
    return get_or_set(
        K_SM_UNITS_BY_WH,
        scouting_metrics.get_units_by_warehouse,
        ttl=TTL_LONG,
    )


@frappe.whitelist()
def get_crops_with_farms():
    """[{name, crop_name, farms: [...]}] — drives the dashboard Crop filter.

    Filtered after the cache for the same reason as `get_farms_and_warehouses`: the
    payload is memoised site-wide. Each crop's `farms` list is narrowed too, so a
    Kaitet Ltd. user reading Avocado sees Lokitela and not the rose farms.
    """
    crops = get_or_set(
        K_CROPS_SCOUTED,
        scouting_metrics.get_crops_with_farms,
        ttl=TTL_MEDIUM,
    ) or []
    allowed_crops = crop_scope.allowed_crops(frappe.session.user)
    allowed_farms = crop_scope.allowed_farms(frappe.session.user)
    out = []
    for c in crops:
        name = c.get("name")
        if allowed_crops is not None and name not in allowed_crops:
            continue
        row = dict(c)
        if allowed_farms is not None:
            row["farms"] = [f for f in (c.get("farms") or []) if f in allowed_farms]
        out.append(row)
    return out


@frappe.whitelist()
def get_severity_thresholds():
    """{crop: {pests: {pest: {unit, low, moderate, high}}, diseases: {...}}}.

    Drives the dashboard pest/disease severity classifier. Cache key is
    invalidated by Crop Scouted / Pest Filter / Disease Filter doc events.
    """
    return get_or_set(
        K_SM_SEVERITY_THRESHOLDS,
        scouting_metrics.get_severity_thresholds,
        ttl=TTL_MEDIUM,
    )


@frappe.whitelist()
def get_beds_by_greenhouse(active_only=1):
    """{greenhouse: [{name, bed, unit_type, variety, bed__area}, ...]}.

    ``active_only`` defaults to 1; pass 0 to include retired beds.
    """
    active_only = bool(int(active_only)) if active_only is not None else True
    if active_only:
        return get_or_set(
            K_SM_BEDS_BY_GH,
            lambda: scouting_metrics.get_beds_by_greenhouse(active_only=True),
            ttl=TTL_LONG,
        )
    # Uncached when the caller explicitly asks for the full list — rare.
    return scouting_metrics.get_beds_by_greenhouse(active_only=False)


@frappe.whitelist()
def get_zones_by_greenhouse():
    """{greenhouse: [{name, bed, zone}, ...]}."""
    return get_or_set(
        K_SM_ZONES_BY_GH,
        scouting_metrics.get_zones_by_greenhouse,
        ttl=TTL_LONG,
    )


@frappe.whitelist()
def get_zone_counts_by_greenhouse():
    """{greenhouse: zone_count}. Denominator for trends/heatmap percentages."""
    from upande_scp.serverscripts.common.cache_utils import K_SM_ZONE_COUNTS_BY_GH

    return get_or_set(
        K_SM_ZONE_COUNTS_BY_GH,
        scouting_metrics.get_zone_counts_by_greenhouse,
        ttl=TTL_LONG,
    )


_K_SCOUTS_LOOKUP = "scp:sm_scout_lookup_v1"
_K_SCOUT_IMAGES = "scp:sm_scout_images_v1"


def _build_scout_images():
    rows = frappe.get_all(
        "Employee",
        fields=["name", "image"],
        filters={"status": "Active", "image": ["is", "set"]},
        limit_page_length=0,
    )
    return {r["name"]: r["image"] for r in rows}


def _build_scout_lookup():
    """{employee_id: employee_name} for every Employee referenced as a scout.

    The Scouting Entry ``scouts_name`` field stores the Employee's numeric ID
    (e.g. ``"200397"``). We need the readable name for top-scouts widgets.
    """
    rows = frappe.get_all(
        "Employee",
        fields=["name", "employee_name"],
        filters={"status": "Active"},
        limit_page_length=0,
    )
    return {r["name"]: (r.get("employee_name") or r["name"]) for r in rows}


@frappe.whitelist()
def list_tank_mixes(farm=None, q=None, active_only=1, limit=200):
    """List Chemical-Mix BOMs with their exploded chemicals attached.

    Mirrors upande_scp/www/tank_mix_list/index.py so the React port can
    pull the same data over a single round-trip instead of replicating
    the multi-table fetch on the client.
    """
    bom_filters = [["BOM", "custom_item_group", "=", tank_mix_item_group()]]
    if str(active_only).strip() in ("1", "true", "yes"):
        bom_filters.append(["BOM", "is_active", "=", 1])

    # Farm scope. A tank mix is a farm's recipe, and this list had none at all —
    # every user saw every farm's mixes and the farm dropdown was built from
    # whatever happened to be on the page.
    visible = crop_scope.visible_farms(user=frappe.session.user)
    # `farm` takes one name or several (JSON list / comma names).
    wanted = parse_names(farm)
    if wanted:
        if visible is not None:
            wanted = [f for f in wanted if f in visible]
            if not wanted:
                return {"tank_mixes": [], "farms": []}
        bom_filters.append(["BOM", "custom_farm", "in", wanted])
    elif visible is not None:
        if not visible:
            return {"tank_mixes": [], "farms": []}
        bom_filters.append(["BOM", "custom_farm", "in", sorted(visible)])
    if q:
        bom_filters.append(["BOM", "item", "like", f"%{q}%"])

    # `custom_business_unit` is an ERPNext Accounting Dimension, so it exists
    # only where that dimension is configured. Naming it unconditionally is an
    # unknown-column crash on every site that has not enabled it.
    bom_fields = [
        "name",
        "item",
        "item_name",
        "custom_farm",
    ]
    if frappe.db.has_column("BOM", "custom_business_unit"):
        bom_fields.append("custom_business_unit")

    boms = frappe.get_list(
        "BOM",
        filters=bom_filters,
        fields=bom_fields + [
            "custom_water_ph",
            "custom_water_hardness",
            "uom",
            "quantity",
            "is_active",
            "is_default",
            "modified",
            "modified_by",
            "owner",
        ],
        order_by="modified desc",
        limit=int(limit) or 200,
    )
    bom_names = [b["name"] for b in boms]
    items_by_bom = {}
    if bom_names:
        rows = frappe.get_all(
            "BOM Explosion Item",
            filters={"parent": ["in", bom_names], "parenttype": "BOM"},
            fields=[
                "parent",
                "item_code",
                "item_name",
                "stock_qty",
                "stock_uom",
                "rate",
                "amount",
                "idx",
            ],
            order_by="parent asc, idx asc",
            limit_page_length=10000,
        )
        for r in rows:
            items_by_bom.setdefault(r["parent"], []).append(r)

    for b in boms:
        b["chemicals"] = items_by_bom.get(b["name"], [])
        b["item_count"] = len(b["chemicals"])
        b["total_amount"] = sum(c.get("amount") or 0 for c in b["chemicals"])
    # The dropdown lists the farms this user may see, not merely the farms that
    # happen to appear on this page of results — otherwise filtering to a farm
    # makes every other farm vanish from the picker.
    return {
        "tank_mixes": boms,
        "farms": crop_scope.visible_farm_list(),
    }


@frappe.whitelist()
def list_application_work_orders(
    from_date=None,
    to_date=None,
    farm=None,
    greenhouse=None,
    status=None,
    limit=200,
):
    """Application Floor Plan Work Orders for the React Historical page.

    Echoes the server-rendered query in
    upande_scp/www/application_work_order_history/index.py without forcing
    a page reload to change filters.
    """
    from frappe.utils import add_days, getdate, nowdate

    today = getdate(nowdate())
    df = getdate(from_date) if from_date else add_days(today, -30)
    dt = getdate(to_date) if to_date else today

    filters = [
        ["Work Order", "custom_type", "=", "Application Floor Plan"],
        ["Work Order", "custom_scheduled_application_time", ">=", df],
        ["Work Order", "custom_scheduled_application_time", "<=", add_days(dt, 1)],
    ]
    from upande_scp.serverscripts.common.place_filter import parse_names

    house_names = parse_names(greenhouse)
    farm_names = parse_names(farm)
    if house_names:
        filters.append(["Work Order", "custom_greenhouse", "in", house_names])
    s = (status or "").lower()
    if s == "pending":
        filters.append(["Work Order", "docstatus", "=", 0])
    elif s == "approved":
        filters.append(["Work Order", "docstatus", "=", 1])
    elif s == "cancelled":
        filters.append(["Work Order", "docstatus", "=", 2])

    rows = frappe.get_list(
        "Work Order",
        filters=filters,
        fields=[
            "name",
            "production_item",
            "item_name",
            "qty",
            "stock_uom",
            "custom_greenhouse",
            "custom_variety",
            "custom_scope",
            "custom_spray_type",
            "custom_kit",
            "custom_scheduled_application_time",
            "custom_area",
            "docstatus",
            "owner",
            "creation",
        ],
        order_by="custom_scheduled_application_time desc, creation desc",
        limit=int(limit) or 200,
    )
    # Farm scoping by the `Warehouse.custom_farm` link. This used to split the
    # greenhouse name on " - " and fall back to a case-insensitive substring
    # test, which both hardcoded one site's naming convention and matched the
    # wrong farm whenever one farm's name is a substring of another's.
    if farm_names:
        farm_ghs = {g for f in farm_names for g in farm_map.greenhouses_for_farm(f)}
        rows = [w for w in rows if w.get("custom_greenhouse") in farm_ghs]
    for w in rows:
        ds = w.get("docstatus")
        w["status_label"] = (
            "Approved" if ds == 1 else "Cancelled" if ds == 2 else "Pending"
        )
        w["status_state"] = (
            "approved" if ds == 1 else "cancelled" if ds == 2 else "pending"
        )

    # The filter dropdowns. Two things were wrong here and both mattered.
    #
    # 1. Scope. This was raw SQL over every Application Floor Plan on the site,
    #    which `permission_query_conditions` cannot reach — so the rows above
    #    were correctly narrowed to the user while the dropdown beside them
    #    listed every farm and greenhouse in the company. That is the "we can
    #    see all the farms under Historical" report.
    # 2. The farm name itself came from splitting the greenhouse name on " - ",
    #    which yields the site suffix ("KR"), not a Farm.
    #
    # Now both come from the user's visible farms and the warehouse link.
    # ANY roster, not the creator roster: Historical is a read-only view of what
    # happened, so an approver who is not also a creator still needs to see the
    # plans he approved. Keying it on `spray_plan_creators` showed Vincent Labat
    # one farm while Approvals showed him six.
    visible = crop_scope.visible_farms(roster_field=crop_scope.ANY_ROSTER)
    gh_rows = frappe.get_all(
        "Work Order",
        filters=[
            ["custom_type", "=", "Application Floor Plan"],
            ["custom_greenhouse", "is", "set"],
        ],
        fields=["custom_greenhouse"],
        group_by="custom_greenhouse",
        order_by="custom_greenhouse asc",
        limit_page_length=0,
    )
    seen_ghs = [g["custom_greenhouse"] for g in gh_rows if g["custom_greenhouse"]]
    farm_by_gh = farm_map.farms_for_warehouses(seen_ghs)
    if visible is not None:
        seen_ghs = [g for g in seen_ghs if farm_by_gh.get(g) in visible]
    farms = sorted({farm_by_gh[g] for g in seen_ghs if farm_by_gh.get(g)})
    # farm → its houses, by the Warehouse.custom_farm link the farm filter uses,
    # so the picker groups each house under the farm that will actually find it.
    by_farm: dict[str, list[str]] = {f: [] for f in farms}
    for g in seen_ghs:
        if farm_by_gh.get(g) in by_farm:
            by_farm[farm_by_gh[g]].append(g)
    return {
        "work_orders": rows,
        "greenhouses": seen_ghs,
        "farms": farms,
        "greenhouses_by_farm": by_farm,
    }


@frappe.whitelist()
def get_application_work_order(name):
    """Single Application Work Order with its BOM exploded items, used by
    the React detail view."""
    if not name:
        frappe.throw("name is required")
    wo = frappe.get_doc("Work Order", name).as_dict()
    bom = None
    chemicals = []
    if wo.get("bom_no"):
        try:
            bom_doc = frappe.get_doc("BOM", wo["bom_no"])
            bom = bom_doc.as_dict()
            chemicals = [c.as_dict() for c in (bom_doc.exploded_items or [])]
        except frappe.DoesNotExistError:
            pass
    if wo.get("docstatus") == 1:
        status_label, status_state = "Approved", "approved"
    elif wo.get("docstatus") == 2:
        status_label, status_state = "Cancelled", "cancelled"
    else:
        status_label, status_state = "Pending", "pending"
    return {
        "work_order": wo,
        "bom": bom,
        "chemicals": chemicals,
        "status_label": status_label,
        "status_state": status_state,
    }


@frappe.whitelist()
def submit_application_work_order(name):
    """Approve a Work Order from the Approvals page (docstatus 0 → 1)."""
    if not name:
        frappe.throw("name is required")
    doc = frappe.get_doc("Work Order", name)
    if doc.docstatus == 0:
        doc.submit()
    return {"name": doc.name, "docstatus": doc.docstatus}


@frappe.whitelist()
def cancel_application_work_order(name):
    """Cancel a submitted Work Order from the Approvals page."""
    if not name:
        frappe.throw("name is required")
    doc = frappe.get_doc("Work Order", name)
    if doc.docstatus == 1:
        doc.cancel()
    return {"name": doc.name, "docstatus": doc.docstatus}


@frappe.whitelist()
def list_chemical_items(q=None, limit=50):
    """Search Items the planner can add to a BOM — restricted to the configured
    chemical / foliar item groups so we don't surface every Item in the company."""
    from upande_scp.serverscripts.common.crop_protection import (
        is_foliar_group,
        item_uom_options,
        product_groups,
        retired_item_codes,
    )

    groups = product_groups()
    if not groups:
        return []

    from upande_scp.serverscripts.spray_compliance.context import untargeted_items

    filters = [
        ["Item", "disabled", "=", 0],
        ["Item", "item_group", "in", list(groups)],
    ]
    # A pest-control product with no registered target is never offered, so
    # it is filtered here rather than fetched and hidden by the page.
    # A retired product (unused on every farm) is not offered either; it still
    # resolves on the plans and reports that already name it.
    untargeted = set(untargeted_items() or []) | retired_item_codes()
    if untargeted:
        filters.append(["Item", "name", "not in", list(untargeted)])
    # Match the search term against the name OR the code — operators work from
    # both. `or_filters` becomes a single parenthesised OR block ANDed with
    # `filters`, so the item-group restriction still bounds the result set.
    or_filters = (
        [
            ["Item", "item_name", "like", f"%{q}%"],
            ["Item", "name", "like", f"%{q}%"],
        ]
        if q
        else None
    )
    rows = frappe.get_all(
        "Item",
        filters=filters,
        or_filters=or_filters,
        fields=["name", "item_name", "stock_uom", "item_group"],
        order_by="item_name asc",
        limit_page_length=int(limit) or 50,
    )
    return [
        {
            "item_code": r["name"],
            "item_name": r["item_name"],
            "stock_uom": r["stock_uom"],
            "item_group": r["item_group"],
            "is_fertilizer": is_foliar_group(r["item_group"]),
            # ERPNext's own allowed UOMs, so the operator can order in bottles
            # or grams without this app carrying a conversion table.
            "uoms": item_uom_options(r["name"]),
        }
        for r in rows
    ]


@frappe.whitelist()
def get_chemical_stock_balances(item_codes):
    """Per-warehouse stock balances for ad-hoc item codes.

    Used by the React Application Plan when the operator adds a chemical
    that isn't part of the BOM's exploded items — without this the row
    would render with empty ``balances`` and every warehouse cell would
    show 0.00 even though the item has real stock.

    Returns ``{item_code: {warehouse: qty}}`` keyed exactly like the
    ``balances`` field inside ``get_bom_details``.
    """
    import json as _json

    if isinstance(item_codes, str):
        try:
            item_codes = _json.loads(item_codes)
        except (TypeError, ValueError):
            item_codes = [c.strip() for c in item_codes.split(",") if c.strip()]
    item_codes = [c for c in (item_codes or []) if c]
    if not item_codes:
        return {}

    from upande_scp.serverscripts.common.crop_protection import is_foliar_group
    from upande_scp.serverscripts.store.get_bom_stock_balances import (
        _fill_balances,
        get_allowed_chemical_store_warehouses,
        get_allowed_fertilizer_unit_warehouses,
    )

    groups = dict(
        frappe.db.sql(
            "SELECT name, item_group FROM `tabItem` WHERE name IN %(codes)s",
            {"codes": tuple(item_codes)},
        )
    )
    chem_codes = [c for c in item_codes if not is_foliar_group(groups.get(c))]
    fert_codes = [c for c in item_codes if is_foliar_group(groups.get(c))]

    out: dict[str, dict[str, float]] = {}
    if chem_codes:
        out.update(_fill_balances(chem_codes, get_allowed_chemical_store_warehouses()))
    if fert_codes:
        out.update(_fill_balances(fert_codes, get_allowed_fertilizer_unit_warehouses()))
    for code in item_codes:
        out.setdefault(code, {})
    return out


@frappe.whitelist()
def get_bom_details(name, greenhouse=None):
    """Single BOM with its exploded chemicals + stock balances per warehouse.

    Returned chemicals already carry ``balances`` (warehouse → qty) so the
    React Application Plan can render the source-warehouse pickers without
    a second round-trip. Falls back to chem warehouses only when fertilizer
    balances aren't relevant.

    When ``greenhouse`` is given and its farm (``Warehouse.custom_farm``) has
    mapped stores (``Farm.custom_chemical_store`` / ``custom_fertilizer_store``),
    the warehouse lists (and therefore each chemical's balances) collapse to
    just those stores. Unmapped farms / no greenhouse keep the full lists.
    """
    if not name:
        frappe.throw("name is required")

    # `item_uom_options` is used below for each exploded item. It was imported
    # only inside `list_chemical_items`, which is a *local* binding there — so
    # this function raised `NameError: name 'item_uom_options' is not defined`
    # on every call since e62644d, and the Application Plan's chemical panel
    # went blank whenever a BOM was picked (the client swallowed the error).
    from upande_scp.serverscripts.common.crop_protection import (
        is_foliar_group,
        item_uom_options,
    )

    restrict_chem = restrict_fert = None
    if greenhouse:
        farm = frappe.db.get_value("Warehouse", greenhouse, "custom_farm")
        if farm:
            stores = frappe.db.get_value(
                "Farm", farm,
                ["custom_chemical_store", "custom_fertilizer_store"], as_dict=True
            ) or {}
            restrict_chem = stores.get("custom_chemical_store")
            restrict_fert = stores.get("custom_fertilizer_store")

    bom = frappe.get_doc("BOM", name)
    chemicals = []
    for it in bom.exploded_items or []:
        item_group = (
            frappe.db.get_value("Item", it.item_code, "item_group") or ""
        )
        chemicals.append({
            "item_code": it.item_code,
            "item_name": it.item_name,
            "stock_qty": it.stock_qty,
            "stock_uom": it.stock_uom,
            "rate": it.rate,
            "amount": it.amount,
            "idx": it.idx,
            "item_group": item_group,
            # Explicit flag so the React picker knows which warehouse list
            # ("Chemical Store" vs "Fertilizer Store") to show. Source of
            # truth is the configured foliar groups (crop_protection).
            "is_fertilizer": is_foliar_group(item_group),
            "uoms": item_uom_options(it.item_code),
        })

    # Stock balances for every chemical the BOM explodes into.
    item_codes = [c["item_code"] for c in chemicals if c.get("item_code")]
    chem_warehouses = []
    fert_warehouses = []
    balances_by_code = {}

    if item_codes:
        from upande_scp.serverscripts.store.get_bom_stock_balances import (
            _fill_balances,
            get_allowed_chemical_store_warehouses,
            get_allowed_fertilizer_unit_warehouses,
        )

        chem_warehouses = get_allowed_chemical_store_warehouses()
        fert_warehouses = get_allowed_fertilizer_unit_warehouses()

        # Farm-mapped store restriction (falls back to the full lists above
        # when unset — most farms are still unmapped).
        if restrict_chem:
            chem_warehouses = [restrict_chem]
        if restrict_fert:
            fert_warehouses = [restrict_fert]

        chem_codes = [c["item_code"] for c in chemicals if not c.get("is_fertilizer")]
        fert_codes = [c["item_code"] for c in chemicals if c.get("is_fertilizer")]

        if chem_codes:
            balances_by_code.update(_fill_balances(chem_codes, chem_warehouses))
        if fert_codes:
            balances_by_code.update(_fill_balances(fert_codes, fert_warehouses))

    for c in chemicals:
        c["balances"] = balances_by_code.get(c["item_code"], {})

    return {
        "name": bom.name,
        "item_name": bom.item_name,
        "uom": bom.uom,
        "quantity": bom.quantity,
        "custom_water_ph": bom.get("custom_water_ph"),
        "custom_water_hardness": bom.get("custom_water_hardness"),
        "custom_water_volume": bom.get("custom_water_volume"),
        "custom_farm": bom.get("custom_farm"),
        "custom_business_unit": bom.get("custom_business_unit"),
        "chemicals": chemicals,
        "chemical_warehouses": chem_warehouses,
        "fertilizer_warehouses": fert_warehouses,
    }


@frappe.whitelist()
@site_capabilities.requires("spraying")
def get_application_plan_bootstrap():
    """One-shot bootstrap for the React Application Plan page.

    Returns:
        warehouses:   greenhouses allowed for spray plans (filtered by Spray
                      Plan Settings allowed-farms + spray equipment registry).
        kits:         Spray Equipment Details rows ({kit, warehouse}).
        boms:         Active Chemical Mix BOMs the planner can pick from.
        spray_teams:  Names of enabled Spray Team rows — populates the
                      ``custom_spray_team`` dropdown in the React plan
                      page (legacy field on the Application Floor Plan).
    """
    from upande_scp.serverscripts.common.cache_utils import (
        K_AFP_WAREHOUSES,
        K_AFP_SPRAY_EQUIPMENT,
        TTL_LONG,
    )

    def _build_warehouses():
        # Scouting and Crop Protection Settings allowed_farms + the GH-name regex + exclude
        # keywords, so the React greenhouse list stays in AFP scope.
        from upande_scp.serverscripts.geo.geo_builders import build_afp_warehouses

        return build_afp_warehouses()

    def _build_kits():
        return frappe.get_all(
            "Spray Equipment Details",
            fields=["kit", "warehouse"],
            limit_page_length=0,
        )

    spray_teams = [
        r.name
        for r in frappe.get_all(
            "Spray Team",
            filters={"enabled": 1},
            fields=["name"],
            order_by="name asc",
            limit_page_length=0,
        )
    ]

    return {
        "warehouses": get_or_set(K_AFP_WAREHOUSES, _build_warehouses, ttl=TTL_LONG),
        "kits": get_or_set(K_AFP_SPRAY_EQUIPMENT, _build_kits, ttl=TTL_LONG),
        "boms": frappe.get_all(
            "BOM",
            filters={
                "custom_item_group": tank_mix_item_group(),
                "is_active": 1,
                "docstatus": 1,
            },
            fields=["name", "item_name", "custom_farm", "uom", "quantity"],
            order_by="modified desc",
            limit_page_length=200,
        ),
        "spray_teams": spray_teams,
    }


@frappe.whitelist()
def get_blocks_geojson():
    """Block-warehouse polygons for the 3D avocado map. Wraps the existing
    K_BLOCKS_GEOJSON cache so the React page can pull it without a server-
    rendered context injection."""
    from upande_scp.serverscripts.common.cache_utils import (
        K_BLOCKS_GEOJSON,
        TTL_LONG,
    )
    from upande_scp.serverscripts.geo.geo_builders import build_blocks_geojson

    return get_or_set(K_BLOCKS_GEOJSON, build_blocks_geojson, ttl=TTL_LONG)


@frappe.whitelist()
def get_block_areas(farm=None):
    """{block warehouse: hectares} from ``Warehouse.custom_area_ha``.

    The denominator for a Per-Hectare pest threshold. The Application Plan needs it to
    say whether a block's count is heavy *for that block* — forty on 1.5 ha and
    forty on 12 ha are different facts — and it is the same figure the weekly
    block report judges its cells against, read from the same column, so the
    two cannot disagree.

    Blocks with no area are omitted rather than returned as zero: absent means
    "cannot be judged per hectare", which the caller must draw differently from
    "judged and found calm". Endebess's 64 coffee blocks are all in that state.
    """
    filters = {"warehouse_type": "Block", "disabled": 0}
    farms = parse_names(farm)  # one farm or several
    if farms:
        filters["custom_farm"] = farms[0] if len(farms) == 1 else ["in", farms]
    rows = frappe.get_all(
        "Warehouse",
        filters=filters,
        fields=["name", "custom_area_ha"],
        limit_page_length=0,
    )
    return {
        r["name"]: float(r["custom_area_ha"])
        for r in rows
        if float(r.get("custom_area_ha") or 0) > 0
    }


@frappe.whitelist()
def get_scout_lookup():
    """Map of Employee ``name`` (the numeric ID) to human-readable
    ``employee_name``. Cached because the Employee list rarely changes during
    a session and Top Scouts panels render on every dashboard load."""
    return get_or_set(_K_SCOUTS_LOOKUP, _build_scout_lookup, ttl=TTL_LONG)


@frappe.whitelist()
def get_scout_images():
    """{employee_id: image URL} for Employees with a photo on file — the
    Rose Scouting map card shows the Employee photo (initials when absent).
    Read-only; same cache lifetime as the scout-name lookup."""
    return get_or_set(_K_SCOUT_IMAGES, _build_scout_images, ttl=TTL_LONG)


@frappe.whitelist()
@site_capabilities.requires("traps")
def get_traps_by_greenhouse(trap_type=None):
    """{greenhouse: {"indoor": [...], "outdoor": [...]}}.

    ``trap_type`` — pass "FCM" to restrict to FCM traps.
    """
    if trap_type:
        # Don't cache per-type variants; cheap enough to recompute.
        return scouting_metrics.get_traps_by_greenhouse(trap_type=trap_type)
    return get_or_set(
        K_SM_TRAPS_BY_GH,
        scouting_metrics.get_traps_by_greenhouse,
        ttl=TTL_MEDIUM,
    )
