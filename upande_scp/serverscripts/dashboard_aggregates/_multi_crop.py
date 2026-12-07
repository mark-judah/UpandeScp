"""A crop group's dashboard: its crops' payloads put together.

Every aggregate is computed per crop: thresholds, bands, pest lists and the
per-hectare rules all belong to one crop, so the honest way to show several crops
at once is to compute each (each one cached exactly as its own crop page caches
it) and then combine. Combining follows one rule per kind of figure:

* **Counts add up** — entries, observations, catches, alerts.
* **Distinct counts are unions** — scouts, greenhouses, blocks, kinds, traps. Each
  payload carries the members behind its distinct counts under ``_sets`` (and the
  full figures behind its top-N lists), so a scout who walked two crops counts
  once and a top-six list is ranked over every crop, not over each crop's top six.
* **Prevalence is station-weighted** (``prevalence.combine``'s rule) — a weekly
  line point weighs each crop by the stations behind it.
* **Rows that belong to a crop stay per crop and say so** — rankings, alerts,
  house pressure and per-block rows carry ``crop``. The same pest on two crops is
  two rows: its thresholds and its prevalence are each crop's own.

Everything here is pure: payload dicts in, payload dict out.
"""

from __future__ import annotations

import math

from upande_scp.serverscripts.common import prevalence as P

TOP_SCOUTS = 6
TOP_PERFORMANCE = 8
TOP_RECENT = 8
TOP_ALERTS = 8
TOP_TREND = 5


def strip_private(payload):
    """The response a client gets: no ``_``-prefixed keys at the top level."""
    if isinstance(payload, dict):
        return {k: v for k, v in payload.items() if not str(k).startswith("_")}
    return payload


def _sets(p: dict) -> dict:
    return (p or {}).get("_sets") or {}


def _tag(rows, crop: str) -> list:
    return [{**r, "crop": crop} for r in rows or []]


def _neg(text) -> str:
    return "".join(chr(255 - ord(c)) for c in str(text or ""))


def _union(lists) -> set:
    out: set = set()
    for l in lists:
        out.update(l or [])
    return out


def _sum_by(rows_lists, key: str, fields) -> dict:
    out: dict = {}
    for rows in rows_lists:
        for r in rows or []:
            b = out.setdefault(r[key], {key: r[key], **{f: 0 for f in fields}})
            for f in fields:
                b[f] += r.get(f) or 0
    return out


def _trend(daily_by_crop: list, top_n: int = TOP_TREND) -> dict:
    """``trendSeries`` from every crop's full ``{name: {date: value}}``."""
    merged: dict = {}
    for daily in daily_by_crop:
        for name, days in (daily or {}).items():
            m = merged.setdefault(name, {})
            for d, v in days.items():
                m[d] = m.get(d, 0) + (v or 0)
    totals = sorted(((-sum(v.values()), n) for n, v in merged.items()))
    keys = [n for _, n in totals[:top_n]]
    if not keys:
        return {"rows": [], "keys": []}
    dates = sorted({d for n in keys for d in merged[n]})
    return {
        "rows": [{"date": d, **{n: merged[n].get(d, 0) for n in keys}} for d in dates],
        "keys": keys,
    }


def _trend_fallback(payloads: list) -> list:
    """A payload without ``_sets.trend`` (cached before it existed): rebuild its
    daily figures from its own top-N series."""
    out = []
    for p in payloads:
        daily = _sets(p).get("trend")
        if daily is None:
            daily = {}
            ts = p.get("trendSeries") or {}
            for row in ts.get("rows") or []:
                for k in ts.get("keys") or []:
                    daily.setdefault(k, {})[row["date"]] = row.get(k, 0)
        out.append(daily)
    return out


# ─────────────────────────────────── overview ─────────────────────────────────


def merge_overview(parts: list) -> dict:
    """``parts`` = [(crop, payload)] in the group's order."""
    payloads = [p for _, p in parts]
    sets = [_sets(p) for p in payloads]

    kpis = {
        "totalScouts": len(_union(s.get("scouts") for s in sets)),
        "zonesScouted": sum((p.get("kpis") or {}).get("zonesScouted") or 0 for p in payloads),
        "greenhouseCount": len(_union(s.get("greenhouses") for s in sets)),
        "blockCount": len(_union(s.get("blocks") for s in sets)),
        "highAlerts": sum((p.get("kpis") or {}).get("highAlerts") or 0 for p in payloads),
    }

    daily = sorted(
        _sum_by([p.get("daily") for p in payloads], "date", ("pests", "diseases", "traps")).values(),
        key=lambda r: r["date"],
    )
    totals = {
        k: sum((p.get("rangeTotals") or {}).get(k) or 0 for p in payloads)
        for k in ("pests", "diseases", "traps")
    }

    gh_health = sorted(
        (r for crop, p in parts for r in _tag(p.get("ghHealth"), crop)),
        key=lambda x: (-(x["pests"] + x["diseases"] + x["traps"]), x["name"], x["crop"]),
    )

    per_scout: dict = {}
    for s in sets:
        for sid, f in (s.get("perScout") or {}).items():
            b = per_scout.setdefault(sid, {"entries": 0, "pests": 0, "diseases": 0})
            for k in b:
                b[k] += f.get(k) or 0
    top = sorted(
        ({"scoutId": s, "entries": f["entries"]} for s, f in per_scout.items() if f["entries"]),
        key=lambda x: (-x["entries"], x["scoutId"]),
    )[:TOP_SCOUTS]
    perf = sorted(
        (
            {"scoutId": s, "zones": f["entries"], "pests": f["pests"], "diseases": f["diseases"]}
            for s, f in per_scout.items()
        ),
        key=lambda x: (-x["zones"], x["scoutId"]),
    )[:TOP_PERFORMANCE]
    days: dict = {}
    for s in sets:
        for d, ids in (s.get("scoutDays") or {}).items():
            days.setdefault(d, set()).update(ids)
    spd = [{"date": d, "scouts": len(v)} for d, v in sorted(days.items())]

    recent = sorted(
        (r for crop, p in parts for r in _tag(p.get("recentActivity"), crop)),
        key=lambda r: (_neg(r.get("date")), _neg(r.get("time")), _neg(r.get("name"))),
    )[:TOP_RECENT]

    alerts = sorted(
        (r for crop, p in parts for r in _tag(p.get("activeAlerts"), crop)),
        key=lambda a: (
            a.get("severity") != "high",
            _neg(a.get("date")),
            a.get("greenhouse") or "",
            a.get("kind") or "",
            a.get("name") or "",
            a.get("stage") or "",
            a.get("crop") or "",
        ),
    )[:TOP_ALERTS]

    out = {
        "kpis": kpis,
        "daily": daily,
        "rangeTotals": totals,
        "ghHealth": gh_health,
        "topScouts": top,
        "scoutsPerDay": spd,
        "scoutPerformance": perf,
        "recentActivity": recent,
        "activeAlerts": alerts,
    }
    per_ha = [(c, p["perHa"]) for c, p in parts if p.get("perHa")]
    if per_ha:
        out["perHa"] = {
            "round": per_ha[0][1].get("round"),
            "overTotal": sum(x.get("overTotal") or 0 for _, x in per_ha),
        }
    return out


# ──────────────────────────────── pests / diseases ────────────────────────────


def _rank(reliability) -> int:
    """Position on ``prevalence.RELIABILITY``; anything unknown reads as the worst."""
    r = P.RELIABILITY
    return r.index(reliability) if reliability in r else len(r) - 1


def merge_daily_percent(lines: list) -> list:
    """Each crop's weekly prevalence line into one, station-weighted per week.
    A point without ``stations`` (an older payload) weighs 1. The margin adds in
    quadrature and is unknown as soon as one crop's is; reliability is the worst."""
    by_week: dict = {}
    for line in lines:
        for pt in line or []:
            if pt.get("value") is None:
                continue
            by_week.setdefault(pt.get("week") or pt["date"], []).append(pt)
    out = []
    for week, pts in sorted(by_week.items(), key=lambda kv: kv[1][0]["date"]):
        w = [max(pt.get("stations") or 0, 0) or 1 for pt in pts]
        weight = sum(w)
        value = sum(wi * pt["value"] for wi, pt in zip(w, pts)) / weight
        if any(pt.get("margin") is None for pt in pts):
            margin = None
        else:
            margin = math.sqrt(sum((wi * pt["margin"]) ** 2 for wi, pt in zip(w, pts))) / weight
        worst = max(_rank(pt.get("reliability")) for pt in pts)
        out.append(
            {
                "date": pts[0]["date"],
                "week": pts[0].get("week"),
                "value": round(value, 1),
                "margin": None if margin is None else round(margin, 1),
                "reliability": P.RELIABILITY[worst],
                "stations": sum(pt.get("stations") or 0 for pt in pts),
            }
        )
    return out


def _merge_filter_options(fos: list, items_key: str) -> dict:
    by_item: dict = {}
    for fo in fos:
        for k, v in (fo.get("stagesByItem") or {}).items():
            by_item.setdefault(k, set()).update(v or [])
    return {
        items_key: sorted(_union(fo.get(items_key) for fo in fos)),
        "sections": sorted(_union(fo.get("sections") for fo in fos)),
        "stages": sorted(_union(fo.get("stages") for fo in fos)),
        "stagesByItem": {k: sorted(v) for k, v in sorted(by_item.items())},
    }


def _merge_section_split(lists: list) -> list:
    zones: dict = {}
    for rows in lists:
        for r in rows or []:
            zones[r["name"]] = zones.get(r["name"], 0) + (r.get("zones") or 0)
    total = max(1, sum(zones.values()))
    out = [{"name": n, "zones": z, "pct": round(z / total * 1000) / 10} for n, z in zones.items()]
    out.sort(key=lambda x: (-x["zones"], x["name"]))
    return out


def _by_prevalence(x) -> tuple:
    return (x.get("pct") is None, -(x.get("pct") or 0), x.get("name") or "", x.get("crop") or "")


def merge_per_ha(parts: list) -> dict | None:
    per_ha = [(c, p) for c, p in parts if p]
    if not per_ha:
        return None
    trend: dict = {}
    for _, p in per_ha:
        for t in p.get("trend") or []:
            b = trend.setdefault(t["week"], {"date": t["date"], "week": t["week"], "cumulative": 0, "areaHa": 0})
            b["cumulative"] += t.get("cumulative") or 0
            b["areaHa"] += t.get("areaHa") or 0
    trend_rows = []
    for b in sorted(trend.values(), key=lambda r: r["date"]):
        area = b["areaHa"]
        trend_rows.append({**b, "value": round(b["cumulative"] / area, 2) if area else None})
    by_block = sorted(
        (r for c, p in per_ha for r in _tag(p.get("byBlock"), c)),
        key=lambda x: (x.get("perHa") is None, -(x.get("perHa") or 0), x["name"], x["crop"]),
    )
    return {
        "round": per_ha[0][1].get("round"),
        "ranking": [r for c, p in per_ha for r in _tag(p.get("ranking"), c)],
        "byBlock": by_block,
        "trend": trend_rows,
        "noArea": sorted(_union(p.get("noArea") for _, p in per_ha)),
        "overCount": sum(p.get("overCount") or 0 for _, p in per_ha),
    }


def merge_kind(kind: str, parts: list) -> dict:
    """Pests or Diseases tab: ``parts`` = [(crop, payload)]."""
    payloads = [p for _, p in parts]
    items_key = kind + "s"
    ranking = sorted(
        (r for crop, p in parts for r in _tag(p.get("ranking"), crop)),
        key=lambda x: (-(x.get("total") or 0), x.get("name") or "", x["crop"]),
    )
    out = {
        "filterOptions": _merge_filter_options([p.get("filterOptions") or {} for p in payloads], items_key),
        "ranking": ranking,
        "distribution": sorted(
            (r for crop, p in parts for r in _tag(p.get("distribution"), crop)), key=_by_prevalence
        ),
        "sectionSplit": _merge_section_split([p.get("sectionSplit") for p in payloads]),
        "greenhousePressure": sorted(
            (r for crop, p in parts for r in _tag(p.get("greenhousePressure"), crop)), key=_by_prevalence
        ),
        "dailyPercent": merge_daily_percent([p.get("dailyPercent") for p in payloads]),
        "trendSeries": _trend(_trend_fallback(payloads)),
        "varieties": [r for crop, p in parts for r in _tag(p.get("varieties"), crop)],
    }
    per_ha = merge_per_ha([(c, p.get("perHa")) for c, p in parts])
    if per_ha:
        out["perHa"] = per_ha
    return out


# ────────────────────────────────────── traps ─────────────────────────────────


def merge_traps(parts: list) -> dict:
    payloads = [p for _, p in parts]
    sets = [_sets(p) for p in payloads]
    kpis = {
        "trapZones": len(_union(s.get("trapZones") for s in sets)),
        "activeTraps": len(_union(s.get("activeTraps") for s in sets)),
        "fcmCount": sum((p.get("kpis") or {}).get("fcmCount") or 0 for p in payloads),
        "totalCatches": sum((p.get("kpis") or {}).get("totalCatches") or 0 for p in payloads),
    }
    ranking: dict = {}
    for p, s in zip(payloads, sets):
        counts = s.get("rankingCounts") or {}
        for r in p.get("ranking") or []:
            b = ranking.setdefault(r["key"], {"key": r["key"], "trap": r["trap"], "pest": r["pest"], "total": 0, "_n": 0})
            b["total"] += r.get("total") or 0
            b["_n"] += counts.get(r["key"]) or 1
    rank_rows = sorted(
        (
            {"key": b["key"], "trap": b["trap"], "pest": b["pest"], "total": b["total"],
             "avg": round(b["total"] / b["_n"]) if b["_n"] else 0}
            for b in ranking.values()
        ),
        key=lambda x: (-x["total"], x["key"]),
    )
    breakdown = sorted(
        (
            {"name": n, "value": v["value"]}
            for n, v in _sum_by([p.get("pestBreakdown") for p in payloads], "name", ("value",)).items()
        ),
        key=lambda x: (-x["value"], x["name"]),
    )
    return {
        "kpis": kpis,
        "ranking": rank_rows,
        "pestBreakdown": breakdown,
        "trendSeries": _trend(_trend_fallback(payloads)),
    }


# ─────────────────────────────────── kpi series ───────────────────────────────


def merge_kpi_series(parts: list) -> dict:
    """Counts add up week by week; the distinct series union their members."""
    payloads = [p for _, p in parts]
    series: dict = {}
    for p in payloads:
        for key, points in (p.get("series") or {}).items():
            acc = series.setdefault(key, {})
            for pt in points:
                b = acc.setdefault(pt["week"], {**pt, "value": 0})
                b["value"] += pt.get("value") or 0
    for key in series:
        member_sets = [(_sets(p).get(key)) for p in payloads]
        if all(m is not None for m in member_sets) and member_sets:
            for week, b in series[key].items():
                b["value"] = len(_union(m.get(week) for m in member_sets))
    return {
        "series": {
            key: sorted(acc.values(), key=lambda pt: pt.get("date") or pt["week"])
            for key, acc in series.items()
        }
    }


MERGERS = {
    "overview": merge_overview,
    "pests": lambda parts: merge_kind("pest", parts),
    "diseases": lambda parts: merge_kind("disease", parts),
    "traps": merge_traps,
    "kpi_series": merge_kpi_series,
}
