"""Shared Redis cache helpers for www dashboards and maps.

Each cache key has a TTL fallback plus a doc-event invalidator registered in
hooks.py. Reads are single Redis round-trips; writes only happen when the
underlying master data changes (Pest / Plant Disease / Zone / Bed / Warehouse / etc.).
"""

import frappe


TTL_SHORT = 300        # 5 min  — lightly-changing aggregates
TTL_MEDIUM = 3600      # 1 hr   — master metadata (pests, diseases…)
TTL_LONG = 86400       # 24 hr  — geometry (zone/bed GeoJSON)


def get_or_set(key, builder, ttl=TTL_MEDIUM):
    """Redis-cached wrapper. builder() is called only on miss."""
    cache = frappe.cache()
    value = cache.get_value(key)
    if value is None:
        value = builder()
        cache.set_value(key, value, expires_in_sec=ttl)
    return value


def invalidate(*keys):
    cache = frappe.cache()
    for key in keys:
        cache.delete_value(key)


# ── Keys (kept central so invalidation hooks can find them) ────────────────

K_OBSERVATION_TYPES = "scp:observation_types_v1"
K_ZONES_GEOJSON = "scp_zone_geojson"
K_ZONE_COUNT_BY_BED = "scp:zone_count_by_bed_v1"
K_BED_COUNT_BY_GH = "scp:bed_count_by_gh_v1"
K_BEDS_AND_ZONES = "scp:beds_and_zones_payload_v1"
# v1 is abandoned, not reused: a rolling deploy could otherwise serve a
# stale v1 (raw_geojson) payload to a v2 (compact-encoded) frontend, or vice
# versa, for up to TTL_LONG (24h). Both keys are still listed in the Zone/Bed
# invalidation tuples below so a leftover v1 entry keeps getting cleared too.
K_BEDS_AND_ZONES_V2 = "scp:beds_and_zones_payload_v2"
K_GREENHOUSES_GEOJSON = "scp:greenhouses_geojson_v1"
K_BLOCKS_GEOJSON = "scp:blocks_geojson_v1"
K_FARMS_AND_GREENHOUSES = "scp:farms_and_greenhouses_v1"
K_AFP_WAREHOUSES = "scp:afp_warehouses_v3"
K_AFP_SPRAY_EQUIPMENT = "scp:afp_spray_equipment_v1"
K_CHEMICALS_LIST = "scp:chemicals_list_v2"
K_SM_FARMS_AND_GHS = "scp:sm_farms_and_ghs_v1"
K_SM_BEDS_BY_GH = "scp:sm_beds_by_gh_v1"
K_SM_ZONES_BY_GH = "scp:sm_zones_by_gh_v1"
K_SM_ZONE_COUNTS_BY_GH = "scp:sm_zone_counts_by_gh_v1"
K_SM_UNITS_BY_WH = "scp:sm_units_by_wh_v1"
K_SM_FARMS_AND_WHS = "scp:sm_farms_and_whs_v1"
K_SM_SEVERITY_THRESHOLDS = "scp:sm_severity_thresholds_v1"
K_SM_TRAPS_BY_GH = "scp:sm_traps_by_gh_v1"
# Per-farm bulk bundle for the mobile configure flow. Key is suffixed with
# the farm name: "scp:sm_farm_bundle_v1:{farm}". Holds all warehouses +
# beds + traps + sections for a farm so the mobile app can populate its
# offline cache in a single request instead of per-block round-trips.
K_SM_FARM_BUNDLE_PREFIX = "scp:sm_farm_bundle_v1"
# Manifest of every pest / disease / predator / disorder photo, with a sha256 of
# each file's bytes. The mobile app downloads a photo once and then only when its
# hash changes, so this must be invalidated whenever one of those masters is
# edited (see `invalidate_reference_images`).
K_SM_REFERENCE_IMAGES = "scp:sm_reference_images_v1"
# Per-block Orchard Tree FeatureCollection used by the avocado view of the
# scouts map. Key suffix is the block (Warehouse) name.
K_ORCHARD_TREES_PREFIX = "scp:orchard_trees_v1"
# Per-farm Tank & Valve FeatureCollection for the avocado 3D map. Suffix is
# the farm name (or '__all__' for the unfiltered bundle).
K_TANKS_VALVES_PREFIX = "scp:tanks_valves_v1"
K_CROPS_SCOUTED = "scp:crops_scouted_v1"
# What belongs to each crop — pests, diseases, farms, greenhouses, farm→crop.
# One site-wide entry (see common/crop_catalog.py); built with raw SQL so no
# user's permission scope is ever stored in it.
K_CROP_CATALOG = "scp:crop_catalog_v2"
#: Which crops show the Biological pages (biologicals/availability.py); short TTL as well.
K_BIO_AVAILABILITY = "scp:biological_availability_v1"
#: Stage roles (Life stage / Form / Sign), master weights and per-crop weight
#: overrides — common/stage_roles.py (stage & variety spec S1–S6).
K_STAGE_ROLES = "scp:stage_roles_v1"
# Pest / Plant Disease legend colours (the per-name hex stored on the
# doctype). Cached separately from the heavy scouting payload so a colour
# tweak invalidates instantly without rebuilding the per-month entries.
K_PEST_COLORS = "scouting_dashboard:pest_colors"
K_DISEASE_COLORS = "scouting_dashboard:disease_colors"
# Map Settings — global default lat/lon/zoom + per-farm coordinates that
# the SPA uses to fly-to a farm when the operator picks one in the
# Traps / Observations / Rose Scouting headers.
K_MAP_SETTINGS = "scp:map_settings_v1"
# Cascading Farm → Section → Block/Greenhouse hierarchy for the scouts map.
K_FARM_HIERARCHY = "scp:farm_hierarchy_v1"
# Versioned scouting payload cache. Keys use the prefix + version stamp +
# args, so invalidation is O(1): bump the stamp and old keys orphan via TTL.
# v3: _build_month_entries dropped owner/modified_by/modified (R7 payload
# trim) — bumped so a client expecting the narrower shape is never served a
# v2 entry cached with the old fat fields.
K_SCOUTING_PAYLOAD_PREFIX  = "scp:scouting_payload_v3"
K_SCOUTING_PAYLOAD_VERSION = "scp:scouting_payload_ver_v3"
# One-centroid-per-Zone payload for the rose 3D map. Invalidated by Zone
# create/update/delete (the geometry source of truth) and Bed/Warehouse
# changes (which can rename or reparent zones).
K_ZONE_CENTROIDS = "scp:zone_centroids_v1"
# Per-house 3 × 3 station grid for station prevalence (dashboard_aggregates/
# _prevalence_rows.py). Suffix is the greenhouse/block name. Dropped by
# invalidate_station_grid_for_doc whenever a Zone, Bed or Orchard Tree of that
# house is saved or deleted.
K_STATION_GRID_PREFIX = "scp:station_grid_v2"
# Per-house fine ranks for spread patches (_prevalence_rows.station_ranks):
# (bed rank, zone rank within the bed) or (row rank, tree rank within the row).
# Suffix is the greenhouse/block name; dropped with the grid by
# invalidate_station_grid_for_doc.
K_STATION_RANKS_PREFIX = "scp:station_ranks_v2"


def scouting_payload_version():
    """Current version stamp for the scouting payload cache namespace.

    Used as part of the cache key so we can invalidate everything by simply
    bumping the stamp — old keys orphan and TTL-out.
    """
    cache = frappe.cache()
    v = cache.get_value(K_SCOUTING_PAYLOAD_VERSION)
    if v is None:
        v = 1
        cache.set_value(K_SCOUTING_PAYLOAD_VERSION, v)
    return v


def invalidate_scouting_payload():
    """Bump the version so every cached scouting payload becomes a miss."""
    cache = frappe.cache()
    v = cache.get_value(K_SCOUTING_PAYLOAD_VERSION) or 1
    cache.set_value(K_SCOUTING_PAYLOAD_VERSION, int(v) + 1)


SCOUTING_DATA_EPOCH_KEY = "scp_scouting_data_epoch"


def scouting_data_epoch() -> str:
    """The stamp of the site's scouting data as a whole. Browsers keep scouting entries in
    IndexedDB and only re-fetch recent weeks and rows whose ``modified`` moved; a bulk rewrite
    that leaves ``modified`` alone (a seed, a grid regeneration, a relink) never reaches them.
    When this stamp differs from the one a browser saved, it drops its copy and loads afresh.
    Kept in the database (not Redis) so a cache flush does not force every browser to reload."""
    v = frappe.db.get_default(SCOUTING_DATA_EPOCH_KEY)
    if not v:
        v = bump_scouting_data_epoch()
    return v


def bump_scouting_data_epoch() -> str:
    """Make every browser drop its saved scouting data on its next load, and every cached
    server-side week slice a miss. Call after any bulk change to Scouting Entries."""
    v = frappe.utils.now_datetime().strftime("%Y%m%d%H%M%S%f")
    # set_default clears the site's Redis cache, which also drops the payload version key; set
    # the version from the stamp afterwards so it can never fall back to a number old week
    # slices are still stored under.
    frappe.db.set_default(SCOUTING_DATA_EPOCH_KEY, v)
    frappe.cache().set_value(K_SCOUTING_PAYLOAD_VERSION, int(v))
    return v


def _resolve_scouting_date(doc):
    """Best-effort ``datetime.date`` of capture for a scouting-related doc.

    Parent rows carry ``date_of_capture`` directly; child rows walk to their
    parent. Returns ``None`` when it can't be resolved (e.g. the parent was
    deleted in the same transaction) so callers can fall back to a global bump.
    """
    from datetime import date, datetime

    dt = getattr(doc, "doctype", None)
    raw = None
    if dt == "Scouting Entry":
        raw = getattr(doc, "date_of_capture", None)
    elif dt in ("Pests Scouting Entry", "Diseases Scouting Entry", "Trap Scouting Entry"):
        parent = getattr(doc, "parent", None)
        if parent:
            raw = frappe.db.get_value("Scouting Entry", parent, "date_of_capture")
    if not raw:
        return None
    if isinstance(raw, datetime):
        return raw.date()
    if isinstance(raw, date):
        return raw
    try:
        return datetime.strptime(str(raw)[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


# Rule version of a cached week slice. Bump when the rows a slice holds change
# shape or membership (crop2: crop-less rows carry their resolved crop, D5), so
# slices built under the old rule are not served for up to their 24h TTL.
K_SCOUTING_SLICE_SCHEMA = "crop2"


def scouting_week_key(version, iso_year, iso_week, crop=None):
    """The one place a per-ISO-week payload key is spelled (build + invalidate)."""
    prefix = f"{crop}:" if crop else ""
    return (f"{K_SCOUTING_PAYLOAD_PREFIX}:{version}:{K_SCOUTING_SLICE_SCHEMA}:"
            f"{prefix}{iso_year:04d}-W{iso_week:02d}")


def invalidate_scouting_week(iso_year, iso_week, crop=None):
    """Delete the cached payload for a single ISO week at the current version.

    ``crop`` targets a crop-scoped slice (see get_complete_scouting_entries
    ._week_cache_key); omitted targets the all-crop slice.
    """
    invalidate(scouting_week_key(scouting_payload_version(), iso_year, iso_week, crop))


def _resolve_scouting_crop(doc):
    """Best-effort crop for a scouting-related doc (child rows walk to their
    parent). A row with no ``crop_scouted`` belongs to its greenhouse's (or
    block's) crop (spec D5), because that is the slice it is served in.
    ``None`` when unresolvable."""
    dt = getattr(doc, "doctype", None)
    crop = place = None
    if dt == "Scouting Entry":
        crop = getattr(doc, "crop_scouted", None)
        place = getattr(doc, "greenhouse", None) or getattr(doc, "block", None)
    elif dt in ("Pests Scouting Entry", "Diseases Scouting Entry", "Trap Scouting Entry"):
        parent = getattr(doc, "parent", None)
        if parent:
            row = frappe.db.get_value(
                "Scouting Entry", parent, ["crop_scouted", "greenhouse", "block"], as_dict=True
            ) or {}
            crop = row.get("crop_scouted")
            place = row.get("greenhouse") or row.get("block")
    if crop:
        return crop
    if place:
        from upande_scp.serverscripts.common import crop_catalog

        return crop_catalog.crop_for_greenhouse(place)
    return None


def invalidate_scouting_week_for_doc(doc):
    """Bust only the ISO week a scouting write touches, not the whole cache.

    The previous behaviour bumped a global version stamp on every Scouting
    Entry write, which cold-cached *every* week at once. During active
    scouting that meant the next map open rebuilt a full week (~100k rows on
    the live site) from SQL. Here we delete only the affected week's key so
    historical weeks stay warm and only the week being scouted ever rebuilds.

    Falls back to the global version bump when the week can't be resolved.

    Note: editing a Scouting Entry's ``date_of_capture`` across an ISO-week
    boundary only busts the new week here; the old week's slice self-heals on
    its TTL (TTL_MEDIUM). Such edits are rare, so we don't pay the cost of
    resolving the pre-save date on every write.
    """
    d = _resolve_scouting_date(doc)
    if not d:
        invalidate_scouting_payload()
        return
    iso = d.isocalendar()
    invalidate_scouting_week(iso[0], iso[1])  # all-crop slice
    # Also bust the crop-scoped slice (avocado etc.) so single-crop fetches,
    # which cache all history, don't serve stale data for the touched week.
    # Rose is a scoped slice too now (the route always sends the crop).
    crop = _resolve_scouting_crop(doc)
    if crop:
        invalidate_scouting_week(iso[0], iso[1], crop)


# ── Data-quality day partials (dashboard_aggregates/_quality.day_partials) ──
# One generation stamp per capture date; a partial's key carries the stamp it
# was built under, so replacing the stamp drops every scope's partial for that
# date at once (no key scan). A stamp is a fresh unique value, never a counter,
# so one evicted or flushed and re-created can never re-match an old partial.
K_QUALITY_DAY_GEN = "scp:dash_agg:qgen"


def quality_day_gen_key(day) -> str:
    return f"{K_QUALITY_DAY_GEN}:{str(day)[:10]}"


def new_quality_gen() -> str:
    import time
    import uuid

    return f"{time.time_ns():x}{uuid.uuid4().hex[:6]}"


def invalidate_quality_days(*days) -> None:
    """Drop the quality partials of these capture dates — now, and again after
    the commit, so a partial read between the write and its commit (which
    cannot see the row yet) is not kept."""
    days = sorted({str(d)[:10] for d in days if d})
    if not days:
        return

    def bump():
        cache = frappe.cache()
        for d in days:
            cache.set(cache.make_key(quality_day_gen_key(d)), new_quality_gen())

    bump()
    try:
        frappe.db.after_commit.add(bump)
    except Exception:
        pass


def invalidate_quality_for_doc(doc, method=None):
    """Doc event: a Scouting Entry (or its pest / disease row, or its Metadata
    row) changed — drop its capture date's quality partials, and the date it
    had before the save when an edit moved it."""
    try:
        dt = getattr(doc, "doctype", None)
        days = []
        if dt == "Scouting Entry Metadata":
            entry = getattr(doc, "scouting_entry", None)
            if entry:
                days.append(frappe.db.get_value("Scouting Entry", entry, "date_of_capture"))
        else:
            days.append(_resolve_scouting_date(doc))
            if dt == "Scouting Entry":
                before = doc.get_doc_before_save() if hasattr(doc, "get_doc_before_save") else None
                if before is not None:
                    days.append(getattr(before, "date_of_capture", None))
        invalidate_quality_days(*days)
    except Exception:
        frappe.log_error(f"invalidate_quality_for_doc failed for {getattr(doc, 'doctype', '?')}",
                         "SCP Cache")


def _resolve_scouting_month(doc):
    """Best-effort YYYY-MM string for a scouting-related doc.

    Parent rows carry ``date_of_capture`` directly. Child rows (Pests/Diseases/
    Trap Scouting Entry) walk to their parent. Other doctypes that bust the
    payload cache (Zone, Bed, Warehouse, Farm, Orchard Tree) don't have a
    natural month — return ``None`` so the client treats them as a global
    invalidation."""
    dt = getattr(doc, "doctype", None)
    if dt == "Scouting Entry":
        d = getattr(doc, "date_of_capture", None)
        return str(d)[:7] if d else None
    if dt in ("Pests Scouting Entry", "Diseases Scouting Entry", "Trap Scouting Entry"):
        parent = getattr(doc, "parent", None)
        if not parent:
            return None
        d = frappe.db.get_value("Scouting Entry", parent, "date_of_capture")
        return str(d)[:7] if d else None
    return None


def publish_scouting_dirty(doc, method=None):
    """Realtime nudge so listening clients re-run their delta sync.

    Payload shape:
        { months: ["YYYY-MM"] | [] }   (empty list = global invalidation)

    Channel ``scp:scouting:dirty`` is broadcast site-wide; permission scoping
    happens client-side because the message contains no row data — only a hint
    that *something* changed.

    Also attempts a debounced bump of the dashboard-aggregate cache version
    stamp (see dashboard_aggregates._common's DASH_AGG_TTL comment) so the
    www dashboards pick up scouting writes within ~60s without recomputing
    on every single write.
    """
    try:
        month = _resolve_scouting_month(doc)
        frappe.publish_realtime(
            event="scp:scouting:dirty",
            message={"months": [month] if month else []},
            after_commit=True,
        )
    except Exception:
        # Never let a realtime failure break the underlying write.
        frappe.log_error(
            f"publish_scouting_dirty failed for {getattr(doc, 'doctype', '?')}",
            "SCP Realtime",
        )

    try:
        from upande_scp.serverscripts.dashboard_aggregates._common import (
            bump_dash_agg_version,
        )
        bump_dash_agg_version()
    except Exception:
        # Best-effort cache freshness nudge; never break the underlying write.
        frappe.log_error(
            f"bump_dash_agg_version failed for {getattr(doc, 'doctype', '?')}",
            "SCP Realtime",
        )


def invalidate_reference_images():
    """Clear the mobile reference-image manifest.

    Cheap to rebuild (per-file hashes are memoised on size+mtime), so we just
    drop the whole manifest rather than trying to patch one entry.
    """
    invalidate(K_SM_REFERENCE_IMAGES)


def invalidate_farm_bundle(farm):
    """Clear the cached farm bundle for one farm."""
    if not farm:
        return
    invalidate(f"{K_SM_FARM_BUNDLE_PREFIX}:{farm}")


def invalidate_orchard_trees_for_block(block):
    if not block:
        return
    invalidate(f"{K_ORCHARD_TREES_PREFIX}:{block}")
    invalidate(f"{K_ORCHARD_TREES_PREFIX}:pts:{block}")
    invalidate(f"{K_ORCHARD_TREES_PREFIX}:rows:{block}")


def invalidate_tanks_valves_for_doc(doc):
    """Drop both the doc's farm key and the unfiltered bundle."""
    farm = getattr(doc, "farm", None)
    invalidate(f"{K_TANKS_VALVES_PREFIX}:__all__")
    if farm:
        invalidate(f"{K_TANKS_VALVES_PREFIX}:{farm}")


def invalidate_orchard_trees_for_doc(doc):
    """Invalidate the cached tree FeatureCollection for the doc's block.

    Resolves the block from `doc.block` first, then via the row's greenhouse
    when block is missing (e.g. on insert before before_save fires). Also
    drops the per-farm key so the farm-wide tree map rebuilds.
    """
    block = getattr(doc, "block", None)
    if not block:
        row = getattr(doc, "row", None)
        if row:
            block = frappe.db.get_value("Bed", row, "greenhouse")
    invalidate_orchard_trees_for_block(block)
    if block:
        farm = frappe.db.get_value("Warehouse", block, "custom_farm")
        if farm:
            invalidate(f"{K_ORCHARD_TREES_PREFIX}:farm:{farm}")
            invalidate(f"{K_ORCHARD_TREES_PREFIX}:pts:farm:{farm}")
            invalidate(f"{K_ORCHARD_TREES_PREFIX}:rows:farm:{farm}")


def invalidate_station_grid_for_doc(doc):
    """Drop the cached station grid and ranks of the house a Zone / Bed / Orchard Tree is in.

    An avocado row is a Bed whose ``greenhouse`` is the block, so Bed covers both
    crops. A tree saved before ``block`` is set resolves it through its row.
    """
    dt = getattr(doc, "doctype", None)
    if dt in ("Zone", "Bed"):
        wh = getattr(doc, "greenhouse", None)
    elif dt in ("Orchard Tree", "Triad"):
        wh = getattr(doc, "block", None)
        row = getattr(doc, "row", None)
        if not wh and row:
            wh = frappe.db.get_value("Bed", row, "greenhouse")
    else:
        return
    if wh:
        invalidate(f"{K_STATION_GRID_PREFIX}:{wh}", f"{K_STATION_RANKS_PREFIX}:{wh}")


def invalidate_farm_bundle_for_doc(doc):
    """Resolve the farm from a doc and invalidate that farm's bundle.

    Used by the doc_event hook when Bed / Trap / Warehouse / Farm records
    change. Falls back to a no-op when the farm cannot be resolved (rather
    than nuking every farm's cache).
    """
    farm = None
    dt = getattr(doc, "doctype", None)
    if dt == "Farm":
        farm = doc.name
    elif dt == "Warehouse":
        farm = getattr(doc, "custom_farm", None)
    elif dt == "Trap":
        farm = getattr(doc, "farm", None)
    elif dt == "Bed":
        gh = getattr(doc, "greenhouse", None)
        if gh:
            farm = frappe.db.get_value("Warehouse", gh, "custom_farm")
    invalidate_farm_bundle(farm)


# ── Builders (canonical queries used across endpoints) ─────────────────────


def _stage_icon_map():
    """{stage_name: icon_key} from the Stage catalog. Each stage's symbol is
    defined once on Stage; readers resolve it by the stage name they link to."""
    return {
        s.name: (s.icon_key or "")
        for s in frappe.get_all("Stage", fields=["name", "icon_key"], limit_page_length=0)
    }


def _build_pests_group():
    """Pests with stages aggregated from every Crop Scouted's Pest Filter rows.

    Stages now live per-crop on Pest Filter. For the global cache view we
    de-duplicate by stage name across crops so the heatmap legend keeps
    showing every stage a pest may carry on any crop.
    """
    icons = _stage_icon_map()
    pests = frappe.get_all(
        "Pest",
        fields=["name", "common_name", "pests_legend_color"],
    )
    if not pests:
        return {}

    filter_rows = frappe.get_all(
        "Pest Filter",
        fields=["name", "pest"],
        limit_page_length=0,
    )
    if not filter_rows:
        return {
            (p.common_name or p.name): {
                "color": p.pests_legend_color or "#999999",
                "stages": [],
            }
            for p in pests
        }

    row_to_pest = {r.name: r.pest for r in filter_rows}

    stage_rows = frappe.get_all(
        "Pests Stages",
        filters={
            "parent": ["in", list(row_to_pest.keys())],
            "parenttype": "Pest Filter",
        },
        fields=["parent", "stage", "reading_type"],
        limit_page_length=0,
    )

    stages_by_pest = {}
    seen = set()  # (pest_name, stage_name) — dedupe across crops
    for s in stage_rows:
        pest_name = row_to_pest.get(s.parent)
        if not pest_name or not s.stage:
            continue
        key = (pest_name, s.stage)
        if key in seen:
            continue
        seen.add(key)
        icon = icons.get(s.stage, "")
        stages_by_pest.setdefault(pest_name, []).append({
            "stage": s.stage,
            "reading_type": s.reading_type,
            "icon_key": icon,
            "symbol": icon,  # legacy alias; value is now the Stage icon_key
        })

    return {
        (p.common_name or p.name): {
            "color": p.pests_legend_color or "#999999",
            "stages": stages_by_pest.get(p.name, []),
        }
        for p in pests
    }


def _build_diseases_group():
    """Diseases with stages aggregated from every Crop Scouted's Disease Filter
    rows (parity with pests). De-duplicated by stage name across crops."""
    icons = _stage_icon_map()
    diseases = frappe.get_all(
        "Plant Disease",
        fields=["name", "common_name", "disease_legend_color"],
    )
    if not diseases:
        return {}

    filter_rows = frappe.get_all(
        "Disease Filter",
        fields=["name", "disease"],
        limit_page_length=0,
    )
    row_to_disease = {r.name: r.disease for r in filter_rows}

    stages_by_disease = {}
    if row_to_disease:
        seen = set()  # (disease_name, stage_name) — dedupe across crops
        for s in frappe.get_all(
            "Disease Stages",
            filters={"parent": ["in", list(row_to_disease.keys())], "parenttype": "Disease Filter"},
            fields=["parent", "stage", "reading_type"],
            limit_page_length=0,
        ):
            disease_name = row_to_disease.get(s.parent)
            if not disease_name or not s.stage:
                continue
            key = (disease_name, s.stage)
            if key in seen:
                continue
            seen.add(key)
            icon = icons.get(s.stage, "")
            stages_by_disease.setdefault(disease_name, []).append({
                "stage": s.stage,
                "reading_type": s.reading_type,
                "icon_key": icon,
                "symbol": icon,  # legacy alias; value is now the Stage icon_key
            })

    return {
        (d.common_name or d.name): {
            "color": d.disease_legend_color or "#999999",
            "stages": stages_by_disease.get(d.name, []),
        }
        for d in diseases
    }


def build_observation_types():
    """Return color + stages for every observation doctype.

    Flat single query per stages child table — no per-master get_doc.
    """
    def _build_group(master_doctype, color_field, stage_table, has_symbol):
        masters = frappe.get_all(
            master_doctype,
            fields=["name", "common_name", color_field] if color_field else ["name", "common_name"],
        )
        stage_fields = ["parent", "stage", "reading_type"]
        if has_symbol:
            stage_fields.insert(2, "symbol")
        stages = frappe.get_all(
            stage_table,
            filters={"parent": ["in", [m.name for m in masters]]} if masters else {"parent": ""},
            fields=stage_fields,
            limit_page_length=0,
        )
        stages_by_parent = {}
        for s in stages:
            entry = {"stage": s.stage, "reading_type": s.reading_type}
            entry["symbol"] = s.get("symbol", "") if has_symbol else ""
            stages_by_parent.setdefault(s.parent, []).append(entry)

        out = {}
        for m in masters:
            label = m.common_name or m.name
            color = m.get(color_field) if color_field else None
            out[label] = {
                "color": color or "#999999",
                "stages": stages_by_parent.get(m.name, []),
            }
        return out

    observation_types = {
        "pests": _build_pests_group(),
        "diseases": _build_diseases_group(),
        "predators": _build_group("Predator", None, "Predator Stages", False),
        "weeds": {},
        "incidents": {},
        "physiological_disorders": {},
    }

    # Static groups — no stages, just names
    for row in frappe.get_all("Weed", fields=["name"]):
        observation_types["weeds"][row.name] = {"color": "#51cf66", "stages": []}
    for row in frappe.get_all("Incident", fields=["name"]):
        observation_types["incidents"][row.name] = {"color": "#868e96", "stages": []}
    for row in frappe.get_all("Physiological Disorder", fields=["name"]):
        observation_types["physiological_disorders"][row.name] = {"color": "#ff6b6b", "stages": []}

    # Predators: the legacy API always returned a blue swatch
    for label in observation_types["predators"]:
        observation_types["predators"][label]["color"] = "#4c6ef5"

    return observation_types


def build_zone_count_by_bed():
    """{bed_name: zone_count} — only active greenhouses."""
    rows = frappe.db.sql(
        """
        SELECT bed, COUNT(*) AS zone_count
        FROM `tabZone`
        WHERE bed IS NOT NULL AND bed != ''
        GROUP BY bed
        """,
        as_dict=True,
    )
    return {r.bed: r.zone_count for r in rows}


def build_bed_count_by_gh():
    # Which column marks a bed retired is site-local (`custom_active` here,
    # `status` on a v16 site, neither on a bare upande_core), so it is probed
    # rather than named — see scouting_metrics._bed_active_flag.
    from upande_scp.serverscripts.scouting.scouting_metrics import _bed_active_flag

    conditions = ["greenhouse IS NOT NULL", "greenhouse != ''"]
    flag = _bed_active_flag()
    if flag:
        conditions.append(flag[0])
    rows = frappe.db.sql(
        f"""
        SELECT greenhouse, COUNT(*) AS bed_count
        FROM `tabBed`
        WHERE {" AND ".join(conditions)}
        GROUP BY greenhouse
        """,
        as_dict=True,
    )
    return {r.greenhouse: r.bed_count for r in rows}


# ── Invalidator dispatch (called from hooks.py doc_events) ─────────────────


_DOC_INVALIDATIONS = {
    "Employee": ("scp:sm_scout_lookup_v1",),
    "Pest": (K_OBSERVATION_TYPES, K_PEST_COLORS, K_SM_REFERENCE_IMAGES),
    "Plant Disease": (K_OBSERVATION_TYPES, K_DISEASE_COLORS, K_SM_REFERENCE_IMAGES),
    "Predator": (K_OBSERVATION_TYPES, K_SM_REFERENCE_IMAGES, K_BIO_AVAILABILITY),
    "Biological Request": (K_BIO_AVAILABILITY,),
    "Biological Release": (K_BIO_AVAILABILITY,),
    "Weed": (K_OBSERVATION_TYPES,),
    "Incident": (K_OBSERVATION_TYPES,),
    "Physiological Disorder": (K_OBSERVATION_TYPES, K_SM_REFERENCE_IMAGES),
    "Pests Stages": (K_OBSERVATION_TYPES, K_STAGE_ROLES),
    "Disease Stages": (K_OBSERVATION_TYPES,),
    "Predator Stages": (K_OBSERVATION_TYPES,),
    "Stage": (K_STAGE_ROLES,),
    "Zone": (K_ZONES_GEOJSON, K_ZONE_COUNT_BY_BED, K_BEDS_AND_ZONES, K_BEDS_AND_ZONES_V2, K_SM_ZONES_BY_GH, K_SM_ZONE_COUNTS_BY_GH, K_SM_UNITS_BY_WH, K_ZONE_CENTROIDS),
    "Bed": (K_ZONE_COUNT_BY_BED, K_BED_COUNT_BY_GH, K_BEDS_AND_ZONES, K_BEDS_AND_ZONES_V2, K_SM_BEDS_BY_GH, K_ZONE_CENTROIDS),
    "Warehouse": (K_GREENHOUSES_GEOJSON, K_BLOCKS_GEOJSON, K_FARMS_AND_GREENHOUSES, K_AFP_WAREHOUSES, K_SM_FARMS_AND_GHS, K_SM_FARMS_AND_WHS, K_SM_UNITS_BY_WH, K_FARM_HIERARCHY, K_ZONE_CENTROIDS, K_CROP_CATALOG, K_MAP_SETTINGS),
    "Farm": (K_FARMS_AND_GREENHOUSES, K_SM_FARMS_AND_GHS, K_SM_FARMS_AND_WHS, K_FARM_HIERARCHY, K_CROP_CATALOG),
    "Orchard Tree": (K_SM_UNITS_BY_WH,),
    "Trap": (K_SM_TRAPS_BY_GH,),
    "Spray Equipment Details": (K_AFP_SPRAY_EQUIPMENT,),
    "Item": (K_CHEMICALS_LIST,),
    "Spray Product": (K_CHEMICALS_LIST,),
    "Crop Scouted": (K_CROPS_SCOUTED, K_SM_SEVERITY_THRESHOLDS, K_CROP_CATALOG, K_STAGE_ROLES),
    "Pest Filter": (K_OBSERVATION_TYPES, K_SM_SEVERITY_THRESHOLDS, K_CROP_CATALOG, K_STAGE_ROLES),
    "Disease Filter": (K_OBSERVATION_TYPES, K_SM_SEVERITY_THRESHOLDS, K_CROP_CATALOG),
    "Tank And Valve": (),
    # The chemical/foliar Item Groups configured here decide which Items count
    # as chemicals, so editing the Chemicals tab has to bust the chemicals list
    # too — otherwise a newly configured group stays invisible for the TTL.
    "Scouting and Crop Protection Settings": (K_AFP_WAREHOUSES, K_CHEMICALS_LIST, K_BIO_AVAILABILITY),
    "Spray Plan Allowed Farm": (K_AFP_WAREHOUSES,),
    "Spray Plan Exclude Keyword": (K_AFP_WAREHOUSES,),
    # The new_application_floor_plan greenhouse picker fuzzy-resolves the
    # Cost Center for warehouses where `custom_cost_center` is still empty,
    # so a new/renamed Cost Center should bust the cached warehouse list
    # AND the cached picker options.
    "Cost Center": (K_AFP_WAREHOUSES, "scp:afp_cost_centers_v1"),
    "Map Settings": (K_MAP_SETTINGS,),
    "Farm Map Coordinate": (K_MAP_SETTINGS,),
    # On a farm several crops share, a block belongs to the crop planted on it
    # (crop_catalog): a new or ended Production cycle moves it. Only fired when
    # upande_production is installed — the doctypes don't exist otherwise.
    "Production Crop Cycle": (K_CROP_CATALOG,),
    # ...and a block with no outline of its own is drawn from its Production Unit's (block_outline).
    "Production Unit": (K_CROP_CATALOG, K_BLOCKS_GEOJSON),
}


# High-frequency scouting writes — bust only the affected ISO week.
_SCOUTING_ENTRY_FAMILY = {
    "Scouting Entry",
    "Pests Scouting Entry",
    "Diseases Scouting Entry",
    "Trap Scouting Entry",
}

# Master data that changes the denominator (zone/tree counts) or the
# farm/station mapping. These are rare and can shift many weeks at once, so
# they keep the cheap global version bump.
_SCOUTING_PAYLOAD_INVALIDATORS = {
    *_SCOUTING_ENTRY_FAMILY,
    "Zone",
    "Bed",
    "Warehouse",
    "Farm",
    "Orchard Tree",
    # Crop-scoped payloads/aggregates depend on which pests/diseases belong to
    # which crop, so a change to those links shifts many weeks at once.
    "Crop Scouted",
    "Pest Filter",
    "Disease Filter",
}

# The crop-catalog sources whose change also shifts the dashboard aggregates —
# and Stage, whose role decides what counts as the live pest (stage & variety S3).
_CROP_CATALOG_SOURCES = ("Crop Scouted", "Pest Filter", "Disease Filter", "Stage")


def invalidate_on_change(doc, method=None):
    keys = _DOC_INVALIDATIONS.get(doc.doctype)
    if keys:
        invalidate(*keys)
    # Also drop the per-farm bundle when the underlying records change so
    # the mobile bundle endpoint rebuilds on next request.
    if doc.doctype in ("Bed", "Trap", "Warehouse", "Farm"):
        invalidate_farm_bundle_for_doc(doc)
    # Drop the per-block Orchard Tree FeatureCollection when trees move.
    if doc.doctype == "Orchard Tree":
        invalidate_orchard_trees_for_doc(doc)

    # Drop the house's 3 × 3 station grid when its stations or beds change.
    if doc.doctype in ("Zone", "Bed", "Orchard Tree", "Triad"):
        invalidate_station_grid_for_doc(doc)
    # Drop the per-farm Tank & Valve bundle when assets move or get edited.
    if doc.doctype == "Tank And Valve":
        invalidate_tanks_valves_for_doc(doc)
    # Scouting writes: bust only the affected ISO week so other weeks stay
    # warm during active scouting. Master-data changes that shift derived
    # denominators across many weeks fall through to the global version bump.
    if doc.doctype in _SCOUTING_ENTRY_FAMILY:
        invalidate_scouting_week_for_doc(doc)
        invalidate_quality_for_doc(doc)
    elif doc.doctype in _SCOUTING_PAYLOAD_INVALIDATORS:
        invalidate_scouting_payload()
    if doc.doctype in _CROP_CATALOG_SOURCES:
        try:
            from upande_scp.serverscripts.dashboard_aggregates._common import (
                bump_dash_agg_version,
            )
            bump_dash_agg_version()
        except Exception:
            frappe.log_error(
                f"bump_dash_agg_version failed for {doc.doctype}", "SCP Cache"
            )
