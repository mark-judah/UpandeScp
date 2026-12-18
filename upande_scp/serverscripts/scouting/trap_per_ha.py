"""Trap catches as a per-ha source of their own, beside the scouts' tree observations.

A trap's reading is filed on a Scouting Entry (``Trap Scouting Entry`` rows, the
entry's ``greenhouse`` holding the block), so the tree figures in
``cumulative_per_ha`` never see it. Here:

* a trap counts only the pests its type is set for (Settings → "Pest each trap
  type counts"); a type with no row counts every pest. A catch of any other pest
  is an *off-target* reading: kept out of the figures, counted for the report;
* a trap covers its own block plus the blocks listed on it ("Also covers
  blocks"); its catch for the round is divided by that whole area — the farm's
  own trap-group method;
* a block covered by several traps of the same pest shows the worst of them.

Figures carry the keys of ``cumulative_per_ha.round_figures`` plus ``source``
("trap"), ``trap`` and ``trap_blocks``; the threshold is the Pest Filter's
``trap_per_ha_threshold``. ``tag_sources`` merges trap and tree figures for the
reports, labelling the observation by source only where both exist.
"""

from __future__ import annotations

from collections import defaultdict

import frappe

from upande_scp.serverscripts.common import cumulative_rules as R

SETTINGS = "Scouting and Crop Protection Settings"
TRAP, TREE, TOTAL = "trap", "tree", "total"
SUFFIX = {TRAP: "traps", TREE: "trees", TOTAL: "total"}


def trap_pest_map() -> dict[str, set[str]]:
    """``{trap_type: {pest}}`` from the settings table."""
    out: dict = defaultdict(set)
    for r in frappe.get_all("SCP Trap Type Pest", filters={"parenttype": SETTINGS, "parent": SETTINGS},
                            fields=["trap_type", "pest"], limit_page_length=0):
        if r.trap_type and r.pest:
            out[r.trap_type.strip()].add(r.pest)
    return dict(out)


def counts_for(trap_type, pest, pest_map) -> bool:
    """Whether a catch of ``pest`` on a ``trap_type`` trap counts."""
    pests = pest_map.get((trap_type or "").strip())
    return not pests or pest in pests


def coverage(traps, areas) -> dict[str, dict]:
    """``{trap: {"blocks": [own, *covers], "area_ha": known areas added | None}}``."""
    out = {}
    for t in traps:
        blocks = []
        for b in [t.get("greenhouse"), *(t.get("covers") or [])]:
            if b and b not in blocks:
                blocks.append(b)
        known = [areas.get(b) for b in blocks if areas.get(b)]
        out[t["name"]] = {"blocks": blocks, "area_ha": round(sum(known), 4) if known else None}
    return out


def trap_thresholds(crop) -> dict[str, float]:
    """``{pest: trap per-ha threshold}`` for ``crop`` (only the set ones)."""
    return {
        r.pest: float(r.trap_per_ha_threshold)
        for r in frappe.get_all("Pest Filter", filters={"crop_scouted": crop, "trap_per_ha_threshold": [">", 0]},
                                fields=["pest", "trap_per_ha_threshold"], limit_page_length=0)
    }


def _traps_for(blocks) -> list[dict]:
    """Every trap standing in, or covering, one of ``blocks``, with its covers."""
    names = set(frappe.get_all("Trap", filters={"greenhouse": ["in", blocks]}, pluck="name", limit_page_length=0))
    names |= set(frappe.get_all("Trap Covered Block", filters={"parenttype": "Trap", "block": ["in", blocks]},
                                pluck="parent", limit_page_length=0))
    if not names:
        return []
    covers: dict = defaultdict(list)
    for r in frappe.get_all("Trap Covered Block", filters={"parenttype": "Trap", "parent": ["in", list(names)]},
                            fields=["parent", "block"], order_by="idx asc", limit_page_length=0):
        covers[r.parent].append(r.block)
    return [{"name": t.name, "greenhouse": t.greenhouse, "type": t.type, "covers": covers.get(t.name, [])}
            for t in frappe.get_all("Trap", filters={"name": ["in", list(names)]},
                                    fields=["name", "greenhouse", "type"], limit_page_length=0)]


def covered_blocks(traps) -> set[str]:
    """Every block the given ``Trap`` names stand in or cover (for the alert hook)."""
    traps = [t for t in traps if t]
    if not traps:
        return set()
    out = set(frappe.get_all("Trap", filters={"name": ["in", traps]}, pluck="greenhouse", limit_page_length=0))
    out |= set(frappe.get_all("Trap Covered Block", filters={"parenttype": "Trap", "parent": ["in", traps]},
                              pluck="block", limit_page_length=0))
    return {b for b in out if b}


def trap_figures(crop, blocks, start, end) -> tuple[dict[str, list[dict]], int]:
    """``({block: [figure]}, off_target_readings)`` for the round ``start..end``."""
    from upande_scp.serverscripts.scouting import cumulative_per_ha as C

    blocks = [b for b in blocks if b]
    out: dict = {b: [] for b in blocks}
    traps = _traps_for(blocks) if blocks else []
    if not traps:
        return out, 0
    by_name = {t["name"]: t for t in traps}
    info = C.block_info({b for t in traps for b in [t["greenhouse"], *t["covers"]] if b})
    cover = coverage(traps, {b: (v or {}).get("area_ha") for b, v in info.items()})
    pest_map = trap_pest_map()
    limits = trap_thresholds(crop)

    rows = frappe.db.sql(
        """
        SELECT t.trap AS trap, t.pest AS pest, se.date_of_capture AS day, se.scouts_name AS scout,
               SUM(t.count) AS n
        FROM `tabTrap Scouting Entry` t
        JOIN `tabScouting Entry` se ON se.name = t.parent AND t.parenttype = 'Scouting Entry'
        WHERE t.trap IN %(traps)s AND se.date_of_capture BETWEEN %(start)s AND %(end)s
          AND se.is_evaluation = 0 AND se.docstatus < 2 AND t.pest IS NOT NULL AND t.pest != ''
        GROUP BY t.trap, t.pest, se.date_of_capture, se.scouts_name
        """,
        {"traps": tuple(by_name), "start": start, "end": end}, as_dict=True,
    )
    off_target = 0
    grouped: dict = defaultdict(lambda: {"rows": [], "scouts": set()})
    for r in rows:
        count = float(r.n or 0)
        if not counts_for(by_name[r.trap]["type"], r.pest, pest_map):
            off_target += 1 if count > 0 else 0
            continue
        g = grouped[(r.trap, r.pest)]
        g["rows"].append({"date": r.day, "count": count})
        if r.scout:
            g["scouts"].add(r.scout)

    names = C._scout_names({s for g in grouped.values() for s in g["scouts"]})
    wanted = set(blocks)
    best: dict = {}
    for (trap, pest), g in grouped.items():
        series = R.daily_series(g["rows"])
        total = series[-1]["running"] if series else 0.0
        area = cover[trap]["area_ha"]
        thr = limits.get(pest, 0.0)
        base = {
            "crop": crop, "kind": R.PEST, "observation": pest, "source": TRAP, "trap": trap,
            "trap_blocks": cover[trap]["blocks"], "cumulative": total, "area_ha": area,
            "per_ha": R.per_ha(total, area), "threshold_per_ha": thr, "per_ha_bands": None,
            "crossed_on": R.crossing_day(series, area, thr), "daily": series,
            "scouts": sorted(names.get(s, s) for s in g["scouts"]),
            "round_start": start, "round_end": end,
        }
        for block in cover[trap]["blocks"]:
            if block not in wanted:
                continue
            fig = {**base, "block": block, "farm": (info.get(block) or {}).get("farm") or ""}
            key = (block, pest)
            if key not in best or (fig["per_ha"] or 0) > (best[key]["per_ha"] or 0):
                best[key] = fig
    for (block, _), fig in best.items():
        out[block].append(fig)
    for figs in out.values():
        figs.sort(key=lambda f: (-(f["per_ha"] or 0), f["observation"]))
    return out, off_target


def _labelled(fig, source) -> dict:
    return {**fig, "source": source, "base_observation": fig["observation"],
            "observation": f"{fig['observation']} · {SUFFIX[source]}"}


def trapped_in(trap: dict) -> set[tuple[str, str]]:
    """``{(kind, observation)}`` that have a trap figure in ``trap``."""
    return {(f["kind"], f["observation"]) for figs in trap.values() for f in figs}


def tag_sources(tree: dict, trap: dict, trapped: set | None = None) -> dict[str, list[dict]]:
    """Tree and trap figures together, per block. Where an observation has trap
    figures anywhere, its lines read ``<obs> · traps`` / ``· trees`` and a block
    with both gets ``<obs> · total`` (the two per-ha figures added; no threshold —
    the total is shown, never judged). Without trap figures nothing changes.
    ``trapped`` widens the labelled observations (a report labels all its weeks alike)."""
    trapped = trapped_in(trap) | set(trapped or ())
    if not trapped:
        return tree
    out: dict = {}
    for block in list(dict.fromkeys([*tree, *trap])):
        figs, traps = [], {(f["kind"], f["observation"]): f for f in trap.get(block) or []}
        for f in tree.get(block) or []:
            key = (f["kind"], f["observation"])
            if key not in trapped:
                figs.append(f)
                continue
            figs.append(_labelled(f, TREE))
            t = traps.get(key)
            if t:
                total = {**_labelled(f, TOTAL), "threshold_per_ha": 0, "per_ha_bands": None, "crossed_on": None,
                         "cumulative": (f.get("cumulative") or 0) + (t.get("cumulative") or 0),
                         "per_ha": round((f.get("per_ha") or 0) + (t.get("per_ha") or 0), 2)}
                figs.append(total)
        figs.extend(_labelled(t, TRAP) for t in traps.values())
        out[block] = sorted(figs, key=lambda f: (-(f.get("per_ha") or 0), f["observation"]))
    return out


def sourced_figures(crop, blocks, start, end) -> tuple[dict[str, list[dict]], int]:
    """The reports' figures: tree and trap together (``tag_sources``), and the
    round's off-target trap readings."""
    from upande_scp.serverscripts.scouting import cumulative_per_ha as C

    trap, off_target = trap_figures(crop, blocks, start, end)
    return tag_sources(C.round_figures(crop, blocks, start, end), trap), off_target


def sourced_rounds(crop, blocks, rounds) -> list[tuple[dict[str, list[dict]], int]]:
    """``sourced_figures`` for each ``(start, end)`` in ``rounds``, labelled alike: an
    observation trapped in any of the rounds reads '· trees' in every one of them."""
    from upande_scp.serverscripts.scouting import cumulative_per_ha as C

    raw = [(C.round_figures(crop, blocks, s, e), *trap_figures(crop, blocks, s, e)) for s, e in rounds]
    trapped = set().union(*(trapped_in(trap) for _, trap, _ in raw)) if raw else set()
    return [(tag_sources(tree, trap, trapped), off) for tree, trap, off in raw]
