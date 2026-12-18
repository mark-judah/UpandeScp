"""Notification levels per crop: which notices go out instantly, hourly, daily,
weekly or monthly, and the pure window arithmetic behind them.

Spec: docs/superpowers/specs/2026-12-10-notification-levels-design.md

Settings live in the child table ``notification_levels`` on "Scouting and Crop
Protection Settings", one row per crop x type. A crop x type with no row uses
``DEFAULTS`` (nothing needs seeding). A row has the same shape either way, see
``DEFAULT_ROW``. Clock-related values are in the farms' zone (Africa/Nairobi).

The pure helpers (``window``, ``slot_cfg``, ``due``) need no site.
"""
from __future__ import annotations

import calendar
import json
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

EAT = ZoneInfo("Africa/Nairobi")
SETTINGS = "Scouting and Crop Protection Settings"
CHILD = "SCP Notification Level"
TABLE_FIELD = "notification_levels"
LAST_SENT_FIELD = "notification_last_sent"

#: type key -> label, in the order the settings grid shows them.
TYPES = {
    "reentry_cleared": "Safe to re-enter",
    "lab_confirmation": "Lab confirmation requests",
    "sprayed": "Sprayed",
    "condensation": "Condensation risk",
    "pest_photo": "Pest and disease photos",
    "unidentified_photo": "Unidentified pest photos",
    "zero_tolerance": "Zero tolerance finds",
    "per_ha_alert": "Per-hectare alerts",
    "threshold_alert": "Threshold alerts",
}
LEVELS = ["instant", "hourly", "daily", "weekly", "monthly"]
SUMMARY_LEVELS = LEVELS[1:]
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
#: An hourly send is due once this long has passed (a tick a little early still counts).
HOURLY_MIN_GAP = timedelta(minutes=55)

DEFAULT_ROW = {
    "instant": 0,
    "hourly": 0,
    "daily": 0, "daily_time": "18:00",
    "weekly": 0, "weekly_day": "Monday", "weekly_time": "07:00",
    "monthly": 0, "monthly_day": "1", "monthly_time": "07:00",
    "email": 1, "text": 0, "whatsapp": 0,
}

_OVERRIDES = {
    "reentry_cleared": {"instant": 1},
    "lab_confirmation": {"instant": 1},
    "sprayed": {"daily": 1, "daily_time": "18:00"},
    "condensation": {"hourly": 1},
    "pest_photo": {"daily": 1, "daily_time": "17:00"},
    "unidentified_photo": {"daily": 1, "daily_time": "17:00"},
    "zero_tolerance": {"instant": 1},
    "per_ha_alert": {"weekly": 1, "weekly_day": "Monday", "weekly_time": "07:00"},
    "threshold_alert": {"weekly": 1, "weekly_day": "Monday", "weekly_time": "07:00"},
}
DEFAULTS = {k: {**DEFAULT_ROW, **_OVERRIDES[k]} for k in TYPES}

CHECKS = ("instant", "hourly", "daily", "weekly", "monthly", "email", "text", "whatsapp")


# ── normalising a row ───────────────────────────────────────────────────────


def parse_time(value, fallback="08:00") -> str:
    """'HH:MM' from a str, a ``time`` or a ``timedelta`` (what a Time column returns)."""
    for v in (value, fallback):
        try:
            if isinstance(v, timedelta):
                secs = int(v.total_seconds())
                h, m = secs // 3600 % 24, secs // 60 % 60
            elif isinstance(v, time):
                h, m = v.hour, v.minute
            else:
                h, m = (int(x) for x in str(v).strip().split(":")[:2])
            if 0 <= h < 24 and 0 <= m < 60:
                return f"{h:02d}:{m:02d}"
        except Exception:
            pass
    return "08:00"


def clean_day_of_month(value, fallback="1") -> str:
    """'1'..'28' or 'last'; anything else takes ``fallback``."""
    v = str(value if value is not None else "").strip().lower()
    if v == "last":
        return "last"
    try:
        n = int(v)
        if 1 <= n <= 28:
            return str(n)
    except ValueError:
        pass
    return fallback if fallback in ("last",) or str(fallback).isdigit() else "1"


def normalise(row: dict, ntype: str, crop: str = "") -> dict:
    """A complete row from whatever was stored; blanks and junk take the type's default."""
    base = DEFAULTS.get(ntype, DEFAULT_ROW)
    row = row or {}
    out = {"crop": crop or row.get("crop") or "", "notification_type": ntype}
    for k in CHECKS:
        v = row.get(k)
        out[k] = base[k] if v is None or v == "" else (1 if v in (1, True, "1", "true", "True") else 0)
    for k in ("daily_time", "weekly_time", "monthly_time"):
        out[k] = parse_time(row.get(k) or base[k], base[k])
    wd = row.get("weekly_day")
    out["weekly_day"] = wd if wd in DAYS else base["weekly_day"]
    out["monthly_day"] = clean_day_of_month(row.get("monthly_day") or base["monthly_day"], base["monthly_day"])
    return out


def default_row(crop: str, ntype: str) -> dict:
    return normalise({}, ntype, crop)


# ── settings ────────────────────────────────────────────────────────────────


def _stored() -> dict:
    import frappe

    if not frappe.db.table_exists(CHILD):
        return {}
    rows = frappe.get_all(
        CHILD,
        filters={"parent": SETTINGS, "parenttype": SETTINGS, "parentfield": TABLE_FIELD},
        fields=["crop", "notification_type", *CHECKS, "daily_time", "weekly_day", "weekly_time",
                "monthly_day", "monthly_time"],
        order_by="idx asc",
        limit_page_length=0,
    )
    return {(r["crop"], r["notification_type"]): r for r in rows if r.get("crop")}


def resolve(crop, ntype) -> dict:
    """The saved row for crop x type, or the default; always the full row shape."""
    stored = _stored().get((crop, ntype))
    return normalise(stored, ntype, crop) if stored else default_row(crop, ntype)


def rows_for(crop) -> list[dict]:
    """Every type for ``crop``, saved rows first choice, defaults filling the rest, in TYPES order."""
    stored = _stored()
    return [
        normalise(stored.get((crop, t)), t, crop) if (crop, t) in stored else default_row(crop, t)
        for t in TYPES
    ]


def configured_crops() -> list[str]:
    """Crops with at least one saved row (the dispatcher also walks event crops)."""
    return sorted({c for c, _t in _stored()})


# ── pure window helpers ─────────────────────────────────────────────────────


def _month_back(d: datetime) -> datetime:
    y, m = (d.year, d.month - 1) if d.month > 1 else (d.year - 1, 12)
    return d.replace(year=y, month=m, day=min(d.day, calendar.monthrange(y, m)[1]))


def period_start(level: str, now: datetime) -> datetime:
    """One period before ``now``: where the first send of a level starts looking."""
    if level == "hourly":
        return now - timedelta(hours=1)
    if level == "daily":
        return now - timedelta(days=1)
    if level == "weekly":
        return now - timedelta(days=7)
    if level == "monthly":
        return _month_back(now)
    raise ValueError(f"no window for level {level!r}")


def window(level: str, last_sent: datetime | None, now: datetime) -> tuple[datetime, datetime]:
    """(start, end) of the events a summary covers: since the last send of this level
    for this crop x type, or one period back for the first send. Ends at ``now``. A
    clock that ran backwards (or a last send in the future) falls back to a period."""
    if last_sent is not None and last_sent.tzinfo is None:
        last_sent = last_sent.replace(tzinfo=now.tzinfo)
    start = last_sent if last_sent and last_sent < now else period_start(level, now)
    return start, now


def slot_cfg(row: dict, level: str) -> dict | None:
    """The row's level as a ``reports.schedule`` config (so ``is_due`` is reused, not
    re-implemented). None for hourly/instant or a level that is not ticked. 'last' is a
    31st, which ``is_send_date`` already lands on a short month's last day."""
    if not row.get(level):
        return None
    if level == "daily":
        return {"enabled": 1, "frequency": "Daily", "time": row["daily_time"], "weekdays": DAYS[:1],
                "interval_days": 1, "month_day": 1}
    if level == "weekly":
        return {"enabled": 1, "frequency": "Weekly", "time": row["weekly_time"],
                "weekdays": [row["weekly_day"]], "interval_days": 1, "month_day": 1}
    if level == "monthly":
        md = 31 if row["monthly_day"] == "last" else int(row["monthly_day"])
        return {"enabled": 1, "frequency": "Monthly", "time": row["monthly_time"],
                "weekdays": DAYS[:1], "interval_days": 1, "month_day": md}
    return None


def due(row: dict, level: str, last_sent: datetime | None, now: datetime) -> bool:
    """Is this level's summary due now for this row? ``now`` is aware, EAT."""
    if not row.get(level) or not row.get("email"):
        return False
    if level == "hourly":
        if last_sent is None:
            return True
        last = last_sent if last_sent.tzinfo else last_sent.replace(tzinfo=now.tzinfo)
        return now - last >= HOURLY_MIN_GAP
    from upande_scp.serverscripts.reports.schedule import is_due

    return is_due(slot_cfg(row, level), last_sent, now)


def parse_last_sent(raw) -> dict:
    """``notification_last_sent`` JSON -> {"crop|type|level": aware datetime}."""
    try:
        data = json.loads(raw) if isinstance(raw, str) and raw.strip() else (raw or {})
    except Exception:
        return {}
    out = {}
    for k, v in (data or {}).items():
        try:
            d = datetime.fromisoformat(v)
            out[k] = d if d.tzinfo else d.replace(tzinfo=EAT)
        except Exception:
            pass
    return out


def slot_key(crop, ntype, level) -> str:
    return f"{crop}|{ntype}|{level}"
