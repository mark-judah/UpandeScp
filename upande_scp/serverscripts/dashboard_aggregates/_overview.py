"""Overview tab aggregator."""

import frappe

from upande_scp.serverscripts.common import stage_roles
from upande_scp.serverscripts.common import prevalence as P
from upande_scp.serverscripts.scouting import scouting_metrics
from upande_scp.serverscripts.dashboard_aggregates import _prevalence_rows
from upande_scp.serverscripts.dashboard_aggregates._common import (
    cached_aggregate,
    obs_filter,
    parent_filter_conditions,
    publish_progress,
    resolve_greenhouse_scope,
)


def _neg_date(d) -> str:
    """Descending-date sort key for use inside an ascending tuple sort.
    ISO dates sort lexicographically, so invert each character's ordinal."""
    return "".join(chr(255 - ord(c)) for c in str(d or ""))


def overview(args: dict, force: bool = False) -> dict:
    """Return the Overview tab payload (9 aggregations).

    See spec §API Contract for the exact response shape.
    """
    from_date = args.get("from_date", "")
    to_date   = args.get("to_date", "")
    crop      = (args.get("crop") or "").strip()
    farm      = (args.get("farm") or "").strip()
    gh        = (args.get("greenhouse") or "").strip()
    job_id    = (args.get("job_id") or "").strip()

    farms_map = scouting_metrics.get_farms_and_warehouses() or {}
    scope = resolve_greenhouse_scope(gh, farm, farms_map)

    cache_filters = {
        "from_date": from_date, "to_date": to_date,
        "crop": crop, "farm": farm, "greenhouse": gh,
    }
    return cached_aggregate(
        "overview",
        cache_filters,
        lambda: _build(from_date, to_date, crop, scope, job_id),
        force=force,
    )


def _build(from_date, to_date, crop, scope, job_id: str = "") -> dict:
    publish_progress(job_id, 5, "resolving filters")
    where, params = parent_filter_conditions(from_date, to_date, crop, scope)

    publish_progress(job_id, 15, "counting entries")
    kpis    = _kpis(where, params)

    publish_progress(job_id, 35, "loading observations")
    obs     = _observation_rows(where, params)

    publish_progress(job_id, 60, "loading scouted stations")
    weeks = _prevalence_rows.StationWeeks.load(from_date, to_date, crop, scope)

    publish_progress(job_id, 85, "computing summaries")
    daily, range_totals = _daily_and_totals(obs)
    from upande_scp.serverscripts.dashboard_aggregates import _per_ha

    # A block-grown crop's alerts are per-hectare crossings this ISO week (the
    # same line the stored Scouting Alerts use), not station-prevalence bands.
    per_ha = _per_ha.overview(crop, scope) if crop and _per_ha.active(crop) else None
    gh_health, cells, alerts_total = _classify_cells(obs, crop, weeks, per_ha)
    active = _active_alerts_from_cells(cells)
    top_scouts, scouts_per_day, scout_perf = _scout_aggs(obs)

    publish_progress(job_id, 95, "loading recent activity")
    recent = _recent_activity(where, params)

    kpis["highAlerts"] = alerts_total
    sets = _private_sets(where, params, obs)

    publish_progress(job_id, 100, "")
    return {
        # Members behind the distinct counts, so a crop group's payload can be put
        # together from its crops' without counting a scout twice (_multi_crop).
        # Stripped from every response.
        "_sets": sets,
        "kpis": kpis,
        "daily": daily,
        "rangeTotals": range_totals,
        "ghHealth": gh_health,
        "topScouts": top_scouts,
        "scoutsPerDay": scouts_per_day,
        "scoutPerformance": scout_perf,
        "recentActivity": recent,
        "activeAlerts": active,
        **({"perHa": {"round": per_ha["round"], "overTotal": per_ha["overTotal"]}} if per_ha else {}),
    }


def _private_sets(where: str, params: dict, obs: list) -> dict:
    """The members of the Overview's distinct counts and its full per-scout figures
    (the payload keeps only the top rows), for ``_multi_crop.merge_overview``."""
    scouts = sorted(
        r[0] for r in frappe.db.sql(
            f"SELECT DISTINCT se.scouts_name FROM `tabScouting Entry` se WHERE {where}", params,
        ) if r[0]
    )
    houses = {"Greenhouse": set(), "Block": set()}
    for name, kind in frappe.db.sql(
        f"""
        SELECT DISTINCT w.name, w.warehouse_type
        FROM `tabScouting Entry` se
        JOIN `tabWarehouse` w ON w.name IN (se.greenhouse, se.block)
        WHERE {where}
        """,
        params,
    ):
        if kind in houses:
            houses[kind].add(name)
    days: dict = {}
    per_scout: dict = {}
    seen = set()
    for r in obs:
        sid = (r.scouts_name or "").strip()
        if not sid:
            continue
        b = per_scout.setdefault(sid, {"entries": 0, "pests": 0, "diseases": 0})
        if r.name not in seen:
            seen.add(r.name)
            b["entries"] += 1
            days.setdefault(str(r.date_of_capture)[:10], set()).add(sid)
        if r.kind == "pest":
            b["pests"] += 1
        elif r.kind == "disease":
            b["diseases"] += 1
    return {
        "scouts": scouts,
        "greenhouses": sorted(houses["Greenhouse"]),
        "blocks": sorted(houses["Block"]),
        "scoutDays": {d: sorted(v) for d, v in days.items()},
        "perScout": per_scout,
    }


def _kpis(where: str, params: dict) -> dict:
    # Resolve each entry's production unit via Warehouse.warehouse_type, not by
    # which column it sits in: greenhouse-typed warehouses → "Greenhouses" KPI,
    # block-typed → "Blocks" KPI. In practice each entry populates exactly one
    # of (greenhouse, block), matching its warehouse_type — see
    # _common.partition_scope, verified on kaitet: 293769 greenhouse-column
    # rows are all warehouse_type Greenhouse, 3362 block-column rows are all
    # Block, zero rows carry both or neither. We still LEFT JOIN both columns
    # and classify by type rather than assume which column is populated, so
    # this keeps working if that invariant is ever violated.
    row = frappe.db.sql(
        f"""
        SELECT
            COUNT(DISTINCT se.scouts_name) AS total_scouts,
            COUNT(DISTINCT se.name)        AS zones_scouted,
            COUNT(DISTINCT CASE
                WHEN gw.warehouse_type = 'Greenhouse' THEN gw.name
                WHEN bw.warehouse_type = 'Greenhouse' THEN bw.name
            END) AS gh_count,
            COUNT(DISTINCT CASE
                WHEN gw.warehouse_type = 'Block' THEN gw.name
                WHEN bw.warehouse_type = 'Block' THEN bw.name
            END) AS block_count
        FROM `tabScouting Entry` se
        LEFT JOIN `tabWarehouse` gw ON gw.name = se.greenhouse
        LEFT JOIN `tabWarehouse` bw ON bw.name = se.block
        WHERE {where}
        """,
        params,
        as_dict=True,
    )[0] or {}
    return {
        "totalScouts":     int(row.get("total_scouts") or 0),
        "zonesScouted":    int(row.get("zones_scouted") or 0),
        "greenhouseCount": int(row.get("gh_count") or 0),
        "blockCount":      int(row.get("block_count") or 0),
        "highAlerts":      0,  # overwritten in _build after _gh_health runs
    }


def _observation_rows(where: str, params: dict) -> list:
    """One row per (entry, observation kind, observation row). Sub-queries
    UNION pests/diseases/traps so a single Python pass can derive most of
    the Overview metrics."""
    pest_obs = obs_filter("pest", "p.pest", params)
    disease_obs = obs_filter("disease", "d.disease", params)
    return frappe.db.sql(
        f"""
        SELECT se.name, se.date_of_capture, se.greenhouse, se.block,
               se.scouts_name, se.zone, se.bed, se.tree,
               'pest'    AS kind,
               p.pest    AS obs_name, p.count AS count,
               p.stage   AS stage,    p.plant_section AS plant_section
        FROM `tabScouting Entry` se
        JOIN `tabPests Scouting Entry` p ON p.parent = se.name
        WHERE {where}{pest_obs}
        UNION ALL
        SELECT se.name, se.date_of_capture, se.greenhouse, se.block,
               se.scouts_name, se.zone, se.bed, se.tree,
               'disease' AS kind,
               d.disease AS obs_name, NULL AS count,
               d.stage   AS stage, d.plant_section AS plant_section
        FROM `tabScouting Entry` se
        JOIN `tabDiseases Scouting Entry` d ON d.parent = se.name
        WHERE {where}{disease_obs}
        UNION ALL
        SELECT se.name, se.date_of_capture, se.greenhouse, se.block,
               se.scouts_name, se.zone, se.bed, se.tree,
               'trap'    AS kind,
               t.trap    AS obs_name, t.count AS count,
               NULL      AS stage, t.location AS plant_section
        FROM `tabScouting Entry` se
        JOIN `tabTrap Scouting Entry` t ON t.parent = se.name
        WHERE {where}
        """,
        params,
        as_dict=True,
    )


def _daily_and_totals(obs: list) -> tuple:
    """Counts a row per (date, kind). One observation = one count; this mirrors
    the JS aggregator's append() which pushes one element per child row."""
    by_date = {}
    totals = {"pests": 0, "diseases": 0, "traps": 0}
    for r in obs:
        d = str(r.date_of_capture)[:10]
        bucket = by_date.setdefault(d, {"date": d, "pests": 0, "diseases": 0, "traps": 0})
        if r.kind == "pest":
            bucket["pests"] += 1
            totals["pests"] += 1
        elif r.kind == "disease":
            bucket["diseases"] += 1
            totals["diseases"] += 1
        elif r.kind == "trap":
            bucket["traps"] += 1
            totals["traps"] += 1
    return sorted(by_date.values(), key=lambda x: x["date"]), totals


def _classify_cells(obs: list, crop: str, weeks, per_ha: dict | None = None) -> tuple:
    """Single pass over ``obs`` produces:

      * ``by_gh``        — per-greenhouse counts + scouts + alerts
      * ``cells``        — one row per (gh, kind, obs_name, stage) carrying the
                           house's station prevalence for its LATEST scouted ISO
                           week in the range, the previous scouted week beside it,
                           margin / sections / reliability (common/prevalence.py),
                           the severity classification, the latest scouting date
                           in that cell and the summed pest/trap count
      * ``total_alerts`` — Σ alerts across greenhouses

    ``weeks`` is a ``_prevalence_rows.StationWeeks`` for the same crop, scope and
    range. The denominator is stations SCOUTED that week (spec D1), never every
    zone in the house. A house with no stations set up keeps its cells with null
    figures (reason "no stations set up") and no severity.

    Severity uses the per-stage thresholds (with aggregate fallback) from the Crop
    Scouted doc — see ``_common.severity_for`` — fed the adjusted prevalence. Traps
    keep the legacy ``count > 10`` rule because trap thresholds aren't part of the
    Crop Scouted threshold model yet."""
    from upande_scp.serverscripts.dashboard_aggregates._common import house_value, severity_for

    by_gh: dict = {}
    scouts_by_gh: dict = {}
    # (gh, kind, obs_name, stage) → {count_sum, latest_date}
    cells: dict = {}
    total_alerts = 0

    for r in obs:
        gh = r.block or r.greenhouse or "—"   # block-first, as _prevalence_rows keys houses
        bucket = by_gh.setdefault(gh, {
            "name": gh, "pests": 0, "diseases": 0, "traps": 0,
            "scoutCount": 0, "alerts": 0,
        })
        scouts_by_gh.setdefault(gh, set()).add(r.scouts_name or "")
        date = str(r.date_of_capture)[:10]
        if r.kind == "trap":
            bucket["traps"] += 1
            # Trap alerts stay count-based until trap thresholds get the
            # same treatment — single-row check, no zone aggregation.
            if (r.count or 0) > 10:
                bucket["alerts"] += 1
                total_alerts += 1
            continue
        if r.kind == "pest":
            bucket["pests"] += 1
        elif r.kind == "disease":
            bucket["diseases"] += 1

        station = (r.zone or r.tree or "").strip()
        if not station:
            continue
        key = (gh, r.kind, r.obs_name or "", (r.stage or "").strip())
        cell = cells.setdefault(key, {"count_sum": 0, "latest_date": ""})
        cell["count_sum"] += int(r.count or 0)
        if date > (cell["latest_date"] or ""):
            cell["latest_date"] = date

    out_cells: list = []
    roles = stage_roles.role_map()
    for (gh, kind, obs_name, stage), cell in cells.items():
        fig = weeks.latest(gh, kind, obs_name, stage)
        if not fig:
            continue
        pct = fig["prevalence"]
        value = house_value(crop, kind, obs_name, stage, weeks, gh, fig)
        # Per-hectare crops: no prevalence band; their crossings are added below.
        sev = (
            severity_for(crop, kind, obs_name, stage, value) if (value is not None and per_ha is None) else None
        )
        if sev == "high":
            by_gh[gh]["alerts"] += 1
            total_alerts += 1
        out_cells.append({
            "greenhouse": gh,
            "kind":       kind,
            "obs_name":   obs_name,
            "stage":      stage,
            "zones":      fig["infested"],
            "total":      fig["scouted"],
            "pct":        pct,
            "severity":   sev,
            "count":      cell["count_sum"],
            "date":       cell["latest_date"],
            **P.public(fig),
            # S4: the pest's signs beside its live figure (pest-level, every stage cell).
            "signs":      (
                _prevalence_rows.signs_latest(weeks, crop, gh, obs_name)
                if kind == "pest" and stage_roles.role_of(stage, roles) != stage_roles.SIGN else None
            ),
        })

    if per_ha is not None:
        for gh, n in per_ha["overByBlock"].items():
            if n and gh in by_gh:
                by_gh[gh]["alerts"] += n
                total_alerts += n

    for gh, bucket in by_gh.items():
        bucket["scoutCount"] = len([s for s in scouts_by_gh[gh] if s])
        a = bucket["alerts"]
        bucket["status"] = "critical" if a > 2 else "warning" if a > 0 else "good"

    # Total order: total observations desc, then greenhouse name — by_gh is
    # keyed by greenhouse so the name makes ties total. Without it, two
    # greenhouses with equal counts swap places depending on scan order.
    gh_out = sorted(
        by_gh.values(),
        key=lambda x: (-(x["pests"] + x["diseases"] + x["traps"]), x["name"]),
    )
    return gh_out, out_cells, total_alerts


def _active_alerts_from_cells(cells: list, n: int = 8) -> list:
    """Pick the top ``n`` cells with non-None severity, high-first then
    by latest date desc. One row per (gh, obs, stage) instead of one per
    raw observation, so the alerts list reflects the threshold model."""
    flagged = [c for c in cells if c.get("severity")]
    out = [
        {
            "name":       c["obs_name"],
            "kind":       c["kind"],
            "severity":   c["severity"],
            "count":      c["count"],
            "greenhouse": c["greenhouse"],
            "zone":       f"{c['zones']}/{c['total']} scouted · {c['week']}",
            "date":       c["date"],
            "stage":      c["stage"],
            "signs":      c.get("signs"),
            **{k: c.get(k) for k in P.PUBLIC_KEYS},
        }
        for c in flagged
    ]
    # Total order: severity, then date, then (greenhouse, kind, name, stage) —
    # the cell key is (gh, kind, obs_name, stage), so the trailing four keys
    # make the ordering total. Without them the [:n] truncation below picks
    # arbitrarily among tied alerts, so which alerts a supervisor sees
    # depends on the query plan.
    out.sort(key=lambda a: (
        a.get("severity") != "high",
        _neg_date(a.get("date")),
        a.get("greenhouse") or "",
        a.get("kind") or "",
        a.get("name") or "",
        a.get("stage") or "",
    ))
    return out[:n]


def _scout_aggs(obs: list) -> tuple:
    """Returns (topScouts, scoutsPerDay, scoutPerformance) — all keyed by scoutId."""
    entries_by_scout = {}
    obs_by_scout = {}
    scouts_by_date = {}
    seen_entries = set()
    for r in obs:
        sid = (r.scouts_name or "").strip()
        date = str(r.date_of_capture)[:10]
        if not sid:
            continue
        if r.name not in seen_entries:
            seen_entries.add(r.name)
            entries_by_scout[sid] = entries_by_scout.get(sid, 0) + 1
            scouts_by_date.setdefault(date, set()).add(sid)
        ob = obs_by_scout.setdefault(sid, {"pests": 0, "diseases": 0})
        if r.kind == "pest":
            ob["pests"] += 1
        elif r.kind == "disease":
            ob["diseases"] += 1
    top = [{"scoutId": s, "entries": n} for s, n in entries_by_scout.items()]
    # entries_by_scout is keyed by scoutId, so it's a total-order tie-break.
    top.sort(key=lambda x: (-x["entries"], x["scoutId"]))
    perf = [
        {"scoutId": s, "zones": entries_by_scout.get(s, 0),
         "pests": ob["pests"], "diseases": ob["diseases"]}
        for s, ob in obs_by_scout.items()
    ]
    perf.sort(key=lambda x: (-x["zones"], x["scoutId"]))
    spd = [{"date": d, "scouts": len(s)} for d, s in scouts_by_date.items()]
    spd.sort(key=lambda x: x["date"])
    return top[:6], spd, perf[:8]


def _recent_activity(where: str, params: dict, n: int = 8) -> list:
    """Top N most recent entries with their primary observation kind."""
    pest_obs = obs_filter("pest", "p.pest", params)
    disease_obs = obs_filter("disease", "d.disease", params)
    rows = frappe.db.sql(
        f"""
        SELECT se.name, se.date_of_capture, se.time_of_capture,
               se.greenhouse, se.block, se.zone, se.tree, se.scouts_name,
               EXISTS(SELECT 1 FROM `tabPests Scouting Entry` p WHERE p.parent = se.name{pest_obs})    AS has_pest,
               EXISTS(SELECT 1 FROM `tabDiseases Scouting Entry` d WHERE d.parent = se.name{disease_obs}) AS has_disease,
               EXISTS(SELECT 1 FROM `tabTrap Scouting Entry` t WHERE t.parent = se.name)     AS has_trap
        FROM `tabScouting Entry` se
        WHERE {where}
        ORDER BY se.date_of_capture DESC, se.time_of_capture DESC, se.name DESC
        LIMIT %(limit)s
        """,
        {**params, "limit": n},
        as_dict=True,
    )
    out = []
    for r in rows:
        kind = ("pest"    if r.has_pest
                else "disease" if r.has_disease
                else "trap"    if r.has_trap
                else "other")
        out.append({
            "name":       r.name,
            "date":       str(r.date_of_capture)[:10],
            "time":       str(r.time_of_capture or ""),
            "greenhouse": r.greenhouse or r.block or "—",
            "zone":       r.zone or r.tree or "",
            "scoutId":    r.scouts_name or "",
            "kind":       kind,
        })
    return out
