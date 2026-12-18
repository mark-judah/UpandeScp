"""Zero tolerance: a pest or disease that must never go unnoticed or unverified.

A manager ticks **Zero tolerance** on a crop's Pest Filter / Disease Filter row
(Settings -> Zero tolerance tab). That one flag means:

* Any find at all counts: a pest row with a count above zero, or any disease row.
  The per-hectare threshold (the old ``0.01`` stand-in for "any") plays no part.
* The find must carry a photo. The scout app will not save the observation
  without one, and the server refuses an entry that says it has none.
* The photo goes to the managers at once, in an email that carries it, so the
  find is verified before anyone reacts (Zero Tolerance Alert + the
  ``zero_tolerance`` notice, Instant by default).

It sits beside, not inside, the Pest Confirmation Rule: that is a per-pest rule a
manager writes for the lab check and holds the entry as a draft until verified.
Zero tolerance never holds an entry back, because a count that is not recorded
cannot be acted on. It reuses the confirmation machinery's photo lookup
(``confirmation._photos_of``) and the pest-mail rendering and audience.

THE PHOTO TRAVELS SEPARATELY from the entry (``mobile/pest_image``), so the entry
cannot hold it. The handset therefore *declares* its photos on the entry:

``photo_subjects``  the pests/diseases it holds a photo for, on this entry.
``zt_enforced``     the zero-tolerance names the handset was enforcing when it
                    captured (the set it was served with its observations).

OFFLINE. The handset blocks the save without a photo even offline, so a queued
entry from a current app always declares one and the photo uploads when it can.
The server refuses only a find the handset *knew* was zero tolerance
(``zt_enforced``) yet declared no photo for. It never discards a real detection
otherwise: an entry from an older app (no declaration at all), or naming a pest
the manager flagged after the handset last synced, is accepted and the alert
waits ``GRACE_MINUTES`` for a photo, then goes out marked "no photo, verify on
site". A photo that arrives later sends a follow-up with the picture.
"""
from __future__ import annotations

import frappe
from frappe import _
from frappe.utils import add_to_date, cint, escape_html, now_datetime

DOCTYPE = "Zero Tolerance Alert"
FLAG = "zero_tolerance"
NOTICE = "zero_tolerance"

AWAITING = "Awaiting photo"
WITH_PHOTO = "Sent with photo"
WITHOUT_PHOTO = "Sent without photo"

#: How long an alert waits for the photo before going out without one.
GRACE_MINUTES = 10
SWEEP_LIMIT = 50

PEST, DISEASE = "Pest", "Disease"
_KINDS = ((PEST, "Pest Filter", "pest"), (DISEASE, "Disease Filter", "disease"))
_WRITE_ROLES = {"System Manager", "Administrator", "SCP General Manager"}

REFUSED_MESSAGE = "A photo is required for {names}: zero tolerance. Take a photo and save again."


# -- the flag --------------------------------------------------------------------


def flagged(crop) -> dict:
    """``{"pest": {names}, "disease": {names}}`` marked zero tolerance for ``crop``."""
    out = {"pest": set(), "disease": set()}
    if not crop:
        return out
    for kind, doctype, col in _KINDS:
        if not frappe.db.has_column(doctype, FLAG):
            continue
        out[kind.lower()] = {
            r for r in frappe.get_all(
                doctype, filters={"crop_scouted": crop, FLAG: 1}, pluck=col, limit_page_length=0
            ) if r
        }
    return out


def payload(crop) -> dict:
    """The ``capture.zero_tolerance`` block the handset reads with its observations."""
    f = flagged(crop)
    return {"pests": sorted(f["pest"]), "diseases": sorted(f["disease"])}


def crop_of(doc) -> str | None:
    """The crop an entry belongs to: its own field, else its house's."""
    if doc.get("crop_scouted"):
        return doc.crop_scouted
    from upande_scp.serverscripts.common import crop_catalog

    return crop_catalog.crop_for_greenhouse(doc.get("greenhouse") or doc.get("block"))


def requires_photo(entry, subject) -> bool:
    """Is ``subject`` zero tolerance for the crop of this saved entry?"""
    row = frappe.db.get_value("Scouting Entry", entry, ["crop_scouted", "greenhouse", "block"], as_dict=True)
    if not row:
        return False
    crop = row.crop_scouted
    if not crop:
        from upande_scp.serverscripts.common import crop_catalog

        crop = crop_catalog.crop_for_greenhouse(row.greenhouse or row.block)
    marked = flagged(crop)
    return subject in marked["pest"] or subject in marked["disease"]


# -- finds -----------------------------------------------------------------------


def finds_of(doc, crop=None) -> list:
    """``[{"kind", "subject", "stage", "count"}]``: this entry's zero-tolerance finds,
    one per subject and stage however many plant sections reported it. An
    evaluator's entries carry no duty."""
    if doc.get("is_evaluation"):
        return []
    crop = crop or crop_of(doc)
    marked = flagged(crop)
    if not (marked["pest"] or marked["disease"]):
        return []
    seen, out = set(), []

    def take(kind, subject, stage, count):
        key = (kind, subject, stage or "")
        if key not in seen:
            seen.add(key)
            out.append({"kind": kind, "subject": subject, "stage": stage or "", "count": count})

    for r in doc.get("pests_scouting_entry") or []:
        if r.pest in marked["pest"] and (r.count or 0) > 0:
            take(PEST, r.pest, r.stage, r.count)
    for r in doc.get("diseases_scouting_entry") or []:
        if r.disease in marked["disease"]:
            take(DISEASE, r.disease, r.stage, None)
    return out


def _names(value):
    """A list of names from what the handset sent, or None when it sent nothing."""
    if value is None:
        return None
    if isinstance(value, str):
        value = frappe.parse_json(value) if value.strip() else []
    return {str(v).strip() for v in value or [] if str(v or "").strip()}


def refusal(doc, entry_data, crop=None) -> str | None:
    """The message refusing this entry, or None to accept it (see the module note
    for the offline policy)."""
    declared = _names((entry_data or {}).get("photo_subjects"))
    enforced = _names((entry_data or {}).get("zt_enforced"))
    if declared is None or enforced is None:
        return None  # an older handset: accepted, alerted without a photo after the grace
    missing = sorted({f["subject"] for f in finds_of(doc, crop)
                      if f["subject"] in enforced and f["subject"] not in declared})
    return _(REFUSED_MESSAGE).format(names=", ".join(missing)) if missing else None


# -- alerts ----------------------------------------------------------------------


def alert_key(entry, kind, subject, stage) -> str:
    return "|".join((entry, kind, subject, stage or ""))[:140]


def register(doc, crop=None) -> list:
    """Open one alert per find on a saved entry (``Awaiting photo``); names in order.
    Idempotent: a find already registered is left alone."""
    crop = crop or crop_of(doc)
    place = doc.get("greenhouse") or doc.get("block") or ""
    scout = frappe.db.get_value("Employee", doc.scouts_name, "employee_name") if doc.get("scouts_name") else ""
    names = []
    for f in finds_of(doc, crop):
        key = alert_key(doc.name, f["kind"], f["subject"], f["stage"])
        if frappe.db.exists(DOCTYPE, {"alert_key": key}):
            continue
        alert = frappe.get_doc({
            "doctype": DOCTYPE, "alert_key": key, "status": AWAITING, "scouting_entry": doc.name,
            "crop": crop, "kind": f["kind"], "observation": f["subject"], "stage": f["stage"] or None,
            "count": f["count"], "warehouse": place, "scout": scout or doc.get("scouts_name") or "",
        })
        try:
            alert.insert(ignore_permissions=True)
        except frappe.DuplicateEntryError:
            continue
        names.append(alert.name)
    return names


def _photos(alert) -> list:
    from upande_scp.serverscripts.scouting import confirmation, pest_mail

    return pest_mail.embeddable_urls(
        alert.scouting_entry, confirmation._photos_of(alert.scouting_entry, alert.observation, alert.stage or None)
    )


def _message(alert, place, photos, followup) -> tuple[str, str]:
    from upande_scp.serverscripts.scouting import pest_mail as M

    label = alert.observation + (f" ({alert.stage})" if alert.stage else "")
    where = M._where(place) or escape_html(alert.warehouse or "the field")
    count = alert.count
    rows = [
        ("Zero tolerance", escape_html(label)),
        ("Count", escape_html(str(int(count) if float(count).is_integer() else count)) if count else ""),
        ("Where", where),
        ("Scout", escape_html(alert.scout or "")),
        ("Captured", escape_html(f"{place.get('date_of_capture') or ''} {place.get('time_of_capture') or ''}".strip())),
        ("Scouting Entry", escape_html(alert.scouting_entry)),
        ("Photo", "Attached below." if photos else "<b>None attached.</b> Verify on site before acting."),
    ]
    link = M.app_link(place.get("crop_scouted") or alert.crop, "gallery")
    foot = f"Confirm it, then contain it. <a href='{link}'>Open the gallery</a>"
    prefix = "Photo received" if followup else "ZERO TOLERANCE"
    title = f"{prefix}: {label} in {alert.warehouse or alert.scouting_entry}"
    heading = f"{label} found in {M._where(place) or 'the field'}" if not followup else f"Photo of {label}"
    return title, M._card(heading, rows, foot, M.photo_strip(photos))


def send(alert, photos=None, followup=False) -> bool:
    """Mail one alert (with its photos when there are some) and record what went out.
    True when it was handled; an alert with nobody to tell is marked so it does not repeat."""
    from upande_scp.serverscripts.scouting import pest_mail as M

    photos = _photos(alert) if photos is None else photos
    place = M.place_of(alert.scouting_entry)
    recipients = M.recipients_for(place.get("warehouse"))
    title, message = _message(alert, place, photos, followup)

    def _now():
        M._send(recipients, title, message, None, place, (DOCTYPE, alert.name))

    result = M._record(
        NOTICE, place, alert.scouting_entry, title, (DOCTYPE, alert.name), recipients,
        {"subject": alert.observation, "stage": alert.stage or "", "count": alert.count,
         "photos": len(photos), "images": photos, "scout": alert.scout or "", "followup": followup},
        _now if recipients else None,
    )
    if not recipients:
        frappe.logger("scouting").warning("zero tolerance %s: nobody to tell for %s", alert.name, place.get("warehouse"))
    alert.db_set({
        "status": WITH_PHOTO if photos else WITHOUT_PHOTO,
        "photo": photos[0] if photos else None,
        "sent_on": now_datetime(),
        "recipients": ", ".join(recipients),
    }, update_modified=False)
    return bool(result.get("instant_sent")) or not recipients


def on_photo(entry, subject) -> int:
    """A photo landed on ``entry`` for ``subject``: send the alert that was waiting
    for it (or the follow-up to one that went out without). Returns how many went."""
    sent = 0
    for name in frappe.get_all(
        DOCTYPE, filters={"scouting_entry": entry, "observation": subject, "status": ["in", [AWAITING, WITHOUT_PHOTO]]},
        pluck="name",
    ):
        alert = frappe.get_doc(DOCTYPE, name)
        photos = _photos(alert)
        if not photos:
            continue
        send(alert, photos, followup=alert.status == WITHOUT_PHOTO)
        sent += 1
    return sent


def sweep(now=None) -> dict:
    """Scheduled (every few minutes): an alert still waiting for its photo after
    ``GRACE_MINUTES`` goes out without one, so a find is never lost to a lost upload."""
    cutoff = add_to_date(now or now_datetime(), minutes=-GRACE_MINUTES)
    sent = 0
    for name in frappe.get_all(
        DOCTYPE, filters={"status": AWAITING, "creation": ["<=", cutoff]}, pluck="name",
        order_by="creation", limit_page_length=SWEEP_LIMIT,
    ):
        try:
            alert = frappe.get_doc(DOCTYPE, name)
            photos = _photos(alert)
            send(alert, photos)
            sent += 1
        except Exception:
            frappe.log_error(frappe.get_traceback(), f"zero tolerance alert: {name}")
        frappe.db.commit()
    return {"sent": sent}


# -- the settings tab ------------------------------------------------------------


def _check_write_perm():
    if not (_WRITE_ROLES & set(frappe.get_roles(frappe.session.user) or [])):
        frappe.throw(_("You need a Spray Plan settings role to edit zero tolerance."), frappe.PermissionError)


@frappe.whitelist()
def get_zero_tolerance_settings(crop=None) -> dict:
    """Per crop (just ``crop`` when given, the route crop of the settings page), its
    pests and diseases with the zero-tolerance flag, plus the per-pest confirmation
    rules (read-only here: they are edited on their desk form)."""
    from upande_scp.serverscripts.common import crop_catalog

    only = crop_catalog.resolve_crop(crop) if crop else None
    crops: dict = {}
    for kind, doctype, col in _KINDS:
        if not frappe.db.has_column(doctype, FLAG):
            continue
        for r in frappe.get_all(
            doctype, fields=["name", "crop_scouted", col, FLAG], order_by=f"crop_scouted asc, {col} asc",
            filters={"crop_scouted": only} if only else None, limit_page_length=0,
        ):
            if not (r.crop_scouted and r.get(col)):
                continue
            slot = crops.setdefault(r.crop_scouted, {"crop": r.crop_scouted, "pests": [], "diseases": []})
            slot["pests" if kind == PEST else "diseases"].append(
                {"row": r.name, "name": r.get(col), "zero_tolerance": cint(r.get(FLAG))}
            )
    rules = frappe.get_all(
        "Pest Confirmation Rule", fields=["pest", "enabled", "photo_required", "lab_required"],
        order_by="pest asc", limit_page_length=0,
    )
    return {"crops": [crops[c] for c in sorted(crops)], "confirmation_rules": [
        {"pest": r.pest, "enabled": cint(r.enabled), "photo_required": cint(r.photo_required),
         "lab_required": cint(r.lab_required)} for r in rules]}


@frappe.whitelist()
def save_zero_tolerance_settings(changes) -> dict:
    """``changes``: ``[{"kind": "pest"|"disease", "row": <filter name>, "zero_tolerance": 0|1}]``.
    Saves through the document so the observation caches are refreshed."""
    _check_write_perm()
    if isinstance(changes, str):
        changes = frappe.parse_json(changes)
    by_kind = {k.lower(): (d, c) for k, d, c in _KINDS}
    updated = 0
    for ch in changes or []:
        doctype = (by_kind.get(str(ch.get("kind") or "").lower()) or (None,))[0]
        if not doctype or not ch.get("row") or not frappe.db.exists(doctype, ch["row"]):
            frappe.throw(_("Unknown row in the zero tolerance changes."), frappe.ValidationError)
        value = 1 if cint(ch.get("zero_tolerance")) else 0
        if cint(frappe.db.get_value(doctype, ch["row"], FLAG)) == value:
            continue
        doc = frappe.get_doc(doctype, ch["row"])
        doc.set(FLAG, value)
        doc.save(ignore_permissions=True)
        updated += 1
    return {"ok": True, "updated": updated}
