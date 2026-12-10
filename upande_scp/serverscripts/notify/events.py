"""The notification event log: every notice SCP raises is written here once, then
sent instantly (if the crop's levels say so) and rolled up by ``digest``.

``record`` is the one call the senders make. It never raises: a failure to log is
reported and the sender carries on exactly as it did before this existed.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta

import frappe

from upande_scp.serverscripts.notify import levels

DOCTYPE = "SCP Notification Event"
RETENTION_DAYS = 400


def now_eat() -> datetime:
    """Naive wall-clock time on the farms' clock (what ``occurred_at`` stores)."""
    return datetime.now(levels.EAT).replace(tzinfo=None)


def dumps(value) -> str:
    return json.dumps(value, default=str, ensure_ascii=False)


def loads(raw, fallback):
    try:
        v = json.loads(raw) if isinstance(raw, str) and raw.strip() else raw
    except Exception:
        return fallback
    return v if isinstance(v, type(fallback)) else fallback


# ── crop resolution ─────────────────────────────────────────────────────────


def crops_for_houses(houses) -> list[str]:
    """The distinct crops of some houses/blocks, in order. A Work Order that sprayed
    houses of two crops records one event per crop."""
    from upande_scp.serverscripts.common import crop_catalog

    out: list[str] = []
    for h in houses or []:
        try:
            c = crop_catalog.crop_for_greenhouse(h)
        except Exception:
            c = None
        if c and c not in out:
            out.append(c)
    return out


def crop_of_entry(entry) -> str | None:
    """The crop of a Scouting Entry: its own field, else its house's crop."""
    if not entry:
        return None
    crop, gh, block = frappe.db.get_value("Scouting Entry", entry, ["crop_scouted", "greenhouse", "block"]) or (None, None, None)
    return crop or next(iter(crops_for_houses([gh or block])), None)


# ── recording ───────────────────────────────────────────────────────────────


def instant_wanted(crop, ntype) -> bool:
    row = levels.resolve(crop, ntype)
    return bool(row["instant"] and row["email"])


def record(
    ntype: str,
    crop: str | None,
    *,
    title: str,
    farm: str | None = None,
    company: str | None = None,
    place: str = "",
    ref_doctype: str | None = None,
    ref_name: str | None = None,
    payload: dict | None = None,
    recipients=None,
    occurred_at: datetime | None = None,
    send_instant=None,
) -> dict:
    """Write one event; send the sender's own instant email only when Instant is ticked
    for this crop x type.

    ``recipients``: the emails the instant would reach (stored, so summaries go to the
    same people). ``send_instant``: a no-argument callable that sends the existing
    email unchanged; it returns False for "nothing went out", anything else (None
    included) counts as sent, and an exception is logged and leaves ``instant_sent``
    at 0. Returns ``{"name", "instant", "instant_sent"}``.

    A notice with no resolvable crop cannot be filed under a crop, so it is sent as
    before rather than lost.
    """
    if ntype not in levels.TYPES:
        raise ValueError(f"unknown notification type {ntype!r}")
    recipients = sorted({r for r in (recipients or []) if r})
    out = {"name": None, "instant": False, "instant_sent": 0}
    if not crop:
        if send_instant:
            out["instant"] = True
            out["instant_sent"] = 1 if _run(send_instant, ntype) else 0
        return out
    name = None
    try:
        doc = frappe.get_doc({
            "doctype": DOCTYPE,
            "crop": crop, "farm": farm or None, "company": company or None,
            "notification_type": ntype,
            "occurred_at": occurred_at or now_eat(),
            "title": (title or "")[:140], "place": (place or "")[:140],
            "ref_doctype": ref_doctype, "ref_name": ref_name,
            "payload": dumps(payload or {}), "recipients": dumps(recipients),
        })
        doc.insert(ignore_permissions=True, ignore_links=True)
        name = doc.name
    except Exception:
        frappe.log_error(frappe.get_traceback(), f"notification event: {ntype}")
    out["name"] = name
    try:
        wanted = send_instant is not None and instant_wanted(crop, ntype)
    except Exception:
        frappe.log_error(frappe.get_traceback(), f"notification levels: {crop} / {ntype}")
        wanted = False
    if wanted:
        out["instant"] = True
        sent = _run(send_instant, ntype)
        out["instant_sent"] = 1 if sent else 0
        if sent and name:
            frappe.db.set_value(DOCTYPE, name, "instant_sent", 1, update_modified=False)
    return out


def _run(fn, ntype) -> bool:
    try:
        return fn() is not False
    except Exception:
        frappe.log_error(frappe.get_traceback(), f"notification instant send: {ntype}")
        return False


# ── reading ─────────────────────────────────────────────────────────────────


def events_between(crop, ntype, start: datetime, end: datetime) -> list[dict]:
    """Events of a crop x type with ``start < occurred_at <= end``, oldest first.
    ``start`` is the previous send, so it is exclusive."""
    rows = frappe.get_all(
        DOCTYPE,
        filters=[["crop", "=", crop], ["notification_type", "=", ntype],
                 ["occurred_at", ">", start], ["occurred_at", "<=", end]],
        fields=["name", "farm", "company", "place", "title", "occurred_at", "ref_doctype", "ref_name",
                "payload", "recipients", "instant_sent"],
        order_by="occurred_at asc, creation asc",
        limit_page_length=0,
    )
    for r in rows:
        r["payload"] = loads(r.get("payload"), {})
        r["recipients"] = loads(r.get("recipients"), [])
    return rows


def purge_old(now: datetime | None = None) -> int:
    """Weekly: delete events older than ``RETENTION_DAYS``."""
    cutoff = (now or now_eat()) - timedelta(days=RETENTION_DAYS)
    n = frappe.db.sql(f"SELECT COUNT(*) FROM `tab{DOCTYPE}` WHERE occurred_at < %s", (cutoff,))[0][0]
    frappe.db.sql(f"DELETE FROM `tab{DOCTYPE}` WHERE occurred_at < %s", (cutoff,))
    frappe.db.commit()
    return n


def emails_for_users(users) -> list[str]:
    """Addresses of enabled users (a user with no email falls back to the user id when
    it looks like an address)."""
    out: list[str] = []
    for u in users or []:
        enabled, email = frappe.db.get_value("User", u, ["enabled", "email"]) or (0, None)
        addr = (email or u or "").strip()
        if enabled and "@" in addr and addr not in out:
            out.append(addr)
    return out
