"""Manager emails that carry a scout's pest photos.

Two senders share the rendering and the audience:

* ``notify_observation_photos`` (scheduled): a scout photographed an identified
  pest or disease on a general observation. One email per entry, pest and stage,
  with every photo of it attached, sent a couple of minutes after the first photo
  landed so a scout's second and third picture ride along instead of each making
  an email.
* ``send_verification_request``: a scout recorded the lab check of a find that
  needs confirmation; the manager is asked to verify it.

The audience is the one the cumulative per-ha alert uses: enabled employees of
the farm's company holding a recipient role (``cumulative_per_ha.recipients_for_farm``).
"""
from __future__ import annotations

import frappe
from frappe.utils import add_to_date, escape_html, get_url, now_datetime

from upande_scp.serverscripts.reports.report_sender import company_of_warehouse, report_sender
from upande_scp.serverscripts.scouting import cumulative_per_ha

APP_PATH = "/scp_app"
#: A photo waits this long for its siblings before the email goes out.
SETTLE_MINUTES = 2
#: Most pictures attached to one email; the rest stay on the entry.
MAX_ATTACHMENTS = 6
#: Most observations mailed per scheduler tick, so a backlog cannot stall a worker.
BATCH_LIMIT = 40

FONT = "font-family:Poppins,Segoe UI,Arial,sans-serif"


def _slug(crop) -> str:
    return "-".join((crop or "roses").strip().lower().split()) or "roses"


def app_link(crop, view) -> str:
    return f"{get_url()}{APP_PATH}#/{_slug(crop)}/{view}"


def place_of(entry) -> dict:
    """Where an entry was made, plus the farm it belongs to."""
    row = frappe.db.get_value(
        "Scouting Entry", entry,
        ["greenhouse", "bed", "block", "row", "tree", "crop_scouted", "scouts_name",
         "date_of_capture", "time_of_capture", "owner"],
        as_dict=True,
    ) or {}
    warehouse = row.get("greenhouse") or row.get("block")
    row["warehouse"] = warehouse
    row["farm"] = frappe.db.get_value("Warehouse", warehouse, "custom_farm") if warehouse else None
    return row


def recipients_for(warehouse) -> list:
    if not warehouse:
        return []
    return cumulative_per_ha.recipients_for_block(warehouse)


def embeddable_urls(entry, urls) -> list:
    """The stored pictures behind ``urls`` that can sit inside an email body, newest last: a
    File on this site under /files or /private/files (Frappe swaps ``<img embed=...>`` for
    an inline image when the mail is built, so the photo shows in the message, not as an
    attachment)."""
    out = []
    for url in urls or []:
        if len(out) >= MAX_ATTACHMENTS:
            break
        if not url or not (url.startswith("/files/") or url.startswith("/private/files/")):
            continue
        try:
            if frappe.db.exists("File", {"file_url": url}):
                out.append(url)
        except Exception:
            continue
    return out


def photo_strip(urls) -> str:
    """The photos inline, two to a row, each one a link-free embedded image."""
    if not urls:
        return ""
    cells = [
        f"<td style='padding:4px;width:50%' valign='top'><img embed='{escape_html(u)}' alt='Scouting photo' "
        f"width='250' style='display:block;width:100%;max-width:250px;height:auto;border-radius:8px;"
        f"border:1px solid #e6e1d6'></td>"
        for u in urls
    ]
    rows = "".join("<tr>" + "".join(cells[i:i + 2]) + "</tr>" for i in range(0, len(cells), 2))
    return f"<table cellpadding='0' cellspacing='0' border='0' width='100%' style='margin-top:12px'>{rows}</table>"


def _card(title, rows, foot=None, photos="") -> str:
    body = "".join(
        f"<tr><td style='padding:4px 14px 4px 0;color:#6b6b6b'>{escape_html(k)}</td>"
        f"<td style='padding:4px 0;color:#14110f'>{v}</td></tr>"
        for k, v in rows if v
    )
    foot_html = f"<p style='margin:16px 0 0;color:#6b6b6b'>{foot}</p>" if foot else ""
    return (
        f"<div style='{FONT};max-width:560px;margin:0 auto;padding:20px;background:#faf8f3'>"
        f"<div style='background:#fff;border:1px solid #e6e1d6;border-radius:10px;padding:20px'>"
        f"<h2 style='margin:0 0 12px;font-size:17px;color:#14110f'>{escape_html(title)}</h2>"
        f"<table style='border-collapse:collapse;font-size:14px'>{body}</table>{photos}{foot_html}"
        f"</div></div>"
    )


def _where(place) -> str:
    bits = [place.get("greenhouse") or place.get("block"), place.get("bed") or place.get("row")]
    return escape_html(", ".join(b for b in bits if b))


def _send(recipients, subject, message, attachments, place, reference=None):
    from upande_scp.serverscripts.notify.photos import inline_images_for

    frappe.sendmail(
        recipients=recipients,
        subject=subject,
        message=message,
        attachments=attachments or None,
        inline_images=inline_images_for(message) or None,
        reference_doctype=reference[0] if reference else None,
        reference_name=reference[1] if reference else None,
        sender=report_sender(company_of_warehouse(place.get("warehouse"))),
    )


def _record(ntype, place, entry, title, ref, recipients, payload, send_instant) -> dict:
    """Log the notice under its crop (the entry's); send it now only if the crop ticks Instant."""
    from upande_scp.serverscripts.notify import events

    return events.record(
        ntype, events.crop_of_entry(entry), title=title, farm=place.get("farm"),
        company=company_of_warehouse(place.get("warehouse")),
        place=place.get("warehouse") or "", ref_doctype=ref[0], ref_name=ref[1],
        payload=payload, recipients=recipients, send_instant=send_instant,
    )


# -- general observation photo -------------------------------------------------


def observation_message(entry, place, subject, stage, count, caption, n_photos, urls=None) -> str:
    rows = [
        ("Observation", escape_html(subject) + (f" ({escape_html(stage)})" if stage else "")),
        ("Count", escape_html(str(int(count) if float(count).is_integer() else count)) if count is not None else ""),
        ("Where", _where(place)),
        ("Scout", escape_html(place.get("scouts_name") or "")),
        ("Captured", escape_html(f"{place.get('date_of_capture') or ''} {place.get('time_of_capture') or ''}".strip())),
        ("Scouting Entry", escape_html(entry)),
        ("Note", escape_html(caption or "")),
    ]
    link = app_link(place.get("crop_scouted"), "gallery")
    foot = f"<a href='{link}'>Open the gallery</a>"
    return _card(f"{subject} photographed in {_where(place) or 'the field'}", rows, foot, photo_strip(urls or []))


def _count_of(entry, subject, stage):
    """The count the scout recorded for this pest/disease on the entry, if any."""
    # Disease rows carry no count column; only pests are counted.
    for table, field in (("Pests Scouting Entry", "pest"),):
        rows = frappe.db.sql(
            f"SELECT `count`, IFNULL(`stage`, '') FROM `tab{table}` WHERE parent = %s AND `{field}` = %s",
            (entry, subject),
        )
        for count, row_stage in rows:
            if row_stage == (stage or ""):
                return count
        if rows:
            return rows[0][0]
    return None


def notify_observation_photos(now=None) -> dict:
    """Scheduled (every few minutes): mail every settled pest/disease photo group."""
    cutoff = add_to_date(now or now_datetime(), minutes=-SETTLE_MINUTES)
    rows = frappe.db.sql(
        """SELECT name, parent, image, caption, subject, IFNULL(stage, '') AS stage, creation
           FROM `tabScouting Entry Photo`
           WHERE notice = 'Pending' AND parenttype = 'Scouting Entry' AND creation <= %s
           ORDER BY creation LIMIT 500""",
        (cutoff,), as_dict=True,
    )
    groups = {}
    for r in rows:
        groups.setdefault((r.parent, r.subject, r.stage), []).append(r)
    sent = skipped = 0
    for (entry, subject, stage), photos in list(groups.items())[:BATCH_LIMIT]:
        names = [p.name for p in photos]
        try:
            place = place_of(entry)
            recipients = recipients_for(place.get("warehouse"))
            if not recipients:
                _mark(names, "Skipped")
                skipped += 1
                continue
            # Photos that arrived after this group was read ride along too.
            urls = [p.image for p in photos]
            caption = next((p.caption for p in photos if p.caption), "")
            images = embeddable_urls(entry, urls)
            if not images:
                _mark(names, "Skipped")
                skipped += 1
                continue
            count = _count_of(entry, subject, stage)
            label = subject + (f" ({stage})" if stage else "")
            title = f"{label} photographed: {place.get('warehouse') or entry}"
            message = observation_message(entry, place, subject, stage, count, caption, len(images), images)
            result = _record(
                "pest_photo", place, entry, title, ("Scouting Entry", entry), recipients,
                {"subject": subject, "stage": stage, "count": count, "caption": caption,
                 "photos": len(images), "images": images, "scout": place.get("scouts_name") or ""},
                lambda: _send(recipients, title, message, None, place, ("Scouting Entry", entry)),
            )
            # "Sent" is the once-only flag: the notice is logged (and mailed now when Instant is on).
            _mark(names, "Sent")
            sent += 1 if result.get("instant_sent") else 0
        except Exception:
            frappe.log_error(frappe.get_traceback(), f"pest photo email: {entry} / {subject}")
        frappe.db.commit()
    return {"sent": sent, "skipped": skipped}


def _mark(names, state):
    frappe.db.sql(
        "UPDATE `tabScouting Entry Photo` SET notice = %s WHERE name IN %s", (state, tuple(names))
    )


# -- verification request ------------------------------------------------------


def send_verification_request(doc, photo_urls) -> bool:
    """Ask the managers to verify a find the scout has checked. True when queued."""
    place = place_of(doc.scouting_entry)
    recipients = recipients_for(place.get("warehouse"))
    if not recipients:
        return False
    ticked = [c.feature for c in doc.features if c.present]
    unticked = [c.feature for c in doc.features if not c.present]
    label = doc.pest + (f" ({doc.stage})" if doc.stage else "")
    rows = [
        ("Reported", escape_html(label)),
        ("Where", _where(place)),
        ("Scout", escape_html(doc.scout_name or "")),
        ("Features present", escape_html(", ".join(ticked)) or "None ticked"),
        ("Not present", escape_html(", ".join(unticked))),
        ("Lab notes", escape_html(doc.lab_notes or "")),
        ("Scouting Entry", escape_html(doc.scouting_entry)),
    ]
    link = app_link(place.get("crop_scouted"), "confirmations")
    foot = f"Is this in fact {escape_html(doc.pest)}? <a href='{link}'>Verify or reject</a>"
    images = embeddable_urls(doc.scouting_entry, photo_urls)
    title = f"Verify {label}: {place.get('warehouse') or doc.scouting_entry}"
    card = _card(f"Please verify {label}", rows, foot, photo_strip(images))
    _record(
        "lab_confirmation", place, doc.scouting_entry, title, ("Pest Confirmation", doc.name), recipients,
        {"pest": doc.pest, "stage": doc.get("stage") or "", "scout": doc.get("scout_name") or "",
         "features_present": ticked, "lab_notes": doc.get("lab_notes") or "",
         "scouting_entry": doc.scouting_entry, "images": images},
        lambda: _send(recipients, title, card, None, place, ("Pest Confirmation", doc.name)),
    )
    return True
