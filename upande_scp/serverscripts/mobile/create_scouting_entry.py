import frappe

from upande_scp.serverscripts.mobile import greenhouse_alias
from datetime import datetime, timedelta
from .geo_utils import (
    get_zone_from_coordinates,
    get_tree_from_coordinates,
    nearest_unit_in_block,
    triad_in_block,
    block_has_triads,
    nearest_zone_in_greenhouse,
)


FUTURE_TOLERANCE_MINUTES = 5


def clamp_future_capture(date_of_capture, time_of_capture, now=None, tolerance_minutes=FUTURE_TOLERANCE_MINUTES):
    """``(date, time, clamped)``: a capture stamped beyond now + tolerance is pulled back to now.

    ``now`` is the site's wall clock (naive), the same frame the handset now sends.
    Unparseable or missing stamps pass through untouched.
    """
    from frappe.utils import get_datetime, now_datetime

    try:
        stamped = get_datetime(f"{date_of_capture} {time_of_capture}")
    except Exception:
        return date_of_capture, time_of_capture, False
    if not date_of_capture or not time_of_capture:
        return date_of_capture, time_of_capture, False
    current = now or now_datetime()
    if stamped <= current + timedelta(minutes=tolerance_minutes):
        return date_of_capture, time_of_capture, False
    return current.strftime("%Y-%m-%d"), current.strftime("%H:%M:%S"), True


@frappe.whitelist()
def fetchTraps(greenhouse=None):
    try:
        filters = {}
        if greenhouse:
            filters["greenhouse"] = greenhouse

        traps = frappe.get_all(
            "Trap",
            filters=filters,
            # unit_type + unit: the hexagon / tree / bed the trap hangs on (Trap.unit).
            fields=["name", "farm", "greenhouse", "trap_number", "location", "type", "unit_type", "unit"],
            order_by="trap_number asc"
        )

        frappe.response["data"] = traps
        frappe.response.http_status_code = 200

    except Exception as e:
        frappe.log_error("Error fetching traps", str(e))
        frappe.response.http_status_code = 500
        frappe.response["data"] = {"status": "error", "message": str(e)}


@frappe.whitelist()
def fetchTrapPests():
    try:
        pests = frappe.get_all("Pest", fields=["name"], order_by="name asc")

        frappe.response["data"] = [{"name": p.name} for p in pests]
        frappe.response.http_status_code = 200

    except Exception as e:
        frappe.log_error("Error fetching trap pests", str(e))
        frappe.response.http_status_code = 500
        frappe.response["data"] = {"status": "error", "message": str(e)}


def _is_duplicate_by_client_id(client_id):
    """
    Fast-path duplicate check using the client-generated ID stored in metadata.
    Returns the name of the existing Scouting Entry if found, otherwise None.
    Gracefully returns None if the client_id column does not yet exist in the schema.
    """
    if not client_id:
        return None
    try:
        existing = frappe.db.get_value(
            "Scouting Entry Metadata",
            {"client_id": client_id},
            "scouting_entry",
        )
        return existing or None
    except Exception:
        return None


def _is_duplicate_by_time_window(
    employee_name,
    date_of_capture,
    time_of_capture,
    greenhouse=None,
    bed=None,
    zone=None,
    block=None,
    row=None,
    tree=None,
):
    """
    Fallback duplicate check: returns True if an entry exists within a 3-second
    window of time_of_capture for the same scout, date, and location. The
    location fields are passed per-flow — only the ones that are set are added
    to the filter.
    """
    base_filters = {
        "scouts_name": employee_name,
        "date_of_capture": date_of_capture,
    }
    if greenhouse:
        base_filters["greenhouse"] = greenhouse
    if bed:
        base_filters["bed"] = bed
    if zone:
        base_filters["zone"] = zone
    if block:
        base_filters["block"] = block
    if row:
        base_filters["row"] = row
    if tree:
        base_filters["tree"] = tree

    try:
        time_obj = datetime.strptime(time_of_capture, "%H:%M:%S")
    except (ValueError, TypeError):
        filters = dict(base_filters, time_of_capture=time_of_capture)
        return bool(frappe.db.exists("Scouting Entry", filters))

    time_minus = (time_obj - timedelta(seconds=3)).strftime("%H:%M:%S")
    time_plus  = (time_obj + timedelta(seconds=3)).strftime("%H:%M:%S")

    filters = dict(
        base_filters,
        time_of_capture=["between", [time_minus, time_plus]],
    )
    return bool(frappe.db.get_value("Scouting Entry", filters, "name"))


def _add_child_items(parent_doc, parent_field, items_list):
    """Append one child row per item of `items_list` to `parent_field`.

    Lifted out of createScoutingEntry unchanged so it can be tested; the one
    addition is `comments_scouting_entry` (piece 5, ported from Mona 8be897b):
    free text, stripped, and a whitespace-only comment is dropped rather than
    carried into every report that reads the table."""
    if not items_list or not isinstance(items_list, list):
        return
    for item in items_list:
        if not item:
            continue

        if parent_field == "comments_scouting_entry":
            # An old handset may send a bare string; keep it as the text.
            if isinstance(item, str):
                comment = item.strip()
            elif isinstance(item, dict):
                comment = (item.get("comment") or "").strip()
            else:
                continue
            if comment:
                parent_doc.append(parent_field, {"comment": comment})
            continue

        child_row = parent_doc.append(parent_field, {})

        if parent_field == "predators_scouting_entry":
            child_row.plant_section = item.get("plant_section")
            child_row.predator      = item.get("predator")
            child_row.stage         = item.get("stage")
            child_row.count         = item.get("count")

        elif parent_field == "diseases_scouting_entry":
            child_row.plant_section = item.get("plant_section")
            child_row.disease       = item.get("disease")
            child_row.count         = item.get("count")
            child_row.stage         = item.get("stage")

        elif parent_field == "physiological_disorders_entry":
            child_row.plant_section           = item.get("plant_section")
            child_row.physiological_disorders = item.get("physiological_disorders")

        elif parent_field == "crop_husbandry_practices_entry":
            child_row.plant_section            = item.get("plant_section")
            child_row.crop_husbandry_practices = item.get("crop_husbandry_practices")

        elif parent_field == "weeds_scouting_entry":
            child_row.weed = item.get("weed")

        elif parent_field == "pests_scouting_entry":
            child_row.plant_section = item.get("plant_section")
            child_row.pest          = item.get("pest")
            child_row.stage         = item.get("stage")
            child_row.count         = item.get("count")

        elif parent_field == "incidents_scouting_entry":
            child_row.incident = item.get("incident")

        elif parent_field == "trap_scouting_entry":
            child_row.trap     = item.get("trap")
            child_row.pest     = item.get("pest")
            child_row.location = item.get("location", "Indoor")
            child_row.count    = item.get("count")

        elif parent_field == "crop_modelling_entry":
            child_row.tree        = item.get("tree")
            child_row.leaf_size   = item.get("leaf_size")
            child_row.leaf_color  = item.get("leaf_color")
            child_row.fruit_stage = item.get("fruit_stage")
            child_row.root_flush  = 1 if item.get("root_flush") else 0


GPS_FIX_STATUSES = ("good", "coarse", "none", "clock-skew", "stale")


@frappe.whitelist()
def createScoutingEntry():
    try:
        data = frappe.request.get_json()
        frappe.log_error("Scouting Payload", data)

        if not data:
            frappe.response.http_status_code = 400
            frappe.response["data"] = {
                "status": "error",
                "message": "Scouting data is missing from the request body."
            }
            return

        if isinstance(data, dict):
            data_list = [data]
        elif isinstance(data, list):
            data_list = data
        else:
            frappe.response.http_status_code = 400
            frappe.response["data"] = {
                "status": "error",
                "message": "Expected a single scouting entry or a list of entries."
            }
            return

        # One physical greenhouse can exist twice in `tabWarehouse` under names
        # differing only by whitespace, with the beds on one of them. A handset
        # that cached the empty twin cannot save anything — the bed it names does
        # not exist. Redirect the batch to the records that hold the beds before
        # any of it is validated; costs no queries per entry, and leaves anything
        # ambiguous alone to fail visibly.
        data_list = greenhouse_alias.apply_to_batch(data_list)

        results = []
        has_errors = False

        for entry_data in data_list:
            try:
                client_id       = entry_data.get('client_id')
                app             = entry_data.get('app')
                latitude        = entry_data.get('latitude')
                longitude       = entry_data.get('longitude')
                accuracy        = entry_data.get('accuracy')
                greenhouse      = entry_data.get('greenhouse')
                bed             = entry_data.get('bed')
                block           = entry_data.get('block')
                row             = entry_data.get('row')
                tree            = entry_data.get('tree')
                # A phone that cached a block's old row keeps sending it after the
                # block was regridded (e.g. a placeholder Row replaced by Hexas) and the
                # row deleted. Drop a row that no longer exists, so the entry is placed
                # from its GPS point like one sent without a row, instead of refused.
                if row and not frappe.db.exists("Bed", row):
                    row = None
                    entry_data['row'] = None
                quality_level   = entry_data.get('quality_level', 'unknown')
                samples_used    = entry_data.get('samples_used', 0)
                is_stationary   = entry_data.get('is_stationary', False)
                # How far the averaged samples sat from the position submitted.
                # `accuracy` is the chipset's claim about a single fix and floors
                # out near 1.35 m on these handsets; the spread is what actually
                # says whether the samples agreed. None when one sample went in —
                # unmeasured, and stored as unmeasured rather than as zero.
                gps_spread      = entry_data.get('gps_spread')
                # Why the phone had (or lacked) a usable position: good, coarse,
                # none, clock-skew or stale. Absent from old phones; stored blank.
                gps_fix_status  = entry_data.get('gps_fix_status')
                # An unknown value must not fail Select validation and refuse the save.
                if gps_fix_status not in GPS_FIX_STATUSES:
                    gps_fix_status = None

                is_block_flow = bool(block or row or tree)
                # Greenhouse/Bed flow: GPS rounds to nearest Zone (filtered by bed).
                # Block/Row flow:      GPS rounds to nearest Tree (filtered by row).
                bed_for_zone = bed if not is_block_flow else None
                row_for_tree = row if is_block_flow else None

                # --- Fast-path duplicate check by client_id ---
                # If this exact observation was already saved (e.g. the phone
                # synced while offline, then synced again), skip it without
                # re-creating the document.
                existing_entry = _is_duplicate_by_client_id(client_id)
                if existing_entry:
                    # Structured "duplicate" status (not a generic error) so the
                    # client can mark the local row synced without string-matching.
                    results.append({
                        "status": "duplicate",
                        "message": f"Duplicate scouting entry: client_id already synced as {existing_entry}.",
                        "name": existing_entry,
                    })
                    continue

                # With the per-site setting on, a record may arrive with no
                # coordinates (no usable GPS fix); the zone/tree matching below is
                # guarded on coordinates + accuracy and is skipped, and a missing
                # coordinate is stored as null, never coerced to 0. With it off the
                # original requirement stands.
                if (not latitude or not longitude) and not frappe.db.get_single_value(
                    "Scouting and Crop Protection Settings", "save_without_gps_fix", cache=True
                ):
                    has_errors = True
                    results.append({
                        "status": "error",
                        "message": "Latitude and longitude are required."
                    })
                    continue

                # --- Zone / Tree determination ---
                determined_zone = None
                determined_tree = None
                confidence      = 0.0
                zone_message    = None

                if latitude and longitude and accuracy and bed_for_zone:
                    determined_zone, confidence, zone_message = get_zone_from_coordinates(
                        latitude, longitude, bed_for_zone, accuracy
                    )
                elif latitude and longitude and accuracy and row_for_tree:
                    determined_tree, confidence, zone_message = get_tree_from_coordinates(
                        latitude, longitude, row_for_tree, accuracy, block=block
                    )

                # No row/bed sent: map the point to the nearest unit of the station
                # (block -> tree/row, greenhouse -> zone/bed), within the GPS buffer.
                mapped_tree = mapped_row = mapped_zone = mapped_bed = mapped_triad = None
                if latitude and longitude and accuracy:
                    if is_block_flow and block and not row and not tree:
                        if block_has_triads(block):
                            mapped_triad, mapped_row = triad_in_block(
                                latitude, longitude, accuracy, block
                            )
                        else:
                            mapped_tree, mapped_row = nearest_unit_in_block(
                                latitude, longitude, accuracy, block
                            )
                    elif not is_block_flow and greenhouse and not bed:
                        mapped_zone = nearest_zone_in_greenhouse(
                            latitude, longitude, accuracy, greenhouse
                        )
                        if mapped_zone:
                            mapped_bed = frappe.db.get_value("Zone", mapped_zone, "bed")

                # Normalize zone_message to a dict
                if not isinstance(zone_message, dict):
                    zone_message = {"distance": "0.0", "buffer": "0.0", "fallback": False}

                # Zone is required when a bed is provided (Greenhouse flow).
                if bed_for_zone and not determined_zone:
                    has_errors = True
                    results.append({
                        "status": "error",
                        "message": f"Could not determine zone for bed: {bed_for_zone}. No zone geometry found.",
                        "coordinates": f"({latitude}, {longitude})",
                        "accuracy": accuracy,
                        "bed": bed_for_zone
                    })
                    continue

                # Tree detection is best-effort in the Block flow — if no tree
                # matches the GPS point (e.g. row has no trees with raw_geojson
                # yet), persist the entry at block/row granularity without a tree.
                if row_for_tree and not determined_tree:
                    frappe.log_error(
                        "Scouting: tree not determined",
                        f"row={row_for_tree} block={block} coords=({latitude},{longitude}) accuracy={accuracy}",
                    )

                requires_review = confidence < 0.5 and (determined_zone or determined_tree) is not None

                # --- Employee lookup ---
                employee_rows = frappe.get_all(
                    "Employee",
                    fields=["name"],
                    filters={"user_id": entry_data.get('scouts_name')}
                )

                if not employee_rows:
                    has_errors = True
                    results.append({
                        "status": "error",
                        "message": f"Employee not found: {entry_data.get('scouts_name')}"
                    })
                    continue

                employee_name = employee_rows[0].name

                # --- Time-window duplicate check (fallback when no client_id) ---
                if not client_id and _is_duplicate_by_time_window(
                    employee_name,
                    entry_data.get('date_of_capture'),
                    entry_data.get('time_of_capture'),
                    greenhouse=greenhouse,
                    bed=bed,
                    zone=determined_zone,
                    block=block,
                    row=row,
                    tree=tree,
                ):
                    has_errors = True
                    results.append({
                        "status": "error",
                        "message": "Duplicate scouting entry: an entry already exists within 3 seconds of this capture time."
                    })
                    continue

                # --- Create Scouting Entry ---
                scout_doc = frappe.new_doc("Scouting Entry")
                scout_doc.scouts_name     = employee_name
                if is_block_flow:
                    scout_doc.block = block
                    scout_doc.row   = row or mapped_row
                    scout_doc.tree  = determined_tree or tree or mapped_tree
                    scout_doc.triad = mapped_triad
                else:
                    scout_doc.greenhouse = greenhouse
                    scout_doc.bed        = bed or mapped_bed
                    scout_doc.zone       = determined_zone or mapped_zone
                scout_doc.mapping_status = (
                    "Mapped"
                    if (scout_doc.tree or scout_doc.row or scout_doc.zone or scout_doc.bed or scout_doc.triad)
                    else "To be mapped"
                )
                # A capture stamped in the future (a phone clock running fast) is
                # clamped to now and flagged for review, never refused: the
                # observation is real, only its stamp is wrong.
                cap_date, cap_time, clamped = clamp_future_capture(
                    entry_data.get('date_of_capture'), entry_data.get('time_of_capture')
                )
                if clamped:
                    requires_review = True
                    frappe.logger("scouting").warning(
                        "Scouting capture stamped %s %s clamped to %s %s (%s)",
                        entry_data.get('date_of_capture'), entry_data.get('time_of_capture'),
                        cap_date, cap_time, entry_data.get('scouts_name'),
                    )
                scout_doc.time_of_capture = cap_time
                scout_doc.date_of_capture = cap_date
                scout_doc.latitude        = latitude
                scout_doc.longitude       = longitude
                scout_doc.crop_scouted    = entry_data.get('crop_scouted')

                scout_metadata_doc = frappe.new_doc("Scouting Entry Metadata")
                scout_metadata_doc.latitude         = latitude
                scout_metadata_doc.longitude        = longitude
                scout_metadata_doc.calculated_zone  = determined_zone or mapped_zone
                scout_metadata_doc.gps_accuracy     = accuracy
                scout_metadata_doc.gps_quality      = quality_level
                scout_metadata_doc.gps_fix_status   = gps_fix_status
                scout_metadata_doc.gps_confidence   = confidence
                scout_metadata_doc.gps_samples_used = samples_used
                # Left unset, not zeroed, when one sample went in: the field is blank
                # for unmeasured, and a stored 0 would claim perfect agreement.
                if gps_spread is not None:
                    scout_metadata_doc.gps_spread = "{:.3f}".format(float(gps_spread))
                scout_metadata_doc.stationary       = is_stationary
                scout_metadata_doc.zone_buffer      = zone_message["buffer"]
                scout_metadata_doc.distance         = zone_message["distance"]

                _add_child_items(scout_doc, "predators_scouting_entry",       entry_data.get("predators_scouting_entry"))
                _add_child_items(scout_doc, "diseases_scouting_entry",        entry_data.get("diseases_scouting_entry"))
                _add_child_items(scout_doc, "physiological_disorders_entry",  entry_data.get("physiological_disorders_entry"))
                _add_child_items(scout_doc, "crop_husbandry_practices_entry", entry_data.get("crop_husbandry_practices_entry"))
                _add_child_items(scout_doc, "weeds_scouting_entry",           entry_data.get("weeds_scouting_entry"))
                _add_child_items(scout_doc, "pests_scouting_entry",           entry_data.get("pests_scouting_entry"))
                _add_child_items(scout_doc, "incidents_scouting_entry",       entry_data.get("incidents_scouting_entry"))
                _add_child_items(scout_doc, "trap_scouting_entry",            entry_data.get("trap_scouting_entry"))
                _add_child_items(scout_doc, "crop_modelling_entry",           entry_data.get("crop_modelling_entry"))
                _add_child_items(scout_doc, "comments_scouting_entry",        entry_data.get("comments_scouting_entry"))

                scout_doc.insert()

                scout_metadata_doc.scouting_entry = scout_doc.name
                scout_metadata_doc.insert()

                # Store client_id in metadata for future fast-path duplicate detection.
                # Uses set_value to bypass doctype validation — if the field does not
                # exist yet, this silently no-ops rather than rolling back the insert.
                if client_id:
                    try:
                        frappe.db.set_value(
                            "Scouting Entry Metadata",
                            scout_metadata_doc.name,
                            "client_id",
                            client_id,
                            update_modified=False,
                        )
                    except Exception:
                        pass  # field not yet in schema — degrade to time-window check only
                if app:
                    try:
                        frappe.db.set_value(
                            "Scouting Entry Metadata",
                            scout_metadata_doc.name,
                            "app",
                            app,
                            update_modified=False,
                        )
                    except Exception:
                        pass

                result = {
                    "status": "success",
                    "message": "Scouting Entry created successfully.",
                    "name": scout_doc.name,
                    "metadata_name": scout_metadata_doc.name,
                    "determined_zone": determined_zone,
                    "determined_tree": determined_tree,
                    "zone_confidence": round(confidence * 100, 1) if (determined_zone or determined_tree) else 0.0,
                    "zone_fallback": zone_message.get("fallback", False),
                    "gps_accuracy": accuracy,
                    "quality_level": quality_level,
                    "zone_detection_details": zone_message,
                    # What the server settled on, so the app can show "Mapped" for
                    # an entry it sent without a row/bed.
                    "mapping_status": scout_doc.mapping_status,
                    "tree": scout_doc.tree if is_block_flow else None,
                    "triad": scout_doc.triad if is_block_flow else None,
                    "row": scout_doc.row if is_block_flow else None,
                    "bed": None if is_block_flow else scout_doc.bed,
                    "zone": None if is_block_flow else scout_doc.zone,
                }

                if requires_review:
                    result["warning"] = (
                        f"Low confidence ({confidence * 100:.0f}%) - "
                        f"Zone may need manual verification"
                    )

                results.append(result)

            except Exception as e:
                has_errors = True
                frappe.log_error("Error creating scouting entry", str(e))
                results.append({"status": "error", "message": str(e)})

        # Single commit for the entire batch
        if any(r.get("status") == "success" for r in results):
            frappe.db.commit()
        else:
            frappe.db.rollback()

        if has_errors:
            if all(r.get("status") == "error" for r in results):
                frappe.response.http_status_code = 400
            else:
                frappe.response.http_status_code = 207  # Partial success
        else:
            frappe.response.http_status_code = 200

        frappe.response["data"] = results

    except Exception as e:
        frappe.response.http_status_code = 500
        frappe.log_error("Fatal error in createScoutingEntry", str(e))
        frappe.response["data"] = {"status": "error", "message": str(e)}


@frappe.whitelist()
def reconcileScoutingEntries():
    """Reconcile a list of client_ids against what the server already stored.

    The mobile app sends the client_ids of its un-synced (pending/stuck) rows;
    we return the subset that already exist as Scouting Entries (mapped to their
    docname). The app marks those rows synced locally — recovering entries the
    server saved but never acked (network dropped after the save) — and re-pushes
    only the ones genuinely missing. Read-only; never writes.

    Request body: {"client_ids": ["...", "..."]}  (JSON list or JSON string)
    Response:     {"existing": {client_id: scouting_entry_name, ...}}
    """
    try:
        raw = frappe.form_dict.get("client_ids")
        if isinstance(raw, str):
            try:
                client_ids = frappe.parse_json(raw)
            except Exception:
                client_ids = [raw]
        else:
            client_ids = raw or []

        # Dedupe + drop blanks; cap the batch so a huge queue can't build a
        # pathological IN (...) clause.
        client_ids = [c for c in dict.fromkeys(client_ids) if c][:500]

        existing = {}
        if client_ids:
            rows = frappe.get_all(
                "Scouting Entry Metadata",
                filters={"client_id": ["in", client_ids]},
                fields=["client_id", "scouting_entry"],
            )
            for r in rows:
                if r.get("client_id") and r.get("scouting_entry"):
                    existing[r["client_id"]] = r["scouting_entry"]

        frappe.response.http_status_code = 200
        frappe.response["data"] = {"existing": existing}

    except Exception as e:
        frappe.response.http_status_code = 500
        frappe.log_error("Error in reconcileScoutingEntries", str(e))
        frappe.response["data"] = {"status": "error", "message": str(e)}
