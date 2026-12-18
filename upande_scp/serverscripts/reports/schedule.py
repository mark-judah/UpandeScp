"""One schedule for every configurable SCP report email.

A single scheduler entry (``dispatch``, every 15 minutes) replaces the per-report
crons. For each report in ``REPORTS`` it reads the GM's choice from Scouting and
Crop Protection Settings (``report_email_schedule``, JSON): on/off, frequency
(Daily / Weekly / Every N days / Monthly), weekday(s), day of month, send time.
When the slot is due and not yet sent it claims it and runs the report's sender.

Clock: the farms' clock, Africa/Nairobi (EAT), whatever the site time zone is, the
same convention as the alert digest and the daily progress email.

Defaults reproduce the schedule the crons had, so nothing changes until the GM
edits a row. The "is it due" decision is pure (``is_due``) and tested on its own.

Idempotency: ``report_email_last_sent`` (JSON, hidden) stores the local time each
report was last sent. ``dispatch`` locks that row, re-checks, stamps it and commits
*before* sending, so a second worker, a double run or a restart sends nothing twice.
A slot is honoured for ``GRACE`` after its time (a missed tick or a restart still
sends); beyond that the day is skipped rather than sending hours late.
"""
from __future__ import annotations

import calendar
import json
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import frappe

EAT = ZoneInfo("Africa/Nairobi")
SETTINGS = "Scouting and Crop Protection Settings"
SCHEDULE_FIELD = "report_email_schedule"
LAST_SENT_FIELD = "report_email_last_sent"

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
FREQUENCIES = ["Daily", "Weekly", "Every N days", "Monthly"]
GRACE = timedelta(hours=2)
NS = "upande_scp.serverscripts.reports"

# key -> default schedule (what the crons did, in EAT) and the function the dispatcher runs.
# "today": the sender takes the local date; "force": it has its own legacy weekday gate
# that the dispatcher has already replaced.
REPORTS = {
    "daily_scouting": {
        "default": {"frequency": "Daily", "time": "17:00"},
        "run": f"{NS}.send_daily_scouting_report.send_daily_scouting_report",
    },
    "weekly_trap": {
        "default": {"frequency": "Weekly", "weekdays": ["Monday"], "time": "08:00"},
        "run": f"{NS}.send_weekly_trap_report.send_weekly_trap_report",
    },
    "weekly_coverage": {
        "default": {"frequency": "Weekly", "weekdays": ["Monday"], "time": "08:00"},
        "run": f"{NS}.send_weekly_coverage_report.send_weekly_coverage_report",
    },
    "block_weekly": {
        "default": {"frequency": "Weekly", "weekdays": ["Monday"], "time": "07:00"},
        "run": f"{NS}.block_weekly_email.send_weekly_block_report",
        "today": True,
    },
    "spray_records": {
        "default": {"frequency": "Weekly", "weekdays": ["Monday"], "time": "07:30"},
        "run": f"{NS}.spray_records_email.send_weekly_spray_records",
        "today": True,
        "force": True,
        "legacy": "spray_records",
    },
    "avocado_scout": {
        "default": {"frequency": "Weekly", "weekdays": ["Monday"], "time": "07:30"},
        "run": f"{NS}.avocado_scout_email.send_weekly_avocado_scouts",
        "today": True,
        "force": True,
        "legacy": "avocado_scout",
    },
    "fcm_weekly": {
        "default": {"frequency": "Weekly", "weekdays": ["Tuesday"], "time": "08:00"},
        "run": f"{NS}.send_fcm_weekly_excel_report.send_fcm_weekly_excel_report",
    },
}


# ── pure logic ──────────────────────────────────────────────────────────────


def parse_time(value, fallback="08:00") -> time:
    """'HH:MM' (or 'HH:MM:SS') to a time; anything unreadable becomes ``fallback``."""
    for v in (value, fallback):
        try:
            h, m = str(v).strip().split(":")[:2]
            h, m = int(h), int(m)
            if 0 <= h < 24 and 0 <= m < 60:
                return time(h, m)
        except Exception:
            pass
    return time(8, 0)


def normalise(cfg, default) -> dict:
    """A clean, complete schedule row from whatever was stored; blanks take ``default``."""
    cfg = cfg if isinstance(cfg, dict) else {}
    out = {}
    raw = cfg.get("enabled", default.get("enabled", 1))
    out["enabled"] = 1 if raw in (1, True, "1", "true", "True") else 0
    freq = cfg.get("frequency") or default.get("frequency") or "Weekly"
    out["frequency"] = freq if freq in FREQUENCIES else default.get("frequency", "Weekly")
    days = cfg.get("weekdays")
    if isinstance(days, str):
        days = [days]
    days = [d for d in DAYS if d in (days or [])] or list(default.get("weekdays") or ["Monday"])
    out["weekdays"] = days
    t = parse_time(cfg.get("time"), default.get("time", "08:00"))
    out["time"] = f"{t.hour:02d}:{t.minute:02d}"
    try:
        n = int(cfg.get("interval_days") or default.get("interval_days") or 2)
    except (TypeError, ValueError):
        n = 2
    out["interval_days"] = min(max(n, 1), 365)
    try:
        d = int(cfg.get("month_day") or default.get("month_day") or 1)
    except (TypeError, ValueError):
        d = 1
    out["month_day"] = min(max(d, 1), 31)
    return out


def is_send_date(cfg, day: date, last_sent_date: date | None = None) -> bool:
    """Is ``day`` one the schedule sends on? (Monthly: a 31st lands on a short month's last day.)"""
    freq = cfg["frequency"]
    if freq == "Daily":
        return True
    if freq == "Weekly":
        return DAYS[day.weekday()] in cfg["weekdays"]
    if freq == "Every N days":
        return last_sent_date is None or (day - last_sent_date).days >= cfg["interval_days"]
    if freq == "Monthly":
        return day.day == min(cfg["month_day"], calendar.monthrange(day.year, day.month)[1])
    return False


def _local(dt: datetime | None, tz) -> datetime | None:
    if dt is None:
        return None
    return dt.astimezone(tz) if dt.tzinfo else dt.replace(tzinfo=tz)


def is_due(cfg, last_sent: datetime | None, now: datetime) -> bool:
    """Should this report go out now? ``now`` is aware, in the farms' zone.

    Due when today is a send date, the send time has passed by no more than GRACE, and
    the report has not already gone out today (so editing the time after a send never
    sends a second one). A naive ``last_sent`` is read as local time.
    """
    if not cfg.get("enabled"):
        return False
    last = _local(last_sent, now.tzinfo)
    today = now.date()
    if last and last.date() == today:
        return False
    if not is_send_date(cfg, today, last.date() if last else None):
        return False
    slot = datetime.combine(today, parse_time(cfg["time"]), tzinfo=now.tzinfo)
    return slot <= now < slot + GRACE


def next_send(cfg, last_sent, now: datetime) -> datetime | None:
    """The next slot still to come (for the settings page). None when off."""
    if not cfg.get("enabled"):
        return None
    at = parse_time(cfg["time"])
    last = _local(last_sent, now.tzinfo)
    for i in range(0, 400):
        d = now.date() + timedelta(days=i)
        slot = datetime.combine(d, at, tzinfo=now.tzinfo)
        if slot <= now:
            continue
        if last and last.date() == d:
            continue
        if is_send_date(cfg, d, last.date() if last else None):
            return slot
    return None


# ── settings storage ────────────────────────────────────────────────────────


def _loads(raw) -> dict:
    try:
        v = json.loads(raw) if isinstance(raw, str) and raw.strip() else raw
    except Exception:
        return {}
    return v if isinstance(v, dict) else {}


def _legacy(key) -> dict:
    """The pre-dispatcher on/off and weekday of the two emails that had them."""
    prefix = REPORTS[key].get("legacy")
    if not prefix:
        return {}
    en = frappe.db.get_single_value(SETTINGS, f"{prefix}_email_enabled")
    day = frappe.db.get_single_value(SETTINGS, f"{prefix}_email_day")
    out = {}
    if en is not None and str(en) != "":
        out["enabled"] = 1 if int(en) else 0
    if day in DAYS:
        out["weekdays"] = [day]
    return out


def read_schedule() -> dict:
    """Every report's resolved schedule: stored row, else legacy fields, else the default."""
    stored = _loads(frappe.db.get_single_value(SETTINGS, SCHEDULE_FIELD))
    out = {}
    for key, spec in REPORTS.items():
        row = stored.get(key)
        if row is None:
            row = {**spec["default"], **_legacy(key)}
        out[key] = normalise(row, spec["default"])
    return out


def clean_schedule(payload) -> dict:
    """Validated schedule to store from the settings page payload (unknown keys dropped)."""
    payload = _loads(payload)
    return {k: normalise(payload.get(k), REPORTS[k]["default"]) for k in REPORTS}


def read_last_sent() -> dict:
    out = {}
    for k, v in _loads(frappe.db.get_single_value(SETTINGS, LAST_SENT_FIELD)).items():
        try:
            out[k] = datetime.fromisoformat(v)
        except Exception:
            pass
    return out


def schedule_bundle(now: datetime | None = None) -> dict:
    """What the settings page shows: each schedule plus when it last went and goes next."""
    now = (now or datetime.now(EAT)).astimezone(EAT)
    sched, last = read_schedule(), read_last_sent()
    return {
        "report_email_schedule": sched,
        "report_email_last_sent": {k: v.isoformat() for k, v in last.items()},
        "report_email_next": {
            k: (n.isoformat() if (n := next_send(sched[k], last.get(k), now)) else None) for k in sched
        },
    }


def stamp_claim(field, key, now: datetime, still_due) -> datetime | bool:
    """Lock the ``field`` JSON row of the settings, re-check ``still_due(last)`` against
    the freshly read stamp, stamp ``key`` with ``now`` and commit. Returns the previous
    stamp (or None for a first send) on success, False when someone beat us to it or it
    is no longer due. Shared by the report dispatcher and the notification summaries."""
    frappe.db.sql(
        "INSERT IGNORE INTO `tabSingles` (doctype, field, value) VALUES (%s, %s, %s)",
        (SETTINGS, field, "{}"),
    )
    row = frappe.db.sql(
        "SELECT value FROM `tabSingles` WHERE doctype=%s AND field=%s FOR UPDATE",
        (SETTINGS, field),
    )
    stamps = _loads(row[0][0] if row else "{}")
    try:
        last = datetime.fromisoformat(stamps[key]) if stamps.get(key) else None
    except Exception:
        last = None
    if not still_due(last):
        frappe.db.rollback()
        return False
    stamps[key] = now.isoformat()
    frappe.db.sql(
        "UPDATE `tabSingles` SET value=%s WHERE doctype=%s AND field=%s",
        (json.dumps(stamps), SETTINGS, field),
    )
    frappe.db.commit()
    return last


def _claim(key, now: datetime) -> bool:
    """Lock the last-sent row, re-check due, stamp and commit. False if someone beat us to it."""
    got = stamp_claim(LAST_SENT_FIELD, key, now, lambda last: is_due(read_schedule()[key], last, now))
    return got is not False


# ── the dispatcher ──────────────────────────────────────────────────────────


def dispatch(now: datetime | None = None) -> list:
    """Scheduler entry, every 15 minutes: send each report that is due."""
    now = (now or datetime.now(EAT)).astimezone(EAT)
    schedule = read_schedule()
    last = read_last_sent()
    sent = []
    for key, spec in REPORTS.items():
        if not is_due(schedule[key], last.get(key), now):
            continue
        if not _claim(key, now):
            continue
        try:
            kwargs = {}
            if spec.get("today"):
                kwargs["today"] = now.date()
            if spec.get("force"):
                kwargs["force"] = True
            frappe.get_attr(spec["run"])(**kwargs)
            frappe.db.commit()
            sent.append(key)
        except Exception:
            frappe.db.rollback()
            frappe.log_error(frappe.get_traceback(), f"report email: {key}")
    # Daily / weekly / monthly notification summaries ride the same tick.
    try:
        from upande_scp.serverscripts.notify import digest

        sent += [f"notify:{k}" for k in digest.run_slots(now)]
    except Exception:
        frappe.log_error(frappe.get_traceback(), "notification summaries")
    # Per-company, per-crop scheduled reports (SCP Report Schedule) ride the same tick.
    try:
        from upande_scp.serverscripts.reports import scheduled_reports

        sent += [f"scheduled:{k}" for k in scheduled_reports.run_due(now)]
    except Exception:
        frappe.log_error(frappe.get_traceback(), "scheduled reports")
    return sent


# ── "Send now" ──────────────────────────────────────────────────────────────


def _may_trigger():
    if not set(frappe.get_roles(frappe.session.user)) & {"SCP General Manager", "System Manager", "Administrator"}:
        frappe.throw("Not permitted.", frappe.PermissionError)


def _my_email() -> str:
    email = frappe.db.get_value("User", frappe.session.user, "email") or frappe.session.user
    if "@" not in (email or ""):
        frappe.throw("Your user has no email address to send the test to.")
    return email


def _mail_me(subject, html) -> dict:
    from upande_scp.serverscripts.reports.report_sender import report_sender

    to = _my_email()
    frappe.sendmail(recipients=[to], subject=f"[Test] {subject}", message=html, sender=report_sender())
    return {"sent": True, "to": to}


def _test_daily():
    from upande_scp.serverscripts.reports import send_daily_scouting_report as m

    d = frappe.utils.formatdate(frappe.utils.getdate(), "dd-MMM-yyyy")
    return _mail_me(f"Scouting & Crop Protection: Daily Summary ({d})", m.build_html())


def _test_trap():
    from upande_scp.serverscripts.reports import send_weekly_trap_report as m

    return _mail_me(m._subject(), m.build_html())


def _test_coverage():
    from upande_scp.serverscripts.reports import send_weekly_coverage_report as m

    data = m.collect()
    return _mail_me(m._subject(data), m.build_html(data=data))


def _test_block():
    from upande_scp.serverscripts.reports import block_weekly_email as m

    crops = m.block_crops()
    if not crops:
        frappe.throw("No block-grown crop is set up.")
    return m.send_test_weekly_block_email(crops[0])


def _test_spray():
    from upande_scp.serverscripts.reports import spray_records_email as m

    return m.send_test_spray_records_email()


def _test_avocado():
    from upande_scp.serverscripts.reports import avocado_scout_email as m

    return m.send_test_avocado_scout_email()


# FCM goes to KEPHIS-facing recipients with a per-farm workbook; no safe "to me only" test.
TESTERS = {
    "daily_scouting": _test_daily,
    "weekly_trap": _test_trap,
    "weekly_coverage": _test_coverage,
    "block_weekly": _test_block,
    "spray_records": _test_spray,
    "avocado_scout": _test_avocado,
}


@frappe.whitelist()
def send_report_test(key: str) -> dict:
    """Send one report to the signed-in user only (never to its real recipients)."""
    _may_trigger()
    fn = TESTERS.get(key)
    if key not in REPORTS:
        frappe.throw("Unknown report.")
    if not fn:
        frappe.throw("This report has no test send; use its own Send now on the Reports page.")
    return fn()
