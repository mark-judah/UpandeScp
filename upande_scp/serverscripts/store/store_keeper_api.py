"""Store-Keeper API — backs the two React pages in ``/scp_app``:

  * ``Chemical Dashboard``      → ``chemical_stock_overview``
  * ``Spray Plan Transfers``    → ``list_draft_transfers``,
                                  ``submit_with_biometric``

Permissions: every endpoint requires the ``Store Keeper`` role (System
Manager / Administrator still allowed for support / debugging). The
React sidebar gates the pages, but we re-check here so a curl call
from another session can't sneak past.

Biometric model mirrors the existing Material-Issue flow the team
already trusts, but scp owns its own copy so it does not depend on the
site-stored Desk Server Script: ``verify_employee`` reads the most
recent ``Biometric Logs`` row from the last couple of minutes and
returns ``{employee, employee_name, biometric_id}``. The frontend
calls that once (UX prompt), then calls ``submit_with_biometric`` with
the list of Stock Entry names to authorise. We re-validate the scan
freshness server-side and write the result into each SE's
``biometric_data`` child table before submitting.
"""

import json
import re
import os
from datetime import timedelta

import frappe

from upande_scp.serverscripts.common.place_filter import parse_names
from upande_scp.serverscripts.spray_plan_creator import crop_settings
from frappe.utils import now_datetime, add_to_date

from upande_scp.serverscripts.common.crop_protection import product_groups
from upande_scp.serverscripts.store import batch_suggestion, transfer_stock_gate
from upande_scp.serverscripts.store.batch_stock import (
    available_in_store,
    batch_requirement,
    zero_valued_batches,
    zero_valued_stock,
)


def _error_text(e: Exception) -> str:
    """What to show for a failed row. A ``frappe.PermissionError`` (and some other
    raised-by-msgprint errors) carries no text of its own — the reason sits in the message
    log — so ``str(e)`` was an empty string and the storesman saw a blank failure."""
    text = str(e).strip()
    if text:
        return text
    for m in reversed(frappe.local.message_log or []):
        msg = m.get("message") if isinstance(m, dict) else m
        if msg:
            return re.sub(r"<[^>]+>", "", str(msg)).strip()
    return e.__class__.__name__



# ----------------------------------------------------------------------
# Permission gate
# ----------------------------------------------------------------------
_WRITE_ROLES = {"SCP Chemical Store Keeper", "System Manager", "Administrator", "SCP General Manager"}


def _check_perm():
    roles = set(frappe.get_roles(frappe.session.user) or [])
    if not (roles & _WRITE_ROLES):
        frappe.throw(
            "You need the SCP Chemical Store Keeper role to access this endpoint.",
            frappe.PermissionError,
        )


# ----------------------------------------------------------------------
# Farm scoping — a plain Store Keeper only sees stock for the farm(s)
# they're assigned to (Farm.store_keepers child table); System Manager /
# Administrator / General Manager see everything, unchanged.
# ----------------------------------------------------------------------
def _is_elevated(user=None):
    roles = set(frappe.get_roles(user or frappe.session.user))
    return bool(roles & {"System Manager", "Administrator", "SCP General Manager"})


def _allowed_farms_for(user=None):
    """``None`` => user sees all stores (admin/GM). Else the list of farms
    where the user is an assigned store keeper (possibly empty)."""
    user = user or frappe.session.user
    if _is_elevated(user):
        return None
    return frappe.get_all(
        "Farm Store Keeper",
        filters={"user": user, "parenttype": "Farm"},
        pluck="parent",
    )


def crop_farms(crop=None):
    """The farms a crop is grown on (``Crop Scouted`` → ``Farm Filter``), or ``None`` for no crop.

    The stores pages are reached under a crop's route (``#/rose/...``): with a crop, each page only
    shows that crop's farms' stores and transfers, so Lokitela (avocado) stock never shows on the
    rose dashboard. Who may see which store is still decided by the keeper roster / elevated roles;
    this only narrows it. A blank or unknown crop keeps the old, crop-blind behaviour.
    """
    from upande_scp.serverscripts.common import crop_catalog, crop_scope

    canon = crop_catalog.canonical(crop) if crop else ""
    if not canon:
        return None
    return crop_scope.farms_for_crop(canon) or set()


def narrow_to_crop(allowed, farms):
    """``allowed`` (None = every farm, else a list) narrowed to a crop's ``farms`` (None = no crop)."""
    if farms is None:
        return allowed
    if allowed is None:
        return sorted(farms)
    return [f for f in allowed if f in farms]


def allowed_stores_for(user=None):
    """``None`` => every store. Else the specific warehouses this user keeps.

    A keeper row now names the store it applies to (``Farm Store Keeper.warehouse``),
    so a farm with separate chemical and fertilizer keepers scopes correctly.

    Rows with no warehouse — unmigrated, or added by hand — **fall back to their
    farm's mapped chemical/fertilizer stores**, so a half-migrated site degrades
    to the previous farm-level behaviour rather than showing an empty dashboard.

    General-store keepers live on the settings Single (they belong to no farm),
    and their stores are unioned in here.
    """
    user = user or frappe.session.user
    if _is_elevated(user):
        return None

    stores: set = set()

    for row in frappe.get_all(
        "Farm Store Keeper",
        filters={"user": user, "parenttype": "Farm"},
        fields=["parent", "warehouse"],
    ):
        if row.warehouse:
            stores.add(row.warehouse)
            continue
        mapped = frappe.db.get_value(
            "Farm", row.parent,
            ["custom_chemical_store", "custom_fertilizer_store"], as_dict=True,
        ) or {}
        for wh in (mapped.get("custom_chemical_store"), mapped.get("custom_fertilizer_store")):
            if wh:
                stores.add(wh)

    for row in frappe.get_all(
        "Farm Store Keeper",
        filters={"user": user, "parentfield": "general_store_keepers"},
        fields=["warehouse"],
    ):
        if row.warehouse:
            stores.add(row.warehouse)

    return sorted(stores)


def bucket_overview(matrix, chem_group_items, chem_stores, fert_stores):
    """Split overview rows into chemical vs fertilizer buckets with per-store,
    per-item and grand totals. ``chem_group_items`` = set of item_codes in the
    configured chemical item groups; everything else falls into the fertilizer
    bucket.
    Each bucket is ALSO restricted to its mapped-store warehouse set
    (``chem_stores``/``fert_stores`` — a farm's ``custom_chemical_store`` /
    ``custom_fertilizer_store``) so CSUs, WIP and general stores never show
    up in the dashboard's totals, regardless of caller role.
    Pure — no DB access, so it's covered by a plain unit test."""
    def _bucket(is_chem, allowed_stores):
        pick = [m for m in matrix
                if (m["item_code"] in chem_group_items) == is_chem
                and m["warehouse"] in allowed_stores]
        by_item, by_wh = {}, {}
        for m in pick:
            by_item[m["item_code"]] = by_item.get(m["item_code"], 0.0) + float(m["qty"] or 0)
            w = by_wh.setdefault(m["warehouse"], {"warehouse": m["warehouse"], "total_qty": 0.0, "item_count": 0})
            w["total_qty"] += float(m["qty"] or 0)
            w["item_count"] += 1
        return {
            "stores": sorted(by_wh.values(), key=lambda x: -x["total_qty"]),
            "items": sorted(({"item_code": k, "total_qty": v} for k, v in by_item.items()), key=lambda x: -x["total_qty"]),
            "matrix": pick,
            "total_qty": sum(by_item.values()),
        }
    return {"chemical": _bucket(True, chem_stores), "fertilizer": _bucket(False, fert_stores)}


# ----------------------------------------------------------------------
# Chemical Dashboard
# ----------------------------------------------------------------------
def _chemical_group_items():
    """Item codes under the configured CHEMICAL groups — the set
    ``bucket_overview`` uses to split chemical rows from fertilizer rows."""
    groups = product_groups("chemical")
    if not groups:
        return set()
    return set(
        frappe.get_all("Item", filters={"item_group": ("in", list(groups))}, pluck="name")
    )


@frappe.whitelist()
def chemical_stock_overview(crop: str | None = None) -> dict:
    """In-stock chemicals across every warehouse.

    Returns:
      {
        "items":      [{item_code, item_name, uom, total_qty, group}],
        "warehouses": [{warehouse, total_qty, item_count}],
        "matrix":     [{item_code, warehouse, qty}],
        "as_of":      ISO timestamp,
      }

    Only positive ``actual_qty`` rows are kept — out-of-stock /
    negative-qty bins clutter the table and the user explicitly asked
    for "only show chemicals in stock".

    Scoped to the caller's assigned farms unless they hold an admin/GM
    role (see ``_allowed_farms_for``), and to the route ``crop``'s farms (``crop_farms``)."""
    _check_perm()

    allowed = narrow_to_crop(_allowed_farms_for(), crop_farms(crop))

    # Mapped chemical/fertilizer stores across the caller's IN-SCOPE farms —
    # ALL farms for admin/GM (``allowed is None``), else only the farms the
    # caller is assigned to. These are the only warehouses the "Chemical
    # Stores"/"Fertilizer Stores" panels may total, for every role.
    farm_filter = None if allowed is None else {"name": ("in", allowed or ["__no_farm__"])}
    farm_rows = frappe.get_all(
        "Farm", filters=farm_filter,
        fields=["custom_chemical_store", "custom_fertilizer_store"],
    )
    chem_stores = {f.custom_chemical_store for f in farm_rows if f.custom_chemical_store}
    fert_stores = {f.custom_fertilizer_store for f in farm_rows if f.custom_fertilizer_store}

    allowed_whs = None
    if allowed is not None:
        # ``allowed`` may be an empty list (no farms assigned) — don't let an
        # empty IN-clause sentinel accidentally match warehouses whose
        # ``custom_farm`` is itself an empty string/null.
        allowed_whs = (
            frappe.get_all("Warehouse", filters={"custom_farm": ("in", allowed)}, pluck="name")
            if allowed
            else []
        )

    # The chemical + foliar groups configured on Scouting and Crop Protection
    # Settings, resolved per call so a group added on the settings Chemicals tab
    # reaches this dashboard without a code change or a restart. Empty means
    # nothing is configured — bail out rather than emit an `IN ()`.
    dashboard_groups = product_groups()

    if allowed_whs == [] or not dashboard_groups:
        buckets = bucket_overview([], _chemical_group_items(), chem_stores, fert_stores)
        return {
            "items": [],
            "warehouses": [],
            "matrix": [],
            "csus": [],
            "wip_keywords": crop_settings.wip_keywords(),
            "as_of": now_datetime().isoformat(timespec="seconds"),
            "buckets": buckets,
            "allowed_farms": allowed,
        }

    bin_params = {"groups": dashboard_groups}
    wh_filter_sql = ""
    if allowed_whs is not None:
        wh_filter_sql = "AND  b.warehouse IN %(allowed_whs)s"
        bin_params["allowed_whs"] = tuple(allowed_whs)

    rows = frappe.db.sql(
        f"""
        SELECT b.item_code,
               i.item_name,
               i.item_group,
               COALESCE(i.stock_uom, '') AS uom,
               b.warehouse,
               b.actual_qty
        FROM   `tabBin`  b
        JOIN   `tabItem` i ON i.name = b.item_code
        WHERE  i.item_group IN %(groups)s
          AND  b.actual_qty > 0
          {wh_filter_sql}
        ORDER  BY i.item_name, b.warehouse
        """,
        bin_params,
        as_dict=True,
    )

    items: dict = {}
    warehouses: dict = {}
    matrix: list = []
    for r in rows:
        qty = float(r["actual_qty"] or 0)
        if qty <= 0:
            continue
        ik = r["item_code"]
        wh = r["warehouse"]
        item_bucket = items.setdefault(
            ik,
            {
                "item_code": ik,
                "item_name": r["item_name"] or ik,
                "group":     r["item_group"],
                "uom":       r["uom"],
                "total_qty": 0.0,
            },
        )
        item_bucket["total_qty"] += qty
        wh_bucket = warehouses.setdefault(
            wh,
            {"warehouse": wh, "total_qty": 0.0, "item_count": 0},
        )
        wh_bucket["total_qty"] += qty
        wh_bucket["item_count"] += 1
        matrix.append(
            {"item_code": ik, "warehouse": wh, "qty": qty},
        )

    # Full roster of work-in-progress spray areas, independent of whether one
    # currently holds stock — lets the dashboard show them all and disable the
    # empty ones.
    #
    # The keyword used to be the literal "CSU", here and in a regex in the React
    # app. That is the word ROSES use; the flow is the same on every crop but
    # the place is not called the same thing on an orchard, so an area named
    # anything else was never found — not listed, not shown as holding stock,
    # not offered to a store keeper, with nothing on screen to say why. The
    # words are configuration now, defaulting to CSU so nothing changes for a
    # site that has not touched them.
    keywords = crop_settings.wip_keywords()
    csu_params = {}
    like_clauses = []
    for i, word in enumerate(keywords):
        key = f"wip{i}"
        like_clauses.append(f"name LIKE %({key})s")
        csu_params[key] = f"%{word}%"
    csu_filter_sql = ""
    if allowed_whs is not None:
        csu_filter_sql = "AND  name IN %(allowed_whs)s"
        csu_params["allowed_whs"] = tuple(allowed_whs)

    csus = frappe.db.sql(
        f"""
        SELECT name AS warehouse, COALESCE(custom_farm, '') AS farm
        FROM   `tabWarehouse`
        WHERE  is_group = 0 AND disabled = 0 AND ({" OR ".join(like_clauses)})
          {csu_filter_sql}
        ORDER  BY name
        """,
        csu_params,
        as_dict=True,
    )
    # SQL LIKE is the cheap pre-filter; the whole-word rule is the real one, and
    # it has to be applied on the same side as the keywords that define it.
    csus = [c for c in csus if crop_settings.is_wip_area(c["warehouse"])]

    items_list = sorted(items.values(), key=lambda x: -x["total_qty"])
    warehouses_list = sorted(warehouses.values(), key=lambda x: -x["total_qty"])
    chem_items = _chemical_group_items()
    buckets = bucket_overview(matrix, chem_items, chem_stores, fert_stores)

    return {
        "items":         items_list,
        "warehouses":    warehouses_list,
        "matrix":        matrix,
        "csus":          csus,
        # The words that defined that roster, so the client applies the same
        # rule instead of carrying its own copy of "CSU".
        "wip_keywords":  crop_settings.wip_keywords(),
        "as_of":         now_datetime().isoformat(timespec="seconds"),
        "buckets":       buckets,
        "allowed_farms": allowed,
    }


def _store_level_bucket(stores: list, kind: str) -> dict:
    """Given ``stores`` = [{warehouse, farm, label}, ...] for one bucket
    (chemical or fertilizer), aggregate Bin stock for that ``kind``'s configured
    item groups into the ``items``/``matrix`` shape the comparison UI consumes.
    Only the listed warehouses are ever queried, so anything not mapped as a
    farm's store (e.g. a CSU) is inherently excluded."""
    groups = product_groups(kind)
    if not stores or not groups:
        return {"stores": stores, "items": [], "matrix": []}

    names = [s["warehouse"] for s in stores]
    rows = frappe.db.sql(
        """SELECT b.item_code, b.warehouse, b.actual_qty AS qty,
                  i.item_name, COALESCE(i.stock_uom, '') AS uom
           FROM `tabBin` b JOIN `tabItem` i ON i.name = b.item_code
           WHERE b.warehouse IN %(w)s AND i.item_group IN %(grp)s AND b.actual_qty > 0""",
        {"w": tuple(names), "grp": groups},
        as_dict=True,
    )

    items: dict = {}
    matrix = []
    for r in rows:
        bucket = items.setdefault(r.item_code, {
            "item_code": r.item_code,
            "item_name": r.item_name or r.item_code,
            "uom": r.uom,
            "total": 0.0,
        })
        bucket["total"] += float(r.qty)
        matrix.append({"item_code": r.item_code, "warehouse": r.warehouse, "qty": float(r.qty)})

    return {
        "stores": stores,
        "items": sorted(items.values(), key=lambda x: -x["total"]),
        "matrix": matrix,
    }


@frappe.whitelist()
def farm_store_levels(crop: str | None = None) -> dict:
    """Comparative chemical/fertilizer levels across each ASSIGNED FARM's
    MAPPED store — ``Farm.custom_chemical_store`` / ``custom_fertilizer_store``
    — not name-matched warehouses.

    Powers the Chemical Dashboard's farm-comparison view. One farm = one
    mapped store per bucket; farms without that mapping are omitted, and
    since only mapped stores are ever queried, CSUs never appear.

    Returns:
      {
        "chemical":    {stores, items, matrix},
        "fertilizer":  {stores, items, matrix},
        "allowed_farms": [...] | None,
      }

    Scoped to the caller's assigned farms unless they hold an admin/GM
    role (see ``_allowed_farms_for``)."""
    _check_perm()

    allowed = narrow_to_crop(_allowed_farms_for(), crop_farms(crop))
    if allowed is None:
        farms = frappe.get_all(
            "Farm",
            fields=["name", "custom_chemical_store", "custom_fertilizer_store"],
        )
    elif allowed:
        farms = frappe.get_all(
            "Farm",
            filters={"name": ("in", allowed)},
            fields=["name", "custom_chemical_store", "custom_fertilizer_store"],
        )
    else:
        farms = []

    chemical_stores = [
        {"warehouse": f.custom_chemical_store, "farm": f.name, "label": f.name}
        for f in farms
        if f.custom_chemical_store
    ]
    fertilizer_stores = [
        {"warehouse": f.custom_fertilizer_store, "farm": f.name, "label": f.name}
        for f in farms
        if f.custom_fertilizer_store
    ]

    return {
        "chemical": _store_level_bucket(chemical_stores, "chemical"),
        "fertilizer": _store_level_bucket(fertilizer_stores, "foliar"),
        "allowed_farms": allowed,
    }


# ----------------------------------------------------------------------
# Spray Plan Transfers
# ----------------------------------------------------------------------
# Stock entries this page works with — matches the legacy script's
# filters so we stay backwards-compatible with the data set the
# operator already knows.
_SE_PURPOSE = "Material Transfer for Manufacture"


def _transfer_submit_error(row: dict) -> str | None:
    """Return why this transfer SE cannot be submitted, or None if it can.

    Pure — shared by both the biometric and the manual submit paths so
    the eligibility rules (draft, correct purpose, receiving employee
    assigned) never drift between them. Biometric identity matching is
    NOT checked here; that is specific to the biometric path.

    ``row`` keys: name, docstatus, purpose, bio_employee.
    """
    name = row.get("name")
    if row.get("docstatus") != 0:
        return f"{name}: already submitted or cancelled."
    if (row.get("purpose") or "") != _SE_PURPOSE:
        return f"{name}: purpose is not {_SE_PURPOSE}."
    if not row.get("bio_employee"):
        return f"{name}: no receiving employee assigned — assign one first."
    return None


_AFP_TYPE = "Application Floor Plan"

# ----------------------------------------------------------------------
# Stock gate - will the approved transfers waiting in a store fit?
# ----------------------------------------------------------------------
def _pending_transfer_rows(only=None) -> list:
    """Every outgoing row of every draft transfer for an Application Floor Plan."""
    rows = frappe.db.sql(
        """
        SELECT se.name AS transfer, se.work_order AS work_order,
               wo.planned_start_date AS planned_date,
               se.creation AS created, sed.item_code,
               COALESCE(NULLIF(sed.s_warehouse, ''), se.from_warehouse) AS warehouse,
               COALESCE(NULLIF(sed.transfer_qty, 0), sed.qty * COALESCE(sed.conversion_factor, 1)) AS qty,
               COALESCE(sed.batch_no, '') AS batch_no
        FROM   `tabStock Entry` se
        JOIN   `tabWork Order` wo ON wo.name = se.work_order
        JOIN   `tabStock Entry Detail` sed ON sed.parent = se.name
        WHERE  se.docstatus = 0 AND se.purpose = %(purpose)s
          AND  wo.custom_type = %(afp)s
          AND  (%(all)s = 1 OR se.name IN %(only)s)
        """,
        {"purpose": _SE_PURPOSE, "afp": _AFP_TYPE,
         "all": 0 if only is not None else 1, "only": list(only or ["-"])},
        as_dict=True,
    )
    # The plan's chosen batch per (work order, item, store): a soft preference.
    if rows and frappe.db.has_column("Work Order Item", "custom_batch_no"):
        planned = {}
        for w in frappe.db.sql(
            """SELECT parent, item_code, source_warehouse, custom_batch_no
               FROM `tabWork Order Item`
               WHERE parent IN %(w)s AND IFNULL(custom_batch_no, '') != ''""",
            {"w": list({r["work_order"] for r in rows})}, as_dict=True,
        ):
            planned[(w.parent, w.item_code, w.source_warehouse)] = w.custom_batch_no
        for r in rows:
            r["planned_batch"] = planned.get((r["work_order"], r["item_code"], r["warehouse"]), "")
    return rows


def _gate_stock(rows) -> tuple:
    """(item_stock, batch_stock, batch_tracked) from the real ledger."""
    pairs = sorted({(r["item_code"], r["warehouse"]) for r in rows if r.get("warehouse")})
    if not pairs:
        return {}, {}, set()
    items = sorted({p[0] for p in pairs})
    houses = sorted({p[1] for p in pairs})
    item_stock = {}
    for b in frappe.db.sql(
        """SELECT item_code, warehouse, SUM(actual_qty) AS qty FROM `tabBin`
           WHERE item_code IN %(i)s AND warehouse IN %(w)s GROUP BY item_code, warehouse""",
        {"i": items, "w": houses}, as_dict=True,
    ):
        item_stock[(b.item_code, b.warehouse)] = float(b.qty or 0)
    batch_stock = {}
    for (item, wh), batches in available_in_store(pairs).items():
        for b in batches:
            batch_stock[(item, wh, b["batch_no"])] = float(b["qty"] or 0)
    tracked = set(frappe.db.sql_list(
        "SELECT name FROM `tabItem` WHERE has_batch_no = 1 AND name IN %(i)s", {"i": items}))
    return item_stock, batch_stock, tracked


def compute_transfer_stock_gate(selected=None, only=None) -> dict:
    """``{transfer: {ok, shorts, warehouses, queue}}`` for every pending transfer.

    Only ``selected`` (ordered) transfers hold stock; the rest are judged as if
    added next. ``queue`` is the rank in plan-date/creation/name order."""
    rows = _pending_transfer_rows(only)
    if not rows:
        return {}
    item_stock, batch_stock, tracked = _gate_stock(rows)
    # (item, batch, warehouse) from the ledger -> the gate's (item, warehouse, batch)
    unvalued = {
        (i, w, b)
        for i, b, w in zero_valued_batches(
            {(r["item_code"], r["batch_no"], r["warehouse"]) for r in rows
             if r.get("batch_no") and r.get("warehouse")}
        )
    }
    res = transfer_stock_gate.evaluate(
        rows, item_stock, batch_stock, tracked, selected=selected, unvalued=unvalued
    )
    for i, n in enumerate(transfer_stock_gate.queue_order(rows)):
        res[n]["queue"] = i
    houses: dict = {}
    for r in rows:
        if r.get("warehouse"):
            houses.setdefault(r["transfer"], set()).add(r["warehouse"])
    for name, g in res.items():
        g["warehouses"] = sorted(houses.get(name, ()))
    return res


@frappe.whitelist()
def get_transfer_stock_gate(names=None, selected=None) -> dict:
    """Which approved transfers cannot be submitted because the stock will not
    stretch, per batch and per item, in queue order (plan date, creation, name).

    Only the transfers in ``selected`` (ordered list, the keeper's click order)
    hold stock; every other transfer is judged as if added next, after them.

    Pending = every draft Material Transfer for Manufacture on an Application
    Floor Plan, so the queue is the whole store's, not just what the caller
    sees; the result is limited to transfers drawing from stores the caller
    keeps. ``{transfer: {ok, shorts: [{item_code, batch_no, warehouse, needed,
    available_when_its_turn, short_by, blocking_transfers}]}}``.
    """
    _check_perm()
    wanted = set(_parse_names(names)) if names else None
    sel = _parse_names(selected) if selected else []
    allowed = allowed_stores_for()
    out = {}
    for name, g in compute_transfer_stock_gate(selected=sel).items():
        if wanted is not None and name not in wanted:
            continue
        if allowed is not None and not (set(g["warehouses"]) & set(allowed)):
            continue
        out[name] = {"ok": g["ok"], "shorts": g["shorts"], "queue": g["queue"]}
    return out


def _stock_gate_error(name: str) -> str | None:
    """Why this transfer cannot go out for want of stock right now, else None.

    The queue is only this submit run: transfers are checked one at a time just
    before submitting, so everything earlier in the run is either already in
    the real stock (submitted) or failed and holds nothing. Other drafts outside
    the run are ignored, so this is the one transfer alone against real stock."""
    g = compute_transfer_stock_gate(selected=[name], only=[name]).get(name)
    if g and not g["ok"]:
        return f"{name}: " + transfer_stock_gate.short_message(g["shorts"])
    return None



@frappe.whitelist()
def get_transfer_items(name: str) -> dict:
    """Items on a single draft Stock Entry — used by the Transfers page
    chemical drop-down. Trimmed to the columns the UI actually shows so
    the round-trip stays small even when a SE has 30 line items."""
    _check_perm()
    name = (name or "").strip()
    if not name:
        return {"items": []}
    rows = frappe.db.sql(
        """
        SELECT it.item_code, it.item_name, it.qty, it.uom, it.s_warehouse,
               it.t_warehouse
        FROM   `tabStock Entry Detail` it
        WHERE  it.parent = %(name)s
        ORDER  BY it.idx
        """,
        {"name": name},
        as_dict=True,
    )
    return {"items": [
        {
            "item_code":     r["item_code"],
            "item_name":     r["item_name"] or r["item_code"],
            "qty":           float(r["qty"] or 0),
            "uom":           r["uom"] or "",
            "from_warehouse": r["s_warehouse"] or "",
            "to_warehouse":   r["t_warehouse"] or "",
        }
        for r in rows
    ]}


@frappe.whitelist()
def search_employees(query: str = "", limit: int = 12) -> list:
    """Employee autocomplete for the Transfers bulk-assign picker.
    Matches against employee id, name, or designation. Returns up to
    ``limit`` rows sorted by relevance (id startswith > name contains)."""
    _check_perm()
    q = (query or "").strip()
    try:
        limit = max(1, min(int(limit or 12), 50))
    except (TypeError, ValueError):
        limit = 12
    if not q:
        rows = frappe.db.sql(
            """
            SELECT name AS employee, employee_name, designation, department
            FROM   `tabEmployee`
            WHERE  status = 'Active'
            ORDER  BY employee_name
            LIMIT  %(limit)s
            """,
            {"limit": limit},
            as_dict=True,
        )
        return rows
    like = f"%{q}%"
    rows = frappe.db.sql(
        """
        SELECT name AS employee, employee_name, designation, department,
               CASE WHEN name LIKE %(prefix)s THEN 0
                    WHEN employee_name LIKE %(prefix)s THEN 1
                    ELSE 2 END AS score
        FROM   `tabEmployee`
        WHERE  status = 'Active'
          AND  (name LIKE %(like)s
                OR employee_name LIKE %(like)s
                OR designation LIKE %(like)s)
        ORDER  BY score, employee_name
        LIMIT  %(limit)s
        """,
        {"like": like, "prefix": f"{q}%", "limit": limit},
        as_dict=True,
    )
    return rows


@frappe.whitelist()
def bulk_assign_employee(names: str | list, employee: str) -> dict:
    """Set ``bio_employee`` on every Stock Entry in ``names`` to the given
    ``employee`` (a single receiving employee per entry; the new upande_ta
    model uses a direct field, not a child table).

    The submit step expects exactly one employee row per SE, so this
    is the deliberate side door the operator uses to prepare a batch
    for one biometric scan."""
    _check_perm()
    employee = (employee or "").strip()
    if not employee:
        frappe.throw("Missing employee.", frappe.ValidationError)
    if isinstance(names, str):
        try:
            names = json.loads(names)
        except (ValueError, TypeError):
            names = [n.strip() for n in names.split(",") if n.strip()]
    if not isinstance(names, list) or not names:
        frappe.throw("No Stock Entries selected.", frappe.ValidationError)

    emp_doc = frappe.db.get_value(
        "Employee", employee, ["name", "employee_name"], as_dict=True,
    )
    if not emp_doc:
        frappe.throw(f"Employee {employee!r} not found.", frappe.ValidationError)

    ok_count = 0
    failed_count = 0
    results: list = []
    for name in names:
        try:
            doc = frappe.get_doc("Stock Entry", name)
            if doc.docstatus != 0:
                raise frappe.ValidationError(
                    f"{name}: already submitted or cancelled.",
                )
            # Assign the receiving employee directly (new upande_ta model:
            # a single bio_employee field, not a child table). Reset any prior
            # verification so a re-assign forces a fresh scan.
            doc.bio_employee = emp_doc["name"]
            doc.bio_employee_name = emp_doc["employee_name"]
            doc.biometric_status = "Pending"
            doc.biometric_verified_at = None
            doc.matched_biometric_log = None
            # Stock Entry.department has fetch_from=bio_employee.department
            # (upande_ta). On sites where the Department master is unrestored,
            # Employee.department links dangle and that fetch pulls a
            # non-existent Department, failing link validation on save. The
            # department is incidental to CSU transfers, so skip link
            # validation the same way auto_material_issue does.
            doc.flags.ignore_links = True
            doc.save(ignore_permissions=False)
            ok_count += 1
            results.append({"name": name, "ok": True, "error": None})
        except Exception as e:
            failed_count += 1
            results.append({"name": name, "ok": False, "error": _error_text(e)})
            frappe.db.rollback()

    frappe.db.commit()
    return {
        "ok":      ok_count,
        "failed":  failed_count,
        "results": results,
        "employee": emp_doc,
    }


def plans_allocated(work_orders) -> dict:
    """work_order -> True when every batch-tracked chemical on it has a planned batch.

    A plan with no batch-tracked chemical counts as allocated (nothing to pick)."""
    work_orders = [w for w in (work_orders or []) if w]
    if not work_orders or not frappe.db.has_column("Work Order Item", "custom_batch_no"):
        return {}
    out = {w: True for w in work_orders}
    for r in frappe.db.sql(
        """SELECT woi.parent, woi.custom_batch_no
           FROM `tabWork Order Item` woi
           JOIN `tabItem` i ON i.name = woi.item_code
           WHERE woi.parent IN %(w)s AND i.has_batch_no = 1 AND woi.required_qty > 0""",
        {"w": tuple(work_orders)},
        as_dict=True,
    ):
        if not r.custom_batch_no:
            out[r.parent] = False
    return out


@frappe.whitelist()
def list_draft_transfers(
    farm: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    crop: str | None = None,
) -> dict:
    """Return draft Material-Transfer-for-Manufacture Stock Entries
    whose work order is an Application Floor Plan.

    Output rows include enough context for the React table — date,
    work order, target warehouse, employee assignment, item count and
    the per-SE total quantity to be moved.

    Optional ``farm`` filters to a single farm (matched against the
    work order's ``custom_farm``). Date filters use the SE's
    ``posting_date``."""
    _check_perm()

    where = ["se.docstatus = 0", "se.purpose = %(purpose)s", "se.work_order IS NOT NULL"]
    params: dict = {"purpose": _SE_PURPOSE}
    if from_date:
        where.append("se.posting_date >= %(from_date)s")
        params["from_date"] = from_date
    if to_date:
        where.append("se.posting_date <= %(to_date)s")
        params["to_date"] = to_date

    sql_where = " AND ".join(where)
    # Farm is derived from the destination Warehouse (Warehouse.custom_farm)
    # — Work Order itself has no farm field on this site.
    rows = frappe.db.sql(
        f"""
        SELECT se.name, se.posting_date, se.work_order,
               se.from_warehouse, se.to_warehouse,
               COALESCE(tw.custom_farm, fw.custom_farm, '') AS farm,
               (SELECT SUM(it.qty)
                FROM   `tabStock Entry Detail` it
                WHERE  it.parent = se.name)                    AS total_qty,
               (SELECT COUNT(*)
                FROM   `tabStock Entry Detail` it
                WHERE  it.parent = se.name)                    AS item_count
        FROM   `tabStock Entry` se
        JOIN   `tabWork Order`  wo ON wo.name = se.work_order
        LEFT   JOIN `tabWarehouse` tw ON tw.name = se.to_warehouse
        LEFT   JOIN `tabWarehouse` fw ON fw.name = se.from_warehouse
        WHERE  {sql_where}
          AND  wo.custom_type = %(afp)s
        ORDER  BY se.posting_date DESC, se.creation DESC
        """,
        {**params, "afp": _AFP_TYPE},
        as_dict=True,
    )

    if farm:
        rows = [r for r in rows if (r.get("farm") or "") == farm]
    cf = crop_farms(crop)
    if cf is not None:
        rows = [r for r in rows if (r.get("farm") or "") in cf]

    # Employee assignment (bio_employee) is the only thing the bulk submit
    # needs server-side to validate the biometric. Pull it in one query so a
    # 50-draft list doesn't fire 50 sub-queries.
    names = [r["name"] for r in rows]
    emp_by_se: dict = {}
    if names:
        emp_rows = frappe.db.sql(
            """
            SELECT name AS parent, bio_employee AS employee,
                   bio_employee_name AS employee_name
            FROM   `tabStock Entry`
            WHERE  name IN %(names)s
              AND  bio_employee IS NOT NULL AND bio_employee != ''
            """,
            {"names": names},
            as_dict=True,
        )
        for er in emp_rows:
            emp_by_se[er["parent"]] = [
                {"employee": er["employee"], "employee_name": er["employee_name"]},
            ]

    # Whether a draft can go out at all, answered before anyone opens it: a row
    # carrying an expired batch is the one thing the storesman has to fix
    # somewhere else first, and finding that out after scanning a thumb is how
    # the queue at the counter forms.
    health = batch_health(names)
    allocated = plans_allocated({r["work_order"] for r in rows if r.get("work_order")})

    for r in rows:
        # The plan chose a batch for every batch-tracked chemical when it was planned: that
        # stock is already set aside for it (batch_claims), the store keeper need not pick.
        r["allocated"] = allocated.get(r.get("work_order"), False)
        r["employees"] = emp_by_se.get(r["name"], [])
        r["total_qty"] = float(r["total_qty"] or 0)
        r["item_count"] = int(r["item_count"] or 0)
        h = health.get(r["name"], {})
        r["expired_batches"] = int(h.get("expired", 0))
        r["blocked"] = bool(r["expired_batches"])

    farms = sorted({r["farm"] for r in rows if r.get("farm")})
    return {
        "rows": rows,
        "farms": farms,
        "allow_submit_without_biometric": _allow_submit_without_biometric(),
    }


# ----------------------------------------------------------------------
# Planned chemicals — what is coming, before the GM has approved it
#
# The draft transfer a keeper issues against is created at the moment of
# approval (``spray_plan_approval._create_draft_se``), so until a GM acts the
# Transfers page is empty and the store has no warning at all — 708 plans sat
# in ``Awaiting Approval`` with no draft Stock Entry between them. These two
# endpoints read the planned quantities off ``Work Order Item`` so the keeper
# can prepare. They write nothing, and they are deliberately scoped tighter
# than ``list_draft_transfers``: a plan is shown only if it draws from a store
# this user actually keeps.
# ----------------------------------------------------------------------
_PLANNED_STATE = "Awaiting Approval"


def planned_totals(rows):
    """Per-chemical demand across the plans on show.

    Pure — the arithmetic behind the totals strip, with no database, so the
    part a keeper reads before walking to the shelf can be tested directly.
    A code is totalled per unit: a litre and a kilogram of the same item are
    not two of anything, and adding them would overstate what is needed.
    """
    by_key: dict = {}
    for r in rows:
        key = (r.get("item_code"), r.get("uom") or "")
        entry = by_key.setdefault(key, {
            "item_code": r.get("item_code"),
            "item_name": r.get("item_name") or r.get("item_code"),
            "uom": r.get("uom") or "",
            "total_qty": 0.0,
        })
        entry["total_qty"] += float(r.get("required_qty") or 0)
    return sorted(by_key.values(), key=lambda t: -t["total_qty"])


def _planned_item_rows(from_date=None, to_date=None, stores=None):
    """Every planned chemical line on every plan still waiting on the GM.

    One query at line level rather than two aggregates: the rows and the totals
    are grouped differently (by plan, by chemical) but must describe the same
    work, and reading them from one result makes that true by construction
    instead of by coincidence.

    ``stores`` of ``None`` means an elevated caller who sees every store; an
    empty list is a keeper who keeps none, and must see nothing.
    """
    where = [
        "wo.custom_type = %(afp)s",
        "wo.docstatus = 1",
        "wo.workflow_state = %(state)s",
    ]
    params: dict = {"afp": _AFP_TYPE, "state": _PLANNED_STATE}

    if from_date:
        where.append(
            "COALESCE(wo.custom_scheduled_application_time, wo.planned_start_date) >= %(from_date)s"
        )
        params["from_date"] = f"{from_date} 00:00:00"
    if to_date:
        where.append(
            "COALESCE(wo.custom_scheduled_application_time, wo.planned_start_date) < %(to_date)s"
        )
        params["to_date"] = f"{add_to_date(to_date, days=1, as_string=True)} 00:00:00"

    if stores is not None:
        if not stores:
            return []
        where.append("i.source_warehouse IN %(stores)s")
        params["stores"] = tuple(stores)

    return frappe.db.sql(
        f"""
        SELECT wo.name                                   AS work_order,
               COALESCE(wo.custom_scheduled_application_time,
                        wo.planned_start_date)           AS planned_date,
               COALESCE(wo.custom_greenhouse, '')        AS greenhouse,
               COALESCE(wh.custom_farm, '')              AS farm,
               i.item_code, i.item_name, i.required_qty,
               COALESCE(i.stock_uom, '')                 AS uom,
               COALESCE(i.source_warehouse, '')          AS source_warehouse,
               i.idx
        FROM   `tabWork Order`      wo
        JOIN   `tabWork Order Item` i  ON i.parent = wo.name
        LEFT   JOIN `tabWarehouse`  wh ON wh.name = i.source_warehouse
        WHERE  {" AND ".join(where)}
        ORDER  BY planned_date DESC, wo.name, i.idx
        """,
        params,
        as_dict=True,
    )


@frappe.whitelist()
def list_planned_transfers(
    farm: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    crop: str | None = None,
) -> dict:
    """Plans awaiting GM approval, with the chemicals each one will need.

    Row shape mirrors ``list_draft_transfers`` so the Transfers page can render
    both lists the same way, minus everything that implies an action —  there
    is no employee assignment and no submit, because nothing here can be issued
    until the GM approves it.
    """
    _check_perm()

    stores = allowed_stores_for()
    items = _planned_item_rows(from_date=from_date, to_date=to_date, stores=stores)

    by_wo: dict = {}
    for r in items:
        row = by_wo.setdefault(r["work_order"], {
            "work_order":  r["work_order"],
            "planned_date": r["planned_date"],
            "greenhouse":  r["greenhouse"],
            "farm":        r["farm"],
            "item_count":  0,
            "total_qty":   0.0,
        })
        row["item_count"] += 1
        row["total_qty"] += float(r["required_qty"] or 0)
        # A plan normally draws from one store; if it spans two, name the first
        # we saw rather than leaving the column blank.
        if not row["farm"] and r["farm"]:
            row["farm"] = r["farm"]

    rows = list(by_wo.values())
    farm_names = parse_names(farm)
    if farm_names:
        rows = [r for r in rows if r["farm"] in farm_names]
    cf = crop_farms(crop)
    if cf is not None:
        rows = [r for r in rows if r["farm"] in cf]
    if farm_names or cf is not None:
        kept = {r["work_order"] for r in rows}
        items = [r for r in items if r["work_order"] in kept]

    return {
        "rows":   rows,
        "farms":  sorted({r["farm"] for r in rows if r["farm"]}),
        "totals": planned_totals(items),
        "state":  _PLANNED_STATE,
    }


@frappe.whitelist()
def get_planned_items(work_order: str) -> dict:
    """The planned chemicals on one pending plan — the expanded row.

    Answers for pending plans only. An approved plan is not this view's
    business: it has a draft transfer of its own on the list above, where the
    quantities are the ones about to move rather than the ones being asked for.
    """
    _check_perm()
    work_order = (work_order or "").strip()
    if not work_order:
        return {"items": []}

    stores = allowed_stores_for()
    where = ["i.parent = %(wo)s", "wo.custom_type = %(afp)s",
             "wo.docstatus = 1", "wo.workflow_state = %(state)s"]
    params: dict = {"wo": work_order, "afp": _AFP_TYPE, "state": _PLANNED_STATE}
    if stores is not None:
        if not stores:
            return {"items": []}
        where.append("i.source_warehouse IN %(stores)s")
        params["stores"] = tuple(stores)

    rows = frappe.db.sql(
        f"""
        SELECT i.item_code, i.item_name, i.required_qty,
               COALESCE(i.stock_uom, '')        AS uom,
               COALESCE(i.source_warehouse, '') AS source_warehouse
        FROM   `tabWork Order Item` i
        JOIN   `tabWork Order`      wo ON wo.name = i.parent
        WHERE  {" AND ".join(where)}
        ORDER  BY i.idx
        """,
        params,
        as_dict=True,
    )
    return {"items": [
        {
            "item_code":      r["item_code"],
            "item_name":      r["item_name"] or r["item_code"],
            "qty":            float(r["required_qty"] or 0),
            "uom":            r["uom"],
            "from_warehouse": r["source_warehouse"],
        }
        for r in rows
    ]}


# ----------------------------------------------------------------------
# Labels page — submitted transfers + their QR attachments
# ----------------------------------------------------------------------


@frappe.whitelist()
def list_submitted_transfers(
    farm: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    crop: str | None = None,
) -> dict:
    """Submitted Material-Transfer-for-Manufacture Stock Entries — the
    dataset the Labels page picks from to print QR stickers.

    Shape mirrors ``list_draft_transfers`` (same row columns + farms
    list) so the React selection tree and filter bar can reuse the
    existing types. The only behavioural difference: we filter for
    docstatus=1 and surface an ``has_qr`` flag derived from whether
    each SE has at least one image attachment — printing a label for
    an SE without a QR file is meaningless, so the UI dims those rows.

    Optional ``farm`` filters to one farm. Date filters use posting_date."""
    _check_perm()

    where = ["se.docstatus = 1", "se.purpose = %(purpose)s", "se.work_order IS NOT NULL"]
    params: dict = {"purpose": _SE_PURPOSE}
    if from_date:
        where.append("se.posting_date >= %(from_date)s")
        params["from_date"] = from_date
    if to_date:
        where.append("se.posting_date <= %(to_date)s")
        params["to_date"] = to_date

    sql_where = " AND ".join(where)
    rows = frappe.db.sql(
        f"""
        SELECT se.name, se.posting_date, se.work_order,
               se.from_warehouse, se.to_warehouse,
               se.custom_labels_printed AS labels_printed,
               se.custom_labels_print_count AS labels_print_count,
               se.custom_labels_printed_on AS labels_printed_on,
               se.custom_labels_printed_by AS labels_printed_by,
               se.biometric_status AS biometric_status,
               COALESCE(tw.custom_farm, fw.custom_farm, '') AS farm,
               wo.custom_greenhouse AS greenhouse,
               wo.custom_spray_type AS spray_type,
               (SELECT SUM(it.qty)
                FROM   `tabStock Entry Detail` it
                WHERE  it.parent = se.name)                    AS total_qty,
               (SELECT COUNT(*)
                FROM   `tabStock Entry Detail` it
                WHERE  it.parent = se.name)                    AS item_count
        FROM   `tabStock Entry` se
        JOIN   `tabWork Order`  wo ON wo.name = se.work_order
        LEFT   JOIN `tabWarehouse` tw ON tw.name = se.to_warehouse
        LEFT   JOIN `tabWarehouse` fw ON fw.name = se.from_warehouse
        WHERE  {sql_where}
          AND  wo.custom_type = %(afp)s
        ORDER  BY se.posting_date DESC, se.creation DESC
        """,
        {**params, "afp": _AFP_TYPE},
        as_dict=True,
    )

    if farm:
        rows = [r for r in rows if (r.get("farm") or "") == farm]
    cf = crop_farms(crop)
    if cf is not None:
        rows = [r for r in rows if (r.get("farm") or "") in cf]

    # QR availability flag + a representative URL the Labels page can
    # render in the live preview. Pull every File attached to these SEs
    # and filter to images in Python — mirrors what
    # ``spray_plan_labels._collect_labels`` does when picking QRs for
    # the PDF, so the listing never disagrees with the renderer. A
    # SQL ``file_name LIKE '%.png'`` filter misses rows where the File
    # has only ``file_url`` populated (or odd casing), even though the
    # renderer would still pick them up.
    qr_counts: dict = {}
    qr_urls: dict = {}
    names = [r["name"] for r in rows]
    if names:
        image_exts = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp")
        public_root = frappe.get_site_path("public", "files")
        private_root = frappe.get_site_path("private", "files")
        file_rows = frappe.get_all(
            "File",
            filters={
                "attached_to_doctype": "Stock Entry",
                "attached_to_name": ("in", names),
            },
            fields=["attached_to_name", "file_url", "file_name", "creation"],
            order_by="attached_to_name, creation",
        )
        for fr in file_rows:
            # Fall back to the URL when ``file_name`` is missing — some
            # File docs only persist ``file_url``, and the renderer
            # tolerates that, so the listing should too.
            name_for_ext = (fr.get("file_name") or fr.get("file_url") or "").lower()
            if not name_for_ext.endswith(image_exts):
                continue
            # File doc can exist without the underlying bytes on disk —
            # the PDF renderer skips those, so the listing must too, or
            # the operator picks a row that looks printable but isn't.
            file_url = fr.get("file_url") or ""
            if file_url.startswith("/private/files/"):
                disk_path = os.path.join(private_root, file_url[len("/private/files/"):])
            elif file_url.startswith("/files/"):
                disk_path = os.path.join(public_root, file_url[len("/files/"):])
            else:
                disk_path = ""
            if not disk_path or not os.path.isfile(disk_path):
                continue
            se_name = fr["attached_to_name"]
            qr_counts[se_name] = qr_counts.get(se_name, 0) + 1
            # First-seen URL per SE wins. Earliest by creation order, so
            # the preview shows whichever QR was generated first.
            qr_urls.setdefault(se_name, file_url)

    for r in rows:
        r["total_qty"] = float(r["total_qty"] or 0)
        r["item_count"] = int(r["item_count"] or 0)
        r["qr_count"] = qr_counts.get(r["name"], 0)
        r["has_qr"] = r["qr_count"] > 0
        r["qr_image_url"] = qr_urls.get(r["name"], "")
        r["labels_printed"] = bool(r.get("labels_printed"))
        r["labels_print_count"] = int(r.get("labels_print_count") or 0)
        r["labels_printed_on"] = str(r["labels_printed_on"]) if r.get("labels_printed_on") else ""
        r["labels_printed_by"] = r.get("labels_printed_by") or ""
        r["biometric_status"] = r.get("biometric_status") or "Pending"

    farms = sorted({r["farm"] for r in rows if r.get("farm")})
    return {"rows": rows, "farms": farms}


# ----------------------------------------------------------------------
# Bulk biometric submit
# ----------------------------------------------------------------------
# The frontend has already called ``verify_employee`` (below) to get the
# scanned employee identity. We re-fetch the latest Biometric Logs row
# here as a freshness check — a curl-only attacker can't forge a scan
# because the row has to exist in the last couple of minutes, and the
# device hardware is the only source that writes it.
#
# The doctype's scan-time field is ``time`` (label "Timestamp"). Any
# ``log_type`` counts as a scan — the newest row in the window wins.
#
# The window is NOT hardcoded here — it honours upande_ta's single source
# of truth, ``Biometric Setting.stock_verification_window_minutes``, so
# scp's explicit store-keeper path and ta's background auto-verify path
# agree on how fresh a scan must be. Falls back to ta's own default when
# the setting is empty/zero.
_DEFAULT_VERIFY_WINDOW_MINUTES = 1


def _verify_window_seconds() -> int:
    """Scan freshness window (seconds), read from Biometric Setting so it
    stays coherent with upande_ta. Falls back to the ta default."""
    try:
        value = frappe.db.get_single_value(
            "Biometric Setting", "stock_verification_window_minutes"
        )
    except Exception:
        value = None
    minutes = int(value) if value and int(value) > 0 else _DEFAULT_VERIFY_WINDOW_MINUTES
    return minutes * 60


def _latest_biometric_log() -> dict | None:
    threshold = add_to_date(now_datetime(), seconds=-_verify_window_seconds())
    rows = frappe.db.sql(
        """
        SELECT name, employee, employee_name, biometric_id, `time`
        FROM   `tabBiometric Logs`
        WHERE  `time` > %(t)s
        ORDER  BY `time` DESC
        LIMIT  1
        """,
        {"t": threshold},
        as_dict=True,
    )
    return rows[0] if rows else None


@frappe.whitelist()
def verify_employee() -> dict:
    """Return the most recent biometric scan for the 'place your finger'
    UX prompt the frontend shows before ``submit_with_biometric``.

    scp's own copy of the verify step — the logic lives here in code
    instead of in a site-stored Desk Server Script, so the page has no
    external dependency. Mirrors that script's response shape so the
    frontend treats it as a drop-in: the log row on success, or
    ``{"error": ...}`` when no fresh scan exists."""
    _check_perm()
    scan = _latest_biometric_log()
    if scan:
        return scan
    return {"error": "Please place finger on the Biometric Device"}


# A bulk submit is sent a few transfers at a time so each request is short and the
# page can show progress (one request for thirty transfers ran past the server's
# timeout). The scan, though, is only fresh for the Biometric Setting window —
# three minutes on live — so later chunks could not each demand a new one. The
# first call checks the scan and opens a RUN for exactly the transfers selected;
# the chunks quote the run. It authorises nothing beyond that selection, for
# that user, and lapses after `_RUN_TTL_SECONDS`.
_RUN_TTL_SECONDS = 30 * 60


def _run_key(run: str) -> str:
    return f"scp:biometric-submit-run:{run}"


def _real_docstatus(name: str):
    """The Stock Entry's docstatus as the database holds it right now."""
    try:
        return frappe.db.get_value("Stock Entry", name, "docstatus")
    except Exception:
        return None


def _parse_names(names) -> list:
    if isinstance(names, str):
        try:
            names = json.loads(names)
        except (ValueError, TypeError):
            names = [n.strip() for n in names.split(",") if n.strip()]
    if not isinstance(names, list) or not names:
        frappe.throw("No Stock Entries selected.", frappe.ValidationError)
    return names


def _fresh_scan_or_throw() -> dict:
    scan = _latest_biometric_log()
    if not scan:
        window_min = _verify_window_seconds() // 60
        frappe.throw(
            f"No biometric scan in the last {window_min} "
            f"minute{'s' if window_min != 1 else ''} — please place "
            "your finger on the device and try again.",
            frappe.ValidationError,
        )
    return scan


@frappe.whitelist()
def begin_biometric_submit(names: str | list) -> dict:
    """Check the scan once and authorise this selection for a chunked submit.

    Returns ``{run, scanned, count}``. Pass ``run`` to each
    ``submit_with_biometric`` chunk; the scan is not re-read for them.
    """
    _check_perm()
    names = _parse_names(names)
    scan = _fresh_scan_or_throw()
    run = frappe.generate_hash(length=16)
    frappe.cache.set_value(
        _run_key(run),
        {"user": frappe.session.user, "names": list(names), "scan": dict(scan)},
        expires_in_sec=_RUN_TTL_SECONDS,
    )
    return {
        "run": run,
        "count": len(names),
        "scanned": {
            "employee": scan["employee"],
            "employee_name": scan["employee_name"],
            "biometric_id": scan["biometric_id"],
        },
    }


@frappe.whitelist()
def submit_with_biometric(names: str | list, run: str | None = None) -> dict:
    """Authorise + submit each Stock Entry in ``names`` against the
    most recent biometric scan.

    Per-SE validation:
      * SE must exist and be a draft Material Transfer for Manufacture.
      * SE must have a ``bio_employee`` assigned.
      * The scanned employee must match ``bio_employee``.
      * Mark ``biometric_status = Verified`` (+ verified_at / matched log).
      * Save, then submit.

    Returns ``{ok: int, failed: int, results: [{name, ok, error}]}``.
    A single failure in the loop doesn't abort the others — the
    operator sees a per-row outcome and retries only the failures.

    With ``run`` (from ``begin_biometric_submit``) this is one chunk of a
    bulk submit, authorised by the scan taken when the run began."""
    _check_perm()
    names = _parse_names(names)

    if run:
        # A chunk of a run opened by `begin_biometric_submit`: the scan was
        # checked then, for exactly these transfers and this user.
        held = frappe.cache.get_value(_run_key(run))
        if not held:
            frappe.throw(
                "This submission has expired — place your finger on the "
                "device and submit the remaining entries again.",
                frappe.ValidationError,
            )
        if held.get("user") != frappe.session.user:
            frappe.throw("This submission belongs to another user.", frappe.PermissionError)
        stray = [n for n in names if n not in set(held.get("names") or [])]
        if stray:
            frappe.throw(
                f"{', '.join(stray)} {'was' if len(stray) == 1 else 'were'} not part "
                "of the scanned selection.",
                frappe.PermissionError,
            )
        scan = held["scan"]
    else:
        scan = _fresh_scan_or_throw()

    scanned_emp = scan["employee"]
    scanned_name = scan["employee_name"]
    biometric_id = scan["biometric_id"]
    results: list = []
    ok_count = 0
    failed_count = 0

    for name in names:
        try:
            doc = frappe.get_doc("Stock Entry", name)
            err = _transfer_submit_error({
                "name": name,
                "docstatus": doc.docstatus,
                "purpose": doc.purpose,
                "bio_employee": doc.bio_employee,
            })
            if err:
                raise frappe.ValidationError(err)
            stock_err = _stock_gate_error(name)
            if stock_err:
                raise frappe.ValidationError(stock_err)

            expected = doc.bio_employee
            expected_name = doc.bio_employee_name or expected
            if expected != scanned_emp:
                raise frappe.ValidationError(
                    f"{name}: biometric belongs to {scanned_name} but "
                    f"the entry is assigned to {expected_name}.",
                )

            # New upande_ta model: mark verified via direct fields (no
            # biometric_data child table).
            doc.bio_employee = scanned_emp
            doc.biometric_status = "Verified"
            doc.biometric_verified_at = now_datetime()
            if scan.get("name"):
                doc.matched_biometric_log = scan["name"]
            # Skip link validation (dangling Employee.department fetched onto
            # Stock Entry.department where the Department master is unrestored;
            # see assign_biometric_employee).
            # The batches, chosen by the rule rather than by hand. Anything the
            # storesman already picked stands; a row naming an expired batch or
            # with nothing left in the store stops THIS transfer and says why,
            # while the rest of the selection carries on.
            filled = autofill_batches(doc)
            doc.flags.ignore_links = True
            doc.save(ignore_permissions=False)
            doc.submit()
            # Commit each transfer the moment it is through. The rollback below
            # is a full ROLLBACK, not a savepoint: with one commit at the end, a
            # failure on the 15th transfer quietly undid the 14 before it while
            # the response still listed them as submitted — and a request that
            # ran past the server's timeout lost every one of them.
            frappe.db.commit()
            # Report what the database says, not what the code expects: ok only
            # when the row is really docstatus 1 after the commit.
            status = _real_docstatus(name)
            if status != 1:
                raise frappe.ValidationError(
                    f"{name}: submit finished but the entry is not submitted "
                    f"(docstatus {status})."
                )
            ok_count += 1
            results.append(
                {"name": name, "ok": True, "error": None, "docstatus": status,
                 "batches_filled": len(filled)}
            )
        except Exception as e:
            failed_count += 1
            results.append({"name": name, "ok": False, "error": _error_text(e),
                            "docstatus": _real_docstatus(name)})
            # Rollback the failed save attempt; the loop continues on
            # the remaining SEs without leaving a half-saved doc behind.
            # Only this transfer is undone — the ones before it are committed.
            frappe.db.rollback()

    frappe.db.commit()
    return {
        "ok":      ok_count,
        "failed":  failed_count,
        "results": results,
        "scanned": {
            "employee":      scanned_emp,
            "employee_name": scanned_name,
            "biometric_id":  biometric_id,
        },
        "method": "biometric",
    }


def _allow_submit_without_biometric() -> bool:
    """Whether the GM has enabled the biometric-bypass fallback."""
    try:
        return bool(
            frappe.db.get_single_value(
                "Scouting and Crop Protection Settings", "allow_submit_without_biometric"
            )
        )
    except Exception:
        return False


@frappe.whitelist()
def get_submission_gating() -> dict:
    """Lightweight poll target so the store-keeper page can reflect a GM's
    biometric-gating toggle live, without a full page reload / re-fetch of
    the whole draft list."""
    _check_perm()
    return {"allow_submit_without_biometric": _allow_submit_without_biometric()}


@frappe.whitelist()
def submit_without_biometric(names: str | list) -> dict:
    """Submit each transfer SE in ``names`` WITHOUT a biometric scan.

    Gated behind ``Scouting and Crop Protection Settings.allow_submit_without_biometric`` —
    throws if a manager has not enabled it. Shares eligibility validation
    with the biometric path via ``_transfer_submit_error`` but performs no
    scan check and sets no verification fields itself. In the intended
    device-down case no fresh scan exists, so ``biometric_status`` stays
    "Pending" with no ``matched_biometric_log`` and the SE reads as manual.
    (``doc.save()`` still runs upande_ta's ``auto_verify_biometric`` validate
    hook; if a fresh matching scan happens to exist it will legitimately mark
    the SE Verified — which is correct, that IS a biometric authorisation.)
    The submitting user is captured by Frappe's built-in ``modified_by``.

    Returns ``{ok, failed, results, method}`` — same shape as the biometric
    path minus ``scanned`` (there was no scan), plus ``method="manual"``.
    """
    _check_perm()

    if not _allow_submit_without_biometric():
        frappe.throw(
            "Submitting without biometric is disabled. Ask a manager to "
            "enable it in Scouting and Crop Protection Settings → Submission Gating.",
            frappe.ValidationError,
        )

    names = _parse_names(names)

    results: list = []
    ok_count = 0
    failed_count = 0

    for name in names:
        try:
            doc = frappe.get_doc("Stock Entry", name)
            err = _transfer_submit_error({
                "name": name,
                "docstatus": doc.docstatus,
                "purpose": doc.purpose,
                "bio_employee": doc.bio_employee,
            })
            if err:
                raise frappe.ValidationError(err)
            stock_err = _stock_gate_error(name)
            if stock_err:
                raise frappe.ValidationError(stock_err)

            # Same as the biometric path: the rule picks the batches nobody
            # chose, and only an expired one or an empty store stops this row.
            filled = autofill_batches(doc)
            # No scan — set no verification fields here; the validate hook
            # leaves biometric_status "Pending" absent a fresh matching scan.
            # Skip link validation (dangling fetched department; see
            # assign_biometric_employee).
            doc.flags.ignore_links = True
            doc.save(ignore_permissions=False)
            doc.submit()
            # Per transfer, for the same reason as the biometric path: a later
            # failure's rollback must not take the earlier submits with it.
            frappe.db.commit()
            # Report what the database says, not what the code expects: ok only
            # when the row is really docstatus 1 after the commit.
            status = _real_docstatus(name)
            if status != 1:
                raise frappe.ValidationError(
                    f"{name}: submit finished but the entry is not submitted "
                    f"(docstatus {status})."
                )
            ok_count += 1
            results.append(
                {"name": name, "ok": True, "error": None, "docstatus": status,
                 "batches_filled": len(filled)}
            )
        except Exception as e:
            failed_count += 1
            results.append({"name": name, "ok": False, "error": _error_text(e),
                            "docstatus": _real_docstatus(name)})
            frappe.db.rollback()

    frappe.db.commit()
    return {
        "ok": ok_count,
        "failed": failed_count,
        "results": results,
        "method": "manual",
    }


# ----------------------------------------------------------------------
# Batches on a draft transfer
# ----------------------------------------------------------------------
# Batch tracking is on for 533 chemical items, so a transfer cannot be
# submitted until every outgoing row names a batch — and nothing in SCP
# ever set one. These three read availability, propose a batch per row,
# and write back what the storesman accepted. The rule itself lives in
# `batch_suggestion`, kept pure and tested away from the database.

def _batch_rows_needing_attention(name: str) -> list:
    """Every row on this draft, with whether it needs a batch and has one.

    One query, not one per row: a transfer runs to thirty lines and this is
    read on a page the store is standing at.
    """
    return frappe.db.sql(
        """
        SELECT sed.idx, sed.item_code, sed.item_name, sed.qty, sed.uom,
               sed.s_warehouse, sed.t_warehouse,
               COALESCE(sed.batch_no, '') AS batch_no,
               i.has_batch_no
        FROM   `tabStock Entry Detail` sed
        JOIN   `tabItem` i ON i.name = sed.item_code
        WHERE  sed.parent = %(name)s
        ORDER  BY sed.idx
        """,
        {"name": name},
        as_dict=True,
    )


def _row_stock_qty(row) -> float:
    """What the row moves in stock units — the unit a batch is counted in."""
    cf = float(row.conversion_factor or 1) or 1.0
    return float(row.transfer_qty or 0) or float(row.qty or 0) * cf


def _planned_batches(stock_entry: str) -> dict:
    """The batch the plan's creator chose on the floor plan, per (item, store).

    Read from the source Work Order's ``custom_batch_no``. The store keeper's
    suggestion and the submit-time fill start from it, as long as the store
    still holds some of it; otherwise the store's own rule decides.
    """
    wo = frappe.db.get_value("Stock Entry", stock_entry, "work_order")
    if not wo or not frappe.db.has_column("Work Order Item", "custom_batch_no"):
        return {}
    out = {}
    for r in frappe.get_all(
        "Work Order Item",
        filters={"parent": wo, "custom_batch_no": ["is", "set"]},
        fields=["item_code", "source_warehouse", "custom_batch_no"],
    ):
        out[(r.item_code, r.source_warehouse)] = r.custom_batch_no
    return out


def _held(batch_no, pool) -> bool:
    return bool(batch_no) and any(
        b.get("batch_no") == batch_no
        and float(b.get("qty") or 0) > 0
        and not b.get("zero_valued")
        for b in pool
    )


def _plan_row(row, pool, today, prefer=None):
    """The batches that will cover this row, or a refusal saying why not.

    Returns ``(pieces, error)``: `pieces` in the row's own unit, ready for
    `_write_batch_pieces`; `error` a sentence for the storesman when the store
    cannot cover the row from batches it actually holds.
    """
    need = _row_stock_qty(row)
    if prefer and any(b.get("batch_no") == prefer and b.get("zero_valued") for b in pool):
        return None, transfer_stock_gate.unvalued_message(row.item_code, prefer, row.s_warehouse)
    plan = batch_suggestion.allocate(need, pool, today, prefer=prefer)
    if prefer and not any(p["batch_no"] == prefer for p in plan["picks"]):
        return None, (
            f"Row {row.idx}: batch {prefer} has no {row.item_code} left in "
            f"{row.s_warehouse}. Choose one the store still holds."
        )
    if not plan["picks"] and any(b.get("zero_valued") for b in pool):
        bad = next(b["batch_no"] for b in pool if b.get("zero_valued"))
        return None, (
            f"Row {row.idx}: " + transfer_stock_gate.unvalued_message(
                row.item_code, bad, row.s_warehouse)
        )
    if not plan["picks"]:
        return None, (
            f"Row {row.idx}: {row.item_code} has no batch with stock left in "
            f"{row.s_warehouse}. Receive the delivery against a batch, or "
            "issue this row from a store that has one."
        )
    if plan["short"] > 0:
        held = need - plan["short"]
        return None, (
            f"Row {row.idx}: {row.item_code} needs {frappe.utils.flt(need, 3)} but "
            f"{row.s_warehouse} holds only {frappe.utils.flt(held, 3)} across its "
            "batches. Top the store up, or issue the rest from another store."
        )
    pieces = batch_suggestion.split_quantities(
        plan["picks"],
        row_qty=row.qty,
        conversion_factor=row.conversion_factor,
        precision=row.precision("qty") or 3,
    )
    return pieces, None


def _write_batch_pieces(doc, row, pieces) -> None:
    """Put the batches on the draft: the row takes the first, copies take the rest.

    A Stock Entry row carries ONE batch, so a row the rule spreads over several
    batches becomes several rows, each a copy of the original with its own batch
    and its share of the quantity. The copies sit directly under the original,
    so the transfer still reads in the work order's order, and the work order's
    transferred quantity — a sum per item — comes out the same.

    This is the step that was missing. FEFO reaches for the small, nearly empty
    batch first; writing only that batch over the whole row asked it for stock
    it did not hold, ERPNext refused, and the transfer rolled back. On live that
    was 81 of the 254 stuck spray transfers.
    """
    first = pieces[0]
    row.batch_no = first["batch_no"]
    row.qty = first["qty"]
    row.transfer_qty = first["transfer_qty"]
    # Same reason as `apply_transfer_batches`: without this ERPNext builds its
    # own bundle by FIFO and refuses the submit.
    if hasattr(row, "use_serial_batch_fields"):
        row.use_serial_batch_fields = 1

    if len(pieces) == 1:
        return

    template = row.as_dict()
    for key in ("name", "idx", "serial_and_batch_bundle", "creation", "modified"):
        template.pop(key, None)

    copies = []
    for piece in pieces[1:]:
        data = dict(template)
        data.update(
            batch_no=piece["batch_no"],
            qty=piece["qty"],
            transfer_qty=piece["transfer_qty"],
            use_serial_batch_fields=1,
        )
        copies.append(doc.append("items", data))

    # `append` puts the copies at the bottom; move them up under their original.
    others = [r for r in doc.items if r not in copies]
    at = others.index(row) + 1
    doc.items = others[:at] + copies + others[at:]
    for i, r in enumerate(doc.items, start=1):
        r.idx = i


def autofill_batches(doc) -> list:
    """Fill every blank batch row on a draft by the store's own rule.

    MOST ROWS ARRIVE WITH NO BATCH. That is the normal state of a transfer the
    app created, and asking a person to choose for each one — thirty rows, codes
    differing by four digits in the middle, five in the morning — is what
    produced 5,213 rows of migration placeholder and not one real batch. The
    rule already knows the answer: first-expiry-first-out, real stock before
    filler. So the submit applies it, and the panel exists for the cases where
    the storesman disagrees.

    It stops for exactly two things, because both are decisions a person has to
    make somewhere other than this page:

      * a row already naming an EXPIRED batch — the drum should not leave, and
        the transfer says so by name rather than failing later inside ERPNext
      * a row the store cannot cover — no batch of that item with stock left, or
        not enough across all of them, which is a delivery problem, not a
        picking one

    Half-filling is never an option: a transfer that looks answered and is not
    is worse than one that plainly refused.

    A row the rule spreads over several batches is split into one row per batch
    (`_write_batch_pieces`) — a single row can only carry one.

    Returns what it wrote, as ``[{item_code, batch_no, qty}]`` (one entry per
    batch, so a split row appears more than once). Mutates the doc in memory;
    the caller saves.
    """
    rows = [r for r in doc.items if frappe.db.get_value("Item", r.item_code, "has_batch_no")]
    if not rows:
        return []

    today = frappe.utils.today()

    # Anything already chosen is respected — unless it has expired, which is
    # the one case where "someone chose this" is not a reason to keep it.
    for row in rows:
        current = (row.batch_no or "").strip()
        if not current:
            continue
        expiry = frappe.db.get_value("Batch", current, "expiry_date")
        if expiry and frappe.utils.getdate(expiry) < frappe.utils.getdate(today):
            frappe.throw(
                f"Row {row.idx}: {row.item_code} names batch {current}, which "
                f"expired on {frappe.utils.formatdate(expiry)}. Choose another "
                "batch on the transfers page — the picker offers what this "
                "store still holds — or send the drum back before issuing it.",
                frappe.ValidationError,
            )

    blanks = [r for r in rows if not (r.batch_no or "").strip()]
    if not blanks:
        return []

    available = available_in_store(
        [(r.item_code, r.s_warehouse) for r in blanks if r.s_warehouse]
    )

    # Plan every row before writing any: a transfer that cannot be covered is
    # refused whole, never left half-batched.
    planned = _planned_batches(doc.name)
    plans = []
    for row in blanks:
        pool = available.get((row.item_code, row.s_warehouse), [])
        prefer = planned.get((row.item_code, row.s_warehouse))
        pieces, error = _plan_row(row, pool, today, prefer=prefer if _held(prefer, pool) else None)
        if error:
            frappe.throw(error, frappe.ValidationError)
        plans.append((row, pieces))

    filled = []
    for row, pieces in plans:
        item_code = row.item_code
        _write_batch_pieces(doc, row, pieces)
        for piece in pieces:
            filled.append({"item_code": item_code, "batch_no": piece["batch_no"], "qty": piece["qty"]})

    return filled


def batch_health(names: list) -> dict:
    """Per draft: how many rows carry a batch that has already expired.

    Read for the whole list in one query, because it decides whether a row on
    the transfers page is selectable at all and the page draws dozens of rows.

    ONLY EXPIRY COUNTS HERE. A row with no batch yet is the normal state of a
    fresh transfer and the system fills it on the way out; a batch near its
    expiry is the one FEFO wants issued FIRST, and flagging it would mean the
    stock about to go off is the stock nobody may move. An expired batch is the
    one case where the answer is "not this drum, and not today".

    Never cached, never stamped on the document: the flag is recomputed every
    time the list is read, so replacing the batch clears it with no extra step.
    A checkbox that stays disabled after the storesman has fixed the problem is
    worse than one that was never disabled.
    """
    names = [n for n in (names or []) if n]
    if not names:
        return {}

    rows = frappe.db.sql(
        """
        SELECT sed.parent, sed.batch_no, b.expiry_date
        FROM   `tabStock Entry Detail` sed
        JOIN   `tabItem` i  ON i.name = sed.item_code AND i.has_batch_no = 1
        LEFT   JOIN `tabBatch` b ON b.name = sed.batch_no
        WHERE  sed.parent IN %(names)s
        """,
        {"names": names},
        as_dict=True,
    )

    today = frappe.utils.getdate()
    out = {n: {"expired": 0, "unbatched": 0} for n in names}
    for r in rows:
        if not (r["batch_no"] or "").strip():
            out[r["parent"]]["unbatched"] += 1
        elif r["expiry_date"] and frappe.utils.getdate(r["expiry_date"]) < today:
            out[r["parent"]]["expired"] += 1
    return out


@frappe.whitelist()
def suggest_transfer_batches(name: str) -> dict:
    """What to issue for each row of a draft transfer, and what is behind it.

    Proposes rather than decides. Every row comes back with the batch the store
    rule picks, the batches it could have picked, and the numbers — quantity in
    stock, expiry, days left — so the storesman can see why and change it.

    A row that already names a batch is reported as `settled` and never
    reproposed: this fills blanks, it does not overrule someone who has decided.

    Note for whoever reads the expiry column and finds it empty: only 17 of the
    site's 12,191 batches carry an expiry date, so first-expiry-first-out is in
    practice first-in-first-out by batch age. That is the right fallback, but the
    dates are the real fix and they are a data job, not a code one.
    """
    _check_perm()
    name = (name or "").strip()
    if not name:
        return {"rows": [], "needs_batch": 0, "unfilled": 0}

    today = frappe.utils.today()
    rows = _batch_rows_needing_attention(name)
    pairs = [
        (r["item_code"], r["s_warehouse"])
        for r in rows
        if r.get("has_batch_no") and r.get("s_warehouse")
    ]
    available = available_in_store(pairs)

    # Which of the batches already named have expired. A settled row is normally
    # left alone, but an expired one is the single thing that stops the transfer
    # leaving, so it gets the picker back rather than a read-only badge.
    named = {r["batch_no"] for r in rows if (r.get("batch_no") or "").strip()}
    expiry_of = (
        {
            b["name"]: b["expiry_date"]
            for b in frappe.get_all(
                "Batch",
                filters={"name": ["in", list(named)]},
                fields=["name", "expiry_date"],
            )
        }
        if named
        else {}
    )

    def _expired(batch_no: str) -> bool:
        exp = expiry_of.get(batch_no)
        return bool(exp and frappe.utils.getdate(exp) < frappe.utils.getdate(today))

    zero = zero_valued_batches(
        {(r["item_code"], r["batch_no"], r["s_warehouse"]) for r in rows
         if (r.get("batch_no") or "").strip() and r.get("s_warehouse")}
    )
    planned = _planned_batches(name)
    out = []
    unfilled = 0
    for r in rows:
        # Same rule as the floor plan (`batch_requirement`): a batch is required only for a
        # tracked item that has batches in the source store (or already names one).
        held = available.get((r["item_code"], r["s_warehouse"]), [])
        req = batch_requirement(r.get("has_batch_no"), len(held) + (1 if (r["batch_no"] or "").strip() else 0))
        needs = req["required"]
        entry = {
            "no_batches": req["no_batches"],
            "idx": r["idx"],
            "item_code": r["item_code"],
            "item_name": r["item_name"] or r["item_code"],
            "qty": float(r["qty"] or 0),
            "uom": r["uom"] or "",
            "warehouse": r["s_warehouse"] or "",
            # The destination too: the store page shows one table now, with the
            # batch beside the store it goes to, rather than a list of rows and
            # a second list underneath naming the same rows again.
            "to_warehouse": r["t_warehouse"] or "",
            "batch_no": r["batch_no"],
            "needs_batch": needs,
            "settled": bool(needs and r["batch_no"]),
            "unvalued": bool(
                needs and r["batch_no"]
                and (r["item_code"], r["batch_no"], r["s_warehouse"]) in zero
            ),
            "expired": bool(needs and r["batch_no"] and _expired(r["batch_no"])),
            "suggestion": None,
            "picks": [],
            "short": 0.0,
            "options": [],
        }
        # A row is offered a choice when it has none, and when the one it has
        # has expired — those are the two cases a person still has to answer.
        if needs and (not r["batch_no"] or entry["expired"]):
            pool = available.get((r["item_code"], r["s_warehouse"]), [])
            prefer = planned.get((r["item_code"], r["s_warehouse"]))
            plan = batch_suggestion.allocate(
                entry["qty"], pool, today, prefer=prefer if _held(prefer, pool) else None
            )
            entry["picks"] = plan["picks"]
            entry["short"] = plan["short"]
            entry["suggestion"] = plan["picks"][0]["batch_no"] if plan["picks"] else None
            entry["options"] = [
                batch_suggestion.describe(b, today)
                for b in batch_suggestion.rank_batches(pool, today)
            ] + [
                # Shown, so nobody wonders where it went, but not choosable.
                batch_suggestion.describe(b, today)
                for b in pool
                if b.get("zero_valued") and float(b.get("qty") or 0) > 0
            ]
            if not entry["suggestion"]:
                unfilled += 1
        out.append(entry)

    expired_rows = sum(1 for e in out if e["expired"])

    return {
        "rows": out,
        "needs_batch": sum(1 for r in out if r["needs_batch"]),
        "unfilled": unfilled,
        "expired": expired_rows,
    }


def _clear_rows(doc, idxs=None) -> list:
    """Take the batch off rows of a DRAFT transfer, merging split rows back.

    ``idxs`` are row numbers (None = every batched row). A row the store rule spread
    over several batches (`_write_batch_pieces`) is a run of ADJACENT rows — the
    copies sit directly under the original — alike in item, source store, target
    store and unit, each carrying a batch. Nothing else marks the split, so that is
    how it is recognised: unassigning any one piece folds the whole run back into its
    first row, with the quantities summed, so the stock the plan asked for is
    preserved. A lone row just loses its batch and any bundle ERPNext (or the panel)
    had built for it.

    Returns ``[{item_code, qty, merged}]`` per row left unbatched. Mutates the
    draft in memory; the caller saves.
    """
    if doc.docstatus != 0:
        frappe.throw(f"{doc.name} is already submitted or cancelled.")
    rows = list(doc.items)

    def _batched(r):
        return bool((r.batch_no or "").strip() or r.get("serial_and_batch_bundle"))

    def _key(r):
        return (r.item_code, r.s_warehouse or "", r.t_warehouse or "", r.uom or "")

    chosen = [r for r in rows if _batched(r) and (idxs is None or int(r.idx) in idxs)]
    seen, runs = set(), []
    for r in chosen:
        if id(r) in seen:
            continue
        at = rows.index(r)
        lo = hi = at
        while lo > 0 and _batched(rows[lo - 1]) and _key(rows[lo - 1]) == _key(r):
            lo -= 1
        while hi + 1 < len(rows) and _batched(rows[hi + 1]) and _key(rows[hi + 1]) == _key(r):
            hi += 1
        run = rows[lo : hi + 1]
        seen.update(id(x) for x in run)
        runs.append(run)

    drop, bundles, out = set(), [], []
    for run in runs:
        head = run[0]
        head.qty = sum(float(x.qty or 0) for x in run)
        head.transfer_qty = sum(float(x.transfer_qty or 0) for x in run)
        for x in run:
            if x.get("serial_and_batch_bundle"):
                bundles.append(x.serial_and_batch_bundle)
        for x in run[1:]:
            drop.add(id(x))
        head.batch_no = None
        head.serial_and_batch_bundle = None
        if hasattr(head, "use_serial_batch_fields"):
            head.use_serial_batch_fields = 0
        out.append({"item_code": head.item_code, "qty": head.qty, "merged": len(run) - 1})

    if drop:
        doc.items = [r for r in rows if id(r) not in drop]
        for i, r in enumerate(doc.items, start=1):
            r.idx = i
    for b in bundles:
        # The row no longer points at it; a draft bundle is nobody's now.
        if frappe.db.get_value("Serial and Batch Bundle", b, "docstatus") == 0:
            doc.flags.ignore_links = True
            frappe.delete_doc("Serial and Batch Bundle", b, force=True, ignore_permissions=True)
    return out


@frappe.whitelist()
def get_zero_valued_batches() -> dict:
    """Batches that hold stock but came in at no value, for the store's "fix these"
    list. Read-only — nothing is corrected here; the storekeeper fixes the valuation
    (a Stock Reconciliation or the purchase receipt rate) in the desk."""
    _check_perm()
    allowed = allowed_stores_for()
    rows = zero_valued_stock()
    if allowed is not None:
        rows = [r for r in rows if r["warehouse"] in set(allowed)]
    return {"rows": rows}


@frappe.whitelist()
def clear_transfer_batches(name: str, idxs=None) -> dict:
    """Unassign batches on a draft transfer: the given rows, or all when ``idxs`` is empty.

    Rows the rule had split are merged back into one (see `_clear_rows`). The rows then
    read as unbatched again, so the panel proposes the suggestion afresh and the submit
    would fill them by the store's own rule.
    """
    _check_perm()
    name = (name or "").strip()
    if not name:
        frappe.throw("No stock entry given.")
    if isinstance(idxs, str):
        idxs = frappe.parse_json(idxs) if idxs.strip() else None
    wanted = {int(i) for i in idxs} if idxs else None
    doc = frappe.get_doc("Stock Entry", name)
    if doc.docstatus != 0:
        frappe.throw(f"{name} is already submitted or cancelled.")
    if (doc.purpose or "") != _SE_PURPOSE:
        frappe.throw(f"{name} is not a {_SE_PURPOSE}.")
    if wanted:
        known = {int(r.idx) for r in doc.items}
        missing = sorted(wanted - known)
        if missing:
            frappe.throw(f"{name} has no row {missing[0]}.")
    cleared = _clear_rows(doc, wanted)
    if cleared:
        doc.save()
        frappe.db.commit()
    return {"updated": len(cleared), "cleared": cleared}


@frappe.whitelist()
def apply_transfer_batches(name: str, picks) -> dict:
    """Write the accepted batches onto the draft, by row index.

    `picks` is `{idx: batch_no}` — whatever the storesman agreed to, which may
    be every proposal or three of them. Writing by index rather than by item
    matters: the same chemical can appear twice on one transfer, out of two
    warehouses, and a by-item write would put the same batch on both.

    A chosen batch holding less than the row needs is used first and the rule
    covers the rest, splitting the row one per batch — `split` in the response
    names those rows.

    Refuses rather than half-writes. A batch that is not a real batch of that
    item, one with no stock in that store, a store that cannot cover the row at
    all, or a row that already has a batch, stops the whole call — a transfer with
    some rows silently skipped is worse than one that did not save, because the
    storesman would submit it believing it done.
    """
    _check_perm()
    name = (name or "").strip()
    if not name:
        frappe.throw("No stock entry given.")
    if isinstance(picks, str):
        picks = frappe.parse_json(picks)
    all_picks = {str(k): (v or "").strip() for k, v in (picks or {}).items()}
    # An empty batch is an instruction to UNASSIGN that row (`_clear_rows`).
    to_clear = [k for k, v in all_picks.items() if not v]
    picks = {k: v for k, v in all_picks.items() if v}
    if not picks and not to_clear:
        return {"updated": 0, "rows": []}

    doc = frappe.get_doc("Stock Entry", name)
    if doc.docstatus != 0:
        frappe.throw(f"{name} is already submitted or cancelled.")
    if (doc.purpose or "") != _SE_PURPOSE:
        frappe.throw(f"{name} is not a {_SE_PURPOSE}.")

    cleared = []
    if to_clear:
        # Clearing runs first and may merge or drop rows, which renumbers the
        # draft; a pick for another row is therefore refused alongside it rather
        # than applied to whichever row now holds that index.
        if picks:
            frappe.throw("Unassign batches and choose batches in separate calls.")
        known = {str(r.idx) for r in doc.items}
        for idx in to_clear:
            if idx not in known:
                frappe.throw(f"{name} has no row {idx}.")
        cleared = _clear_rows(doc, {int(i) for i in to_clear})
        doc.save()
        frappe.db.commit()
        return {"updated": len(to_clear), "rows": sorted(to_clear, key=int), "cleared": cleared, "split": []}

    by_idx = {str(row.idx): row for row in doc.items}
    for idx, batch_no in picks.items():
        row = by_idx.get(idx)
        if not row:
            frappe.throw(f"{name} has no row {idx}.")
        current = (row.batch_no or "").strip()
        if current and current != batch_no:
            # Refusing to overwrite protects a choice somebody made. An expired
            # batch is not a choice worth protecting — it is the one thing on
            # the page that has to change before the transfer can go at all, and
            # making the storesman clear it in the desk first is the step that
            # does not happen.
            expiry = frappe.db.get_value("Batch", current, "expiry_date")
            spent = expiry and frappe.utils.getdate(expiry) < frappe.utils.getdate()
            if not spent:
                frappe.throw(
                    f"Row {idx} already has batch {row.batch_no}. "
                    "Clear it first if it needs changing."
                )
        owner = frappe.db.get_value("Batch", batch_no, "item")
        if not owner:
            frappe.throw(f"Batch {batch_no} does not exist.")
        if owner != row.item_code:
            frappe.throw(
                f"Batch {batch_no} belongs to {owner}, not {row.item_code} on row {idx}."
            )

    # The chosen batch goes first; when it holds less than the row needs, the
    # rule covers the rest and the row is split, one row per batch. Every row is
    # planned before any is written, so a refusal leaves the draft untouched.
    #
    # `use_serial_batch_fields` is set on every row written (in
    # `_write_batch_pieces`). NAMING THE BATCH IS NOT ENOUGH ON ITS OWN: with
    # Stock Settings' `auto_create_serial_and_batch_bundle_for_outward` on —
    # which it is here — ERPNext builds its own Serial and Batch Bundle for every
    # outgoing row by its own FIFO rule, and then refuses the submit:
    #
    #   At row 1: Serial and Batch Bundle ... has already created.
    #   Please remove the values from the serial no or batch no fields.
    #
    # Nothing else sets it for a transfer built here: a row from
    # `make_stock_entry(work_order)` arrives at 0.
    today = frappe.utils.today()
    rows = [by_idx[idx] for idx in picks]
    available = available_in_store(
        [(r.item_code, r.s_warehouse) for r in rows if r.s_warehouse]
    )
    plans = []
    for idx, batch_no in picks.items():
        row = by_idx[idx]
        pool = available.get((row.item_code, row.s_warehouse), [])
        pieces, error = _plan_row(row, pool, today, prefer=batch_no)
        if error:
            frappe.throw(error)
        plans.append((row, pieces))

    split = []
    for row, pieces in plans:
        if len(pieces) > 1:
            split.append({
                "item_code": row.item_code,
                "batches": [p["batch_no"] for p in pieces],
            })
        _write_batch_pieces(doc, row, pieces)

    doc.save()
    frappe.db.commit()
    return {
        "updated": len(picks),
        "rows": sorted(picks.keys(), key=int),
        "split": split,
    }
