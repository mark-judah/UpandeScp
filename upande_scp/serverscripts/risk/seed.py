"""Seed the Rose FCM risk profile from the farm's "GH Risk Profiling" sheet.

The sheet's 12 parameters (14 rows: GH status integrity is a, b, c), its criteria
weights and its bands become one ``SCP Risk Profile`` row set, so the list is data a
manager can edit. Idempotent: an existing profile is left exactly as it is.

Nothing is looked up by a pest's or disease's *name*: the target pest is the Pest
whose scientific name is the false codling moth's, the crown gall disease the Plant
Disease with Agrobacterium tumefaciens as its scientific name that has the most
scouting entries.
"""
from __future__ import annotations

import frappe

PROFILE_NAME = "Rose FCM Risk Profile"
FCM_SCIENTIFIC = "Thaumatotibia leucotreta"
CROWN_GALL_SCIENTIFIC = "Agrobacterium tumefaciens"

INTEGRITY = "GH status integrity"
LOCATION_LABEL = ("GH location: proximity to plant debris sites, shrubs, fruit trees, alternative crop hosts, "
                  "security lights, high ground elevation")

#: (code, label, group, source, weight, hint) straight from the sheet; threshold 1 throughout.
SHEET = [
    ("doors", "Doors status & functionality", INTEGRITY, "Manual", 7, "1 if any door is damaged, missing or does not close."),
    ("porch_curtains_nets", "Porch, side curtains, side nets, halfmoon, quarter moon, skirting", INTEGRITY, "Manual", 7,
     "1 if any of these is torn, loose or open."),
    ("roof", "Roof", INTEGRITY, "Manual", 5, "1 if the roof has holes or tears."),
    ("fcm_trap_outside", "FCM trap catches (outside)", "", "Trap catches, outdoor", 1, ""),
    ("fcm_trap_inside", "FCM trap catches (inside)", "", "Trap catches, indoor", 1, ""),
    ("fcm_scouting", "FCM scouting incidences: detection", "", "Scouting incidence", 7, ""),
    ("crown_gall", "Agrobacteria: crown gall threshold", "", "Disease incidence", 1, ""),
    ("location", LOCATION_LABEL, "", "Manual", 5, "1 if the greenhouse is exposed to any of these."),
    ("fcm_spray_interval", "FCM spray programme intervals: once a week", "", "Spray interval", 1, ""),
    ("helicoverpa_intake", "Helicoverpa incidence: detection at intake", "", "Manual", 1, "1 if found at intake."),
    ("fcm_harvest", "FCM incidence: detection at harvest", "", "Manual", 7, "1 if found at harvest."),
    ("intake_qc", "Intake QC rejections: FCM detection", "", "Manual", 7, "1 if stems were rejected at intake for FCM."),
    ("grading_qc", "Grading & FG QC rejections: FCM", "", "Manual", 7, "1 if stems were rejected at grading or finished goods for FCM."),
    ("airport", "Airport rejection on FCM detection", "", "Manual", 7, "1 if a consignment was rejected at the airport for FCM."),
]


def _fcm_pest():
    return frappe.db.get_value("Pest", {"scientific_name": FCM_SCIENTIFIC}, "name")


def _crown_gall():
    rows = frappe.get_all("Plant Disease", filters={"scientific_name": CROWN_GALL_SCIENTIFIC}, pluck="name")
    if not rows:
        return None
    if len(rows) == 1:
        return rows[0]
    counts = dict(frappe.db.sql(
        """SELECT disease, COUNT(*) FROM `tabDiseases Scouting Entry` WHERE disease IN %s GROUP BY disease""",
        (tuple(rows),)))
    return max(rows, key=lambda d: counts.get(d, 0))


def seed_profile(crop: str = "Rose") -> str | None:
    """Create the sheet's profile for ``crop`` if it does not exist. Returns its name when created."""
    if not frappe.db.exists("Crop Scouted", crop) or frappe.db.exists("SCP Risk Profile", PROFILE_NAME):
        return None
    pest, disease = _fcm_pest(), _crown_gall()
    doc = frappe.new_doc("SCP Risk Profile")
    doc.update({
        "profile_name": PROFILE_NAME, "crop": crop, "enabled": 1, "report_title": "Greenhouse FCM Risk Profiling",
        "target_pest": pest, "band_basis": "Points", "low_max": 3, "medium_max": 6,
    })
    for code, label, group, source, weight, hint in SHEET:
        if source == "Disease incidence" and not disease:
            source = "Manual"
        if source != "Manual" and source != "Disease incidence" and not pest:
            source = "Manual"
        doc.append("parameters", {
            "code": code, "label": label, "group_label": group, "source": source, "weight": weight,
            "threshold": 1, "disease": disease if source == "Disease incidence" else None,
            "interval_days": 7, "hint": hint,
        })
    doc.insert(ignore_permissions=True)
    return doc.name
