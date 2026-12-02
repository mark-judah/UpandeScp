"""Minimal scoutable structure for a new site that never ran the setup wizard.

NEVER RUNS AUTOMATICALLY. Nothing in hooks, patches or migrate calls this. An
operator runs it once, by hand, on a site that needs it:

    bench --site <site> execute upande_scp.serverscripts.setup.seed_site.run \\
        --kwargs '{"company": "Acme Farms", "farm": "Acme Main", "greenhouse": "GH 01"}'

Two jobs:

1. Fill what the ERPNext setup wizard would have made. A site created without
   it is barer than it looks and each gap only surfaces when something trips on
   it: creating a Company fails on a missing "Transit" warehouse type, creating
   an Employee fails on a missing Gender, and with ``language`` unset Frappe's
   own get_locale_value raises UnboundLocalError instead of falling back, so any
   code path that formats a date blows up.
2. Build the minimum a farm needs to be scouted: company, farm, greenhouse
   warehouse, ``beds`` beds and ``zones`` zones per bed.

PLACEHOLDER GEOMETRY. With ``placeholder_geometry=True`` each zone gets a short
synthetic line placed in the open South Pacific (about 5S 150W), a thousand
miles from any land, so it can never overlap or be mistaken for a real farm's
survey. It exists so the scouting flow has something to resolve against until
real survey data arrives, and so that a wrong GPS-derived zone is obvious rather
than plausible. Pair it with Scouting settings -> Zone from -> "Scout's pick,
checked by GPS" for a farm whose beds were never surveyed. With
``placeholder_geometry=False`` zones are created with no geometry at all.

IDEMPOTENT. Every step checks before it writes; re-running reports what already
existed and creates only what is missing.
"""

import json

import frappe

# Open ocean, mid South Pacific.
PLACEHOLDER_LAT = -5.0
PLACEHOLDER_LON = -150.0
# ~11 m per 0.0001 degree: one column every ~11 m, each a ~22 m line.
COLUMN_STEP_DEG = 0.0001
BED_STEP_DEG = 0.001

WAREHOUSE_TYPES = ("Transit", "Greenhouse", "Stores")
GENDERS = ("Male", "Female", "Other")
FARM_TYPES = ("Has Greenhouses", "Has Beds", "Has Zones")


def _ensure(doctype, name, fieldname, made, **extra):
    """Insert `doctype` named `name` unless it exists; record what happened."""
    if frappe.db.exists(doctype, name):
        return False
    doc = frappe.new_doc(doctype)
    doc.set(fieldname, name)
    for k, v in extra.items():
        doc.set(k, v)
    doc.insert(ignore_permissions=True)
    made.append(f"{doctype}: {name}")
    return True


def fill_setup_wizard_gaps(country="Kenya", currency="KES", time_zone="Africa/Nairobi"):
    """Warehouse types, Genders and the System Settings the wizard fills.

    Only fills what is unset, so a site that did run the wizard is untouched.
    Returns the list of records created."""
    made = []
    for wt in WAREHOUSE_TYPES:
        if frappe.db.exists("DocType", "Warehouse Type"):
            _ensure("Warehouse Type", wt, "name", made)
    for g in GENDERS:
        if frappe.db.exists("DocType", "Gender"):
            _ensure("Gender", g, "gender", made)

    settings = frappe.get_single("System Settings")
    changed = []
    for field, value in (
        ("language", "en"), ("country", country), ("currency", currency),
        ("time_zone", time_zone), ("date_format", "dd-mm-yyyy"),
        ("time_format", "HH:mm:ss"),
    ):
        if settings.meta.get_field(field) and not settings.get(field):
            settings.set(field, value)
            changed.append(field)
    if changed:
        settings.flags.ignore_mandatory = True
        settings.save(ignore_permissions=True)
        frappe.clear_cache()
        made.append("System Settings: " + ", ".join(changed))
    return made


def _default_abbr(company):
    words = [w for w in company.replace("-", " ").split() if w]
    return ("".join(w[0] for w in words) or company[:3]).upper()[:5]


def _zone_geojson(bed_index, zone_index):
    lon = PLACEHOLDER_LON + (zone_index - 1) * COLUMN_STEP_DEG
    lat = PLACEHOLDER_LAT + (bed_index - 1) * BED_STEP_DEG
    return json.dumps({
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature", "properties": {},
            "geometry": {"type": "LineString", "coordinates": [
                [lon, lat - COLUMN_STEP_DEG], [lon, lat + COLUMN_STEP_DEG]]},
        }],
    })


def run(company, farm, greenhouse, beds=1, zones=10, placeholder_geometry=True,
        abbr=None, country="Kenya", currency="KES", time_zone="Africa/Nairobi",
        commit=True):
    """Seed one company / farm / greenhouse with `beds` beds of `zones` zones.

    Returns a dict of what exists afterwards and a ``created`` list of what this
    call actually made (empty on a re-run)."""
    frappe.set_user("Administrator")
    beds, zones = int(beds), int(zones)
    abbr = abbr or _default_abbr(company)
    out = {}
    created = []

    created += fill_setup_wizard_gaps(country, currency, time_zone)

    # --- company ---------------------------------------------------------
    if not frappe.db.exists("Company", company):
        frappe.get_doc({
            "doctype": "Company", "company_name": company, "abbr": abbr,
            "default_currency": currency, "country": country,
        }).insert(ignore_permissions=True)
        created.append(f"Company: {company}")
    abbr = frappe.db.get_value("Company", company, "abbr")
    out["company"] = company

    # --- farm (owned by the core app; Warehouse.custom_farm points at it) ---
    if frappe.db.exists("DocType", "Farm"):
        if not frappe.db.exists("Farm", farm):
            f = frappe.new_doc("Farm")
            for field, value in (("farm_name", farm), ("company", company),
                                 ("abbreviation", abbr)):
                if f.meta.get_field(field):
                    f.set(field, value)
            if f.meta.get_field("farm_type"):
                for ft in FARM_TYPES:
                    if frappe.db.exists("Farm Type", ft):
                        f.append("farm_type", {"farm_type": ft})
            f.insert(ignore_permissions=True)
            created.append(f"Farm: {farm}")
        out["farm"] = farm
    else:
        out["farm"] = "(Farm doctype not installed)"

    # --- greenhouse warehouse ---------------------------------------------
    wh_name = f"{greenhouse} - {abbr}"
    if not frappe.db.exists("Warehouse", wh_name):
        w = frappe.new_doc("Warehouse")
        w.warehouse_name = greenhouse
        w.company = company
        if w.meta.get_field("warehouse_type") and frappe.db.exists("Warehouse Type", "Greenhouse"):
            w.warehouse_type = "Greenhouse"
        if w.meta.get_field("custom_farm") and frappe.db.exists("Farm", farm):
            w.custom_farm = farm
        w.insert(ignore_permissions=True)
        created.append(f"Warehouse: {wh_name}")
    out["greenhouse"] = wh_name

    # --- beds and zones ----------------------------------------------------
    bed_names, zone_count = [], 0
    for b in range(1, beds + 1):
        bed = frappe.db.get_value(
            "Bed", {"greenhouse": wh_name, "bed": b, "unit_type": "Bed"}, "name")
        if not bed:
            bd = frappe.new_doc("Bed")
            bd.greenhouse = wh_name
            bd.unit_type = "Bed"
            bd.bed = b
            if bd.meta.get_field("farm") and frappe.db.exists("Farm", farm):
                bd.farm = farm
            bd.insert(ignore_permissions=True)
            bed = bd.name
            created.append(f"Bed: {bed}")
        bed_names.append(bed)

        for z in range(1, zones + 1):
            if frappe.db.exists("Zone", {"bed": bed, "zone": z}):
                zone_count += 1
                continue
            zd = frappe.new_doc("Zone")
            zd.bed = bed
            zd.zone = z
            zd.greenhouse = wh_name
            if zd.meta.get_field("farm") and frappe.db.exists("Farm", farm):
                zd.farm = farm
            if placeholder_geometry:
                zd.geojson = _zone_geojson(b, z)
            zd.insert(ignore_permissions=True)
            zone_count += 1
            created.append(f"Zone: {zd.name}")

    out["beds"] = bed_names
    out["zones"] = zone_count
    out["placeholder_geometry"] = bool(placeholder_geometry)
    out["created"] = created
    if commit:
        frappe.db.commit()
    return out
