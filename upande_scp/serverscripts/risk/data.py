"""Greenhouse risk profile: what the system can work out, what staff enter, and the grid.

A **profile** (``SCP Risk Profile``) is the parameter list, weights and bands for one
crop; nothing about a pest or a parameter is in code. Each parameter has a ``source``:

* ``Manual``: entered per greenhouse per ISO week (``SCP Risk Manual Score``).
* ``Trap catches, outdoor`` / ``Trap catches, indoor``: the week's Trap Scouting Entry
  counts of the parameter's pest (the profile's target pest unless the parameter
  names one), on traps of that location, by the trap's greenhouse.
* ``Scouting incidence``: the week's Pests Scouting Entry counts of that pest, by
  the greenhouse scouted.
* ``Disease incidence``: the same on Diseases Scouting Entry, for the parameter's disease.
* ``Spray interval``: whether a product that lists the pest among its targets
  (Spray Product default targets) was sprayed on the greenhouse within the last
  ``interval_days`` days up to the week's end (submitted logsheets, else completed
  application work orders).

``build_grid`` returns the whole report as plain data; rendering lives in ``render``.
"""
from __future__ import annotations

import re
from collections import defaultdict
from datetime import date, timedelta

import frappe

from upande_scp.serverscripts.risk import scoring as S

PROFILE = "SCP Risk Profile"
MANUAL = "SCP Risk Manual Score"

SRC_MANUAL = "Manual"
SRC_TRAP_OUT = "Trap catches, outdoor"
SRC_TRAP_IN = "Trap catches, indoor"
SRC_PEST = "Scouting incidence"
SRC_DISEASE = "Disease incidence"
SRC_SPRAY = "Spray interval"
SOURCES = [SRC_MANUAL, SRC_TRAP_OUT, SRC_TRAP_IN, SRC_PEST, SRC_DISEASE, SRC_SPRAY]


# ── weeks ───────────────────────────────────────────────────────────────────


def week_range(year: int, week: int) -> tuple[date, date]:
    """Monday and Sunday of an ISO week."""
    monday = date.fromisocalendar(int(year), int(week), 1)
    return monday, monday + timedelta(days=6)


def previous_week(today=None) -> tuple[int, int]:
    """The ISO (year, week) that ended before ``today``'s week began."""
    d = frappe.utils.getdate(today) if today else frappe.utils.getdate()
    y, w, _ = (d - timedelta(days=d.weekday() + 1)).isocalendar()
    return y, w


def week_options(count: int = 14, today=None) -> list[dict]:
    """The last ``count`` ISO weeks, this one first, for the week picker."""
    d = frappe.utils.getdate(today) if today else frappe.utils.getdate()
    out = []
    for i in range(count):
        y, w, _ = (d - timedelta(days=7 * i)).isocalendar()
        mon, sun = week_range(y, w)
        out.append({"year": y, "week": w, "value": f"{y}-W{w:02d}",
                    "label": f"Week {w}, {mon:%d %b} to {sun:%d %b %Y}"})
    return out


def parse_week(value) -> tuple[int, int]:
    """'2026-W42' -> (2026, 42); a bare week number is this year's."""
    m = re.fullmatch(r"\s*(\d{4})-?W?(\d{1,2})\s*", str(value or ""))
    if m:
        return int(m.group(1)), int(m.group(2))
    if str(value or "").strip().isdigit():
        return frappe.utils.getdate().isocalendar()[0], int(value)
    frappe.throw("Pick a week.")


# ── profile and places ──────────────────────────────────────────────────────


def get_profile(name: str) -> dict:
    doc = frappe.get_doc(PROFILE, name)
    return {
        "name": doc.name, "crop": doc.crop, "title": doc.report_title or doc.name,
        "target_pest": doc.target_pest, "enabled": int(doc.enabled or 0),
        "low_max": doc.low_max if doc.low_max is not None else 3,
        "medium_max": doc.medium_max if doc.medium_max is not None else 6,
        "basis": doc.band_basis or S.BASIS_POINTS,
        "parameters": [
            {
                "code": p.code, "label": p.label, "group": p.group_label or "",
                "source": p.source or SRC_MANUAL, "weight": float(p.weight or 0),
                "threshold": float(p.threshold if p.threshold is not None else 1),
                "pest": p.pest or doc.target_pest, "disease": p.disease,
                "interval_days": int(p.interval_days or 7), "hint": p.hint or "",
            }
            for p in doc.parameters
        ],
    }


def profiles_for_crop(crop: str | None = None) -> list[str]:
    filters = {"enabled": 1}
    if crop:
        filters["crop"] = crop
    return frappe.get_all(PROFILE, filters=filters, pluck="name", order_by="name asc")


def short_label(name: str) -> str:
    """'Karen GH 01 - KR' -> 'GH 01'; anything without a GH number stays as named."""
    m = re.search(r"\bGH\s*(\d+)", name or "", re.I)
    return f"GH {m.group(1)}" if m else (name or "")


def _natural(name: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", name or "")]


def greenhouses(farm: str) -> list[dict]:
    """The farm's scouted houses in natural order, without CSUs and other WIP spray areas
    (the same list the weekly coverage report uses)."""
    from upande_scp.serverscripts.reports.send_weekly_coverage_report import houses_for_farm

    return [{"name": n, "label": short_label(n)} for n in sorted(houses_for_farm(farm), key=_natural)]


# ── derived parameters ──────────────────────────────────────────────────────


def trap_catches(pest, farm, start, end, location) -> dict:
    """{greenhouse: catches} of ``pest`` on ``location`` traps over start..end."""
    rows = frappe.db.sql(
        """
        SELECT COALESCE(NULLIF(t.greenhouse, ''), se.greenhouse) AS gh, SUM(tse.count) AS n
          FROM `tabTrap Scouting Entry` tse
          JOIN `tabScouting Entry` se ON se.name = tse.parent
          LEFT JOIN `tabTrap` t ON t.name = tse.trap
         WHERE se.is_evaluation = 0 AND tse.pest = %(pest)s
           AND se.date_of_capture BETWEEN %(start)s AND %(end)s
           AND COALESCE(NULLIF(tse.location, ''), t.location, 'Indoor') = %(loc)s
           AND COALESCE(NULLIF(t.farm, ''), %(farm)s) = %(farm)s
         GROUP BY gh
        """,
        {"pest": pest, "farm": farm, "start": start, "end": end, "loc": location}, as_dict=True,
    )
    return {r.gh: float(r.n or 0) for r in rows if r.gh}


def incidence(child, field, name, start, end) -> dict:
    """{greenhouse: count} of one pest / disease on the plants scouted over start..end."""
    count = "pse.count" if child == "Pests Scouting Entry" else "1"
    rows = frappe.db.sql(
        f"""
        SELECT se.greenhouse AS gh, SUM({count}) AS n
          FROM `tab{child}` pse JOIN `tabScouting Entry` se ON se.name = pse.parent
         WHERE se.is_evaluation = 0 AND pse.`{field}` = %s
           AND se.date_of_capture BETWEEN %s AND %s
         GROUP BY se.greenhouse
        """,
        (name, start, end), as_dict=True,
    )
    return {r.gh: float(r.n or 0) for r in rows if r.gh and (r.n or 0) > 0}


def products_targeting(pest) -> set[str]:
    """Lower-cased labels (Spray Product id, display name, item code, item name) of
    every product whose default targets include ``pest``."""
    ids = frappe.get_all(
        "Chemical Targets",
        filters={"parenttype": "Spray Product", "parentfield": "default_targets", "pest": pest},
        pluck="parent", limit_page_length=0,
    )
    if not ids:
        return set()
    out = set()
    for r in frappe.get_all("Spray Product", filters={"name": ["in", ids]},
                            fields=["name", "product_name", "item"], limit_page_length=0):
        for key in (r.name, r.product_name, r.item):
            if key:
                out.add(key.strip().lower())
        if r.item:
            nm = frappe.db.get_value("Item", r.item, "item_name")
            if nm:
                out.add(nm.strip().lower())
    return out


def days_since_spray(pest, end, lookback=60) -> dict:
    """{greenhouse: days from its last application of a product aimed at ``pest`` to
    ``end``}, over the ``lookback`` days to ``end``. A greenhouse never sprayed is absent."""
    from upande_scp.serverscripts.reports import spray_records_email as SR

    labels = products_targeting(pest)
    if not labels:
        return {}
    last: dict = {}
    for a in SR.raw_applications(end - timedelta(days=lookback), end):
        if (a.get("label") or "").strip().lower() not in labels or not a.get("location"):
            continue
        d = frappe.utils.getdate(a["date"]) if a.get("date") else None
        if d and (a["location"] not in last or d > last[a["location"]]):
            last[a["location"]] = d
    return {gh: (end - d).days for gh, d in last.items()}


def manual_scores(profile, farm, year, week) -> dict:
    """{(greenhouse, code): row} entered for the week."""
    rows = frappe.get_all(
        MANUAL,
        filters={"profile": profile, "farm": farm, "iso_year": year, "iso_week": week},
        fields=["greenhouse", "parameter", "value", "note", "modified_by"], limit_page_length=0,
    )
    return {(r.greenhouse, r.parameter): r for r in rows}


def derived_values(profile: dict, farm: str, start, end) -> dict:
    """{code: {greenhouse: (value, display)}} for every non-manual parameter."""
    out: dict = {}
    for p in profile["parameters"]:
        src, pest = p["source"], p["pest"]
        if src == SRC_MANUAL:
            continue
        if src in (SRC_TRAP_OUT, SRC_TRAP_IN) and pest:
            loc = "Outdoor" if src == SRC_TRAP_OUT else "Indoor"
            out[p["code"]] = {g: (n, f"{n:g}") for g, n in trap_catches(pest, farm, start, end, loc).items()}
        elif src == SRC_PEST and pest:
            out[p["code"]] = {g: (n, f"{n:g}") for g, n in incidence("Pests Scouting Entry", "pest", pest, start, end).items()}
        elif src == SRC_DISEASE and p["disease"]:
            out[p["code"]] = {g: (n, f"{n:g}") for g, n in incidence("Diseases Scouting Entry", "disease", p["disease"], start, end).items()}
        elif src == SRC_SPRAY and pest:
            gaps = days_since_spray(pest, end)
            out[p["code"]] = gaps
        else:
            out[p["code"]] = {}
    return out


# ── the grid ────────────────────────────────────────────────────────────────


def numbering(parameters: list[dict]) -> list[tuple[str, str]]:
    """(Sr no, sub-letter) per parameter: consecutive parameters of one group share a
    number and take a), b), c); the rest are numbered alone."""
    out, n, prev = [], 0, None
    letters = "abcdefghijklmnopqrstuvwxyz"
    run = 0
    for p in parameters:
        g = p["group"]
        if g and g == prev:
            run += 1
            out.append(("", f"{letters[run % 26]})"))
        else:
            n += 1
            run = 0
            out.append((str(n), "a)" if g else ""))
        prev = g
    return out


def build_grid(profile_name: str, farm: str, year: int, week: int) -> dict:
    """The report: greenhouses across, parameters down, a total and band per greenhouse."""
    profile = get_profile(profile_name)
    start, end = week_range(year, week)
    ghs = greenhouses(farm)
    names = [g["name"] for g in ghs]
    derived = derived_values(profile, farm, start, end)
    manual = manual_scores(profile_name, farm, year, week)
    nums = numbering(profile["parameters"])

    rows = []
    for p, (sr, letter) in zip(profile["parameters"], nums):
        cells = {}
        for gh in names:
            if p["source"] == SRC_MANUAL:
                m = manual.get((gh, p["code"]))
                value = None if m is None else float(m.value or 0)
                display = "" if m is None else f"{value:g}"
                note = (m.note if m else "") or ""
            elif p["source"] == SRC_SPRAY:
                gap = derived.get(p["code"], {}).get(gh)
                # A greenhouse never sprayed in the look-back counts as the longest gap.
                late = gap is None or gap >= p["interval_days"]
                value = 1.0 if late else 0.0
                display = "none logged" if gap is None else f"{gap} d ago"
                note = ""
            else:
                got = derived.get(p["code"], {}).get(gh)
                value, display = (got if got else (0.0, "0"))
                note = ""
            cells[gh] = {
                "value": value, "display": display, "note": note,
                "points": S.points(value, p["weight"], p["threshold"]),
            }
        rows.append({**p, "sr": sr, "letter": letter, "cells": cells,
                     "average": S.farm_average([None if c["value"] is None else c["points"] for c in cells.values()])})

    max_points = sum(p["weight"] for p in profile["parameters"])
    totals = {}
    for gh in names:
        t = S.total(r["cells"][gh]["points"] for r in rows)
        totals[gh] = {
            "total": t, "scaled": S.scaled(t, max_points),
            "band": S.band_of_total(t, max_points, profile["basis"], profile["low_max"], profile["medium_max"]),
            "unassessed": sum(1 for r in rows if r["cells"][gh]["value"] is None),
        }
    farm_total = S.farm_score([[None if c["value"] is None else c["points"] for c in r["cells"].values()] for r in rows])
    return {
        "profile": profile, "farm": farm, "company": frappe.db.get_value("Farm", farm, "company"),
        "year": int(year), "week": int(week), "start": start, "end": end,
        "greenhouses": ghs, "rows": rows, "totals": totals, "max_points": max_points,
        "farm_score": farm_total,
        "farm_band": S.band_of_total(farm_total, max_points, profile["basis"], profile["low_max"], profile["medium_max"]),
        "counts": {b: sum(1 for t in totals.values() if t["band"] == b) for b in S.BANDS},
    }
