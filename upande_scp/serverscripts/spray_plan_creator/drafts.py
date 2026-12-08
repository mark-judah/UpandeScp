"""CRUD endpoints for draft Spray Plan Work Orders (workflow_state='Pending Submission')."""
from __future__ import annotations

import json

import frappe
from frappe.utils import flt, getdate

from ..common import crop_catalog, crop_protection
from ..spray_compliance import api as compliance
from . import block_groups, lateness, planning_window, team_rules
from .scope import _resolve_user_scope
from .validation import (
    derive_cost_center, validate_preventive_reason, validate_rate_in_limits,
    validate_targets_in_scope,
)


def _require_creator() -> str:
    user = frappe.session.user
    if user == "Administrator":
        return user
    # Use a direct DB query (bypassing the role cache) so that roles added in
    # the same test session are visible immediately.
    has_role = frappe.db.exists(
        "Has Role",
        {"parenttype": "User", "parent": user, "role": "SCP Spray Plan Creator"},
    )
    if not has_role:
        frappe.throw("Only SCP Spray Plan Creator can use this endpoint.", title="Forbidden")
    return user


def _assert_in_scope(payload: dict, scope: dict) -> None:
    gh = payload.get("custom_greenhouse")
    if not gh:
        frappe.throw("Greenhouse is required.")
    if not scope["warehouses"]:
        frappe.throw(f"Greenhouse {gh} is outside your farm scope.", title="Out of scope")
    in_scope = {w["name"] for w in scope["warehouses"]}
    if gh not in in_scope:
        frappe.throw(f"Greenhouse {gh} is outside your farm scope.", title="Out of scope")
    for block in payload.get("_blocks") or []:
        if block not in in_scope:
            frappe.throw(f"Block {block} is outside your farm scope.", title="Out of scope")
    # Kit (if provided) must be in a warehouse in scope. Kits live in
    # `Spray Equipment Details` (Data field `kit`), but we only check by
    # warehouse - the kit lookup is via custom_kit string.
    team = payload.get("custom_spray_team")
    if team:
        team_farm = frappe.db.get_value("Spray Team", team, "custom_farm")
        if team_farm and team_farm not in scope["farms"]:
            frappe.throw(f"Team {team} belongs to a farm outside your scope.",
                         title="Out of scope")


def _own_draft(wo_name: str) -> "frappe.Document":
    wo = frappe.get_doc("Work Order", wo_name)
    if wo.owner != frappe.session.user and frappe.session.user != "Administrator":
        frappe.throw("You can only modify your own drafts.", title="Forbidden")
    if wo.workflow_state != "Pending Submission":
        frappe.throw("This plan has moved past Pending Submission and cannot be edited.")
    return wo


def _assert_same_company(company: str, refs: list[tuple[str, str | None]]) -> None:
    """Check that every (label, warehouse_or_kit_name) pair resolves to ``company``.

    `refs` is a list of ``(human_label, warehouse_name)`` tuples. Empty
    warehouse values are skipped. Each warehouse's ``company`` field must
    equal ``company`` or we throw a clear cross-company error.
    """
    for label, warehouse in refs:
        if not warehouse:
            continue
        wh_company = frappe.db.get_value("Warehouse", warehouse, "company")
        if wh_company and wh_company != company:
            frappe.throw(
                f"{label} '{warehouse}' belongs to company '{wh_company}', but "
                f"this plan is for '{company}'. All warehouses on a spray plan "
                "must belong to the same company.",
                title="Cross-company warehouse",
            )


def _resolve_cost_center_with_override(
    override: str | None, greenhouse: str, company: str | None,
) -> str:
    """Return the cost center that should be persisted on the plan.

    Resolution order:
      1. ``override`` (set by the operator via the picker) — validated to exist
         in the same company and be enabled/non-group; otherwise we throw a
         clear error rather than silently fall back, so the user notices
         their pick was wrong.
      2. ``derive_cost_center(greenhouse)`` — the explicit-field → exact →
         fuzzy chain that the React/www pages already use for the default.

    The override path is the new addition; the derive path preserves the
    previous behaviour for callers (or older clients) that don't send a
    `custom_cost_center` field.
    """
    if override:
        override = override.strip()
    if override:
        cc = frappe.db.get_value(
            "Cost Center",
            override,
            ["name", "company", "disabled", "is_group"],
            as_dict=True,
        )
        if not cc:
            frappe.throw(
                f"Cost Center '{override}' not found. Pick another or leave blank "
                "to use the auto-resolved value.",
                title="Invalid Cost Center",
            )
        if cc.get("disabled"):
            frappe.throw(
                f"Cost Center '{override}' is disabled.",
                title="Invalid Cost Center",
            )
        if cc.get("is_group"):
            frappe.throw(
                f"Cost Center '{override}' is a group — pick a leaf Cost Center.",
                title="Invalid Cost Center",
            )
        if company and cc.get("company") and cc["company"] != company:
            frappe.throw(
                f"Cost Center '{override}' belongs to company '{cc['company']}', "
                f"but this plan is for '{company}'. Pick a Cost Center in the "
                "same company.",
                title="Cross-company Cost Center",
            )
        return cc["name"]
    return derive_cost_center(greenhouse)


def _resolve_item_code(value: str) -> str:
    """Resolve a chemical payload's ``item_code`` to a real ``Item.name``.

    The legacy spray-plan creator UI only captures the chemical's display
    *name* in its input field (e.g. ``"SECURE 36% SC"``) while the actual
    ``Item.name`` at Upande is a numeric code (e.g. ``"1112012"``). Without
    this resolver, ERPNext's ``make_stock_entry`` later fails with
    ``DoesNotExistError`` when it tries to look up the Item by what is
    actually its display name — blocking the GM approval flow entirely.

    Resolution order:
      1. ``value`` is already an Item primary key → return as-is.
      2. Exactly one Item has ``item_name = value`` → return that Item's
         primary key.
      3. Otherwise throw a clear error so the operator knows which
         chemical is unknown / ambiguous.
    """
    value = (value or "").strip()
    if not value:
        frappe.throw("Chemical item_code is required.")
    if frappe.db.exists("Item", value):
        return value
    rows = frappe.get_all(
        "Item",
        filters={"item_name": value},
        fields=["name"],
        limit=2,
    )
    if len(rows) == 1:
        return rows[0]["name"]
    if len(rows) > 1:
        frappe.throw(
            f"Chemical '{value}' matches {len(rows)} Items by name. "
            "The BOM needs to reference the exact Item code instead of the "
            "display name.",
            title="Ambiguous chemical",
        )
    frappe.throw(
        f"Chemical '{value}' is not a known Item. Check the BOM or "
        "update the chemicals list before saving.",
        title="Unknown chemical",
    )


def _coerce_date_str(value) -> str:
    """Return a YYYY-MM-DD string for a date-ish input, or empty string.

    Accepts ISO strings ("2026-05-19T08:00:00"), date strings, datetime /
    date objects (as returned by frappe.db when reading Datetime/Date
    columns). Falsy inputs return "".
    """
    if not value:
        return ""
    if hasattr(value, "date") and callable(value.date):
        try:
            return value.date().isoformat()
        except Exception:
            pass
    if hasattr(value, "isoformat") and callable(value.isoformat):
        try:
            return value.isoformat()[:10]
        except Exception:
            pass
    s = str(value).strip()
    if "T" in s:
        s = s.split("T", 1)[0]
    if " " in s:
        s = s.split(" ", 1)[0]
    return s[:10]


def _find_same_day_duplicates(
    greenhouse: str | None,
    scheduled_iso,
    *,
    exclude_wo: str | None = None,
) -> list[str]:
    """Return the names of other Application-Floor-Plan Work Orders that
    target the same greenhouse on the same calendar day.

    Looks at every WO (own + others) that hasn't been cancelled, so the
    planner sees conflicts across the whole farm. Returns an empty list
    when either input is missing. ``scheduled_iso`` may be a string or a
    ``datetime``.
    """
    if not greenhouse:
        return []
    target_date = _coerce_date_str(scheduled_iso)
    if not target_date:
        return []
    rows = frappe.db.sql(
        """SELECT name FROM `tabWork Order`
           WHERE custom_type = 'Application Floor Plan'
             AND docstatus < 2
             AND custom_greenhouse = %s
             AND DATE(custom_scheduled_application_time) = %s
             AND (%s = '' OR name != %s)
           ORDER BY creation DESC
           LIMIT 10""",
        (greenhouse, target_date, exclude_wo or "", exclude_wo or ""),
    )
    return [r[0] for r in rows]


def _build_duplicate_warning(wo_names: list[str], greenhouse: str, scheduled_iso) -> str | None:
    if not wo_names:
        return None
    date = _coerce_date_str(scheduled_iso)
    others = ", ".join(wo_names[:3])
    extra = f" +{len(wo_names) - 3} more" if len(wo_names) > 3 else ""
    return (
        f"Heads up: {len(wo_names)} other plan(s) already exist for "
        f"{greenhouse} on {date} ({others}{extra})."
    )


def _resolve_kit_warehouse(kit_name: str | None) -> str | None:
    """Look up the warehouse linked to a spray kit. Returns None if the kit
    isn't recognised — the WO will still insert (wip_warehouse stays empty)
    and the operator can fix the kit/warehouse mapping later."""
    if not kit_name:
        return None
    return frappe.db.get_value(
        "Spray Equipment Details", {"kit": kit_name}, "warehouse"
    )


def _derive_plan_company(payload: dict) -> str:
    """Return the Company for a draft plan, derived from the greenhouse.

    Throws if the greenhouse isn't linked to a company.
    """
    greenhouse = payload.get("custom_greenhouse")
    if not greenhouse:
        frappe.throw("Greenhouse is required to derive Company.")
    company = frappe.db.get_value("Warehouse", greenhouse, "company")
    if not company:
        frappe.throw(
            f"Warehouse '{greenhouse}' has no Company set. Configure the "
            "greenhouse's company before creating spray plans for it.",
            title="Warehouse misconfigured",
        )
    return company


DEFAULT_METHOD = "Spraying (foliar)"


def _apply_method_default(payload: dict) -> dict:
    """Copy of ``payload`` with a method of application (blank -> the default)."""
    out = dict(payload)
    if not out.get("custom_method_of_application"):
        out["custom_method_of_application"] = DEFAULT_METHOD
    return out


def _apply_payload(wo, payload: dict) -> None:
    pass_fields = [
        "custom_greenhouse", "custom_classification", "custom_preventive_reason",
        "custom_spray_type", "custom_scope", "custom_scope_details",
        "custom_kit", "custom_method_of_application", "custom_spray_team",
        "custom_water_ph", "custom_water_hardness", "custom_water_volume", "custom_area",
        "custom_scheduled_application_time",
    ]
    for f in pass_fields:
        if f in payload:
            wo.set(f, payload[f])

    # Mirror the operator-picked spray date onto ERPNext's `planned_start_date`
    # so the standard WO calendar/timeline lands on the right day. Without
    # this, ERPNext defaults the field to `now()` and a plan scheduled for
    # next week shows up as "today" in stock-planning reports.
    scheduled = payload.get("custom_scheduled_application_time")
    if scheduled:
        wo.planned_start_date = scheduled

    targets = payload.get("custom_targets") or []
    if isinstance(targets, list):
        wo.custom_targets = "\n".join(targets)
    elif isinstance(targets, str):
        wo.custom_targets = targets

    snap = payload.get("custom_weather_snapshot")
    wo.custom_weather_snapshot = json.dumps(snap) if isinstance(snap, dict) else (snap or "")

    # Per-plan team roster. The operator picks a Spray Team to seed the rows
    # in the UI, then adds/removes individuals without mutating the master
    # team. ``auto_material_issue.py`` reads this child table first; an empty
    # list intentionally falls back to the master team there.
    if "custom_spray_plan_team_members" in payload:
        members = payload.get("custom_spray_plan_team_members") or []
        wo.custom_spray_plan_team_members = []
        seen_emps: set[str] = set()
        for m in members:
            emp = (m.get("employee") or "").strip()
            if not emp or emp in seen_emps:
                continue
            seen_emps.add(emp)
            wo.append("custom_spray_plan_team_members", {
                "employee": emp,
                "role": (m.get("role") or "").strip(),
            })

    chems = payload.get("chemicals") or []
    wo.required_items = []
    rate_overridden = False
    for c in chems:
        # Resolve display name -> real Item primary key. Legacy UI sends
        # display names; the React UI sends real codes. Either is OK now.
        real_code = _resolve_item_code(c.get("item_code"))
        # Pull a clean display name from the Item if the payload didn't
        # provide one — keeps the WO readable when ERPNext doesn't fetch
        # the name from the link target itself.
        item_name = c.get("item_name") or frappe.db.get_value(
            "Item", real_code, "item_name"
        ) or real_code
        wo.append("required_items", {
            "item_code": real_code,
            "item_name": item_name,
            "stock_uom": c.get("uom") or c.get("stock_uom"),
            "source_warehouse": c.get("source_warehouse") or c.get("source"),
            "required_qty": c.get("application_rate") or c.get("rate") or c.get("qty") or 0,
            # CRITICAL: without this, ERPNext's make_stock_entry skips the
            # row when building Material Transfer for Manufacture, returning
            # an SE with empty items that then fails MandatoryError on insert.
            "include_item_in_manufacturing": 1,
            # The batch the planner reserved (optional; see reservations.py).
            "custom_batch_no": c.get("batch_no") or None,
            # Which determinant this line is dosed by ("Hectarage" | "Water");
            # blank on old lines, which then follow the place's rule.
            "custom_rate_basis": c.get("rate_basis") if c.get("rate_basis") in ("Hectarage", "Water") else None,
        })
        if c.get("_rate_differs_from_bom"):
            rate_overridden = True
    wo.custom_rate_overridden = 1 if rate_overridden else 0

    # Re-entry window. Computed here — server-side, on every write — because
    # this is the only path that creates Application Floor Plan WOs. It used to
    # be populated solely by the Desk form script, so a plan nobody opened in
    # the Desk (i.e. nearly all of them) carried no re-entry data at all, and
    # `spray_session.get_*` handed the mobile app a blank window.
    #
    # The interval comes from the Chemical/Foliar sidecar, not the old
    # `Item.custom_reentry_interval_hrs` (deleted when the sidecars took over
    # product metadata).
    wo.custom_reentry_period_hrs = crop_protection.max_reentry_interval_hrs(
        [r.item_code for r in wo.required_items if r.item_code]
    )
    wo.custom_reentry_time = crop_protection.reentry_time(
        wo.custom_scheduled_application_time, wo.custom_reentry_period_hrs
    )
    # Pre-harvest interval, same source (Spray Product) and same max-over-the-mix
    # rule. Only the days are an estimate here; `harvest_after` is stamped when the
    # spray actually ends (spray_plan_creator.reentry.apply_spray_end).
    wo.custom_phi_days = crop_protection.max_phi_days(
        [r.item_code for r in wo.required_items if r.item_code]
    )


def _crew_warnings(wo) -> list[str]:
    """Crew members on leave (or leave pending) on the plan date — warnings only.

    Planning never refuses on availability: the plan date may be days away, and leave
    is often entered late. The refusal, if the setting asks for one, comes when the
    crew is confirmed on the morning (``spray_session.update_work_order_team``).
    """
    from upande_scp.serverscripts.common import crew_availability as CA

    day = wo.planned_start_date or wo.custom_scheduled_application_time
    employees = [r.employee for r in (wo.custom_spray_plan_team_members or []) if r.employee]
    if not day or not employees:
        return []
    try:
        return CA.check_crew(employees, getdate(day), can_block=False)["messages"]
    except Exception:
        frappe.log_error(frappe.get_traceback(), "drafts: crew availability check failed")
        return []


def _compliance_payload(wo, payload: dict) -> dict:
    """The plan as the spray check sees it, read off the WO after
    `_apply_payload`: resolved item codes, and the stored greenhouse/targets/
    spray time when an update payload leaves them out."""
    return {
        **payload,
        "custom_greenhouse": wo.custom_greenhouse,
        "custom_targets": (wo.custom_targets or "").split("\n"),
        "custom_scheduled_application_time": wo.custom_scheduled_application_time,
        "chemicals": [{"item_code": r.item_code} for r in wo.required_items],
    }


def _mix_needs_water(payload: dict, chems: list[dict]) -> bool:
    """A water volume is required only when some line is dosed per an amount of water.

    Each line's basis is its own ``rate_basis`` when valid, else the place's rule
    (blocks by area, greenhouses by water) or the crop group's choice. A plan whose
    lines all resolve to Area carries no water volume, in a block or a greenhouse.
    """
    from ..common.spray_rates import line_basis, needs_water, place_kind_of

    gh = payload.get("custom_greenhouse")
    kind = place_kind_of(gh)
    crop = crop_catalog.crop_for_greenhouse(gh) if gh else None
    lines = [c for c in chems if c.get("item_code")]
    if not lines:
        return kind != "block"
    bases = [line_basis(c.get("rate_basis"), crop, kind) for c in lines]
    return needs_water([c["item_code"] for c in lines], crop, line_bases=bases)


def _validate_payload(payload: dict, scope: dict) -> None:
    classification = payload.get("custom_classification") or ""
    validate_preventive_reason(classification, payload.get("custom_preventive_reason"))
    if not payload.get("_skip_target_validation"):
        validate_targets_in_scope(
            classification,
            payload.get("custom_targets") or [],
            greenhouse=payload.get("custom_greenhouse"),
            crop=crop_catalog.crop_for_greenhouse(payload.get("custom_greenhouse")),
        )
    if not payload.get("_skip_bom_validation"):
        bom = payload.get("production_item")
        if not bom:
            frappe.throw("Tank mix (BOM) is required.")
        if not frappe.db.exists("BOM", {"name": bom, "docstatus": 1, "is_active": 1}):
            frappe.throw(f"BOM {bom} is not active.")
    chems = payload.get("chemicals") or []
    if not chems and not payload.get("_allow_zero_chems"):
        frappe.throw("Add at least one chemical to the plan.")
    if flt(payload.get("custom_water_volume")) <= 0 and _mix_needs_water(payload, chems):
        frappe.throw("Water volume (L) is required and must be greater than zero.")
    _reject_untargeted(chems)
    limits = {}
    for c in chems:
        validate_rate_in_limits(
            c.get("item_code"), c.get("application_rate") or c.get("rate") or 0, limits
        )


def _reject_untargeted(chems: list[dict]) -> None:
    """A pest-control product with no registered target never goes on a plan.

    The pickers already leave these out (`list_chemical_items`, the tank-mix
    list), but that is a search filter: a saved payload was never checked, so a
    trap, a predator or an unregistered chemical could still be posted. Foliars
    and the non-target types (adjuvant, pH buffer, growth regulator) are not
    affected — see `spray_compliance.rules.is_non_target`."""
    from ..spray_compliance.context import untargeted_items

    codes = {c.get("item_code") for c in chems if c.get("item_code")}
    if not codes:
        return
    bad = sorted(codes & set(untargeted_items()))
    if bad:
        names = frappe.get_all("Item", filters={"name": ("in", bad)}, pluck="item_name")
        frappe.throw(
            "These products have no registered target, so they cannot go on a spray "
            f"plan: {', '.join(names or bad)}. Add the pests or diseases they are "
            "registered for on the Spray Product first.",
            title="Product without a target",
        )


@frappe.whitelist()
def create_draft_spray_plan(payload):
    user = _require_creator()
    if isinstance(payload, str):
        payload = frappe.parse_json(payload)
    scope = _resolve_user_scope(user)
    if not scope["farms"] and user != "Administrator":
        frappe.throw("You have no farm access. Please contact an Administrator.", title="No access")
    # Block group: settles custom_greenhouse (largest block) before any check.
    payload["_blocks"] = block_groups.normalise_payload_blocks(payload)
    _assert_in_scope(payload, scope)
    _validate_payload(payload, scope)
    lateness.assert_not_in_past(payload.get("custom_scheduled_application_time"))

    # R15: a bad alert must refuse BEFORE the plan is inserted.
    alert = (payload.get("alert") or "").strip()
    if alert:
        from upande_scp.serverscripts.scouting import thresholds_check

        thresholds_check.assert_alert_for_plan(
            alert, payload["custom_greenhouse"], payload.get("custom_targets") or []
        )

    company = _derive_plan_company(payload)
    cost_center = _resolve_cost_center_with_override(
        payload.get("custom_cost_center"),
        payload["custom_greenhouse"],
        company,
    )

    # The frontend sends `production_item` as a BOM name (Chemical Mix BOM).
    # ERPNext's Work Order expects `production_item` to be an Item code and
    # the BOM separately as `bom_no`. Resolve the BOM to its FG item here.
    bom_name = payload.get("production_item")
    bom_meta = frappe.db.get_value(
        "BOM", bom_name, ["item", "name", "company"], as_dict=True
    ) if bom_name else None
    if not bom_meta:
        frappe.throw(
            f"BOM {bom_name!r} not found. Pick a valid Chemical Mix tank mix.",
            title="Invalid tank mix",
        )
    if bom_meta.get("company") and bom_meta["company"] != company:
        frappe.throw(
            f"Tank mix '{bom_meta['name']}' belongs to company "
            f"'{bom_meta['company']}', but the greenhouse is for '{company}'. "
            "Pick a tank mix for the same company.",
            title="Cross-company tank mix",
        )

    # Reject any cross-company warehouse references up-front so the user
    # gets a clear error instead of ERPNext's cryptic InvalidWarehouseCompany.
    chem_sources = [
        ((c.get("source_warehouse") or c.get("source")) or None)
        for c in (payload.get("chemicals") or [])
    ]
    _assert_same_company(company, [
        ("Greenhouse", payload["custom_greenhouse"]),
        *[(f"Chemical source {i + 1}", w) for i, w in enumerate(chem_sources)],
    ])
    block_rows = block_groups.build_block_rows(
        payload["_blocks"], payload["custom_greenhouse"], cost_center,
    )

    # Derive WIP warehouse from the picked kit (Spray Equipment Details.warehouse)
    # so ERPNext's make_stock_entry has a target for the Material Transfer.
    wip_warehouse = _resolve_kit_warehouse(payload.get("custom_kit"))

    wo = frappe.new_doc("Work Order")
    wo.flags.ignore_mandatory = True
    wo.company = company
    wo.custom_type = "Application Floor Plan"
    wo.workflow_state = "Pending Submission"
    wo.production_item = bom_meta["item"]
    # bom_no is the picked tank-mix BOM only until we mint a per-plan BOM that
    # actually matches this plan's chemicals (below).
    wo.bom_no = bom_meta["name"]
    wo.qty = 1
    wo.custom_cost_center = cost_center
    wo.fg_warehouse = payload["custom_greenhouse"]
    if wip_warehouse:
        wo.wip_warehouse = wip_warehouse
    _apply_payload(wo, _apply_method_default(payload))
    planning_window.enforce(payload.get("custom_scheduled_application_time"))
    team_warnings = team_rules.enforce(
        wo, rows_sent="custom_spray_plan_team_members" in payload
    )
    block_groups.apply_blocks(wo, block_rows)
    compliance_result = compliance.enforce_on_save(_compliance_payload(wo, payload), wo)

    # Mint a per-plan BOM (one per plan, for traceability + to keep bom_no in
    # lockstep with the recipe). production_item stays the tank-mix FG item.
    from upande_scp.serverscripts.spray_plan_creator.bom_resolver import (
        create_bom_for_plan,
        set_plan_bom_wo,
    )
    plan_bom = create_bom_for_plan(wo)
    if plan_bom:
        wo.bom_no = plan_bom

    wo.insert(ignore_permissions=True)

    # The plan BOM was minted before the WO had a name; backfill the 1:1 backlink.
    if plan_bom:
        set_plan_bom_wo(plan_bom, wo.name)

    # Saved from a Scouting Alert's "Create curative plan" (thresholds D7): link
    # the plan to the alert and mark it Converted (validated above, pre-insert).
    if alert:
        thresholds_check.convert_to_plan(alert, wo.name, payload["custom_greenhouse"])

    warnings: list[str] = []
    dup_warning = _build_duplicate_warning(
        _find_same_day_duplicates(
            payload.get("custom_greenhouse"),
            payload.get("custom_scheduled_application_time"),
            exclude_wo=wo.name,
        ),
        payload["custom_greenhouse"],
        payload.get("custom_scheduled_application_time"),
    )
    if dup_warning:
        warnings.append(dup_warning)
    warnings.extend(_crew_warnings(wo))
    warnings.extend(team_warnings)

    return {"work_order": wo.name, "summary": _summarize(wo), "warnings": warnings,
            "compliance": compliance_result}


_SENT_BACK = ("custom_sent_back_note", "custom_sent_back_by", "custom_sent_back_on")


def _sent_back_fields() -> list[str]:
    """The send-back columns, where this site has them yet (added on migrate)."""
    return [f for f in _SENT_BACK if frappe.db.has_column("Work Order", f)]


def _attach_sent_back(r: dict) -> None:
    """A draft an approver returned carries its note; others carry None.

    A plan sent back stays a draft until resubmitted, so "is in the drafts and
    has a send-back stamp" is exactly the Sent back section. The stamp outlives a
    resubmit on purpose; once resubmitted the plan simply leaves the drafts."""
    note = r.pop("custom_sent_back_note", None)
    by = r.pop("custom_sent_back_by", None)
    on = r.pop("custom_sent_back_on", None)
    r["sent_back"] = (
        {"note": note, "by": by, "by_name": frappe.utils.get_fullname(by) if by else None,
         "on": str(on) if on else None}
        if on else None
    )


@frappe.whitelist()
def list_my_draft_plans() -> list[dict]:
    user = _require_creator()
    rows = frappe.get_all(
        "Work Order",
        filters={
            "owner": user,
            "docstatus": 0,
            "workflow_state": "Pending Submission",
            "custom_type": "Application Floor Plan",
        },
        fields=[
            "name", "custom_greenhouse", "custom_classification", "custom_targets",
            "custom_scheduled_application_time", "custom_water_volume",
            *_sent_back_fields(),
        ],
        order_by="creation desc",
        limit=200,
    )
    for r in rows:
        r["chemical_count"] = frappe.db.count("Work Order Item", {"parent": r["name"]})
        r["greenhouse"] = r.pop("custom_greenhouse")
        r["classification"] = r.pop("custom_classification")
        r["targets"] = (r.pop("custom_targets") or "").split("\n") if r.get("custom_targets") else []
        r["scheduled_date"] = r.pop("custom_scheduled_application_time")
        r["total_water_volume"] = r.pop("custom_water_volume")
        _attach_sent_back(r)
        dups = _find_same_day_duplicates(
            r["greenhouse"], r["scheduled_date"], exclude_wo=r["name"],
        )
        r["has_warnings"] = bool(dups)
        r["warning_text"] = _build_duplicate_warning(
            dups, r["greenhouse"], r["scheduled_date"],
        )
    return rows


@frappe.whitelist()
def get_draft_plan(name: str) -> dict:
    _require_creator()
    wo = _own_draft(name)
    return _expand_wo(wo)


@frappe.whitelist()
def update_draft_plan(name: str, payload):
    user = _require_creator()
    if isinstance(payload, str):
        payload = frappe.parse_json(payload)
    wo = _own_draft(name)
    prev_bom = wo.bom_no  # superseded auto-BOM to retire after re-minting
    scope = _resolve_user_scope(user)
    sends_blocks = "custom_blocks" in payload
    payload["_blocks"] = block_groups.normalise_payload_blocks(payload) if sends_blocks else []
    _assert_in_scope(payload, scope)
    _validate_payload(payload, scope)
    # Re-checked only when the date moved: a draft whose day has since passed can
    # still have its chemicals edited.
    lateness.assert_not_in_past(
        payload.get("custom_scheduled_application_time"),
        previous=wo.custom_scheduled_application_time,
    )

    company = _derive_plan_company(payload) if payload.get("custom_greenhouse") else wo.company
    if payload.get("custom_greenhouse"):
        wo.company = company
        wo.custom_cost_center = _resolve_cost_center_with_override(
            payload.get("custom_cost_center"),
            payload["custom_greenhouse"],
            company,
        )
    elif payload.get("custom_cost_center"):
        # No greenhouse change but the user picked a different cost center
        # on the existing greenhouse — accept it after a same-company check.
        wo.custom_cost_center = _resolve_cost_center_with_override(
            payload["custom_cost_center"], wo.fg_warehouse or "", wo.company,
        )

    # See create_draft_spray_plan: the payload `production_item` is the BOM
    # name; the WO needs the BOM's FG Item code on `production_item` and the
    # BOM name on `bom_no`.
    bom_name = payload.get("production_item")
    if bom_name and bom_name != wo.bom_no:
        bom_meta = frappe.db.get_value(
            "BOM", bom_name, ["item", "name", "company"], as_dict=True
        )
        if not bom_meta:
            frappe.throw(
                f"BOM {bom_name!r} not found. Pick a valid Chemical Mix tank mix.",
                title="Invalid tank mix",
            )
        if bom_meta.get("company") and bom_meta["company"] != company:
            frappe.throw(
                f"Tank mix '{bom_meta['name']}' belongs to company "
                f"'{bom_meta['company']}', but this plan is for '{company}'. "
                "Pick a tank mix for the same company.",
                title="Cross-company tank mix",
            )
        wo.production_item = bom_meta["item"]
        wo.bom_no = bom_meta["name"]

    chem_sources = [
        ((c.get("source_warehouse") or c.get("source")) or None)
        for c in (payload.get("chemicals") or [])
    ]
    _assert_same_company(company, [
        ("Greenhouse", payload.get("custom_greenhouse") or wo.custom_greenhouse),
        *[(f"Chemical source {i + 1}", w) for i, w in enumerate(chem_sources)],
    ])

    prev_gh = wo.custom_greenhouse
    _apply_payload(wo, payload)
    if payload.get("custom_scheduled_application_time"):
        planning_window.enforce(payload["custom_scheduled_application_time"])
    team_warnings = team_rules.enforce(
        wo, rows_sent="custom_spray_plan_team_members" in payload
    )
    if sends_blocks:
        block_groups.apply_blocks(wo, block_groups.build_block_rows(
            payload["_blocks"], wo.custom_greenhouse, wo.custom_cost_center,
        ))
    elif wo.get("custom_blocks") and (
        wo.custom_greenhouse != prev_gh
        or wo.custom_blocks[0].cost_center != wo.custom_cost_center
    ):
        # Blocks not re-sent: keep the group unless its primary block or cost
        # centre moved underneath it, which would make the rows stale.
        if wo.custom_greenhouse in {r.block for r in wo.custom_blocks}:
            block_groups.apply_blocks(wo, block_groups.build_block_rows(
                [r.block for r in wo.custom_blocks], wo.custom_greenhouse,
                wo.custom_cost_center,
            ))
        else:
            block_groups.apply_blocks(wo, [])
    compliance_result = compliance.enforce_on_save(
        _compliance_payload(wo, payload), wo, exclude_wo=wo.name,
    )

    # Re-mint a per-plan BOM matching the (possibly edited) recipe, then retire
    # the superseded auto-BOM if nothing else references it.
    from upande_scp.serverscripts.spray_plan_creator.bom_resolver import (
        cancel_orphan_plan_bom,
        create_bom_for_plan,
    )
    plan_bom = create_bom_for_plan(wo)
    if plan_bom:
        wo.bom_no = plan_bom

    wo.flags.ignore_mandatory = True
    wo.save(ignore_permissions=True)

    if plan_bom and prev_bom and prev_bom != plan_bom:
        cancel_orphan_plan_bom(prev_bom, keep_wo=wo.name)

    warnings: list[str] = []
    gh_for_check = payload.get("custom_greenhouse") or wo.custom_greenhouse
    sched_for_check = (
        payload.get("custom_scheduled_application_time")
        or wo.custom_scheduled_application_time
    )
    dup_warning = _build_duplicate_warning(
        _find_same_day_duplicates(gh_for_check, sched_for_check, exclude_wo=wo.name),
        gh_for_check,
        sched_for_check,
    )
    if dup_warning:
        warnings.append(dup_warning)
    warnings.extend(_crew_warnings(wo))
    warnings.extend(team_warnings)
    return {"work_order": wo.name, "summary": _summarize(wo), "warnings": warnings,
            "compliance": compliance_result}


@frappe.whitelist()
def delete_draft_plan(name: str) -> dict:
    _require_creator()
    wo = _own_draft(name)
    # A curative plan's alert goes back to Open instead of pointing at nothing.
    from upande_scp.serverscripts.scouting import thresholds_check

    thresholds_check.reopen_for_plan(wo.name)
    frappe.delete_doc("Work Order", wo.name, force=1, ignore_permissions=True)
    return {"deleted": name}


def _summarize(wo) -> dict:
    return {
        "name": wo.name,
        "greenhouse": wo.custom_greenhouse,
        "classification": wo.custom_classification,
        "scheduled_date": wo.custom_scheduled_application_time,
        "chemical_count": len(wo.required_items or []),
    }


def _expand_wo(wo) -> dict:
    from ..common.spray_rates import place_kind_of

    gh = wo.custom_greenhouse
    return {
        "name": wo.name,
        # What the edit form needs to rebuild the plan: the place's kind decides how a
        # rate becomes a quantity, the crop picks the rate rows, the farm the stores.
        # `bom_no` is the plan's own BOM (minted from its recipe), which the form opens
        # with so the saved rows stay as they are.
        "place_kind": place_kind_of(gh) if gh else None,
        "crop": crop_catalog.crop_for_greenhouse(gh) if gh else None,
        "farm": frappe.db.get_value("Warehouse", gh, "custom_farm") if gh else None,
        "bom_no": wo.bom_no,
        "custom_greenhouse": wo.custom_greenhouse,
        "custom_classification": wo.custom_classification,
        "custom_preventive_reason": wo.custom_preventive_reason,
        "custom_spray_type": wo.custom_spray_type,
        "custom_scope": wo.custom_scope,
        "custom_scope_details": wo.custom_scope_details,
        "custom_kit": wo.custom_kit,
        "custom_method_of_application": wo.custom_method_of_application,
        "custom_spray_team": wo.custom_spray_team,
        "custom_water_ph": wo.custom_water_ph,
        "custom_water_hardness": wo.custom_water_hardness,
        "custom_water_volume": wo.custom_water_volume,
        "custom_area": wo.custom_area,
        "custom_blocks": [
            {"block": r.block, "area_ha": r.area_ha, "cost_center": r.cost_center,
             "share": r.share}
            for r in (wo.get("custom_blocks") or [])
        ],
        "custom_targets": (wo.custom_targets or "").split("\n") if wo.custom_targets else [],
        "production_item": wo.production_item,
        "custom_cost_center": wo.custom_cost_center,
        "custom_scheduled_application_time": wo.custom_scheduled_application_time,
        "custom_rate_overridden": wo.custom_rate_overridden,
        "custom_weather_snapshot": frappe.parse_json(wo.custom_weather_snapshot or "null"),
        "chemicals": [
            {
                "item_code": r.item_code, "item_name": r.item_name,
                "stock_uom": r.stock_uom, "source_warehouse": r.source_warehouse,
                "batch_no": r.get("custom_batch_no"),
                "application_rate": r.required_qty,
                "rate_basis": r.get("custom_rate_basis") or None,
            }
            for r in (wo.required_items or [])
        ],
        "custom_spray_plan_team_members": [
            {
                "employee": m.employee,
                "employee_name": m.employee_name,
                "role": m.role,
            }
            for m in (wo.custom_spray_plan_team_members or [])
        ],
    }
