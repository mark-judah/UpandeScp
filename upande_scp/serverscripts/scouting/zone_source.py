"""Which side decides the zone of a scouting entry: GPS, or the scout.

Configured on Scouting and Crop Protection Settings -> Scouting -> "Zone of an
entry" (``zone_from``). The default, "GPS only", is the behaviour every site had
before the setting existed, so a site that never saved it is unchanged.

ABSENT MEANS THE DEFAULT. A Single with no ``tabSingles`` row for the field
reads as None, which must mean "GPS only", never "the scout decides".
"""

import frappe

SETTINGS = "Scouting and Crop Protection Settings"

GPS_ONLY = "GPS only"
SCOUT_PICK = "Scout's pick, checked by GPS"

#: Metres added to the fix's own accuracy before a chosen zone is called Far.
DEFAULT_TOLERANCE_M = 15.0


def _single(fieldname):
    try:
        return frappe.db.get_single_value(SETTINGS, fieldname)
    except Exception:
        return None


def _stored(fieldname):
    """The value as saved in tabSingles, or None when the field was never saved."""
    try:
        rows = frappe.db.sql(
            "select value from `tabSingles` where doctype=%s and field=%s",
            (SETTINGS, fieldname),
        )
    except Exception:
        return None
    return rows[0][0] if rows else None


def zone_from():
    """The configured mode; GPS_ONLY unless the setting says otherwise."""
    value = _single("zone_from")
    return SCOUT_PICK if value == SCOUT_PICK else GPS_ONLY


def scout_picks_zone():
    return zone_from() == SCOUT_PICK


def walk_enabled():
    """Does the handset let the scout pick the zone (the zone walk)? Only when the
    scout's pick decides the zone; GPS only (the default) keeps the walk off and the
    server ignores any zone a client still sends."""
    return scout_picks_zone()


def tolerance_m():
    """Slack in metres for the mismatch flag; the default when unset/blank."""
    # A Single reads an unset Float as 0, which would silently mean "no slack".
    # Read the stored row itself: no row (never saved) or a blank value means
    # the default; a stored 0 is a deliberate "no slack" and is kept.
    raw = _stored("zone_mismatch_distance_m")
    if raw in (None, ""):
        return DEFAULT_TOLERANCE_M
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_TOLERANCE_M
    return value if value >= 0 else DEFAULT_TOLERANCE_M


def verdict(selected_distance, has_fix, accuracy, tolerance=None):
    """Verified | Far | No Fix | No Geometry for a chosen zone."""
    if not has_fix:
        return "No Fix"
    if selected_distance is None:
        return "No Geometry"
    slack = tolerance_m() if tolerance is None else tolerance
    buffer_m = float(accuracy or 0) + slack
    return "Verified" if selected_distance <= buffer_m else "Far"
