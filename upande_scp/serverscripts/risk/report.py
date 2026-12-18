"""The greenhouse risk profile as an SCP report: downloads, the manual-scores screen, the scheduled email.

Whitelisted endpoints (the Reports page calls these):

* ``profiles`` / ``options``: profiles for a crop, the farms and weeks to pick from.
* ``download_xlsx`` / ``download_pdf``: the grid for company-scoped farms and an ISO week.
* ``manual_grid`` / ``save_manual``: the staff-entered parameters, greenhouses down, parameters across.
* ``email_report``: mail the grid to the signed-in user (a check before it goes on a schedule).

It registers itself with ``scheduled_reports`` as ``risk_profile`` so a company + crop
schedule can send it. Access: a user sees the farms ``crop_scope`` allows them.
"""
from __future__ import annotations

import frappe

from upande_scp.serverscripts.common import crop_scope
from upande_scp.serverscripts.reports import scheduled_reports as SR
from upande_scp.serverscripts.reports.report_sender import report_sender
from upande_scp.serverscripts.risk import data as D
from upande_scp.serverscripts.risk import render as R

KEY = "risk_profile"
EDIT_ROLES = {"SCP General Manager", "SCP Scouting User", "SCP Farm Manager", "System Manager", "Administrator"}


# ── scope ───────────────────────────────────────────────────────────────────


def _profile_for(crop, profile=None) -> str:
    names = D.profiles_for_crop(crop)
    if profile:
        if profile not in names:
            frappe.throw(f"{profile} is not an enabled risk profile for {crop}.")
        return profile
    if not names:
        frappe.throw(f"No risk profile is set up for {crop}.")
    return names[0]


def _check_farm(farm, crop):
    allowed = crop_scope.scoped_farms(crop)
    if allowed is not None and farm not in allowed:
        frappe.throw(f"{farm} is not a farm you can see for {crop}.", frappe.PermissionError)


def grids_for(crop, farms, year, week, profile=None) -> list[dict]:
    name = _profile_for(crop, profile)
    return [D.build_grid(name, f, int(year), int(week)) for f in farms]


def _farm_list(farm) -> list[str]:
    from upande_scp.serverscripts.common.place_filter import parse_names

    return parse_names(farm) if farm else []


# ── pickers ─────────────────────────────────────────────────────────────────


@frappe.whitelist()
def profiles(crop: str | None = None) -> list[dict]:
    out = []
    for n in D.profiles_for_crop(crop):
        p = D.get_profile(n)
        out.append({"name": n, "crop": p["crop"], "title": p["title"],
                    "manual": [x for x in p["parameters"] if x["source"] == D.SRC_MANUAL]})
    return out


@frappe.whitelist()
def options(crop: str) -> dict:
    """Farms (with their company) the user can see for the crop, and the recent weeks."""
    allowed = crop_scope.scoped_farms(crop)
    farms = crop_scope.farms_for_crop(crop) or set()
    if allowed is not None:
        farms &= allowed
    rows = frappe.get_all("Farm", filters={"name": ["in", list(farms)]}, fields=["name", "company"],
                          order_by="company asc, name asc", limit_page_length=0) if farms else []
    return {
        "farms": [{"farm": r.name, "company": r.company or ""} for r in rows],
        "companies": sorted({r.company for r in rows if r.company}),
        "weeks": D.week_options(),
        "default_week": "%d-W%02d" % D.previous_week(),
    }


# ── downloads ───────────────────────────────────────────────────────────────


def _grids_from_request(crop, farm, week, profile):
    farms = _farm_list(farm)
    if not farms:
        frappe.throw("Pick a farm.")
    for f in farms:
        _check_farm(f, crop)
    year, wk = D.parse_week(week)
    return grids_for(crop, farms, year, wk, profile), year, wk


def _fname(grids, ext) -> str:
    g = grids[0]
    farms = g["farm"] if len(grids) == 1 else f"{len(grids)} farms"
    return f"{g['profile']['title'].title().replace(' ', '')}_{farms.replace(' ', '')}_{g['year']}-W{g['week']:02d}.{ext}"


@frappe.whitelist()
def download_xlsx(crop: str, farm: str, week: str, profile: str | None = None):
    grids, _, _ = _grids_from_request(crop, farm, week, profile)
    frappe.local.response.filename = _fname(grids, "xlsx")
    frappe.local.response.filecontent = R.workbook_bytes(grids)
    frappe.local.response.type = "download"


@frappe.whitelist()
def download_pdf(crop: str, farm: str, week: str, profile: str | None = None):
    grids, _, _ = _grids_from_request(crop, farm, week, profile)
    frappe.local.response.filename = _fname(grids, "pdf")
    frappe.local.response.filecontent = R.pdf_bytes(grids)
    frappe.local.response.type = "download"


@frappe.whitelist()
def email_report(crop: str, farm: str, week: str, profile: str | None = None) -> dict:
    """Mail the report to the signed-in user."""
    grids, _, _ = _grids_from_request(crop, farm, week, profile)
    to = frappe.db.get_value("User", frappe.session.user, "email") or frappe.session.user
    if "@" not in (to or ""):
        frappe.throw("Your user has no email address.")
    payload = _payload(grids)
    frappe.sendmail(recipients=[to], subject=payload["subject"], message=payload["html"],
                    attachments=payload["attachments"], sender=report_sender(grids[0]["company"]))
    return {"sent": True, "to": to}


# ── manual scores ───────────────────────────────────────────────────────────


def _may_edit():
    if not set(frappe.get_roles(frappe.session.user)) & EDIT_ROLES:
        frappe.throw("Not permitted.", frappe.PermissionError)


@frappe.whitelist()
def manual_grid(crop: str, farm: str, week: str, profile: str | None = None) -> dict:
    """The staff-entered parameters for the week: greenhouses down, parameters across."""
    _check_farm(farm, crop)
    name = _profile_for(crop, profile)
    year, wk = D.parse_week(week)
    prof = D.get_profile(name)
    got = D.manual_scores(name, farm, year, wk)
    params = [p for p in prof["parameters"] if p["source"] == D.SRC_MANUAL]
    return {
        "profile": name, "farm": farm, "year": year, "week": wk,
        "parameters": [{"code": p["code"], "label": p["label"], "weight": p["weight"],
                        "threshold": p["threshold"], "hint": p["hint"]} for p in params],
        "greenhouses": [
            {"name": g["name"], "label": g["label"],
             "values": {p["code"]: (None if (g["name"], p["code"]) not in got else float(got[(g["name"], p["code"])].value or 0))
                        for p in params}}
            for g in D.greenhouses(farm)
        ],
    }


@frappe.whitelist()
def save_manual(crop: str, farm: str, week: str, scores, profile: str | None = None) -> dict:
    """Save entered values. ``scores`` is ``[{greenhouse, parameter, value}]``; a null value
    removes the entry (back to "not assessed")."""
    import json

    _may_edit()
    _check_farm(farm, crop)
    name = _profile_for(crop, profile)
    year, wk = D.parse_week(week)
    rows = json.loads(scores) if isinstance(scores, str) else scores
    codes = {p["code"] for p in D.get_profile(name)["parameters"] if p["source"] == D.SRC_MANUAL}
    houses = {g["name"] for g in D.greenhouses(farm)}
    saved = removed = 0
    for r in rows or []:
        gh, code, value = r.get("greenhouse"), r.get("parameter"), r.get("value")
        if gh not in houses or code not in codes:
            frappe.throw(f"{gh} / {code} is not part of this profile and farm.")
        existing = frappe.db.get_value(D.MANUAL, {"profile": name, "farm": farm, "greenhouse": gh, "iso_year": year,
                                                  "iso_week": wk, "parameter": code})
        if value is None or value == "":
            if existing:
                frappe.delete_doc(D.MANUAL, existing, ignore_permissions=True)
                removed += 1
            continue
        doc = frappe.get_doc(D.MANUAL, existing) if existing else frappe.new_doc(D.MANUAL)
        doc.update({"profile": name, "farm": farm, "greenhouse": gh, "iso_year": year, "iso_week": wk,
                    "parameter": code, "value": float(value), "note": r.get("note") or doc.get("note")})
        doc.save(ignore_permissions=True)
        saved += 1
    return {"saved": saved, "removed": removed}


# ── scheduled delivery ──────────────────────────────────────────────────────


def _payload(grids) -> dict:
    g = grids[0]
    farms = g["farm"] if len(grids) == 1 else f"{len(grids)} farms"
    return {
        "subject": f"{g['profile']['title'].title()}: {farms}, week {g['week']}",
        "html": R.email_html(grids),
        "attachments": [
            {"fname": _fname(grids, "xlsx"), "fcontent": R.workbook_bytes(grids)},
            {"fname": _fname(grids, "pdf"), "fcontent": R.pdf_bytes(grids)},
        ],
    }


def deliver(company, crop, farms, ref_date):
    """Scheduled delivery: the previous ISO week for the company's farms, one email."""
    names = D.profiles_for_crop(crop)
    if not names:
        return None
    year, wk = D.previous_week(ref_date)
    grids = [D.build_grid(names[0], f, year, wk) for f in farms]
    grids = [g for g in grids if g["greenhouses"]]
    return _payload(grids) if grids else None


SR.register(
    KEY, "Greenhouse risk profile",
    deliver,
    description="Per farm and week: each greenhouse scored on the profile's parameters (traps, scouting, spraying and the staff-entered checks), with its risk band.",
    available=lambda crop: bool(D.profiles_for_crop(crop)),
)
