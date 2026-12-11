"""Render a notification summary email (hourly / daily / weekly / monthly).

Pure: no database, no frappe. ``render_summary`` takes the sections the digest
built and returns ``(subject, html)``. The look follows the Weekly Scouting
Report the planners like: a dark gradient header with the company logo, a gold
rule, KPI tile cards, gold-dash section headings, plain-language comments,
severity-coloured detail tables, a weekly trend and data notes. Written for
mail clients: table layout, inline styles only, graphs are table-cell bars (no
images, SVG or script), no CSS variables, media queries or dark mode, no
coloured side strips and no emoji. All user text is escaped.

A section may carry, besides ``events`` and the flat ``figures`` list:

``report``  the week's scouting model (see ``digest.week_report``): ``week``,
            ``year``, ``start``, ``end``, ``farm``, ``logo``, ``groups`` (each a
            ``label`` and its ``blocks`` with ``name`` and ``area_ha``) and
            ``weeks`` (oldest first, the last is this week; each with a
            ``label``, the per-ha ``figures`` and the ``scouted`` block names).

Every new key is optional: without ``report`` the figures render as a short
"above or near threshold" table.
"""
from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from html import escape

MAX_ROWS = 200       # events per section; the rest is "and N more, see SCP"
MAX_COLUMNS = 6      # observations per detail table
MAX_TREND_ROWS = 14
MAX_NAMED = 12       # block names listed in a data note
MAX_BAR_BLOCKS = 5   # blocks per "highest blocks" graph
MAX_BAR_GRAPHS = 4
NEAR_FRACTION = 0.5  # a reading at or above this share of its threshold is "near"
TILES_PER_ROW = 4
TOTAL_SUFFIX = " · total"   # trap_per_ha.tag_sources: trap + tree, shown but never judged

INK = "#0a0a0a"
TEXT = "#3a3a34"
MUTED = "#8a8780"
SOFT = "#5a5a52"
LINE = "#e9e8e3"
BG = "#f4f3ef"
PAPER = "#fafaf6"
CARD = "#ffffff"
GOLD = "#d9a514"
TOTAL_BG = "#f7edcd"

# status -> (text, background, label)
STATUS = {
    "above": ("#c4302b", "#f6dcda", "Above threshold"),
    "near": ("#8a5a10", "#f8ead2", "Near threshold"),
    "below": ("#3f8f4f", "#e2efe4", "Below threshold"),
    "none": ("#8a8780", "#efeee9", "No reading"),
}
_STATUS_RANK = {"above": 0, "near": 1, "below": 2, "none": 3}

LEVEL_WORDS = {
    "hourly": ("Hourly", "hour"),
    "daily": ("Daily", "day"),
    "weekly": ("Weekly", "week"),
    "monthly": ("Monthly", "month"),
}

FONT = "Poppins,-apple-system,'Segoe UI',Arial,sans-serif"
TNUM = "font-variant-numeric:tabular-nums;"
_TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"'


# -- small helpers ------------------------------------------------------------


def _e(v) -> str:
    return escape("" if v is None else str(v), quote=True)


def _fmt_num(v) -> str:
    if v is None or v == "":
        return "-"
    try:
        f = float(v)
    except (TypeError, ValueError):
        return _e(v)
    if f == int(f) and abs(f) < 1e9:
        return f"{int(f):,}"
    return f"{f:,.2f}"


def _ph(v) -> str:
    """A per-hectare figure: up to 2 decimals, no trailing zeros."""
    if v is None:
        return "-"
    s = f"{float(v):.2f}".rstrip("0").rstrip(".")
    return s or "0"


def _plural(n: int, one: str, many: str | None = None) -> str:
    return f"{n:,} {one if n == 1 else (many or one + 's')}"


def _as_dt(v) -> datetime | None:
    if isinstance(v, datetime):
        return v
    if isinstance(v, str) and v:
        try:
            return datetime.fromisoformat(v)
        except ValueError:
            return None
    return None


def _as_date(v) -> date | None:
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    d = _as_dt(v)
    return d.date() if d else None


def readable_label(name) -> str:
    """'56HA_SECTION - KL' -> '56HA Section': drop the company suffix, underscores to
    spaces, capitalise plain words and leave words with digits or short codes alone."""
    s = re.sub(r"\s-\s[A-Za-z0-9]{1,8}$", "", str(name or "")).replace("_", " ").strip()
    words = []
    for w in s.split():
        if any(c.isdigit() for c in w) or (w.isupper() and len(w) <= 3):
            words.append(w)
        else:
            words.append(w.capitalize())
    return " ".join(words)


def _pill(text: str, fg: str, bg: str, size: int = 11) -> str:
    return (
        f'<span style="display:inline-block;padding:1px 9px;border-radius:999px;'
        f'font-size:{size}px;font-weight:600;line-height:18px;color:{fg};background:{bg};">'
        f"&#9679;&nbsp;{_e(text)}</span>"
    )


def status_pill(status: str) -> str:
    fg, bg, label = STATUS.get(status, STATUS["none"])
    return _pill(label, fg, bg)


def _small_pill(text: str) -> str:
    return (
        f'<span style="display:inline-block;padding:0 8px;border-radius:999px;font-size:10px;'
        f'font-weight:600;line-height:17px;color:{SOFT};background:#efeee9;">{_e(text)}</span>'
    )


def _window_label(level: str, start: datetime, end: datetime) -> str:
    last = end - timedelta(seconds=1) if end > start else end
    if level == "hourly":
        return f"{start:%a %-d %b, %H:%M} to {end:%H:%M}"
    if start.date() == last.date():
        return f"{start:%A %-d %B %Y}"
    if start.year == last.year:
        return f"{start:%-d %b} to {last:%-d %b %Y}"
    return f"{start:%-d %b %Y} to {last:%-d %b %Y}"


def _range_label(start, end) -> str:
    if start.year == end.year:
        return f"{start:%a %-d %b} &ndash; {end:%a %-d %b %Y}"
    return f"{start:%a %-d %b %Y} &ndash; {end:%a %-d %b %Y}"


# -- shared pieces --------------------------------------------------------------


def _heading(eyebrow: str, title: str = "") -> str:
    return (
        f'<div style="margin:30px 0 10px;"><div style="font-size:10px;letter-spacing:2px;text-transform:uppercase;'
        f'color:{MUTED};"><span style="color:{GOLD};">&mdash;&mdash;</span>&nbsp; {_e(eyebrow)}</div>'
        + (f'<div style="font-size:18px;font-weight:600;color:{INK};margin-top:3px;">{_e(title)}</div>' if title else "")
        + "</div>"
    )


def _card(inner: str, pad: str = "14px 16px") -> str:
    return (
        f'<table {_TABLE} width="100%" style="background:{CARD};border:1px solid {LINE};'
        f'border-radius:14px;margin:0 0 10px;"><tr><td style="padding:{pad};">{inner}</td></tr></table>'
    )


def _note(text_html: str) -> str:
    return f'<div style="font-size:11px;color:{MUTED};margin:6px 0 0;">{text_html}</div>'


def _tiles(tiles: list[dict]) -> str:
    """Tile cards, ``TILES_PER_ROW`` to a row. Each tile: eyebrow, lines (html), status
    (text, fg)."""
    if not tiles:
        return ""
    out = f'<table {_TABLE} width="100%" style="table-layout:fixed;">'
    for i in range(0, len(tiles), TILES_PER_ROW):
        row = tiles[i : i + TILES_PER_ROW]
        out += "<tr>"
        for t in row + [None] * (TILES_PER_ROW - len(row)):
            if t is None:
                out += '<td width="25%" style="padding:4px;">&nbsp;</td>'
                continue
            lines = "".join(
                f'<div style="font-size:12px;color:{TEXT};line-height:1.5;">{ln}</div>' for ln in t.get("lines") or []
            )
            status = ""
            if t.get("status"):
                status = (
                    f'<div style="font-size:11px;font-weight:600;color:{t["status"][1]};margin-top:5px;">'
                    f"&#9679;&nbsp;{_e(t['status'][0])}</div>"
                )
            out += (
                f'<td width="25%" valign="top" style="padding:4px;"><table {_TABLE} width="100%" '
                f'style="background:{CARD};border:1px solid {LINE};border-radius:14px;"><tr>'
                f'<td valign="top" style="padding:14px;"><div style="font-size:10px;letter-spacing:1px;'
                f'text-transform:uppercase;color:{MUTED};margin-bottom:5px;">{_e(t.get("eyebrow"))}</div>'
                f"{lines}{status}</td></tr></table></td>"
            )
        out += "</tr>"
    return out + "</table>"


def _bar(segments: list[tuple[float, str]], height: int = 10) -> str:
    """A horizontal bar from ``(width_pct, colour|"")`` segments, summing to 100."""
    cells = "".join(
        f'<td width="{max(w, 0):.1f}%" style="height:{height}px;font-size:0;line-height:0;'
        + (f"background:{c};" if c else "")
        + '">&nbsp;</td>'
        for w, c in segments
        if w > 0
    )
    return (
        f'<table {_TABLE} width="100%" style="table-layout:fixed;background:#efeee9;border-radius:4px;">'
        f"<tr>{cells}</tr></table>"
    )


def _status_of(value, thr) -> str:
    """above / near / below for a per-ha value against its threshold; 'none' without a
    value; 'plain' when the observation has no threshold."""
    if value is None:
        return "none"
    if not thr:
        return "plain"
    if value >= thr:
        return "above"
    return "near" if value >= NEAR_FRACTION * thr else "below"


_CELL = {  # status -> (text colour, background)
    "above": ("#c4302b", "#f6dcda"),
    "near": ("#8a5a10", "#f8ead2"),
    "below": ("#3f8f4f", "#e2efe4"),
    "none": ("#8a8780", "#efeee9"),
    "plain": (TEXT, CARD),
}


# -- events -----------------------------------------------------------------------

_SKIP_KEYS = {"text", "title", "body", "message", "subject", "images", "file"}
#: Photos shown inside a summary: a few per notice, a cap per email so it stays light.
PHOTOS_PER_EVENT = 3
PHOTOS_PER_EMAIL = 24
_KEY_WORDS = {
    "products": "Products", "reentry_time": "Safe to re-enter", "reentry": "Safe to re-enter",
    "photos": "Photos", "per_ha": "Per ha", "threshold_per_ha": "Threshold per ha",
    "cumulative": "Total count",
}


def _label_key(key: str) -> str:
    return _KEY_WORDS.get(key) or str(key).replace("_", " ").strip().capitalize()


def _payload_line(payload) -> str:
    """A short muted line from the useful scalar payload facts (products, re-entry time,
    photo count, per ha against threshold). The text that repeats the title is dropped."""
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except ValueError:
            payload = {}
    if not isinstance(payload, dict):
        return ""
    bits = []
    per, thr = payload.get("per_ha"), payload.get("threshold_per_ha")
    skip = set(_SKIP_KEYS)
    if per not in (None, "") and thr not in (None, ""):
        bits.append(_e(f"{_ph(per)}/ha against a threshold of {_ph(thr)}/ha"))
        skip |= {"per_ha", "threshold_per_ha"}
    for k, v in payload.items():
        if k in skip:
            continue
        if isinstance(v, (list, tuple)):
            v = ", ".join(str(x) for x in v if isinstance(x, (str, int, float)))
        if isinstance(v, dict) or v in (None, ""):
            continue
        if isinstance(v, datetime):
            v = f"{v:%a %-d %b %H:%M}"
        elif isinstance(v, float):
            v = _ph(v)
        bits.append(_e(f"{_label_key(k)}: {v}"))
        if len(bits) >= 4:
            break
    return " &middot; ".join(bits)


def _event_images(payload) -> list[str]:
    """The stored photo paths a notice carries (``images`` list or a single ``file``)."""
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except ValueError:
            return []
    if not isinstance(payload, dict):
        return []
    urls = payload.get("images") or ([payload["file"]] if payload.get("file") else [])
    return [u for u in urls if isinstance(u, str) and (u.startswith("/files/") or u.startswith("/private/files/"))]


def _photo_row(urls: list[str]) -> str:
    """Thumbnails inline: ``embed=`` makes Frappe put each picture inside the message."""
    cells = "".join(
        f'<td style="padding:0 6px 0 0;" valign="top"><img embed="{_e(u)}" alt="Scouting photo" width="120" '
        f'style="display:block;width:120px;height:auto;border-radius:8px;border:1px solid {LINE};"></td>'
        for u in urls
    )
    return f'<table {_TABLE} style="margin-top:6px;"><tr>{cells}</tr></table>'


def _more(n: int) -> str:
    return f'<div style="color:{MUTED};font-size:12px;margin:0 0 12px;">and {n:,} more, see SCP</div>'


def _events_block(events: list[dict]) -> str:
    shown = events[:MAX_ROWS]
    photo_budget = [PHOTOS_PER_EMAIL]
    by_farm: dict[str, dict[str, list[dict]]] = {}
    for ev in shown:
        by_farm.setdefault(ev.get("farm") or "No farm", {}).setdefault(ev.get("place") or "No place", []).append(ev)
    out = ""
    for farm in sorted(by_farm, key=str.lower):
        inner = f'<div style="font-weight:600;font-size:14px;color:{INK};margin-bottom:4px;">{_e(farm)}</div>'
        for place in sorted(by_farm[farm], key=str.lower):
            evs = sorted(by_farm[farm][place], key=lambda e: str(e.get("occurred_at") or ""))
            inner += (
                f'<div style="color:{MUTED};font-size:10px;font-weight:600;letter-spacing:1.5px;'
                f'text-transform:uppercase;margin:10px 0 2px;">{_e(place)}</div>'
            )
            for ev in evs:
                dt = _as_dt(ev.get("occurred_at"))
                when = f"{dt:%a %-d %b, %H:%M}" if dt else ""
                tag = " " + _small_pill("already sent") if ev.get("already_sent") else ""
                extra = _payload_line(ev.get("payload"))
                ref = ""
                if ev.get("ref_name"):
                    ref = f'{_e(ev.get("ref_doctype") or "")} {_e(ev.get("ref_name"))}'.strip()
                sub = " &middot; ".join(x for x in (extra, ref) if x)
                urls = _event_images(ev.get("payload"))[: min(PHOTOS_PER_EVENT, photo_budget[0])]
                photo_budget[0] -= len(urls)
                inner += (
                    f'<table {_TABLE} width="100%" style="border-top:1px solid {LINE};margin-top:4px;"><tr>'
                    f'<td style="padding:6px 0;font-size:13px;color:{TEXT};">{_e(ev.get("title"))}{tag}'
                    + (f'<div style="color:{MUTED};font-size:11px;margin-top:2px;">{sub}</div>' if sub else "")
                    + (_photo_row(urls) if urls else "")
                    + "</td>"
                    f'<td align="right" valign="top" style="padding:6px 0 6px 12px;white-space:nowrap;'
                    f'color:{MUTED};font-size:11px;{TNUM}">{_e(when)}</td></tr></table>'
                )
        out += _card(inner)
    if len(events) > len(shown):
        out += _more(len(events) - len(shown))
    return out


# -- the week's model ------------------------------------------------------------


def _week_model(report: dict) -> dict:
    """Everything the weekly sections draw, computed once from ``report``."""
    weeks = report.get("weeks") or []
    groups = []
    for g in report.get("groups") or []:
        blocks = [b for b in g.get("blocks") or [] if b.get("name")]
        groups.append({
            "label": g.get("label") or "Blocks",
            "blocks": blocks,
            "area": sum(float(b.get("area_ha") or 0) for b in blocks),
        })
    area_of = {b["name"]: float(b.get("area_ha") or 0) for g in groups for b in g["blocks"]}

    thr_of: dict[str, float] = {}
    for wk in weeks:
        for f in wk.get("figures") or []:
            t = float(f.get("threshold_per_ha") or 0)
            if t > thr_of.get(f["observation"], 0):
                thr_of[f["observation"]] = t

    # per week: {(block, obs): per_ha} and the scouted set
    cells, scouted = [], []
    for wk in weeks:
        c = {}
        for f in wk.get("figures") or []:
            if f.get("per_ha") is not None:
                c[(f["block"], f["observation"])] = float(f["per_ha"])
        cells.append(c)
        scouted.append(set(wk.get("scouted") or []) | {b for b, _ in c})

    def value(wi, block, obs):
        """per ha for a block: None when not scouted or no area, 0 when scouted and absent."""
        if block not in scouted[wi] or area_of.get(block, 0) <= 0:
            return None
        return cells[wi].get((block, obs), 0.0)

    def avg(wi, blocks, obs):
        vals = [v for v in (value(wi, b["name"], obs) for b in blocks) if v is not None]
        return sum(vals) / len(vals) if vals else None

    cur = len(weeks) - 1
    cur_obs = sorted({o for (_, o) in cells[cur]}) if weeks else []
    return {"groups": groups, "area_of": area_of, "thr_of": thr_of, "cells": cells, "scouted": scouted,
            "value": value, "avg": avg, "cur": cur, "cur_obs": cur_obs, "weeks": weeks,
            "off_target": int(report.get("off_target") or 0)}


def _active_obs(m, blocks) -> list[str]:
    """This week's observations with any positive reading in ``blocks``, worst first."""
    names = {b["name"] for b in blocks}
    out = []
    for o in m["cur_obs"]:
        vals = [v for (b, ob), v in m["cells"][m["cur"]].items() if ob == o and b in names and v > 0]
        if vals:
            out.append((o, max(vals)))
    thr = m["thr_of"]
    out.sort(key=lambda x: (-(x[1] / thr[x[0]] if thr.get(x[0]) else x[1] / 1e6), -x[1], x[0]))
    return [o for o, _ in out]


def _group_obs_stats(m, g, obs) -> dict:
    cur = m["cur"]
    thr = m["thr_of"].get(obs, 0)
    rows = [(b["name"], m["value"](cur, b["name"], obs)) for b in g["blocks"]]
    scouted = [(n, v) for n, v in rows if v is not None]
    above = [(n, v) for n, v in scouted if thr and v >= thr]
    top = max(scouted, key=lambda x: x[1]) if scouted else None
    a = m["avg"](cur, g["blocks"], obs)
    return {"obs": obs, "thr": thr, "avg": a, "scouted": len(scouted), "above": above, "top": top,
            "status": _status_of(a, thr)}


def _group_stats(m, g) -> list[dict]:
    stats = [_group_obs_stats(m, g, o) for o in _active_obs(m, g["blocks"])]
    stats.sort(key=lambda s: (_STATUS_RANK.get(s["status"], 4) if s["thr"] else 4,
                              -((s["avg"] or 0) / s["thr"] if s["thr"] else (s["avg"] or 0))))
    return stats


def _above_count(report: dict | None) -> int:
    if not report:
        return 0
    m = _week_model(report)
    if not m["weeks"]:
        return 0
    n = 0
    for (b, o), v in m["cells"][m["cur"]].items():
        t = m["thr_of"].get(o, 0)
        if t and v >= t:
            n += 1
    return n


# -- weekly sections ----------------------------------------------------------------


def _kpi_tiles(m, week_no) -> str:
    tiles = []
    for g in m["groups"]:
        stats = _group_stats(m, g)
        n_scouted = len({b["name"] for b in g["blocks"] if b["name"] in m["scouted"][m["cur"]]})
        eyebrow = (f"{_ph(g['area'])} ha \u00b7 " if g["area"] else "") + _plural(len(g["blocks"]), "block")
        lines, status = [], None
        for s in stats[:2]:
            lines.append(f"{_e(s['obs'])} <b style=\"font-size:16px;color:{INK};\">{_ph(s['avg'])}</b>/ha")
        if not stats:
            lines = ["No pests or diseases recorded" if n_scouted else "Not scouted this week"]
            status = ("Below threshold", STATUS["below"][0]) if n_scouted else ("Not scouted", STATUS["none"][0])
        else:
            w = stats[0]
            if w["status"] in STATUS and w["thr"]:
                text = STATUS[w["status"]][2]
                if w["status"] != "above" and w["above"]:
                    text += f" ({_plural(len(w['above']), 'block')} above)"
                status = (text, STATUS[w["status"]][0])
            else:
                status = ("No threshold set", STATUS["none"][0])
        tiles.append({"eyebrow": eyebrow, "lines": lines, "status": status})
    return tiles


def _comments(m, week_no) -> str:
    out = ""
    for g in m["groups"]:
        stats = _group_stats(m, g)
        label = f'<div style="font-weight:600;color:{INK};font-size:13px;margin:12px 0 4px;">{_e(g["label"])}</div>'
        if not stats:
            n = len([b for b in g["blocks"] if b["name"] in m["scouted"][m["cur"]]])
            msg = "No pests or diseases were recorded in the scouted blocks." if n else "No block was scouted this week."
            out += label + f'<div style="font-size:12px;color:{TEXT};">{msg}</div>'
            continue
        items = ""
        for s in stats[:8]:
            avg_html = f'average <b>{_ph(s["avg"])}/ha</b>'
            if s["thr"]:
                fg = STATUS[s["status"]][0]
                word = "above" if s["status"] == "above" else "below"
                head = (f'<b>{_e(s["obs"])}</b>: <b style="color:{fg};">{word}</b> the threshold ({_ph(s["thr"])}/ha), '
                        f"{avg_html}")
                if s["scouted"]:
                    head += f"; {s['above'] and len(s['above']) or 0} of {s['scouted']} scouted blocks above threshold"
                    if s["above"]:
                        n, v = max(s["above"], key=lambda x: x[1])
                        head += f" (highest {_e(n)} {_ph(v)}/ha)"
                    elif s["top"]:
                        head += f" (highest {_e(s['top'][0])} {_ph(s['top'][1])}/ha)"
                head += "."
            else:
                head = f'<b>{_e(s["obs"])}</b>: {avg_html} across {_plural(s["scouted"], "scouted block")} (no threshold set).'
            items += f'<li style="margin:0 0 3px;">{head}</li>'
        if len(stats) > 8:
            items += f'<li style="color:{MUTED};">+{len(stats) - 8} more observations</li>'
        out += label + f'<ul style="margin:0;padding-left:18px;font-size:12px;color:{TEXT};line-height:1.55;">{items}</ul>'
    return out


def _highest_blocks(m) -> str:
    """One small bar graph per observation that has a block over its threshold."""
    cur, thr_of = m["cur"], m["thr_of"]
    graphs = []
    for o in m["cur_obs"]:
        t = thr_of.get(o, 0)
        if not t:
            continue
        rows = [(b, v) for (b, ob), v in m["cells"][cur].items() if ob == o and v >= t]
        if rows:
            rows.sort(key=lambda x: -x[1])
            graphs.append((o, t, rows))
    if not graphs:
        return ""
    graphs.sort(key=lambda x: -(x[2][0][1] / x[1]))
    out = ""
    for o, t, rows in graphs[:MAX_BAR_GRAPHS]:
        scale = max(rows[0][1], t) * 1.05
        inner = (f'<div style="font-size:12px;font-weight:600;color:{INK};margin-bottom:6px;">{_e(o)} '
                 f'<span style="font-weight:400;color:{MUTED};">&middot; threshold {_ph(t)}/ha, marked by the dark tick</span></div>')
        for b, v in rows[:MAX_BAR_BLOCKS]:
            tp, vp = t / scale * 100, v / scale * 100
            segs = [(tp - 0.6, "#e08a85"), (1.2, INK), (max(vp - tp - 0.6, 0), "#c4302b"), (100 - max(vp, tp + 0.6), "")]
            inner += (
                f'<table {_TABLE} width="100%" style="margin:3px 0;"><tr>'
                f'<td width="34%" style="font-size:11px;color:{TEXT};padding-right:8px;">{_e(b)}</td>'
                f'<td width="52%">{_bar(segs)}</td>'
                f'<td width="14%" align="right" style="font-size:11px;font-weight:600;color:#c4302b;{TNUM}">{_ph(v)}/ha</td>'
                "</tr></table>"
            )
        if len(rows) > MAX_BAR_BLOCKS:
            inner += _note(f"+{len(rows) - MAX_BAR_BLOCKS} more blocks above threshold, see the detail tables.")
        out += _card(inner)
    if len(graphs) > MAX_BAR_GRAPHS:
        out += _note(f"+{len(graphs) - MAX_BAR_GRAPHS} more observations over threshold.")
    return out


def _legend() -> str:
    items = [("above", "Above threshold"), ("near", "50% of threshold or more"), ("below", "Below threshold"),
             ("none", "Not scouted"), ("plain", "No threshold set")]
    pills = "".join(
        f'<span style="display:inline-block;padding:1px 9px;margin:0 4px 4px 0;border-radius:999px;font-size:10px;'
        f'font-weight:600;color:{_CELL[k][0]};background:{_CELL[k][1]};border:1px solid {LINE};">{t}</span>'
        for k, t in items
    )
    return f'<div style="margin:0 0 8px;">{pills}</div>'


def _val_cell(v, thr, extra="") -> str:
    st = _status_of(v, thr)
    fg, bg = _CELL[st]
    text = "&ndash;" if v is None else _ph(v)
    return (f'<td align="right" style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:12px;{TNUM}'
            f'color:{fg};background:{bg};{extra}">{text}</td>')


def _detail_tables(m) -> str:
    cur, thr_of = m["cur"], m["thr_of"]
    all_blocks = [b for g in m["groups"] for b in g["blocks"]]
    obs_all = _active_obs(m, all_blocks)
    if not obs_all:
        return _card(f'<span style="color:{MUTED};font-size:12px;">No pests or diseases were recorded this week.</span>')
    cols = obs_all[:MAX_COLUMNS]
    cut = len(obs_all) - len(cols)
    th = f'style="padding:7px 9px;font-size:11px;font-weight:500;color:{PAPER};background:{INK};text-align:%s;"'
    head = f'<tr><th {th % "left"}>Block</th><th {th % "right"}>ha</th>' + "".join(
        f'<th {th % "right"}>{_e(o)}<br><span style="font-weight:400;color:#b8b6ae;">'
        f'{"thr " + _ph(thr_of[o]) if thr_of.get(o) else "no threshold"}</span></th>' for o in cols
    ) + "</tr>"

    def avg_row(label, blocks, bg, bold):
        style = f"background:{bg};" + ("font-weight:600;" if bold else "font-style:italic;")
        row = (f'<tr><td style="padding:6px 9px;font-size:12px;border-bottom:1px solid {LINE};{style}">{_e(label)}</td>'
               f'<td align="right" style="padding:6px 9px;font-size:12px;border-bottom:1px solid {LINE};{style}{TNUM}">'
               f'{_ph(sum(float(b.get("area_ha") or 0) for b in blocks))}</td>')
        for o in cols:
            a = m["avg"](cur, blocks, o)
            row += (f'<td align="right" style="padding:6px 9px;font-size:12px;border-bottom:1px solid {LINE};{style}{TNUM}">'
                    f'{"&ndash;" if a is None else _ph(a)}</td>')
        return row + "</tr>"

    out = _legend()
    for g in m["groups"]:
        body = ""
        for b in sorted(g["blocks"], key=lambda b: b["name"].lower()):
            body += (f'<tr><td style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:12px;color:{TEXT};">{_e(b["name"])}</td>'
                     f'<td align="right" style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:12px;color:{MUTED};{TNUM}">'
                     f'{_ph(b.get("area_ha")) if b.get("area_ha") else "&ndash;"}</td>')
            for o in cols:
                body += _val_cell(m["value"](cur, b["name"], o), thr_of.get(o, 0))
            body += "</tr>"
        body += avg_row(f'{g["label"]} average', g["blocks"], BG, False)
        out += (f'<div style="font-size:13px;font-weight:600;color:{INK};margin:14px 0 6px;">{_e(g["label"])}</div>'
                f'<table {_TABLE} width="100%" style="border:1px solid {LINE};border-radius:10px;border-collapse:separate;'
                f'background:{CARD};">{head}{body}</table>')
    if len(m["groups"]) > 1:
        out += (f'<table {_TABLE} width="100%" style="margin-top:10px;border:1px solid {LINE};background:{CARD};">'
                f'{avg_row("All blocks average", all_blocks, TOTAL_BG, True)}</table>')
    if cut:
        out += _note(f"+{cut} more observation{'s' if cut != 1 else ''} not shown (columns are the "
                     f"{len(cols)} with the highest readings).")
    out += _note("Figures are the week's cumulative count per hectare for each block; a group average covers the "
                 "scouted blocks that have an area.")
    return out


def _trend(m) -> str:
    weeks, thr_of = m["weeks"], m["thr_of"]
    if len(weeks) < 2:
        return ""
    rows = []
    for g in m["groups"]:
        obs = {o for ci in m["cells"] for (b, o) in ci if b in {x["name"] for x in g["blocks"]}}
        for o in obs:
            vals = [m["avg"](i, g["blocks"], o) for i in range(len(weeks))]
            if not any(v for v in vals):
                continue
            rows.append((g["label"], o, vals))
    if not rows:
        return ""
    def key(r):
        t = thr_of.get(r[1], 0)
        last = r[2][-1] or 0
        return (-(last / t if t else 0), -max((v or 0) for v in r[2]), r[0], r[1])
    rows.sort(key=key)
    shown, cut = rows[:MAX_TREND_ROWS], max(len(rows) - MAX_TREND_ROWS, 0)
    th = f'style="padding:7px 9px;font-size:11px;font-weight:500;color:{PAPER};background:{INK};text-align:%s;"'
    out = (f'<table {_TABLE} width="100%" style="border:1px solid {LINE};border-collapse:separate;background:{CARD};">'
           f'<tr><th {th % "left"}>Group &middot; observation</th>'
           + "".join(f'<th {th % "right"}>{_e(w.get("label"))}</th>' for w in weeks) + "</tr>")
    for label, o, vals in shown:
        t = thr_of.get(o, 0)
        top = max((v or 0) for v in vals) or 1
        out += (f'<tr><td style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:12px;color:{TEXT};">'
                f'{_e(label)} &middot; <b>{_e(o)}</b></td>')
        for v in vals:
            st = _status_of(v, t)
            fg, bg = _CELL[st]
            bar = ""
            if v:
                w = max(v / top * 100, 4)
                bar = (f'<table {_TABLE} width="100%" style="margin-top:3px;"><tr><td width="{100 - w:.0f}%" '
                       f'style="font-size:0;line-height:0;">&nbsp;</td><td width="{w:.0f}%" style="height:4px;font-size:0;'
                       f'line-height:0;background:{fg if st != "plain" else MUTED};">&nbsp;</td></tr></table>')
            out += (f'<td align="right" style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:12px;{TNUM}'
                    f'color:{fg};background:{bg};">{"&ndash;" if v is None else _ph(v)}{bar}</td>')
        out += "</tr>"
    out += "</table>"
    if cut:
        out += _note(f"+{cut} more group and observation rows not shown.")
    cov = ", ".join(
        f"{_e(w.get('label', '').lower())}: {len(m['scouted'][i] & set(m['area_of']))}" for i, w in enumerate(weeks)
    )
    out += _note(f"Blocks with a reading per week: {cov}. Each cell is the group's average per hectare; "
                 "the small bar compares weeks within a row.")
    return out


def _quality(m, week_no) -> str:
    cur = m["cur"]
    all_blocks = [b["name"] for g in m["groups"] for b in g["blocks"]]
    seen = m["scouted"][cur] if m["weeks"] else set()
    missing = [b for b in all_blocks if b not in seen]
    bits = [f"<b>{len(all_blocks) - len(missing)} of {len(all_blocks)}</b> blocks scouted in week {week_no}."]
    if missing:
        names = ", ".join(_e(b) for b in missing[:MAX_NAMED])
        more = f" and {len(missing) - MAX_NAMED} more" if len(missing) > MAX_NAMED else ""
        bits.append(f"Not scouted: {names}{more}.")
    noarea = [b for b in all_blocks if m["area_of"].get(b, 0) <= 0]
    if noarea:
        names = ", ".join(_e(b) for b in noarea[:MAX_NAMED])
        more = f" and {len(noarea) - MAX_NAMED} more" if len(noarea) > MAX_NAMED else ""
        bits.append(f"No area recorded for {names}{more}, so they have no per-hectare figure.")
    totals = [o for o in m["cur_obs"] if o.endswith(TOTAL_SUFFIX)]
    if totals:
        bits.append("Trap catches and tree sightings are each judged against its own threshold; "
                    "the total adds the two and is shown for information, never judged.")
    nothr = [o for o in m["cur_obs"] if not m["thr_of"].get(o) and not o.endswith(TOTAL_SUFFIX)]
    if m["off_target"]:
        bits.append(f"{_plural(m['off_target'], 'trap reading was', 'trap readings were')} of a pest "
                    "the trap is not set for; they are not counted.")
    if nothr:
        bits.append(f"No threshold is set for {', '.join(_e(o) for o in nothr[:MAX_NAMED])}; "
                    "their figures are shown without a colour.")
    return "".join(f'<div style="font-size:12px;color:{TEXT};margin:0 0 4px;">{b}</div>' for b in bits)


def _weekly_report_html(report: dict) -> str:
    m = _week_model(report)
    if not m["weeks"]:
        return ""
    week_no = report.get("week") or ""
    out = _tiles(_kpi_tiles(m, week_no))
    out += _note("Each tile shows a block group's average count per hectare for its highest-pressure observations "
                 "this week, over the blocks scouted. The status compares that average with the observation's threshold.")
    out += _heading("Summary", f"Week {week_no} comments") + _comments(m, week_no)
    hb = _highest_blocks(m)
    if hb:
        out += _heading("Highest blocks", "Blocks over threshold this week") + hb
    out += _heading("Detail", "Per hectare, block by block") + _detail_tables(m)
    tr = _trend(m)
    if tr:
        out += _heading("Trend", f"Last {len(m['weeks'])} weeks") + tr
    out += _heading("Quality", "Data notes") + _card(_quality(m, week_no))
    return out


# -- fallback: flat figures (no report) -----------------------------------------------


def _figures_block(figures: list[dict]) -> str:
    """Blocks above or near their threshold first and in full; the rest are counted."""
    def key(f):
        thr = f.get("threshold_per_ha") or 0
        per = f.get("per_ha") or 0
        return (_STATUS_RANK.get(f.get("status"), 3), -((per / thr) if thr else per))

    rows = sorted(figures, key=key)
    flagged = [f for f in rows if f.get("status") in ("above", "near")]
    rest = [f for f in rows if f.get("status") not in ("above", "near")]
    shown = flagged[:MAX_ROWS]
    th = f'style="padding:7px 9px;font-size:11px;font-weight:500;color:{PAPER};background:{INK};text-align:%s;"'
    out = (f'<table {_TABLE} width="100%" style="background:{CARD};border:1px solid {LINE};margin:0 0 8px;">'
           f'<tr><th {th % "left"}>Block</th><th {th % "left"}>Observation</th><th {th % "right"}>Per ha</th>'
           f'<th {th % "right"}>Threshold</th><th {th % "right"}>Status</th></tr>')
    td = f"padding:6px 9px;border-bottom:1px solid {LINE};font-size:12px;"
    for f in shown:
        st = f.get("status") if f.get("status") in STATUS else "none"
        fg, bg = _CELL.get(st, _CELL["none"])
        block = _e(f.get("block")) + (f'<br><span style="color:{MUTED};font-size:11px;">{_e(f.get("farm"))}</span>' if f.get("farm") else "")
        out += (f'<tr><td style="{td}">{block}</td><td style="{td}">{_e(f.get("observation"))}</td>'
                f'<td align="right" style="{td}{TNUM}color:{fg};background:{bg};font-weight:600;">{_ph(f.get("per_ha"))}</td>'
                f'<td align="right" style="{td}{TNUM}">{_ph(f.get("threshold_per_ha"))}</td>'
                f'<td align="right" style="{td}">{status_pill(st)}</td></tr>')
    if not shown:
        out += f'<tr><td colspan="5" style="{td}color:{MUTED};">No block is above or near its threshold.</td></tr>'
    out += "</table>"
    if len(flagged) > len(shown):
        out += _more(len(flagged) - len(shown))
    if rest:
        out += _note(f"{_plural(len(rest), 'reading')} below threshold or without a reading, not listed.")
    return out


# -- the email ------------------------------------------------------------------------


def _notice_tiles(sections: list[dict]) -> list[dict]:
    tiles = []
    for s in sections:
        evs = s.get("events") or []
        if not evs:
            continue
        sent = sum(1 for e in evs if e.get("already_sent"))
        tiles.append({
            "eyebrow": s.get("label") or s.get("type") or "",
            "lines": [f'<b style="font-size:22px;color:{INK};">{len(evs):,}</b> notice{"s" if len(evs) != 1 else ""}'],
            "status": (f"{sent} already sent", STATUS["none"][0]) if sent else None,
        })
    return tiles


def _farms_of(sections) -> list[str]:
    farms = []
    for s in sections:
        for ev in s.get("events") or []:
            if ev.get("farm") and ev["farm"] not in farms:
                farms.append(ev["farm"])
    return farms


def _ref_day(start, end):
    """The day a weekly or monthly window is about: a day before it closes (the send is
    on the Monday morning after the week, as the digest's figures also assume)."""
    return end - timedelta(days=1) if end > start else end


def _subject(crop, level, window_start, window_end, farm, report, scouting, above) -> str:
    last = _ref_day(window_start, window_end)
    farm_part = farm or "all farms"
    if level in ("weekly", "monthly") and scouting:
        if level == "weekly":
            wk = (report or {}).get("week") or last.isocalendar()[1]
            subject = f"{crop} · {farm_part} · Week {wk} scouting results"
        else:
            subject = f"{crop} · {farm_part} · {last:%B %Y} scouting results"
        return subject + (f" · {above} above threshold" if above else "")
    if level == "daily":
        return f"{crop} · {window_end:%a %-d %b %Y} daily notices"
    if level == "hourly":
        return f"{crop} · {window_start:%a %-d %b, %H:%M} to {window_end:%H:%M} hourly notices"
    if level == "weekly":
        return f"{crop} · {farm_part} · Week {last.isocalendar()[1]} notices"
    return f"{crop} · {farm_part} · {last:%B %Y} notices"


def render_summary(
    *,
    crop: str,
    level: str,
    window_start: datetime,
    window_end: datetime,
    sections: list[dict],
    recipient: str,
) -> tuple[str, str]:
    """``(subject, html)`` for one person's summary of one crop and level."""
    name, unit = LEVEL_WORDS.get(level, (str(level).capitalize(), "period"))
    window = _window_label(level, window_start, window_end)
    last = window_end - timedelta(seconds=1) if window_end > window_start else window_end
    total = sum(len(s.get("events") or []) for s in sections)
    report = next((s["report"] for s in sections if s.get("report")), None)
    figures = [f for s in sections for f in s.get("figures") or []]
    above = _above_count(report) if report else sum(1 for f in figures if f.get("status") == "above")

    farms = _farms_of(sections)
    farm = (report or {}).get("farm") or (farms[0] if len(farms) == 1 else "")
    subject = _subject(crop, level, window_start, window_end, farm, report, bool(report or figures), above)

    # header
    if report and level == "weekly":
        title = f"Week {report.get('week')} scouting results"
        sub_dates = _range_label(_as_date(report.get("start")) or window_start, _as_date(report.get("end")) or last)
    elif figures and level == "weekly":
        title = f"Week {_ref_day(window_start, window_end).isocalendar()[1]} scouting results"
        sub_dates = _e(window)
    else:
        title = f"{name} notices" if level in ("daily", "hourly") else f"{name} summary"
        sub_dates = _e(window)
    sub = " ".join(x for x in (_e(farm), _e(crop)) if x) + f" &middot; {sub_dates}"
    logo = (report or {}).get("logo") or next((s.get("logo") for s in sections if s.get("logo")), "")
    logo_cell = ""
    if logo:
        logo_cell = (f'<td width="64" valign="middle" style="padding-right:16px;"><img src="{_e(logo)}" width="64" height="64" alt="" '
                     f'style="display:block;width:64px;height:64px;border-radius:32px;background:#ffffff;"></td>')
    header = (
        f'<table {_TABLE} width="100%"><tr><td style="background:#0a0a0a;background-image:linear-gradient(135deg,#0a0a0a 0%,#3a3a34 100%);'
        f'padding:24px 28px;"><table {_TABLE} width="100%"><tr>{logo_cell}<td valign="middle">'
        f'<div style="font-size:10px;letter-spacing:2.2px;text-transform:uppercase;color:#b8b6ae;">Upande &middot; Crop protection</div>'
        f'<div style="font-size:22px;font-weight:600;color:{PAPER};margin:4px 0 2px;">{_e(title)}</div>'
        f'<div style="font-size:12px;color:#b8b6ae;">{sub}</div></td></tr></table></td></tr>'
        f'<tr><td style="height:3px;font-size:0;line-height:0;background:{GOLD};'
        f'background-image:linear-gradient(90deg,#a87d0d 0%,#edc23c 100%);">&nbsp;</td></tr></table>'
    )

    body = ""
    if report:
        body += _weekly_report_html(report)
    elif sections and any(s.get("events") for s in sections):
        body += _tiles(_notice_tiles(sections))
        body += _note(f"Each tile counts the notices of one type in this {unit}; notices marked already sent also went "
                      "out as they happened.")

    if not any((s.get("events") or s.get("figures") or s.get("report")) for s in sections):
        body += _heading(f"This {unit}", "Nothing to report") + _card(
            f'<span style="color:{MUTED};font-size:12px;">Nothing to report for this {unit}.</span>')

    for s in sections:
        events, figs = s.get("events") or [], s.get("figures") or []
        label = s.get("label") or s.get("type") or ""
        if figs and not s.get("report"):
            body += _heading("Scouting", label)
            body += _note("Blocks above or near their threshold, worst first.")
            body += _figures_block(figs)
        if events:
            body += _heading("Notices", label)
            body += _events_block(events)

    footer = (
        f'<table {_TABLE} width="100%" style="margin-top:26px;border-top:1px solid {LINE};"><tr>'
        f'<td valign="top" style="padding-top:12px;font-size:11px;color:{MUTED};">Sent to {_e(recipient)}. '
        f"Generated {datetime.now():%-d %b %Y}. Change how often you get these under Settings, Notifications in SCP.</td>"
        f'<td align="right" valign="top" style="padding:12px 0 0 12px;font-size:11px;font-weight:600;color:{SOFT};white-space:nowrap;">'
        "Powered by Upande</td></tr></table>"
    )

    html = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>{_e(subject)}</title></head>"
        f'<body style="margin:0;padding:0;background:{BG};color:{TEXT};font-family:{FONT};font-size:13px;line-height:1.55;">'
        f'<table {_TABLE} width="100%" style="background:{BG};"><tr><td align="center" style="padding:24px 12px 40px;">'
        f'<table {_TABLE} width="100%" style="max-width:760px;background:{PAPER};border-radius:18px;overflow:hidden;">'
        f'<tr><td style="font-family:{FONT};">{header}<div style="padding:8px 28px 24px;">{body}{footer}</div></td></tr></table>'
        "</td></tr></table></body></html>"
    )
    return subject, html
