"""Render a notification summary email (hourly / daily / weekly / monthly).

Pure: no database, no frappe. ``render_summary`` takes the sections the digest
built and returns ``(subject, html)``. The look follows the "Weekly Scouting
Digest" sample (eyebrow, title, sub line, uppercase section headings with a
hairline, cards with key/value rows, status pills, tabular figures), written
for mail clients: a table layout, inline styles only, no CSS variables, media
queries, selects or script, and no dark mode. No coloured side strips and no
emoji. All user text is escaped.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from html import escape

MAX_ROWS = 200  # per section; the rest is "and N more, see SCP"

INK = "#1d2421"
MUTED = "#66706b"
LINE = "#e3e1da"
BRAND = "#2f6b4f"
BG = "#f6f5f1"
CARD = "#ffffff"

# status -> (text, background, label)
STATUS = {
    "above": ("#c2412d", "#fbe4de", "Above threshold"),
    "near": ("#b7791f", "#fdf0d6", "Near threshold"),
    "below": ("#2f7d55", "#dff1e6", "Below threshold"),
    "none": ("#8a918d", "#eeede8", "No reading"),
}
_STATUS_RANK = {"above": 0, "near": 1, "below": 2, "none": 3}

LEVEL_WORDS = {
    "hourly": ("Hourly", "hour"),
    "daily": ("Daily", "day"),
    "weekly": ("Weekly", "week"),
    "monthly": ("Monthly", "month"),
}

FONT = "system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
TNUM = "font-variant-numeric:tabular-nums;"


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


def _as_dt(v) -> datetime | None:
    if isinstance(v, datetime):
        return v
    if isinstance(v, str) and v:
        try:
            return datetime.fromisoformat(v)
        except ValueError:
            return None
    return None


def _pill(text: str, fg: str, bg: str) -> str:
    return (
        f'<span style="display:inline-block;padding:2px 9px;border-radius:999px;'
        f'font-size:12px;font-weight:600;line-height:18px;color:{fg};background:{bg};">'
        f"&#9679;&nbsp;{_e(text)}</span>"
    )


def status_pill(status: str) -> str:
    fg, bg, label = STATUS.get(status, STATUS["none"])
    return _pill(label, fg, bg)


def _small_pill(text: str) -> str:
    fg, bg = STATUS["none"][0], STATUS["none"][1]
    return (
        f'<span style="display:inline-block;padding:0 7px;border-radius:999px;font-size:11px;'
        f'font-weight:600;line-height:17px;color:{fg};background:{bg};">{_e(text)}</span>'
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


def _heading(text: str) -> str:
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        'style="margin:30px 0 10px;"><tr>'
        f'<td style="white-space:nowrap;padding-right:10px;font-size:12px;font-weight:600;'
        f'letter-spacing:.06em;text-transform:uppercase;color:{MUTED};">{_e(text)}</td>'
        f'<td width="100%" style="border-bottom:1px solid {LINE};font-size:1px;line-height:1px;">&nbsp;</td>'
        "</tr></table>"
    )


def _card(inner: str) -> str:
    return (
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        f'style="background:{CARD};border:1px solid {LINE};border-radius:12px;margin:0 0 12px;">'
        f'<tr><td style="padding:14px 16px;">{inner}</td></tr></table>'
    )


def _kv(label: str, value_html: str) -> str:
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
        f'<td style="color:{MUTED};font-size:13px;padding:2px 0;">{_e(label)}</td>'
        f'<td align="right" style="font-size:13px;padding:2px 0;{TNUM}">{value_html}</td>'
        "</tr></table>"
    )


def _label_key(key: str) -> str:
    return str(key).replace("_", " ").strip().capitalize()


def _payload_line(payload) -> str:
    """A short muted line from the scalar payload values (products, re-entry ...)."""
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except ValueError:
            payload = {}
    if not isinstance(payload, dict):
        return ""
    bits = []
    for k, v in payload.items():
        if isinstance(v, (list, tuple)):
            v = ", ".join(str(x) for x in v if isinstance(x, (str, int, float)))
        if isinstance(v, dict) or v in (None, ""):
            continue
        if isinstance(v, datetime):
            v = f"{v:%a %-d %b %H:%M}"
        bits.append(f"{_label_key(k)}: {v}")
        if len(bits) >= 4:
            break
    return " &middot; ".join(_e(b) for b in bits)


def _totals(sections: list[dict]) -> str:
    """Counts per type and farm, the lead of a weekly or monthly email."""
    farms: list[str] = []
    for s in sections:
        for ev in s.get("events") or []:
            f = ev.get("farm") or "No farm"
            if f not in farms:
                farms.append(f)
    rows = [s for s in sections if s.get("events")]
    if not rows:
        return ""
    farms.sort(key=str.lower)
    th = f'style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:12px;font-weight:600;color:{MUTED};text-align:right;"'
    head = f'<th align="left" {th.replace("right", "left")}>Type</th>' + "".join(
        f"<th {th}>{_e(f)}</th>" for f in farms
    ) + f"<th {th}>All</th>"
    body = ""
    for s in rows:
        counts = {f: 0 for f in farms}
        for ev in s["events"]:
            counts[ev.get("farm") or "No farm"] += 1
        td = f'style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:13px;text-align:right;{TNUM}"'
        body += (
            f'<tr><td style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:13px;">{_e(s.get("label") or s.get("type"))}</td>'
            + "".join(f"<td {td}>{_fmt_num(counts[f])}</td>" for f in farms)
            + f'<td {td}><b>{_fmt_num(len(s["events"]))}</b></td></tr>'
        )
    return (
        _heading("Totals")
        + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        f'style="background:{CARD};border:1px solid {LINE};border-radius:12px;">'
        f"<tr>{head}</tr>{body}</table>"
    )


def _figures_block(figures: list[dict]) -> str:
    def key(f):
        thr = f.get("threshold_per_ha") or 0
        per = f.get("per_ha") or 0
        ratio = (per / thr) if thr else per
        return (_STATUS_RANK.get(f.get("status"), 3), -ratio)

    rows = sorted(figures, key=key)
    th = f'style="padding:6px 9px;border-bottom:1px solid {LINE};font-size:12px;font-weight:600;color:{MUTED};text-align:%s;"'
    out = (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        f'style="background:{CARD};border:1px solid {LINE};border-radius:12px;margin:0 0 12px;">'
        f'<tr><th {th % "left"}>Block</th><th {th % "left"}>Observation</th>'
        f'<th {th % "right"}>Per ha</th><th {th % "right"}>Threshold</th><th {th % "right"}>Status</th></tr>'
    )
    td = f"padding:7px 9px;border-bottom:1px solid {LINE};font-size:13px;"
    shown = rows[:MAX_ROWS]
    for f in shown:
        st = f.get("status") if f.get("status") in STATUS else "none"
        fg = STATUS[st][0]
        block = _e(f.get("block"))
        if f.get("farm"):
            block += f'<br><span style="color:{MUTED};font-size:12px;">{_e(f.get("farm"))}</span>'
        out += (
            f'<tr><td style="{td}">{block}</td><td style="{td}">{_e(f.get("observation"))}</td>'
            f'<td align="right" style="{td}{TNUM}color:{fg if st in ("above", "near") else INK};'
            f'font-weight:{600 if st == "above" else 400};">{_fmt_num(f.get("per_ha"))}</td>'
            f'<td align="right" style="{td}{TNUM}">{_fmt_num(f.get("threshold_per_ha"))}</td>'
            f'<td align="right" style="{td}">{status_pill(st)}</td></tr>'
        )
    out += "</table>"
    if len(rows) > len(shown):
        out += _more(len(rows) - len(shown))
    return out


def _more(n: int) -> str:
    return f'<div style="color:{MUTED};font-size:13px;margin:0 0 12px;">and {n:,} more, see SCP</div>'


def _events_block(events: list[dict]) -> str:
    shown = events[:MAX_ROWS]
    by_farm: dict[str, dict[str, list[dict]]] = {}
    for ev in shown:
        farm = ev.get("farm") or "No farm"
        place = ev.get("place") or "No place"
        by_farm.setdefault(farm, {}).setdefault(place, []).append(ev)
    out = ""
    for farm in sorted(by_farm, key=str.lower):
        inner = f'<div style="font-weight:600;font-size:15px;margin-bottom:6px;">{_e(farm)}</div>'
        for place in sorted(by_farm[farm], key=str.lower):
            evs = sorted(by_farm[farm][place], key=lambda e: str(e.get("occurred_at") or ""))
            inner += (
                f'<div style="color:{MUTED};font-size:12px;font-weight:600;letter-spacing:.04em;'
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
                inner += (
                    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
                    f'style="border-top:1px solid {LINE};margin-top:4px;"><tr>'
                    f'<td style="padding:6px 0;font-size:14px;">{_e(ev.get("title"))}{tag}'
                    + (f'<div style="color:{MUTED};font-size:12px;margin-top:2px;">{sub}</div>' if sub else "")
                    + "</td>"
                    f'<td align="right" valign="top" style="padding:6px 0 6px 12px;white-space:nowrap;'
                    f'color:{MUTED};font-size:12px;{TNUM}">{_e(when)}</td></tr></table>'
                )
        out += _card(inner)
    if len(events) > len(shown):
        out += _more(len(events) - len(shown))
    return out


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
    total = sum(len(s.get("events") or []) for s in sections)
    fig_total = sum(len(s.get("figures") or []) for s in sections)
    above = sum(1 for s in sections for f in s.get("figures") or [] if f.get("status") == "above")

    if above:
        lead = f"{above} above threshold"
    elif total:
        lead = f"{total} notice{'s' if total != 1 else ''}"
    else:
        lead = "nothing new"
    subject = f"{crop} {name.lower()} summary, {window}: {lead}"

    parts = [
        f'<div style="font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:{BRAND};">'
        f"Upande &middot; {_e(crop)}</div>",
        f'<div style="font-size:28px;line-height:1.2;font-weight:700;margin:4px 0 2px;color:{INK};">{_e(name)} summary</div>',
        f'<div style="color:{MUTED};font-size:14px;">{_e(window)} &middot; '
        f"{_fmt_num(total)} notice{'s' if total != 1 else ''}"
        + (f" &middot; {_fmt_num(fig_total)} block figure{'s' if fig_total != 1 else ''}" if fig_total else "")
        + "</div>",
    ]

    if level in ("weekly", "monthly"):
        parts.append(_totals(sections))

    if not any((s.get("events") or s.get("figures")) for s in sections):
        parts.append(_heading("This " + unit))
        parts.append(_card(f'<span style="color:{MUTED};">Nothing to report for this {unit}.</span>'))

    for s in sections:
        events, figures = s.get("events") or [], s.get("figures") or []
        if not events and not figures:
            continue
        label = s.get("label") or s.get("type") or ""
        parts.append(_heading(label))
        if figures:
            parts.append(
                f'<div style="color:{MUTED};font-size:13px;margin:0 0 8px;">Each block\'s weekly figure against its '
                f"threshold, worst first.</div>"
            )
            parts.append(_figures_block(figures))
        if events:
            parts.append(_events_block(events))

    parts.append(
        f'<div style="color:{MUTED};font-size:12px;margin-top:26px;">Sent to {_e(recipient)}. '
        f"Notices marked already sent also went out as they happened. "
        f"Change how often you get these under Settings, Notifications in SCP.</div>"
    )

    html = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>{_e(subject)}</title></head>"
        f'<body style="margin:0;padding:0;background:{BG};color:{INK};font-family:{FONT};font-size:15px;line-height:1.5;">'
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:{BG};">'
        '<tr><td align="center" style="padding:24px 12px 48px;">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:680px;">'
        f'<tr><td style="font-family:{FONT};">{"".join(parts)}</td></tr></table>'
        "</td></tr></table></body></html>"
    )
    return subject, html
