"""CSU scan + spray session endpoints for Application Floor Plan Work Orders.

This module owns the per-WO lifecycle transitions Part B introduced. All
endpoints serialise concurrent callers with ``SELECT ... FOR UPDATE`` on the
Work Order row so the "last-chemical-scanned" promotion to Tank Mix Manufactured
is exactly-once.

Endpoints:
  * ``register_csu_scan`` — mobile per-chemical scan. Idempotent on
    ``(work_order, item_code)``. On the final scan, creates+submits a
    Manufacture Stock Entry and a draft Spray Application Logsheet, and
    flips the WO to ``Tank Mix Manufactured``.
  * ``start_spray_session`` — opens a Sprayer Movement Session, stamps the
    SAL's application_start_time, flips the WO to ``Spraying In Progress``.
  * ``end_spray_session`` — fires Material Issue (via
    ``auto_material_issue.build_and_submit_material_issue``), submits SAL,
    closes the SMS, flips the WO to ``Completed``.
"""
from __future__ import annotations

import hashlib
import json
import re
from contextlib import contextmanager
from typing import Any

import frappe
from frappe.utils import flt, get_datetime, getdate, now_datetime, today

from upande_scp.serverscripts.common.timezone import to_site_naive
from upande_scp.serverscripts.spray_plan_ops.spray_plan_approval import (
    _derive_farm,
    _patch_zero_rates,
)
from upande_scp.serverscripts.spray_plan_creator.auto_material_issue import (
    build_and_submit_material_issue,
    resolve_supervisor_employee,
)
from upande_scp.serverscripts.spray_plan_creator import transfer_batches as TB
from upande_scp.serverscripts.spray_plan_creator.refusals import log_refusals
from upande_scp.serverscripts.spray_plan_creator.quantities import absolute_to_rate
from upande_scp.serverscripts.spray_plan_creator.validation import match_cost_center
from upande_scp.serverscripts.store.spray_stock_types import SE_TYPE_MIX

AFP_TYPE = "Application Floor Plan"

STATE_APPROVED = "Approved"
STATE_CHEMICAL_ISSUED = "Chemical Issued"
STATE_TANK_MIX_MANUFACTURED = "Tank Mix Manufactured"
STATE_SPRAYING_IN_PROGRESS = "Spraying In Progress"
STATE_COMPLETED = "Completed"


# ─────────────────────────────── shared helpers ──────────────────────────────


def _lock_wo(wo_name: str) -> str:
    """Row-lock the WO and return its current workflow_state."""
    row = frappe.db.sql(
        "SELECT name, workflow_state FROM `tabWork Order` WHERE name=%s FOR UPDATE",
        (wo_name,),
        as_dict=True,
    )
    if not row:
        frappe.throw(f"Work Order {wo_name} not found.")
    return row[0]["workflow_state"] or ""


@contextmanager
def wo_mutex(work_order: str, wait: int = 30):
    """Serialise whole requests for one Work Order, snapshot included.

    ``_lock_wo`` (SELECT ... FOR UPDATE) serialises the state *read*, but a request that
    waited on it still works from rows it read BEFORE the lock (the permission check loads
    the Work Order first). A slow first tap followed by a second tap therefore ran on
    stale ``produced_qty`` and ERPNext refused the second with "already manufactured".

    This takes a named advisory lock before anything else, commits to drop the request's
    read snapshot, runs the step, COMMITS, and only then releases — so the waiting request
    starts from what the first one wrote and converges on it. GET_LOCK is re-entrant per
    connection, so nesting is harmless.
    """
    key = "scp_wo_" + hashlib.md5(str(work_order).encode()).hexdigest()
    got = frappe.db.sql("SELECT GET_LOCK(%s, %s)", (key, wait))[0][0]
    if got != 1:
        frappe.throw(
            "This plan is still being processed from another request. "
            "Wait a moment and try again."
        )
    try:
        frappe.db.commit()  # fresh read snapshot now that we hold the lock
        yield
        frappe.db.commit()  # visible to the next holder BEFORE we release
    finally:
        # No explicit rollback on failure: frappe rolls the request back itself, and the
        # step's FOR UPDATE row lock holds any waiting request until it has.
        try:
            frappe.db.sql("SELECT RELEASE_LOCK(%s)", (key,))
        except Exception:
            pass


def _ensure_afp(wo) -> None:
    if getattr(wo, "custom_type", None) != AFP_TYPE:
        frappe.throw(
            f"Work Order {wo.name} is not an Application Floor Plan WO "
            f"(custom_type={wo.custom_type!r})."
        )


def _resolve_employee_from_session(employee: str | None = None) -> str:
    """Find the Employee to credit a scan to. Throws if there is none.

    ``employee`` names who actually took the chemical, for a session recorded offline and
    replayed later. Without it the scan is credited to whoever pressed Sync — which for a
    replayed session is the wrong person, and may be a different person entirely.
    """
    if employee and frappe.db.exists(
        "Employee", {"name": employee, "status": "Active"}
    ):
        return employee
    user = frappe.session.user
    if user and user not in ("Guest", "Administrator"):
        emp = frappe.db.get_value(
            "Employee",
            {"user_id": user, "status": "Active"},
            "name",
            order_by="modified DESC",
        )
        if emp:
            return emp
    frappe.throw(
        f"No active Employee linked to user {frappe.session.user!r}. "
        "Link the user to an Employee record to record scans."
    )


def _required_chemical_codes(wo) -> set[str]:
    """Distinct item_codes from wo.required_items (the chemicals to scan)."""
    return {
        r.item_code
        for r in (wo.required_items or [])
        if getattr(r, "item_code", None)
    }


def chemical_scans_of(names) -> dict[str, list[dict]]:
    """plan -> who scanned which chemical and when, oldest first.

    So a second phone (or someone viewing read-only) can say "X scanned this at 07:12".
    """
    names = [n for n in (names or []) if n]
    if not names:
        return {}
    rows = frappe.get_all(
        "Work Order Chemical Scan",
        filters={"parent": ["in", names], "parenttype": "Work Order"},
        fields=["parent", "item_code", "item_name", "scanned_by", "scanned_at"],
        order_by="scanned_at asc, idx asc",
        limit_page_length=0,
    )
    # scanned_by holds an Employee id (older rows may hold a user id): name either.
    who = list({r.scanned_by for r in rows if r.scanned_by})
    full = {}
    if who:
        full.update({e.name: e.employee_name for e in frappe.get_all(
            "Employee", filters={"name": ["in", who]}, fields=["name", "employee_name"])})
        full.update({u.name: u.full_name for u in frappe.get_all(
            "User", filters={"name": ["in", who]}, fields=["name", "full_name"])})
    out: dict[str, list[dict]] = {}
    for r in rows:
        out.setdefault(r.parent, []).append({
            "item_code": r.item_code,
            "item_name": r.item_name,
            "scanned_by": r.scanned_by,
            "scanned_by_name": full.get(r.scanned_by) or r.scanned_by,
            "scanned_at": str(r.scanned_at) if r.scanned_at else None,
        })
    return out


def _scanned_codes(wo) -> set[str]:
    return {
        s.item_code
        for s in (getattr(wo, "custom_chemical_scans", None) or [])
        if getattr(s, "item_code", None)
    }


# ──────────────────────── scan-verification method ───────────────────────────

SCAN_METHOD_LABELS = "labels"
SCAN_METHOD_TICK = "tick"

_SETTINGS = "Scouting and Crop Protection Settings"


@frappe.whitelist()
def get_scan_verification_method() -> dict[str, str]:
    """How a sprayer confirms each chemical taken from the CSU.

    ``labels`` (the default) requires scanning the printed QR label; ``tick``
    lets the sprayer tick to confirm instead, for farms where label printing
    isn't available.

    Read-only and callable by any signed-in user: every sprayer's chemical
    screen needs it to decide which control to render. Anything unrecognised
    or unset resolves to ``labels``, so a missing or garbled setting fails
    closed — toward requiring the scan, never toward skipping it.

    Writes go through the one existing path, ``settings.save_spray_plan_settings``
    (Settings → Spray Plan), which is already gated to the GM / System Manager
    and, because the field is a Select, has Frappe reject any value other than
    the two valid ones. Deliberately no setter here: a second write path for one
    field is how the two ends drift apart.
    """
    configured = frappe.db.get_single_value(_SETTINGS, "csu_scan_verification")
    method = (
        SCAN_METHOD_TICK
        if (configured or "").strip().lower() == SCAN_METHOD_TICK
        else SCAN_METHOD_LABELS
    )
    return {"method": method}


def _verify_qr(qr_payload, work_order: str, item_code: str) -> dict[str, Any]:
    """Verify a scanned label, or explain why it could not be.

    Refuses (throws) when the payload IS a traceable code but fails a check — a wrong
    plan, a cancelled transfer, a code that was never issued. Returns
    ``verified=False`` for a legacy text payload, which cannot be checked at all:
    those stickers are already in circulation and refusing them would stop work on
    the day this ships. The distinction is recorded on the scan row so the audit trail
    never claims a legacy scan proved something.
    """
    from upande_scp.serverscripts.qr import chemical_labels

    try:
        return chemical_labels.verify_scan(qr_payload, work_order, item_code)
    except chemical_labels.ScanRefused as e:
        frappe.throw(str(e), frappe.ValidationError)
    except Exception:
        # A fault in verification must not become a refusal to work; it is logged and
        # the scan is recorded as unverified.
        frappe.log_error(frappe.get_traceback(), "Chemical QR – verify failed")
        return {"verified": False, "why": "label check unavailable"}


def _assert_in_time(work_order: str) -> None:
    """Online steps are refused after the plan day's cut-off (offline replay checks the
    same rule in ``sync_spray_session`` and calls the underscore functions directly)."""
    if frappe.flags.get("scp_replay_work_order") == work_order:
        return
    from upande_scp.serverscripts.spray_plan_creator import lateness

    lateness.assert_session_in_time(work_order)


# ───────────────────────────── register_csu_scan ─────────────────────────────


@frappe.whitelist()
@log_refusals("register_csu_scan")
def register_csu_scan(
    work_order: str,
    item_code: str,
    qr_payload: str | None = None,
    csu_warehouse: str | None = None,
    gps_lat: float | None = None,
    gps_lon: float | None = None,
    scanned_at=None,
    employee: str | None = None,
) -> dict[str, Any]:
    """Upsert one chemical's scan row on a Work Order.

    Idempotent on (work_order, item_code) — re-scans update ``scanned_at`` and
    ``scanned_by``. When the last required chemical is scanned AND the WO is
    currently in ``Chemical Issued``, this call additionally:

      1. Builds + submits a Manufacture Stock Entry against the WO.
      2. Creates a draft Spray Application Logsheet linked back to the WO.
      3. Flips the WO to ``Tank Mix Manufactured``.

    Concurrent callers are serialised on the WO row, so the promotion is
    exactly-once.
    """
    if not work_order or not item_code:
        frappe.throw("work_order and item_code are required.")
    assert_can_operate(work_order, "scan")
    _assert_in_time(work_order)

    current_state = _lock_wo(work_order)
    wo = frappe.get_doc("Work Order", work_order)
    _ensure_afp(wo)

    required = _required_chemical_codes(wo)
    if item_code not in required:
        frappe.throw(
            f"Item {item_code} is not in this Work Order's required chemicals."
        )

    # Check the label against the transfer it came from. Until this existed the
    # payload was stored and never read, so the only test was that `item_code` — sent
    # by the client, alongside the scan — appeared on the WO: a label from another
    # greenhouse passed, and so did a typed code with no scan at all.
    verification = _verify_qr(qr_payload, work_order, item_code)

    employee = _resolve_employee_from_session(employee)
    # `scanned_at` is the moment the label was actually scanned, for a session recorded
    # offline. It dates the audit row only — the Manufacture is a separate explicit step
    # (`manufacture_tank_mix`), which takes its own posting moment.
    now = to_site_naive(scanned_at) or now_datetime()

    # Upsert on (work_order, item_code) via direct child-row operations. We
    # deliberately avoid ``wo.save()`` here — the WO is docstatus=1 and a full
    # save retriggers ERPNext's manufacturing validations even with the
    # ignore-update-after-submit flag, which is the wrong tool for what is
    # essentially an audit-log append.
    existing_name = frappe.db.get_value(
        "Work Order Chemical Scan",
        {
            "parent": wo.name,
            "parenttype": "Work Order",
            "parentfield": "custom_chemical_scans",
            "item_code": item_code,
        },
        "name",
    )

    payload: dict[str, Any] = {
        "scanned_by": employee,
        "scanned_at": now,
    }
    if csu_warehouse:
        payload["csu_warehouse"] = csu_warehouse
    if qr_payload:
        payload["qr_payload"] = qr_payload
    payload["qr_verified"] = 1 if verification.get("verified") else 0
    if gps_lat is not None:
        payload["gps_lat"] = flt(gps_lat)
    if gps_lon is not None:
        payload["gps_lon"] = flt(gps_lon)

    if existing_name:
        frappe.db.set_value(
            "Work Order Chemical Scan", existing_name, payload,
            update_modified=True,
        )
    else:
        child = frappe.get_doc({
            "doctype": "Work Order Chemical Scan",
            "parent": wo.name,
            "parenttype": "Work Order",
            "parentfield": "custom_chemical_scans",
            "item_code": item_code,
            **payload,
        })
        child.flags.ignore_permissions = True
        child.insert()

    # Reload so the scan list reflects the upsert.
    wo = frappe.get_doc("Work Order", wo.name)
    scanned = _scanned_codes(wo)
    all_scanned = required.issubset(scanned)

    response: dict[str, Any] = {
        "workflow_state": current_state,
        "all_scanned": all_scanned,
        "scanned": sorted(scanned),
        "qr_verified": bool(verification.get("verified")),
    }
    if verification.get("why"):
        # Surfaced rather than swallowed: a sprayer scanning an old label should be
        # told why it could not be verified, not left thinking it was.
        response["qr_note"] = verification["why"]

    # Manufacture is now an EXPLICIT step (see ``manufacture_tank_mix``), not a
    # side effect of the last scan. Decoupling the two means there is exactly
    # one manufacture trigger — eliminating the double-manufacture risk — and
    # lets the supervisor confirm the spray team before confirming the tank
    # mix. Scanning here only records the audit row. If the WO has *already*
    # been manufactured, surface the existing SE/SAL so the mobile converges.
    if all_scanned and current_state != STATE_CHEMICAL_ISSUED:
        existing_se = _find_submitted_manufacture_se(wo.name)
        if existing_se:
            response["manufacture_se"] = existing_se
        if wo.get("custom_spray_application_logsheet"):
            response["sal"] = wo.custom_spray_application_logsheet

    return response


def _transferred_into_csu(wo_name: str, wip: str) -> dict[str, float]:
    """item_code -> qty actually transferred into the CSU for THIS Work Order
    (from its submitted Material Transfer for Manufacture entries), in stock UOM:
    the manufacture rows are written in stock UOM and the batch lots are ledger
    (stock UOM) quantities."""
    out: dict[str, float] = {}
    rows = frappe.db.sql(
        """SELECT sed.item_code AS item, SUM(sed.transfer_qty) AS qty
           FROM `tabStock Entry Detail` sed
           JOIN `tabStock Entry` se ON se.name = sed.parent
           WHERE se.work_order = %s
             AND se.purpose = 'Material Transfer for Manufacture'
             AND se.docstatus = 1 AND sed.t_warehouse = %s
           GROUP BY sed.item_code""",
        (wo_name, wip),
        as_dict=True,
    )
    for r in rows:
        out[r.item] = flt(r.qty)
    return out


def _append_raw_row(se_doc, item_code: str, qty: float, wip: str, proto):
    suom = frappe.db.get_value("Item", item_code, "stock_uom")
    val = flt(
        frappe.db.get_value(
            "Bin", {"item_code": item_code, "warehouse": wip}, "valuation_rate"
        )
    )
    row = se_doc.append("items", {})
    row.item_code = item_code
    row.qty = qty
    row.transfer_qty = qty
    row.s_warehouse = wip
    row.t_warehouse = None
    row.uom = suom
    row.stock_uom = suom
    row.conversion_factor = 1.0
    row.is_finished_item = 0
    if val > 0:
        row.basic_rate = val
    if proto is not None and proto.get("expense_account"):
        row.expense_account = proto.expense_account
    return row


def _rebuild_manufacture_from_transfer(
    se_doc, wo_name: str, wip: str, moment=None
) -> list[str]:
    """Floor-plan-is-truth: replace the BOM-backflushed raw consumption lines
    with the chemicals ACTUALLY transferred into the CSU for this WO.

    The reused template BOM frequently disagrees with the spray plan — it can
    demand chemicals that were never transferred (and only "succeed" because a
    shared CSU happens to hold them from other WOs), producing the wrong recipe
    and wrong quantities. The transfer == what was issued/scanned == the plan,
    so we consume exactly that. The finished-good line(s) are preserved; raises
    if the CSU received nothing for this WO.

    A batch-tracked chemical gets one row per batch, the batches decided by
    ``transfer_batches`` (this WO's transferred lots first, then the rest of the
    CSU, noted), each row carrying a pre-built Outward bundle naming its batch —
    so ERPNext's own first-in-first-out pick over the shared CSU never runs.
    ``moment`` is the posting moment for a backdated (offline) manufacture.

    Idempotent: this also runs from ``Stock Entry.before_validate`` on every
    save and submit (``stock_entry_state``). When the rows already say what the
    resolver says, they are left alone; otherwise they are rebuilt and the
    superseded draft bundles are deleted. Returns the notes for any batch taken
    that was not transferred for this WO.
    """
    tmap = _transferred_into_csu(wo_name, wip)
    if not tmap:
        frappe.throw(
            f"Cannot manufacture {wo_name}: no chemicals were transferred into "
            f"the CSU {wip!r}. Issue the chemicals first."
        )
    plans = TB.resolve_consumption(wo_name, wip, tmap, moment)
    desired = []
    notes: list[str] = []
    for ic in tmap:
        qty = flt(tmap[ic])
        if qty <= 0:
            continue
        plan = plans.get(ic)
        if plan is None:
            desired.append((ic, None, qty))
            continue
        if plan["short"] > TB.EPS:
            when = f" as of {get_datetime(moment):%Y-%m-%d %H:%M}" if moment else ""
            blocked = plan.get("blocked_by_total") or {}
            why = f" {TB.negative_total_note(ic, blocked)}, then confirm the mix again." if blocked else ""
            reserved = plan.get("reserved_by_others") or {}
            if reserved:
                why += f" {TB.reserved_note(ic, reserved)} — other plans' stock is not used for this mix."
            frappe.throw(
                f"Cannot manufacture {wo_name}: {ic} needs {qty:g} from the CSU "
                f"{wip!r} but its usable batches there hold only "
                f"{flt(plan['available_total']):g}{when}.{why}"
            )
        notes.extend(TB.notes_for(ic, plan))
        for piece in plan["pieces"]:
            desired.append((ic, piece["batch_no"], flt(piece["qty"])))

    # A batch that came in with no value cannot be costed, and the ledger would refuse
    # the Manufacture with an HTML essay. Say it in one plain sentence instead, before
    # anything is written. Valuation is never waived (no allow_zero_valuation_rate).
    from upande_scp.serverscripts.store.batch_stock import zero_valued_batches

    unvalued = zero_valued_batches({(ic, b, wip) for ic, b, _q in desired if b})
    if unvalued:
        frappe.throw(
            " ".join(
                f"Tank mix can't be posted: batch {b} of {ic} was issued with no "
                "valuation rate. Ask the store to correct the batch valuation, then "
                "confirm the mix again."
                for ic, b, _w in sorted(unvalued)
            ),
            frappe.ValidationError,
        )

    if _current_consumption(se_doc, wip) == _consumption_key(desired):
        return notes

    proto = None
    old_bundles = []
    for r in (se_doc.items or []):
        if r.get("is_finished_item"):
            continue
        if proto is None:
            proto = r
        if r.get("serial_and_batch_bundle"):
            old_bundles.append(r.serial_and_batch_bundle)
    keep = [r for r in (se_doc.items or []) if r.get("is_finished_item")]
    se_doc.items = keep
    posting = get_datetime(moment) if moment else now_datetime()
    for ic, batch_no, qty in desired:
        row = _append_raw_row(se_doc, ic, qty, wip, proto)
        if batch_no:
            row.serial_and_batch_bundle = _make_outward_bundle(
                ic, wip, batch_no, qty, posting, se_doc.company
            )
            row.use_serial_batch_fields = 0
            row.batch_no = None
    idx = 1
    for r in se_doc.items:
        r.idx = idx
        idx = idx + 1
    for name in old_bundles:
        if frappe.db.get_value("Serial and Batch Bundle", name, "docstatus") == 0:
            frappe.delete_doc(
                "Serial and Batch Bundle", name, force=True, ignore_permissions=True
            )
    if notes:
        line = "Batches: " + "; ".join(notes)
        if line not in (se_doc.get("remarks") or ""):
            se_doc.remarks = "\n".join(filter(None, [se_doc.get("remarks"), line]))
    return notes


def _consumption_key(rows) -> list[tuple]:
    return sorted((ic, b or "", round(flt(q), 6)) for ic, b, q in rows)


def _current_consumption(se_doc, wip: str) -> list[tuple] | None:
    """What the raw rows already consume, as (item, batch, qty) — or None when a
    batch item's row has no bundle yet (ERPNext would FIFO-pick it)."""
    rows = []
    for r in (se_doc.items or []):
        if r.get("is_finished_item"):
            continue
        if r.get("s_warehouse") != wip or r.get("t_warehouse"):
            return None
        if not TB.is_batch_item(r.item_code):
            rows.append((r.item_code, None, flt(r.qty)))
            continue
        if not r.get("serial_and_batch_bundle"):
            return None
        entries = frappe.get_all(
            "Serial and Batch Entry",
            filters={"parent": r.serial_and_batch_bundle},
            fields=["batch_no", "qty"],
        )
        if len(entries) != 1:
            return None
        rows.append((r.item_code, entries[0].batch_no, abs(flt(entries[0].qty))))
    return _consumption_key(rows)


def _make_outward_bundle(
    item_code: str, warehouse: str, batch_no: str, qty: float, posting, company
) -> str:
    """A draft Outward bundle naming exactly one batch.

    Built here rather than by ERPNext's auto-pick: the auto-pick ignores an expired
    batch (against today, even for a backdated posting), and saves as the session
    user. The batch is decided already; this only writes it down.
    """
    bundle = frappe.new_doc("Serial and Batch Bundle")
    bundle.company = company
    bundle.item_code = item_code
    bundle.warehouse = warehouse
    bundle.has_batch_no = 1
    bundle.type_of_transaction = "Outward"
    bundle.voucher_type = "Stock Entry"
    bundle.posting_datetime = get_datetime(posting)
    bundle.append(
        "entries",
        {"batch_no": batch_no, "qty": -abs(flt(qty)), "warehouse": warehouse},
    )
    bundle.flags.ignore_permissions = True
    bundle.flags.ignore_links = True
    bundle.insert(ignore_permissions=True)
    return bundle.name


class _as_administrator:
    """Run the Stock Entry submit as Administrator, then restore the caller exactly.

    ERPNext submits each row's Serial and Batch Bundle from inside the Stock
    Entry's submit with a fresh ``frappe.get_doc(...).submit()`` — no flag set on
    the Stock Entry reaches it, and the bundle cannot be submitted ahead of the
    entry (its validation requires the entry's ledger rows to exist). So a
    supervisor without Stock User would hit a PermissionError on the bundle (and,
    on live, on Batch). The caller's access is checked before we get here.

    ``frappe.set_user`` does more than switch the user: it overwrites the live
    session's ``sid`` and replaces ``session.data`` (user, csrf_token, expiry) and
    ``form_dict``. The session is persisted from those after the response, so a
    plain switch back would break the caller's cookie session. Everything
    ``set_user`` touches is snapshotted and put back in ``__exit__``, which runs
    even when the submit throws.
    """

    _LOCALS = (
        "cache", "form_dict", "jenv_restricted", "jenv_unrestricted",
        "role_permissions", "new_doc_templates", "user_perms",
    )

    def __enter__(self):
        session = frappe.local.session
        self.session = session
        self.user = session.user
        self.sid = session.get("sid")
        self.data = session.get("data")
        self.locals = {k: getattr(frappe.local, k, None) for k in self._LOCALS}
        if self.user != "Administrator":
            frappe.set_user("Administrator")
        return self

    def __exit__(self, *exc):
        frappe.local.session = self.session
        self.session.user = self.user
        self.session.sid = self.sid
        self.session.data = self.data
        for k, v in self.locals.items():
            setattr(frappe.local, k, v)
        return False


def _assert_stock_not_frozen(posting_date, user: str) -> None:
    """ERPNext's stock-freeze rule, checked as the real user.

    The submit runs as Administrator, who holds every role — including the
    freeze's authorised role — so ERPNext's own check would always pass there.
    """
    from erpnext.stock.doctype.stock_ledger_entry.stock_ledger_entry import StockFreezeError
    from frappe.utils import add_days, cint, getdate

    settings = frappe.get_cached_doc("Stock Settings")
    roles = frappe.get_roles(user)
    if settings.stock_auth_role and settings.stock_auth_role in roles:
        return
    posting_date = getdate(posting_date)
    if settings.stock_frozen_upto and posting_date <= getdate(settings.stock_frozen_upto):
        frappe.throw(
            f"Stock transactions on or before {settings.stock_frozen_upto} are frozen.",
            StockFreezeError,
        )
    days = cint(settings.stock_frozen_upto_days)
    if days and add_days(posting_date, days) <= getdate(today()):
        frappe.throw(
            f"Not allowed to post stock transactions older than {days} days.",
            StockFreezeError,
        )


def _promote_to_tank_mix_manufactured(
    wo, csu_warehouse: str | None, posting_moment=None
):
    """Build Manufacture SE + SAL draft, flip WO to Tank Mix Manufactured.

    Caller must already hold the WO row lock and have verified all chemicals
    are scanned. Any throw here rolls back the whole register_csu_scan call.

    ``posting_moment`` back-dates the Manufacture to when the mix was actually made,
    for a session recorded offline and synced later. Without it the entry lands on
    the sync date and the cost misses the month the spray happened — the exact
    problem `redate_chain_to_transfer_console.py` was written to clean up.

    The caller is responsible for the moment being honest: it must not precede the
    transfer that put the raw chemicals in the CSU, or the ledger refuses it (see
    `offline_session.resolve_moments`, which clamps it).
    """
    from erpnext.manufacturing.doctype.work_order.work_order import (
        make_stock_entry as _make_se,
    )

    # ERPNext's make_stock_entry reads the Work Order with check_permission="read"; the
    # caller's access to confirm the mix was already checked, and a supervisor need not
    # hold Work Order read, so build the draft elevated (the caller is restored on exit).
    with _as_administrator():
        se_data = _make_se(work_order_id=wo.name, purpose="Manufacture")
    if not se_data:
        frappe.throw(
            f"Could not generate Manufacture Stock Entry for {wo.name}."
        )
    se_doc = frappe.get_doc(se_data) if isinstance(se_data, dict) else se_data
    se_doc.stock_entry_type = SE_TYPE_MIX
    if not getattr(se_doc, "to_warehouse", None):
        se_doc.to_warehouse = wo.fg_warehouse or wo.custom_greenhouse

    if posting_moment:
        moment = get_datetime(posting_moment)
        se_doc.set_posting_time = 1
        se_doc.posting_date = moment.date()
        se_doc.posting_time = moment.time()

    # Floor-plan-is-truth: rebuild the raw consumption from what was actually
    # transferred into the CSU for this WO, instead of the template BOM's
    # backflush (which can consume the wrong chemicals / quantities).
    wip = getattr(wo, "wip_warehouse", None)
    if not wip:
        frappe.throw(
            f"Cannot manufacture {wo.name}: no CSU (wip_warehouse) set."
        )
    batch_notes = _rebuild_manufacture_from_transfer(
        se_doc, wo.name, wip, moment=posting_moment
    )

    # Stamp the greenhouse cost center on every SE row (raw consumption + FG)
    # so the per-chemical manufacture GL postings attribute to the greenhouse
    # rather than the company default (Main). Prefer the WO's derived cost
    # center; fall back to deriving it from the greenhouse warehouse.
    cost_center = getattr(wo, "custom_cost_center", None) or match_cost_center(
        wo.custom_greenhouse
    )
    if not cost_center:
        # B9: the greenhouse's farm's purchase cost centre before ERPNext's default.
        from upande_scp.serverscripts.finance import cost_centres

        cost_center = cost_centres.resolve(wo.custom_greenhouse)[0]
    if cost_center:
        for it in se_doc.items or []:
            it.cost_center = cost_center

    diff_account = frappe.db.get_single_value(
        "Scouting and Crop Protection Settings", "default_chemical_difference_account"
    )
    if diff_account and getattr(wo, "custom_type", None) == AFP_TYPE:
        se_doc.difference_account = diff_account

    se_doc.flags.ignore_permissions = True
    se_doc.flags.ignore_links = True
    # Whatever was transferred into the CSU is in the tank, so it is what the mix
    # consumed even if its batch has expired since. ERPNext now checks expiry on the
    # outward bundle of a Manufacture too; keep its disabled-batch check, drop expiry.
    # Only where this ERPNext has that check (newer v16 builds): older builds don't
    # define it, and patching a missing attribute broke every tank mix on live.
    _usable = getattr(se_doc, "validate_batch_is_usable", None)
    if callable(_usable):
        se_doc.validate_batch_is_usable = lambda idx, batch_no, expiry_date, disabled: _usable(
            idx, batch_no, None, disabled
        )
    se_doc.insert()
    _patch_zero_rates(se_doc)
    # Re-stamp: ERPNext's validate can reset item cost_center on insert.
    if cost_center:
        for it in se_doc.items or []:
            it.cost_center = cost_center
    se_doc.save(ignore_permissions=True)
    _assert_stock_not_frozen(se_doc.posting_date, frappe.session.user)
    with _as_administrator():
        se_doc.submit()

    sal_name = _create_sal_draft(wo, se_doc)

    frappe.db.set_value(
        "Work Order",
        wo.name,
        {
            "workflow_state": STATE_TANK_MIX_MANUFACTURED,
            "custom_spray_application_logsheet": sal_name,
        },
        update_modified=True,
    )
    try:
        wo.add_comment(
            "Workflow",
            f"All chemicals scanned. Manufacture {se_doc.name} submitted and "
            f"draft Logsheet {sal_name} created. State: "
            f"{STATE_CHEMICAL_ISSUED} -> {STATE_TANK_MIX_MANUFACTURED}.",
        )
    except Exception:
        frappe.log_error(
            frappe.get_traceback(),
            "register_csu_scan: add_comment failed",
        )
    if batch_notes:
        try:
            wo.add_comment(
                "Comment",
                f"Manufacture {se_doc.name}: " + "; ".join(batch_notes) + ".",
            )
        except Exception:
            frappe.log_error(
                frappe.get_traceback(), "manufacture: batch note comment failed"
            )
    return se_doc.name, sal_name


# ──────────────────────────── manufacture_tank_mix ───────────────────────────


def build_manufacture_reconciliation(wo, manufacture_se) -> dict[str, Any]:
    """Per-chemical consumed/transferred/required + scanned, with match flags.

    Drives the mobile post-manufacture modal: did the quantities that went into
    the tank mix add up to what was transferred/required, and was every required
    chemical scanned? ``quantities_match`` is True only when, for every required
    item, consumed == transferred == required (tol 1e-6); ``all_scanned`` is True
    when every required chemical has a scan row.
    """
    consumed: dict[str, float] = {}
    produced = 0.0
    for it in (manufacture_se.items or []):
        if it.s_warehouse and not it.t_warehouse:
            consumed[it.item_code] = consumed.get(it.item_code, 0.0) + flt(it.qty)
        if it.t_warehouse and not it.s_warehouse:
            produced += flt(it.qty)
    batches, batch_notes = _consumed_batches(wo, manufacture_se)
    scanned_codes = _scanned_codes(wo)
    chemicals = []
    quantities_match = True
    for r in (wo.required_items or []):
        c, t, rq = flt(consumed.get(r.item_code, 0.0)), flt(r.transferred_qty), flt(r.required_qty)
        if abs(c - t) > 1e-6 or abs(c - rq) > 1e-6:
            quantities_match = False
        chemicals.append({
            "item_code": r.item_code, "item_name": r.item_name,
            "consumed": c, "transferred": t, "required": rq,
            "scanned": r.item_code in scanned_codes,
            "batches": batches.get(r.item_code, []),
        })
    return {
        "manufactured": True,
        "produced_qty": produced,
        "chemicals": chemicals,
        "all_scanned": _required_chemical_codes(wo).issubset(scanned_codes),
        "quantities_match": quantities_match,
        "batch_notes": batch_notes,
    }


def _consumed_batches(wo, manufacture_se) -> tuple[dict, list[str]]:
    """item -> [{batch_no, qty, transferred, fallback}] the Manufacture consumed,
    plus a note for every batch that was not transferred for this WO.

    Read back from the Manufacture's own bundles, so it describes what was
    posted, not what the resolver would pick today.
    """
    wip = getattr(wo, "wip_warehouse", None)
    bundles = {
        it.serial_and_batch_bundle: it.item_code
        for it in (manufacture_se.items or [])
        if it.s_warehouse and not it.t_warehouse and it.get("serial_and_batch_bundle")
    }
    if not bundles:
        return {}, []
    lots = TB.transferred_lots(wo.name, wip) if wip else []
    own: dict[tuple, float] = {}
    for l in lots:
        if l["batch_no"]:
            key = (l["item_code"], l["batch_no"])
            own[key] = own.get(key, 0.0) + flt(l["qty"])
    taken: dict[tuple, float] = {}
    unbatched = {l["item_code"] for l in lots if not l["batch_no"]}
    out: dict[str, list] = {}
    notes: list[str] = []
    for e in frappe.get_all(
        "Serial and Batch Entry",
        filters={"parent": ["in", list(bundles)]},
        fields=["parent", "batch_no", "qty"],
        order_by="creation asc, idx asc",
    ):
        ic = bundles[e.parent]
        qty = abs(flt(e.qty))
        transferred = (ic, e.batch_no) in own
        legacy = (
            not transferred and ic in unbatched and TB.is_placeholder(e.batch_no)
        )
        out.setdefault(ic, []).append({
            "batch_no": e.batch_no, "qty": qty,
            "transferred": transferred, "fallback": not transferred and not legacy,
        })
        if legacy:
            notes.append(TB.placeholder_note(ic, e.batch_no, qty))
        elif not transferred:
            notes.append(TB.fallback_note(ic, e.batch_no, qty))
        else:
            taken[(ic, e.batch_no)] = taken.get((ic, e.batch_no), 0.0) + qty
    for (ic, batch_no), qty in taken.items():
        extra = qty - own[(ic, batch_no)]
        if extra > 1e-6:
            notes.append(TB.over_lot_note(ic, batch_no, extra, own[(ic, batch_no)]))
    return out, notes


@frappe.whitelist()
def get_manufacture_reconciliation(work_order: str) -> dict[str, Any]:
    """Reconciliation block for a WO's tank-mix manufacture (modal data).

    Same shape as the ``reconciliation`` key in ``manufacture_tank_mix``'s
    response, but callable any time (e.g. when the app re-opens the screen).
    Returns ``manufactured: False`` with progress rows if no Manufacture SE yet.
    """
    if not work_order:
        frappe.throw("work_order is required.")
    wo = frappe.get_doc("Work Order", work_order)
    _ensure_afp(wo)
    se_name = _find_submitted_manufacture_se(wo.name)
    if se_name:
        return build_manufacture_reconciliation(wo, frappe.get_doc("Stock Entry", se_name))
    scanned_codes = _scanned_codes(wo)
    return {
        "manufactured": False,
        "produced_qty": 0.0,
        "chemicals": [{
            "item_code": r.item_code, "item_name": r.item_name,
            "consumed": 0.0, "transferred": flt(r.transferred_qty),
            "required": flt(r.required_qty), "scanned": r.item_code in scanned_codes,
        } for r in (wo.required_items or [])],
        "all_scanned": _required_chemical_codes(wo).issubset(scanned_codes),
        "quantities_match": False,
    }


#: Roles that may manufacture any plan's tank mix without being on its roster.
MANUFACTURE_OVERRIDE_ROLES = ("SCP General Manager", "System Manager", "Stock Manager")


def _plan_supervisor_users(wo) -> set[str]:
    """Users of the plan's own assigned supervisor(s): the per-plan team snapshot's
    Supervisor rows, else the linked Spray Team's Supervisor rows."""
    employees = {
        row.employee
        for row in (getattr(wo, "custom_spray_plan_team_members", None) or [])
        if (getattr(row, "role", "") or "").strip().lower() == "supervisor"
        and getattr(row, "employee", None)
    }
    team = getattr(wo, "custom_spray_team", None)
    if not employees and team:
        employees = {
            r[0]
            for r in frappe.db.sql(
                """SELECT name1 FROM `tabSpray Team Details`
                   WHERE parent = %s AND parenttype = 'Spray Team'
                     AND LOWER(TRIM(role)) = 'supervisor' AND IFNULL(name1, '') != ''""",
                (team,),
            )
        }
    if not employees:
        return set()
    return {
        u
        for u in frappe.get_all(
            "Employee", filters={"name": ["in", list(employees)]}, pluck="user_id"
        )
        if u
    }


def can_manufacture(wo, user: str | None) -> bool:
    """May ``user`` confirm this plan's tank mix?

    Administrator; a holder of SCP General Manager / System Manager / Stock
    Manager; a Spray Supervisor rostered on the plan's farm (Farm →
    spray_supervisors); or the plan's own assigned supervisor.
    """
    if not user or user == "Guest":
        return False
    if user == "Administrator":
        return True
    if set(frappe.get_roles(user)) & set(MANUFACTURE_OVERRIDE_ROLES):
        return True
    farm = None
    if getattr(wo, "custom_greenhouse", None):
        farm = frappe.db.get_value("Warehouse", wo.custom_greenhouse, "custom_farm")
    if farm and frappe.db.exists(
        "Farm Spray Supervisor",
        {"parenttype": "Farm", "parent": farm, "parentfield": "spray_supervisors", "user": user},
    ):
        return True
    return user in _plan_supervisor_users(wo)


def assert_can_manufacture(wo, user: str | None = None) -> None:
    user = user or frappe.session.user
    if not can_manufacture(wo, user):
        frappe.throw(
            f"{user} cannot confirm the tank mix for {wo.name}: only a spray "
            "supervisor rostered on its farm, the plan's own supervisor, or a "
            "General Manager / Stock Manager may.",
            frappe.PermissionError,
        )


def _plan_team_users(wo) -> set[str]:
    """Users of every member of the plan's spray team (per-plan snapshot, else the
    linked Spray Team), whatever their role on it."""
    employees = {
        row.employee
        for row in (getattr(wo, "custom_spray_plan_team_members", None) or [])
        if getattr(row, "employee", None)
    }
    team = getattr(wo, "custom_spray_team", None)
    if not employees and team:
        employees = {
            r[0]
            for r in frappe.db.sql(
                """SELECT name1 FROM `tabSpray Team Details`
                   WHERE parent = %s AND parenttype = 'Spray Team'
                     AND IFNULL(name1, '') != ''""",
                (team,),
            )
        }
    if not employees:
        return set()
    return {
        u
        for u in frappe.get_all(
            "Employee", filters={"name": ["in", list(employees)]}, pluck="user_id"
        )
        if u
    }


def _replay_authorised(work_order: str) -> bool:
    """The offline replay checked its recorder for this plan already
    (``offline_session._assert_replay_allowed``) and is now driving the steps."""
    return bool(work_order) and frappe.flags.get("scp_replay_work_order") == work_order


def assert_can_operate(work_order: str, action: str) -> None:
    """Gate for the field steps of a plan.

    ``scan`` / ``start`` / ``end``: whoever may manufacture (``can_manufacture``) — the
    plan's supervisor(s), a supervisor rostered on its farm, a General Manager / Stock
    Manager. Team members who are not supervisors may not.
    """
    if _replay_authorised(work_order):
        return
    if not frappe.db.exists("Work Order", work_order):
        frappe.throw(f"Work Order {work_order} not found.")
    wo = frappe.get_doc("Work Order", work_order)
    user = frappe.session.user
    # Supervisors only, for every field step. A sprayer on the team used to be let
    # scan and start; the spray is run by the plan's supervisor(s), and the phone opens
    # the plan read-only for anyone else (spray_supervision.can_run).
    if can_manufacture(wo, user):
        return
    who = (
        "a spray supervisor rostered on its farm, the plan's own supervisor, or a "
        "General Manager / Stock Manager"
    )
    frappe.throw(
        f"{user} cannot {action} the spray for {work_order}: only {who} may.",
        frappe.PermissionError,
    )


@frappe.whitelist()
def get_spray_state(work_order: str, token: str | None = None) -> dict[str, Any]:
    """Where a plan stands on the server — what the mixing screen colours its steps from.

    Read-only. ``scanned`` / ``required`` are chemical item codes; ``manufactured`` is true
    once the tank mix exists; ``started`` / ``ended`` follow the workflow state. With
    ``token`` it also reports that session token's own status (``token_status``), the
    read-back the phone confirms a replay against.
    """
    if not work_order or not frappe.db.exists("Work Order", work_order):
        frappe.throw(f"Work Order {work_order} not found.")
    # Reading where a plan stands is open to anyone who may read it or is on its team,
    # so a read-only phone can follow the spray; acting stays supervisor-only.
    can_operate = True
    try:
        assert_can_operate(work_order, "scan")
    except frappe.PermissionError:
        frappe.clear_last_message()
        wo_check = frappe.get_doc("Work Order", work_order)
        if not (
            frappe.has_permission("Work Order", "read", wo_check)
            or frappe.session.user in _plan_team_users(wo_check)
        ):
            raise
        can_operate = False
    wo = frappe.get_doc("Work Order", work_order)
    _ensure_afp(wo)
    state = wo.get("workflow_state") or ""
    past_mix = state in (
        STATE_TANK_MIX_MANUFACTURED, STATE_SPRAYING_IN_PROGRESS, STATE_COMPLETED
    )
    return {
        "workflow_state": state,
        "required": sorted(_required_chemical_codes(wo)),
        "scanned": sorted(_scanned_codes(wo)),
        "scans": chemical_scans_of([wo.name]).get(wo.name, []),
        "can_operate": can_operate,
        "manufactured": past_mix,
        "manufacture_se": _find_submitted_manufacture_se(wo.name) if past_mix else None,
        "sal": wo.get("custom_spray_application_logsheet"),
        "started": state in (STATE_SPRAYING_IN_PROGRESS, STATE_COMPLETED),
        "ended": state == STATE_COMPLETED,
        "token_status": (
            frappe.db.get_value("Spray Session Token", token, "status") if token else None
        ),
        # A manager let this session through after its cut-off (see lateness).
        "allowed_after_cutoff": bool(
            token
            and frappe.db.get_value("Spray Session Token", token, "allow_after_cutoff")
        ),
    }


@frappe.whitelist()
@log_refusals("manufacture_tank_mix")
def manufacture_tank_mix(work_order: str) -> dict[str, Any]:
    """Confirm the tank mix — for the plan's supervisor (see ``can_manufacture``).

    Posts at now. There is deliberately no client-supplied posting moment here: a
    back-dated mix comes only from the offline replay, which clamps the moment
    (``offline_session.resolve_moments``) and calls ``_manufacture_tank_mix``.

    The caller is checked before any stock work: the Manufacture's submit runs
    elevated (see ``_as_administrator``), so this check is what stands in front
    of it. The offline replay checks the session's recorder itself and calls
    ``_manufacture_tank_mix`` directly.
    """
    if not work_order:
        frappe.throw("work_order is required.")
    if not frappe.db.exists("Work Order", work_order):
        frappe.throw(f"Work Order {work_order} not found.")
    with wo_mutex(work_order):
        assert_can_manufacture(frappe.get_doc("Work Order", work_order))
        _assert_in_time(work_order)
        return _manufacture_tank_mix(work_order)


def _manufacture_tank_mix(work_order: str, posting_moment=None) -> dict[str, Any]:
    """Explicitly manufacture the tank mix for a fully-scanned WO.

    ``posting_moment`` back-dates the Manufacture to when the mix was actually made, for a
    session recorded offline and synced later. It must not precede the transfer that put
    the raw chemicals in the CSU — `offline_session.resolve_moments` clamps it, and the
    ledger refuses it if anything slips through.

    This is the deliberate replacement for the old auto-promote-on-last-scan:
    the supervisor confirms the spray team and then presses "Confirm Tank Mix",
    which calls this. Decoupling manufacture from scanning gives exactly one
    trigger.

    Idempotent and double-manufacture-safe: the WO row is locked, and if a
    Manufacture SE already exists (or the WO is already past Chemical Issued)
    we converge to the existing one instead of creating a second.
    """
    if not work_order:
        frappe.throw("work_order is required.")

    current_state = _lock_wo(work_order)
    wo = frappe.get_doc("Work Order", work_order)
    _ensure_afp(wo)

    # Already manufactured (or beyond) — return the existing SE/SAL, no-op.
    if current_state in (
        STATE_TANK_MIX_MANUFACTURED,
        STATE_SPRAYING_IN_PROGRESS,
        STATE_COMPLETED,
    ):
        manu = _find_submitted_manufacture_se(wo.name)
        return {
            "workflow_state": current_state,
            "manufacture_se": manu,
            "sal": wo.get("custom_spray_application_logsheet"),
            "already": True,
            "reconciliation": (
                build_manufacture_reconciliation(wo, frappe.get_doc("Stock Entry", manu))
                if manu else None
            ),
        }

    if current_state != STATE_CHEMICAL_ISSUED:
        frappe.throw(
            f"Cannot manufacture tank mix: Work Order is in {current_state!r}, "
            f"expected {STATE_CHEMICAL_ISSUED!r}."
        )

    required = _required_chemical_codes(wo)
    scanned = _scanned_codes(wo)
    if not required or not required.issubset(scanned):
        missing = sorted(required - scanned)
        frappe.throw(
            "Cannot manufacture tank mix: not all chemicals have been scanned."
            + (f" Missing: {', '.join(missing)}." if missing else "")
        )

    # Defensive double-manufacture guard: if a submitted Manufacture SE somehow
    # already exists while state is still Chemical Issued, converge to it rather
    # than creating a second one.
    existing_se = _find_submitted_manufacture_se(wo.name)
    if existing_se:
        frappe.db.set_value(
            "Work Order", wo.name, "workflow_state",
            STATE_TANK_MIX_MANUFACTURED, update_modified=True,
        )
        return {
            "workflow_state": STATE_TANK_MIX_MANUFACTURED,
            "manufacture_se": existing_se,
            "sal": wo.get("custom_spray_application_logsheet"),
            "already": True,
            "reconciliation": build_manufacture_reconciliation(
                wo, frappe.get_doc("Stock Entry", existing_se)
            ),
        }

    manu_se_name, sal_name = _promote_to_tank_mix_manufactured(
        wo, None, posting_moment=posting_moment
    )
    wo = frappe.get_doc("Work Order", work_order)   # reload post-manufacture
    return {
        "workflow_state": STATE_TANK_MIX_MANUFACTURED,
        "manufacture_se": manu_se_name,
        "sal": sal_name,
        "reconciliation": build_manufacture_reconciliation(
            wo, frappe.get_doc("Stock Entry", manu_se_name)
        ),
    }


# ───────────────────────────── SAL draft builder ─────────────────────────────


def _sal_farm_for(wo) -> str:
    """Resolve the Farm name for the SAL. Warehouse.custom_farm wins; we
    fall back to _derive_farm so non-canonical greenhouse names still resolve."""
    if wo.custom_greenhouse:
        farm = frappe.db.get_value("Warehouse", wo.custom_greenhouse, "custom_farm")
        if farm:
            return farm
    derived = _derive_farm(wo.custom_greenhouse)
    if derived:
        return derived
    frappe.throw(
        f"Cannot derive Farm for SAL: Work Order {wo.name} has greenhouse "
        f"{wo.custom_greenhouse!r} with no custom_farm set."
    )


def _sal_target_names(raw) -> list[str]:
    """Candidate target names from wo.custom_targets: a JSON list (strings or
    dicts with name/pest/label) or plain text split on newlines/commas/semicolons."""
    if isinstance(raw, str):
        raw = raw.strip()
    if not raw:
        return []
    entries = None
    if isinstance(raw, list):
        entries = raw
    else:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                entries = parsed
        except (ValueError, TypeError):
            pass
    if entries is None:
        entries = re.split(r"[\n\r,;]+", raw)
    names = []
    for entry in entries:
        if isinstance(entry, str):
            name = entry.strip()
        elif isinstance(entry, dict):
            name = (entry.get("name") or entry.get("pest") or entry.get("label") or "").strip()
        else:
            name = ""
        if name:
            names.append(name)
    return names


def _sal_first_target_pest(wo) -> str | None:
    """Return the first wo.custom_targets entry that names a known Pest (exact,
    then case-insensitive). Diseases don't match (Link is to Pest). None if no match."""
    for name in _sal_target_names(getattr(wo, "custom_targets", None)):
        if frappe.db.exists("Pest", name):
            return name
        hit = frappe.db.get_value("Pest", {"name": ["like", name]}, "name")
        if hit and hit.lower() == name.lower():
            return hit
    return None


_SPRAY_TYPE_MAP = {
    "full spray": "Full Spray",
    "full": "Full Spray",
    "spot spray": "Spot Spray",
    "spot": "Spot Spray",
}


def _map_spray_type(value: str | None) -> str | None:
    if not value:
        return None
    return _SPRAY_TYPE_MAP.get(str(value).strip().lower())


def _create_sal_draft(wo, manufacture_se) -> str:
    """Insert a draft Spray Application Logsheet per the Part B field map.

    Returns the new SAL's name. The SAL is left at docstatus=0; supervisor
    fills in remaining fields (weather edits, applicators) and end_spray_session
    submits it.
    """
    scans = list(wo.custom_chemical_scans or [])
    sal_payload: dict[str, Any] = {
        "doctype": "Spray Application Logsheet",
        "work_order": wo.name,
        "date": (
            wo.custom_scheduled_application_time.date().isoformat()
            if getattr(wo, "custom_scheduled_application_time", None)
            else today()
        ),
        "farm": _sal_farm_for(wo),
        "crop": wo.custom_variety or wo.production_item,
        # ``weather`` is reqd on the SAL doctype but the supervisor edits it
        # at end-spray. Default to "Cool" so the draft inserts cleanly.
        "weather": "Cool",
        "mixing_start_time": scans[0].scanned_at.time() if scans else None,
        "mixing_stop_time": scans[-1].scanned_at.time() if scans else None,
        "target_gh": wo.custom_greenhouse,
        "target_area_ha": flt(wo.custom_area) if wo.custom_area else None,
        "variety": wo.custom_variety,
        "target_pests": _sal_first_target_pest(wo),
        "spray_type": _map_spray_type(wo.custom_spray_type),
        "method_of_application": "CSU",
        "re_entry_interval_hrs": flt(wo.custom_reentry_period_hrs) if wo.custom_reentry_period_hrs else None,
        "pesticides": [],
    }

    # Mixing persons: distinct scanned_by employees in scan order, first two.
    seen: set[str] = set()
    mixers: list[str] = []
    for s in scans:
        if s.scanned_by and s.scanned_by not in seen:
            seen.add(s.scanned_by)
            mixers.append(s.scanned_by)
        if len(mixers) >= 2:
            break
    if mixers:
        sal_payload["persons_mixing_1"] = mixers[0]
    if len(mixers) >= 2:
        sal_payload["persons_mixing_2"] = mixers[1]

    for r in wo.required_items or []:
        sal_payload["pesticides"].append(
            {
                "pesticide_name": r.item_name or r.item_code,
                "rate": (
                    str(absolute_to_rate(r.required_qty, wo.custom_water_volume))
                    if r.required_qty else None
                ),
                "pesticide_quantity": flt(r.required_qty) if r.required_qty else None,
            }
        )

    sal = frappe.get_doc(sal_payload)
    sal.flags.ignore_permissions = True
    sal.insert()
    return sal.name


# ──────────────────────────── start_spray_session ────────────────────────────


@frappe.whitelist()
def start_spray_session(
    work_order: str,
    started_at=None,
    employee: str | None = None,
) -> dict[str, Any]:
    """Open a Sprayer Movement Session — the HTTP entry point.

    Always enforces the daily cutoff and (per the setting) the crew leave check. The
    replay switch lives on ``_start_spray_session`` and is not reachable over HTTP: a
    whitelisted ``enforce_cutoff`` argument let any caller skip both rules by sending
    ``enforce_cutoff=0``.
    """
    if not work_order:
        frappe.throw("work_order is required.")
    with wo_mutex(work_order):
        return _start_spray_session(
            work_order, started_at=started_at, enforce_cutoff=True, employee=employee
        )


def _start_spray_session(
    work_order: str,
    started_at=None,
    enforce_cutoff: bool = True,
    employee: str | None = None,
) -> dict[str, Any]:
    """Open a Sprayer Movement Session for an Application Floor Plan WO.

    Preconditions: WO state == Tank Mix Manufactured, SAL linked. Side effects:
    creates an Active Sprayer Movement Session, stamps the SAL's
    application_start_time + start_time, advances the WO to Spraying In
    Progress and writes actual_start_date.

    ``started_at`` is when the spray actually began, for a session recorded offline and
    synced later. Without it the stamp is the moment of sync, so a spray done at 06:00
    and synced at noon reads as a noon spray — and the SAL's `Time` fields carry no date
    to contradict it. Defaults to now, which is the online case.

    ``enforce_cutoff=False`` is for replaying a session that already happened. The daily
    cutoff exists to stop somebody *deciding to start* a spray too late in the day;
    refusing to *record* a spray that was carried out hours ago is a different act, and
    doing so would lose the only account of real work. The offline sync passes False and
    flags the session `past_cutoff` instead, so a late spray is visible rather than
    discarded.
    """
    if not work_order:
        frappe.throw("work_order is required.")

    assert_can_operate(work_order, "start")
    if enforce_cutoff:
        _assert_in_time(work_order)

    current_state = _lock_wo(work_order)
    wo = frappe.get_doc("Work Order", work_order)
    _ensure_afp(wo)

    # Idempotent: already spraying (or done) is success, with the existing session, so a
    # retry after a slow first response converges instead of being refused.
    if current_state in (STATE_SPRAYING_IN_PROGRESS, STATE_COMPLETED):
        started = wo.get("actual_start_date")
        return {
            "workflow_state": current_state,
            "sprayer_movement_session": _any_sms_for(wo.name),
            "sal": wo.get("custom_spray_application_logsheet"),
            "started_at": get_datetime(started).isoformat() if started else None,
            "crew_warnings": [],
            "already": True,
        }

    if current_state != STATE_TANK_MIX_MANUFACTURED:
        frappe.throw(
            f"Cannot start spray: Work Order is in {current_state!r}, expected "
            f"{STATE_TANK_MIX_MANUFACTURED!r}."
        )

    # The daily cutoff. A plan whose deadline has passed is not sprayed late — it is
    # postponed to a date somebody agreed to, which is the whole point of having a
    # cutoff. Checked here rather than in the client because the client is what would
    # be bypassed.
    #
    # Skipped when replaying a recorded session: see `enforce_cutoff` above. The spray has
    # already happened, and a rule about when work may START cannot sensibly forbid writing
    # down that it did.
    if enforce_cutoff:
        from upande_scp.serverscripts.spray_plan_creator import postponement

        postponement.assert_within_cutoff(work_order)

    # Crew availability on the spray date. A live start checks TODAY — the day the crew
    # is actually out spraying, whatever the plan said. A replay checks the day the spray
    # happened, and never refuses (the spray happened); it records.
    if enforce_cutoff or not started_at:
        crew_day = getdate(today())
    else:
        crew_day = get_datetime(started_at).date()
    crew_check = _check_crew(
        wo.name,
        [getattr(r, "employee", None) for r in (wo.custom_spray_plan_team_members or [])],
        crew_day,
        can_block=enforce_cutoff,
    )

    # Tier-two team check: anyone listed with no Time & Attendance check-in today.
    # Block refuses a live start (removing them clears it); a replay only records.
    from upande_scp.serverscripts.spray_plan_creator import spray_supervision

    checkin_notes = spray_supervision.assert_start_allowed(
        wo, crew_day, can_block=enforce_cutoff
    )

    sal_name = wo.custom_spray_application_logsheet
    if not sal_name:
        frappe.throw(
            f"Cannot start spray: Work Order {wo.name} has no Spray Application "
            "Logsheet linked. Re-run the chemical-scan flow."
        )

    # `employee` names who actually sprayed, for a replayed session. Falling back to the
    # session user would credit the spray to whoever pressed Sync.
    employee = _resolve_employee_from_session(employee)
    now = get_datetime(started_at) if started_at else now_datetime()

    sms = frappe.get_doc(
        {
            "doctype": "Sprayer Movement Session",
            "work_order": wo.name,
            "employee": employee,
            "greenhouse": wo.custom_greenhouse,
            "status": "Active",
            "started_at": now,
        }
    )
    sms.flags.ignore_permissions = True
    sms.insert()

    start_vals = {
        "application_start_time": now.time(),
        "start_time": now.time(),
    }
    if frappe.get_meta("Spray Application Logsheet").get_field("custom_application_start_at"):
        start_vals["custom_application_start_at"] = now
    frappe.db.set_value(
        "Spray Application Logsheet",
        sal_name,
        start_vals,
        update_modified=True,
    )

    frappe.db.set_value(
        "Work Order",
        wo.name,
        {
            "workflow_state": STATE_SPRAYING_IN_PROGRESS,
            "actual_start_date": now,
        },
        update_modified=True,
    )
    try:
        wo.add_comment(
            "Workflow",
            f"Spray session started by {frappe.session.user}. SMS {sms.name}. "
            f"State: {STATE_TANK_MIX_MANUFACTURED} -> {STATE_SPRAYING_IN_PROGRESS}.",
        )
    except Exception:
        frappe.log_error(
            frappe.get_traceback(), "start_spray_session: add_comment failed"
        )

    return {
        "workflow_state": STATE_SPRAYING_IN_PROGRESS,
        "sprayer_movement_session": sms.name,
        "sal": sal_name,
        "started_at": now.isoformat(),
        "crew_warnings": crew_check["messages"] + checkin_notes,
    }


# ───────────────────────────── end_spray_session ─────────────────────────────


def _find_submitted_manufacture_se(wo_name: str) -> str | None:
    """Return the most-recent submitted Manufacture SE for this WO, or None."""
    rows = frappe.get_all(
        "Stock Entry",
        filters={
            "work_order": wo_name,
            "purpose": "Manufacture",
            "docstatus": 1,
        },
        fields=["name"],
        order_by="creation DESC",
        limit=1,
    )
    return rows[0].name if rows else None


def _open_sms_for(wo_name: str) -> str | None:
    rows = frappe.get_all(
        "Sprayer Movement Session",
        filters={"work_order": wo_name, "status": "Active"},
        fields=["name"],
        order_by="started_at DESC",
        limit=1,
    )
    return rows[0].name if rows else None


def _any_sms_for(wo_name: str) -> str | None:
    rows = frappe.get_all(
        "Sprayer Movement Session",
        filters={"work_order": wo_name},
        fields=["name"],
        order_by="started_at DESC",
        limit=1,
    )
    return rows[0].name if rows else None


def _team_applicators(wo) -> list[dict[str, Any]]:
    """Build SAL applicator rows from wo.custom_spray_plan_team_members.

    All non-supervisor team members with an Employee link are included.
    """
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in wo.custom_spray_plan_team_members or []:
        emp = getattr(row, "employee", None)
        if not emp or emp in seen:
            continue
        role = (getattr(row, "role", "") or "").strip().lower()
        if role == "supervisor":
            continue
        seen.add(emp)
        out.append({"applicator_name": emp})
    return out


def _check_crew(work_order: str, employees, on_date, can_block: bool = True) -> dict:
    """Run the crew leave check for one plan and act on it.

    Block mode (and ``can_block``) refuses with the names and reasons. Otherwise the
    warnings go on the Work Order as comments — once each — and back to the caller.
    """
    from upande_scp.serverscripts.common import crew_availability as CA

    result = CA.check_crew([e for e in employees if e], on_date, can_block=can_block)
    if result["blocked"]:
        frappe.throw(CA.refusal_message(result["blocked"], on_date), title="Crew not available")
    if result["messages"]:
        CA.comment_on_work_order(work_order, result["messages"])
    return result


@frappe.whitelist()
def get_crew_availability(work_order: str = None, employees=None, on_date=None) -> dict[str, Any]:
    """Who on a crew is on leave / leave pending / not clocked in, for a date.

    For the badges shown before a crew is confirmed. ``employees`` defaults to the
    plan's crew and ``on_date`` to its planned start date (today when neither is given).
    Read-only: never refuses, never comments.
    """
    from upande_scp.serverscripts.common import crew_availability as CA

    if isinstance(employees, str):
        employees = json.loads(employees or "[]") if employees.strip().startswith("[") else [employees]
    employees = [str(e).strip() for e in (employees or []) if e]
    if work_order:
        if not frappe.has_permission("Work Order", "read", work_order):
            frappe.throw(f"Not permitted to read {work_order}.", frappe.PermissionError)
        if not employees:
            employees = frappe.get_all(
                "Custom Spray Plan Team Member",
                filters={"parent": work_order, "parenttype": "Work Order",
                         "parentfield": "custom_spray_plan_team_members"},
                pluck="employee",
                order_by="idx asc",
            )
        if not on_date:
            planned = frappe.db.get_value("Work Order", work_order, "planned_start_date")
            on_date = getdate(planned) if planned else None
    day = getdate(on_date) if on_date else getdate(today())
    cfg = CA.settings()
    avail = CA.availability(employees, day, cfg["require_checkin"]) if cfg["mode"] != CA.OFF else {}
    return {
        "mode": cfg["mode"],
        "require_checkin": cfg["require_checkin"],
        "on_date": str(day),
        "members": avail,
    }


@frappe.whitelist()
def update_work_order_team(work_order: str = None, team=None) -> dict[str, Any]:
    """Record who is spraying — the HTTP entry point. Always enforces the leave check
    per the setting; the non-refusing replay path is ``_update_work_order_team``, which
    is server-internal so a client cannot send ``enforce_leave=0`` to bypass Block."""
    return _update_work_order_team(work_order, team, enforce_leave=True)


def resolve_crew(team) -> tuple[list[dict[str, Any]], list[str]]:
    """Turn whatever a handset sent as a crew into real Employee rows.

    Each member's ``id`` (or ``employee``) is tried, then its ``name``, in this order:
    an existing Employee name; a unique ACTIVE Employee with that ``employee_name``;
    a Spray Team (by name or team_name), expanded to its members. Anything else is
    dropped and returned so the caller can record it. Never raises for a bad row.
    Returns ``(rows, dropped)``, rows being ``{employee, employee_name, role, via_team}``
    (``via_team`` marks people who only came from a team's roster).
    """
    rows: list[dict[str, Any]] = []
    dropped: list[str] = []
    seen: set[str] = set()

    def add(employee: str, supplied_name: str, role: str, via_team: bool = False) -> None:
        if employee in seen:
            return
        seen.add(employee)
        rows.append({
            "via_team": via_team,
            "employee": employee,
            "employee_name": supplied_name
            or frappe.db.get_value("Employee", employee, "employee_name")
            or "",
            "role": role,
        })

    def as_employee(value: str):
        if frappe.db.exists("Employee", value):
            return value
        hits = frappe.get_all(
            "Employee",
            filters={"employee_name": value, "status": "Active"},
            pluck="name",
            limit=2,
        )
        return hits[0] if len(hits) == 1 else None

    def as_team(value: str):
        name = frappe.db.get_value("Spray Team", value, "name") or frappe.db.get_value(
            "Spray Team", {"team_name": value}, "name"
        )
        if not name:
            return None
        return frappe.get_all(
            "Spray Team Details",
            filters={"parent": name, "parenttype": "Spray Team"},
            fields=["name1", "role"],
            order_by="idx asc",
        )

    for member in team or []:
        if not isinstance(member, dict):
            continue
        ident = str(member.get("id") or member.get("employee") or "").strip()
        label = str(member.get("name") or member.get("employee_name") or "").strip()
        role = str(member.get("role") or "").strip()
        if not ident and not label:
            continue
        supplied = label
        done = False
        for cand in dict.fromkeys(c for c in (ident, label) if c):
            emp = as_employee(cand)
            if emp:
                # keep the supplied label only when it came with a real id; otherwise
                # use the Employee's own name
                add(emp, supplied if cand == ident and emp == ident else "", role)
                done = True
                break
            members = as_team(cand)
            if members is not None:
                for m in members:
                    if m.get("name1") and frappe.db.exists("Employee", m["name1"]):
                        add(m["name1"], "", role or (m.get("role") or ""), via_team=True)
                done = True
                break
        if not done:
            dropped.append(ident or label)
    return rows, dropped


def _update_work_order_team(
    work_order: str = None, team=None, enforce_leave: bool = True
) -> dict[str, Any]:
    """Record who is spraying, just before the spray starts.

    Reached at the bare path ``/api/method/update_work_order_team``, which had no
    implementation anywhere — the handset called it, got a 404, and
    ``api.ts`` turned that into ``{success: true, simulated: true}``. So
    ``plan-details.tsx``'s ``if (teamRes?.success === false) throw`` never fired and the
    team the supervisor had just confirmed on screen was silently discarded, leaving the
    SAL applicators to be built from whatever the planner set days earlier.

    Writing the child table matters beyond the audit trail: ``_team_applicators`` reads
    ``custom_spray_plan_team_members`` to build the logsheet's applicator rows, so the
    people named here are the people recorded as exposed to the chemical.

    The WO is submitted, so the rows are replaced directly rather than through
    ``wo.save()`` — a full save re-runs ERPNext's manufacturing validations, which is the
    wrong tool for what is an audit-log write. Same reasoning as ``register_csu_scan``.
    """
    work_order = work_order or frappe.form_dict.get("work_order_name")
    if not work_order:
        frappe.throw("work_order_name is required.")
    # Who is on the team is the supervisor's call. Online callers are checked here;
    # the offline replay was checked once for the whole session already.
    assert_can_operate(work_order, "start")

    if team is None:
        team = frappe.form_dict.get("team")
    if isinstance(team, str):
        team = json.loads(team or "[]")
    if not isinstance(team, list):
        frappe.throw("team must be a list of members.")

    if not frappe.db.exists("Work Order", work_order):
        frappe.throw(f"{work_order} does not exist.")

    # `id` is meant to be the Employee, `name` its display name — the shape
    # `plan-details.tsx` builds from `custom_spray_plan_team_members`. A handset that
    # could not load the crew rebuilds it from the `custom_spray_team` label instead, so
    # `id` can arrive as a team name or a person's display name. Resolve rather than
    # trust: an unresolvable id used to fail link validation and refuse the whole spray.
    rows, dropped = resolve_crew(team)
    if dropped:
        crew_warnings_dropped = [
            f"Crew entry not recognised and left out: {d}" for d in dropped
        ]
    else:
        crew_warnings_dropped = []

    existing = frappe.get_all(
        "Custom Spray Plan Team Member",
        filters={"parent": work_order, "parenttype": "Work Order",
                 "parentfield": "custom_spray_plan_team_members"},
        pluck="employee",
    )
    if rows and existing and all(r["via_team"] for r in rows):
        # Only a team NAME was sent (a handset that could not load the crew rebuilt it
        # from the plan's label). The plan already holds the people planned onto that
        # team; the team's whole roster would overwrite them with everyone, present or
        # not. Keep the snapshot and say so.
        note = [
            "Crew sent as a team name; the plan's own crew was kept "
            f"({len(existing)} members)."
        ]
        from upande_scp.serverscripts.common import crew_availability as CA

        CA.comment_on_work_order(work_order, note + crew_warnings_dropped)
        return {
            "success": True,
            "work_order": work_order,
            "members": len(existing),
            "kept_existing_team": True,
            "crew_warnings": note + crew_warnings_dropped,
        }

    if not rows:
        # An empty team is refused rather than written: it is far more likely to be a
        # screen that lost its state than a deliberate act, and overwriting a real team
        # with nothing costs the logsheet its applicators.
        if enforce_leave:
            if dropped:
                frappe.throw(
                    "None of the crew could be matched to an employee: "
                    + ", ".join(dropped)
                    + ". Pick the people from the list and confirm again."
                )
            frappe.throw("A spray team needs at least one member with an employee.")
        # Replay of a spray that already happened: never refused for a bad crew. The
        # Work Order's existing team snapshot stays, and the bad values are recorded.
        if crew_warnings_dropped:
            from upande_scp.serverscripts.common import crew_availability as CA

            CA.comment_on_work_order(work_order, crew_warnings_dropped)
        return {
            "success": True,
            "work_order": work_order,
            "members": 0,
            "kept_existing_team": True,
            "crew_warnings": crew_warnings_dropped,
        }

    # Crew availability TODAY — the crew is confirmed on the morning it sprays, so that
    # is the day that matters, not the plan's planned date (planning uses that one).
    # Checked before anything is written: Block refuses, Warn saves and comments.
    # ``enforce_leave=False`` is the offline replay — the spray already happened, so it is
    # recorded rather than refused.
    crew_check = _check_crew(
        work_order,
        [r["employee"] for r in rows],
        getdate(today()),
        can_block=bool(enforce_leave),
    )
    if crew_warnings_dropped:
        from upande_scp.serverscripts.common import crew_availability as CA

        CA.comment_on_work_order(work_order, crew_warnings_dropped)

    frappe.db.delete(
        "Custom Spray Plan Team Member",
        {
            "parent": work_order,
            "parenttype": "Work Order",
            "parentfield": "custom_spray_plan_team_members",
        },
    )
    for idx, row in enumerate(rows, start=1):
        child = frappe.get_doc({
            "doctype": "Custom Spray Plan Team Member",
            "parent": work_order,
            "parenttype": "Work Order",
            "parentfield": "custom_spray_plan_team_members",
            "idx": idx,
            **{k: v for k, v in row.items() if k != "via_team"},
        })
        child.flags.ignore_permissions = True
        child.insert()

    # `custom_spray_team` is the human-readable copy the desk form and the plan list
    # show. Kept in step so the two never disagree about who sprayed.
    frappe.db.set_value(
        "Work Order",
        work_order,
        "custom_spray_team",
        "\n".join(
            f"{r['employee_name'] or r['employee']} - {r['role']}".rstrip(" -")
            for r in rows
        ),
        update_modified=False,
    )

    return {
        "success": True,
        "work_order": work_order,
        "members": len(rows),
        "crew_warnings": crew_warnings_dropped + crew_check["messages"],
    }


@frappe.whitelist()
def end_spray_session(work_order: str, ended_at=None) -> dict[str, Any]:
    """Close out a spray (HTTP entry): serialised per Work Order, idempotent — see
    ``_end_spray_session``. The offline replay calls ``_end_spray_session`` directly,
    inside its own transaction."""
    if not work_order:
        frappe.throw("work_order is required.")
    with wo_mutex(work_order):
        return _end_spray_session(work_order, ended_at=ended_at)


def _end_spray_session(work_order: str, ended_at=None) -> dict[str, Any]:
    """Close out a spray: fire Material Issue, submit SAL, close SMS, mark WO Completed.

    ``ended_at`` is when the spray actually finished, for an offline session. It dates the
    SAL close, the session close, the WO's actual_end_date **and the Material Issue** —
    which is the one that matters for costing, since that is what debits the greenhouse.

    Preconditions: WO state == Spraying In Progress, Manufacture SE on file,
    SAL drafted. Side effects:
      * Fills SAL end-times + supervisor + applicators, then submits it.
      * Calls ``build_and_submit_material_issue`` so the greenhouse is debited.
      * Closes the open Sprayer Movement Session.
      * Flips the WO to Completed and writes actual_end_date.

    Any throw rolls back the whole transaction — including the (potentially
    half-built) Material Issue.
    """
    if not work_order:
        frappe.throw("work_order is required.")

    assert_can_operate(work_order, "end")
    # A spray already in progress started before the cut-off (Start is checked), so it
    # may always be stopped: a spray begun at 18:50 and stopped at 19:05 is on time.
    if frappe.db.get_value("Work Order", work_order, "workflow_state") != STATE_SPRAYING_IN_PROGRESS:
        _assert_in_time(work_order)

    current_state = _lock_wo(work_order)
    wo = frappe.get_doc("Work Order", work_order)
    _ensure_afp(wo)

    # Idempotent: a double-tap / retry on an already-finished plan returns
    # success instead of throwing, so the app's Stop "just works".
    if current_state == STATE_COMPLETED:
        return {
            "workflow_state": STATE_COMPLETED,
            "sal_submitted": wo.custom_spray_application_logsheet,
            "already": True,
        }

    if current_state != STATE_SPRAYING_IN_PROGRESS:
        frappe.throw(
            f"Cannot end spray: Work Order is in {current_state!r}, expected "
            f"{STATE_SPRAYING_IN_PROGRESS!r}."
        )

    sal_name = wo.custom_spray_application_logsheet
    if not sal_name:
        frappe.throw(
            f"Cannot end spray: Work Order {wo.name} has no Spray Application "
            "Logsheet linked."
        )
    sal = frappe.get_doc("Spray Application Logsheet", sal_name)
    if sal.docstatus != 0:
        frappe.throw(
            f"Spray Application Logsheet {sal_name} is already in docstatus="
            f"{sal.docstatus}; cannot finalise."
        )

    manu_name = _find_submitted_manufacture_se(wo.name)
    if not manu_name:
        frappe.throw(
            f"Cannot end spray: no submitted Manufacture Stock Entry found for "
            f"Work Order {wo.name}."
        )
    manu_se = frappe.get_doc("Stock Entry", manu_name)
    # Resolve the supervisor from the WO's spray team (not the session user) so
    # Stop never throws just because the person pressing it has no linked
    # Employee — the same robust resolution the Material Issue already uses.
    supervisor_emp = resolve_supervisor_employee(wo)
    now = get_datetime(ended_at) if ended_at else now_datetime()

    # Fill SAL closing fields, then submit. The `Time` fields carry no date, so the
    # datetime pair below is written alongside them — a session that crossed midnight, or
    # was synced the next morning, cannot be reconstructed from a bare time.
    sal.application_stop_time = now.time()
    sal.end_time = now.time()
    if sal.meta.get_field("custom_application_stop_at"):
        sal.custom_application_stop_at = now
    sal.supervisor_name = supervisor_emp
    sal.applicators = []
    for app in _team_applicators(wo):
        sal.append("applicators", app)
    sal.flags.ignore_permissions = True
    sal.save()
    sal.submit()

    # Fire the Material Issue. Any throw here rolls back the SAL submit + all
    # downstream state. ``build_and_submit_material_issue`` rebuilds the issue
    # payload from the Manufacture SE, so we don't need to track FG rows here.
    # Dated to when the spray finished, not when it synced: this is the entry that
    # debits the greenhouse, so it decides which month carries the cost.
    mi_name = build_and_submit_material_issue(wo, manu_se, posting_moment=now)

    # Close the SMS (best-effort discovery — there should be exactly one open
    # session for this WO).
    sms_name = _open_sms_for(wo.name)
    if sms_name:
        frappe.db.set_value(
            "Sprayer Movement Session",
            sms_name,
            {"status": "Completed", "ended_at": now},
            update_modified=True,
        )

    frappe.db.set_value(
        "Work Order",
        wo.name,
        {
            "workflow_state": STATE_COMPLETED,
            "actual_end_date": now,
        },
        update_modified=True,
    )
    # Tokens that replayed the earlier steps of this spray (signal lost mid-way) and left
    # its end to this call are finished now too; left "Partial" they read as a spray the
    # office never closed.
    frappe.db.sql(
        """UPDATE `tabSpray Session Token` SET status='Synced', synced_at=%s
           WHERE work_order=%s AND status='Partial'""",
        (now_datetime(), wo.name),
    )
    # The re-entry and pre-harvest clocks start now, at the real end of the spray
    # (``now`` is the offline session's recorded end when it is a replay). Tells
    # production. Never allowed to fail the spray end.
    try:
        from upande_scp.serverscripts.spray_plan_creator import reentry

        reentry.apply_spray_end(wo, now)
    except Exception:
        frappe.log_error(frappe.get_traceback(), "end_spray_session: re-entry stamp failed")

    try:
        wo.add_comment(
            "Workflow",
            f"Spray session ended by {frappe.session.user}. Material Issue "
            f"{mi_name} submitted, SAL {sal_name} submitted. State: "
            f"{STATE_SPRAYING_IN_PROGRESS} -> {STATE_COMPLETED}.",
        )
    except Exception:
        frappe.log_error(
            frappe.get_traceback(), "end_spray_session: add_comment failed"
        )

    return {
        "workflow_state": STATE_COMPLETED,
        "material_issue": mi_name,
        "sal_submitted": sal_name,
        "sprayer_movement_session": sms_name,
        "ended_at": now.isoformat(),
    }
