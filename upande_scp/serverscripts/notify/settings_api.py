"""Whitelisted endpoints for the Notifications tab on the crop settings page.

``get_levels(crop)`` returns one row per notification type (saved rows, defaults
filling the rest); ``save_levels(crop, rows)`` validates and replaces that
crop's rows in the ``notification_levels`` table of "Scouting and Crop
Protection Settings", leaving other crops' rows alone. Managers only (the same
roles as the rest of the settings page).
"""
from __future__ import annotations

import json
import re

import frappe

from upande_scp.serverscripts.notify import levels as L
from upande_scp.serverscripts.spray_plan_creator.admin import _require_admin

_TIME = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
_TIMES = ("daily_time", "weekly_time", "monthly_time")


def _err(msg: str):
    frappe.throw(msg, title="Notifications")


def clean_rows(rows) -> list[dict]:
    """Validate what the page sent; return full, normalised rows for the known types.

    Raises through ``frappe.throw`` on an unknown type, a time that is not HH:MM,
    a weekday that is not a weekday name, or a day of month outside 1-28 / "last".
    A type missing from ``rows`` is left out (it keeps its default).
    """
    if isinstance(rows, str):
        rows = json.loads(rows or "[]")
    if not isinstance(rows, list):
        _err("Rows must be a list.")
    out, seen = [], set()
    for r in rows:
        if not isinstance(r, dict):
            _err("Each row must be an object.")
        ntype = r.get("notification_type")
        if ntype not in L.TYPES:
            _err(f"Unknown notification type: {ntype}")
        if ntype in seen:
            _err(f"{L.TYPES[ntype]} appears twice.")
        seen.add(ntype)
        for k in _TIMES:
            v = r.get(k)
            if v not in (None, "") and not _TIME.match(str(v)):
                _err(f"{k.replace('_', ' ').capitalize()} must be HH:MM (24 hour), not {v}.")
        wd = r.get("weekly_day")
        if wd not in (None, "") and wd not in L.DAYS:
            _err(f"Weekly day must be a weekday name, not {wd}.")
        md = r.get("monthly_day")
        if md not in (None, ""):
            s = str(md).strip().lower()
            if not (s == "last" or (s.isdigit() and 1 <= int(s) <= 28 and str(int(s)) == s)):
                _err('Monthly day must be 1 to 28, or "last".')
        out.append(L.normalise(r, ntype))
    return out


@frappe.whitelist()
def get_levels(crop: str) -> list[dict]:
    """One row per notification type for ``crop``, with the type's label."""
    _require_admin()
    crop = (crop or "").strip()
    if not crop:
        _err("Pick a crop.")
    return [{**r, "label": L.TYPES[r["notification_type"]]} for r in L.rows_for(crop)]


@frappe.whitelist()
def save_levels(crop: str, rows) -> list[dict]:
    """Replace ``crop``'s rows with the validated ``rows``; returns the saved grid."""
    _require_admin()
    crop = (crop or "").strip()
    if not crop:
        _err("Pick a crop.")
    cleaned = clean_rows(rows)

    doc = frappe.get_doc(L.SETTINGS)
    keep = [d for d in (doc.get(L.TABLE_FIELD) or []) if d.crop != crop]
    doc.set(L.TABLE_FIELD, keep)
    for r in cleaned:
        doc.append(L.TABLE_FIELD, {**r, "crop": crop})
    doc.save(ignore_permissions=True)
    return get_levels(crop)
