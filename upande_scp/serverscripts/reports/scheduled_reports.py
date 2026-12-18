"""Per-company, per-crop scheduled reports: one registry, one schedule doctype.

The older ``schedule.py`` dispatcher runs each report email once, for everyone on
the ``SCP Reports`` list. This is its general sibling: a ``SCP Report Schedule`` row
says "send report X, for crop C, to the people of company Y, on this cadence", so a
roses report goes to the roses company's people and never to the avocado team.

**Registering a report.** A report is a ``register(key, label, deliver, ...)`` call.
``deliver(company, crop, farms, ref_date)`` returns ``{"subject", "html",
"attachments": [{"fname", "fcontent"}]}`` (or ``None`` when there is nothing to
send). Built-ins register where they live (``risk/report.py``); another app or module
adds its own by listing a dotted path to a zero-argument function in the
``scp_scheduled_reports`` hook, which should call ``register``.

**Who.** ``recipients`` resolves a schedule to email addresses: active Employees of
the company holding one of the schedule's roles, plus (when ``include_farm_rosters``)
people on the report farms' rosters and holders of the farm's own manager role. Every
one of them must also be allowed the crop (``crop_scope.allowed_crops``), and the farms
are the company's farms that grow the crop, so the audience follows the data. Extra
users named on the schedule are added as they are.

**When.** Cadence is the dispatcher's (``schedule.normalise`` / ``is_due``, EAT clock,
15-minute tick, 2-hour grace). A claim on ``last_sent`` makes a second worker send
nothing twice. A weekly report covers the last complete ISO week (Monday to Sunday) before the send.
"""
from __future__ import annotations

from datetime import datetime, timedelta

import frappe

from upande_scp.serverscripts.common import crop_scope
from upande_scp.serverscripts.reports import schedule as SCH
from upande_scp.serverscripts.reports.report_sender import report_sender

DOCTYPE = "SCP Report Schedule"
DEFAULT_CADENCE = {"frequency": "Weekly", "weekdays": ["Monday"], "time": "07:00"}
MANAGER_ROLES = {"SCP General Manager", "System Manager", "Administrator"}

REGISTRY: dict[str, dict] = {}
_loaded = False


def register(key, label, deliver, description="", available=None, default=None):
    """Add a report to the schedule picker. ``available(crop) -> bool`` limits the crops
    it is offered for (default: all)."""
    REGISTRY[key] = {
        "key": key, "label": label, "description": description, "deliver": deliver,
        "available": available or (lambda crop: True), "default": default or DEFAULT_CADENCE,
    }


def registry() -> dict[str, dict]:
    global _loaded
    if not _loaded:
        _loaded = True
        from upande_scp.serverscripts.risk import report as _risk  # noqa: F401  (registers itself)

        for path in frappe.get_hooks("scp_scheduled_reports") or []:
            try:
                frappe.get_attr(path)()
            except Exception:
                frappe.log_error(frappe.get_traceback(), f"scheduled reports: {path}")
    return REGISTRY


def validate_schedule(doc) -> None:
    """Controller hook: a known report for a crop it fits, farms of this company, a clean cadence."""
    reg = registry().get(doc.report)
    if not reg:
        frappe.throw(f"Unknown report {doc.report}.")
    if not reg["available"](doc.crop):
        frappe.throw(f"{reg['label']} is not set up for {doc.crop}.")
    for r in doc.farms:
        if frappe.db.get_value("Farm", r.farm, "company") != doc.company:
            frappe.throw(f"{r.farm} does not belong to {doc.company}.")
    cfg = cadence(doc)
    doc.frequency, doc.interval_days, doc.month_day = cfg["frequency"], cfg["interval_days"], cfg["month_day"]
    doc.weekdays = ", ".join(cfg["weekdays"])
    doc.send_time = cfg["time"]
    seen = set()
    for r in doc.roles:
        if r.role in seen:
            frappe.throw(f"{r.role} is listed twice.")
        seen.add(r.role)
    clash = frappe.db.exists(
        DOCTYPE, {"company": doc.company, "crop": doc.crop, "report": doc.report, "name": ["!=", doc.name or ""]}
    )
    if clash:
        frappe.throw(f"{doc.company} already has a {reg['label']} schedule for {doc.crop}: {clash}.")


# ── cadence ─────────────────────────────────────────────────────────────────


def cadence(doc) -> dict:
    """The doc's schedule as the dispatcher's normalised config."""
    reg = REGISTRY.get(doc.report) or {}
    days = [d.strip() for d in (doc.weekdays or "").split(",") if d.strip()]
    return SCH.normalise(
        {"enabled": doc.enabled, "frequency": doc.frequency, "weekdays": days, "time": doc.send_time,
         "interval_days": doc.interval_days, "month_day": doc.month_day},
        reg.get("default") or DEFAULT_CADENCE,
    )


# ── scope ───────────────────────────────────────────────────────────────────


def report_farms(company, crop, only=None) -> list[str]:
    """The company's farms that grow the crop (optionally narrowed to ``only``)."""
    grown = crop_scope.farms_for_crop(crop) or set()
    farms = frappe.get_all("Farm", filters={"company": company}, pluck="name", order_by="name asc",
                           limit_page_length=0)
    farms = [f for f in farms if f in grown]
    return [f for f in farms if f in set(only)] if only else farms


def _clean_email(user) -> str | None:
    enabled, email = frappe.db.get_value("User", user, ["enabled", "email"]) or (0, None)
    addr = (email or user or "").strip()
    return addr if enabled and "@" in addr and user not in ("Administrator", "Guest") else None


def recipients(company, crop, roles=(), farms=(), include_rosters=True, extra_users=()) -> list[str]:
    """Email addresses for a company + crop schedule (see the module docstring). Sorted, unique."""
    farms = list(farms)
    staff = frappe.get_all(
        "Employee", filters={"company": company, "status": "Active", "user_id": ["is", "set"]},
        pluck="user_id", limit_page_length=0,
    )
    staff = set(staff)
    chosen: set[str] = set()
    role_names = set(roles)
    if include_rosters:
        role_names |= {f"Farm Manager {f}" for f in farms}
        for child in crop_scope.ROSTER_FIELDS.values():
            if frappe.db.table_exists(child) and farms:
                chosen |= set(frappe.get_all(child, filters={"parenttype": "Farm", "parent": ["in", farms]},
                                             pluck="user", limit_page_length=0))
    if role_names and staff:
        chosen |= set(frappe.get_all("Has Role", filters={"parenttype": "User", "parent": ["in", list(staff)],
                                                          "role": ["in", list(role_names)]},
                                     pluck="parent", limit_page_length=0))
    out = set()
    for user in chosen & staff:
        allowed = crop_scope.allowed_crops(user)
        if allowed is not None and crop not in allowed:
            continue
        addr = _clean_email(user)
        if addr:
            out.add(addr)
    for user in extra_users:
        addr = _clean_email(user)
        if addr:
            out.add(addr)
    return sorted(out)


def doc_recipients(doc) -> list[str]:
    return recipients(
        doc.company, doc.crop, [r.role for r in doc.roles],
        report_farms(doc.company, doc.crop, [r.farm for r in doc.farms]),
        bool(doc.include_farm_rosters), [r.user for r in doc.extra_users],
    )


# ── sending ─────────────────────────────────────────────────────────────────


def send(name, ref_date=None, only_to=None) -> dict:
    """Send one schedule's report now. ``only_to`` mails that address alone (a test)."""
    doc = frappe.get_doc(DOCTYPE, name)
    reg = registry().get(doc.report)
    if not reg:
        return {"sent": False, "reason": "unknown report"}
    ref_date = ref_date or datetime.now(SCH.EAT).date()
    farms = report_farms(doc.company, doc.crop, [r.farm for r in doc.farms])
    if not farms:
        return {"sent": False, "reason": f"{doc.company} has no farm growing {doc.crop}"}
    to = [only_to] if only_to else doc_recipients(doc)
    if not to:
        return {"sent": False, "reason": "no recipients"}
    payload = reg["deliver"](doc.company, doc.crop, farms, ref_date)
    if not payload:
        return {"sent": False, "reason": "nothing to report"}
    subject = ("[Test] " if only_to else "") + payload["subject"]
    frappe.sendmail(recipients=to, subject=subject, message=payload["html"],
                    attachments=payload.get("attachments") or [], sender=report_sender(doc.company))
    return {"sent": True, "recipients": to, "farms": farms}


def _claim(name, now) -> bool:
    """Lock the schedule row, re-check due against the fresh stamp, stamp and commit."""
    row = frappe.db.sql(f"SELECT last_sent FROM `tab{DOCTYPE}` WHERE name=%s FOR UPDATE", name)
    last = row[0][0] if row else None
    doc = frappe.get_doc(DOCTYPE, name)
    registry()
    if not SCH.is_due(cadence(doc), last, now):
        frappe.db.rollback()
        return False
    frappe.db.set_value(DOCTYPE, name, "last_sent", now.replace(tzinfo=None), update_modified=False)
    frappe.db.commit()
    return True


def run_due(now: datetime | None = None) -> list[str]:
    """Scheduler entry (the 15-minute dispatcher calls it): send each schedule that is due."""
    now = (now or datetime.now(SCH.EAT)).astimezone(SCH.EAT)
    sent = []
    registry()
    for name in frappe.get_all(DOCTYPE, filters={"enabled": 1}, pluck="name", limit_page_length=0):
        try:
            doc = frappe.get_doc(DOCTYPE, name)
            last = SCH._local(frappe.utils.get_datetime(doc.last_sent), now.tzinfo) if doc.last_sent else None
            if not SCH.is_due(cadence(doc), last, now) or not _claim(name, now):
                continue
            res = send(name, ref_date=now.date())
            frappe.db.commit()
            if res.get("sent"):
                sent.append(f"{doc.report}:{doc.company}:{doc.crop}")
        except Exception:
            frappe.db.rollback()
            frappe.log_error(frappe.get_traceback(), f"scheduled report: {name}")
    return sent


# ── API for the Settings tab ────────────────────────────────────────────────


def _may_manage():
    if not set(frappe.get_roles(frappe.session.user)) & MANAGER_ROLES:
        frappe.throw("Not permitted.", frappe.PermissionError)


def _summary(doc) -> dict:
    cfg = cadence(doc)
    now = datetime.now(SCH.EAT)
    last = SCH._local(frappe.utils.get_datetime(doc.last_sent), SCH.EAT) if doc.last_sent else None
    nxt = SCH.next_send(cfg, last, now) if doc.enabled else None
    reg = REGISTRY.get(doc.report) or {}
    return {
        "name": doc.name, "company": doc.company, "crop": doc.crop, "report": doc.report,
        "report_label": reg.get("label") or doc.report, "enabled": int(doc.enabled or 0),
        "frequency": cfg["frequency"], "weekdays": cfg["weekdays"], "time": cfg["time"],
        "interval_days": cfg["interval_days"], "month_day": cfg["month_day"],
        "roles": [r.role for r in doc.roles], "farms": [r.farm for r in doc.farms],
        "include_farm_rosters": int(doc.include_farm_rosters or 0),
        "extra_users": [r.user for r in doc.extra_users],
        "last_sent": doc.last_sent and str(doc.last_sent), "next_send": nxt.isoformat() if nxt else None,
    }


@frappe.whitelist()
def schedule_options() -> dict:
    """What the Settings tab offers: companies, crops with their farms, reports, roles."""
    _may_manage()
    reg = registry()
    crops = frappe.get_all("Crop Scouted", pluck="name", order_by="name asc")
    companies = frappe.get_all("Company", pluck="name", order_by="name asc")
    grid = {c: {k: report_farms(c, k) for k in crops} for c in companies}
    return {
        "companies": companies,
        "crops": [k for k in crops if not k.startswith("_Test")],
        "farms": {c: {k: v for k, v in per.items() if v} for c, per in grid.items()},
        "reports": [
            {"key": r["key"], "label": r["label"], "description": r["description"],
             "crops": [k for k in crops if r["available"](k)]}
            for r in reg.values()
        ],
        "roles": frappe.get_all("Role", filters={"disabled": 0, "name": ["like", "SCP %"]}, pluck="name",
                                order_by="name asc"),
    }


@frappe.whitelist()
def list_schedules() -> list[dict]:
    _may_manage()
    registry()
    return [_summary(frappe.get_doc(DOCTYPE, n))
            for n in frappe.get_all(DOCTYPE, pluck="name", order_by="company asc, crop asc, report asc")]


@frappe.whitelist()
def save_schedule(data) -> dict:
    """Create or update a schedule from the tab's payload (a dict or its JSON)."""
    _may_manage()
    import json

    d = json.loads(data) if isinstance(data, str) else dict(data)
    registry()
    name = d.get("name")
    doc = frappe.get_doc(DOCTYPE, name) if name and frappe.db.exists(DOCTYPE, name) else frappe.new_doc(DOCTYPE)
    for k in ("company", "crop", "report"):
        if not name or not frappe.db.exists(DOCTYPE, name):
            doc.set(k, d.get(k))
    doc.enabled = 1 if d.get("enabled") in (1, True, "1") else 0
    doc.frequency = d.get("frequency") or "Weekly"
    doc.weekdays = ", ".join(d.get("weekdays") or []) if isinstance(d.get("weekdays"), list) else (d.get("weekdays") or "Monday")
    doc.interval_days, doc.month_day = d.get("interval_days") or 2, d.get("month_day") or 1
    doc.send_time = d.get("time") or d.get("send_time") or "07:00"
    doc.include_farm_rosters = 1 if d.get("include_farm_rosters") in (1, True, "1") else 0
    doc.set("roles", [{"role": r} for r in dict.fromkeys(d.get("roles") or [])])
    doc.set("farms", [{"farm": f} for f in dict.fromkeys(d.get("farms") or [])])
    doc.set("extra_users", [{"user": u} for u in dict.fromkeys(d.get("extra_users") or [])])
    doc.save()
    return _summary(doc)


@frappe.whitelist()
def delete_schedule(name: str) -> bool:
    _may_manage()
    frappe.delete_doc(DOCTYPE, name)
    return True


@frappe.whitelist()
def preview_recipients(company: str, crop: str, roles=None, farms=None, include_farm_rosters=1, extra_users=None) -> dict:
    """Who a schedule with these settings would reach (nothing is sent)."""
    _may_manage()
    import json

    def lst(v):
        return json.loads(v) if isinstance(v, str) and v.strip().startswith("[") else (v or [])

    fs = report_farms(company, crop, lst(farms))
    to = recipients(company, crop, lst(roles), fs, str(include_farm_rosters) in ("1", "True", "true"), lst(extra_users))
    return {"farms": fs, "recipients": to}


@frappe.whitelist()
def send_schedule_test(name: str) -> dict:
    """Mail one schedule's report to the signed-in user only."""
    _may_manage()
    email = frappe.db.get_value("User", frappe.session.user, "email") or frappe.session.user
    if "@" not in (email or ""):
        frappe.throw("Your user has no email address to send the test to.")
    return send(name, only_to=email)


@frappe.whitelist()
def send_schedule_now(name: str) -> dict:
    """Send one schedule's report to its real recipients now (outside its cadence)."""
    _may_manage()
    return send(name)
