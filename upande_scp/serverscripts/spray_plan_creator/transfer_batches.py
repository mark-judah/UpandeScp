"""Which batches a tank-mix Manufacture consumes: the ones transferred in for its plan.

Before this, the Manufacture rows named no batch and ERPNext picked one itself, first in
first out over every batch in the CSU. The CSU is shared, so that pick usually landed on
another plan's batch, failed on an expired batch that was physically in the tank, or found
nothing at all for a legacy transfer that carried no batch.

The rule now, decided on the server for the online button and the offline replay alike:

1. **The plan's own lots first.** The lots are read from the stock ledger: the inward
   entries of the plan's submitted Material Transfer for Manufacture into its CSU, with the
   batch taken from the Serial and Batch Bundle (the transfer row's ``batch_no`` is set only
   sometimes, so it is not used). Oldest transfer first. Each lot gives
   ``min(what is still needed, the lot's qty, what that batch still holds in the CSU)``.
2. **A legacy lot with no batch** takes from the item's ``-PREMIGRATION`` placeholder batch
   in the CSU, which is what that unbatched stock became.
3. **Anything still short** comes from the other batches holding stock in the CSU, oldest
   batch first, and each such take is written down as a note — but never from stock another
   open plan claims (``batch_claims``: what it transferred in and has not mixed yet). When the
   unclaimed stock cannot cover the chemical the mix is refused, naming the plans holding it.

"What a batch holds" for a posting at moment *t* is the lowest running balance of that
batch in the CSU from *t* onward, not the balance at *t*. An offline session replayed days
later is posted back at its mix time; consuming the balance as it stood then would push a
later entry negative.

`plan_item` is pure (plain dicts in, plain dicts out) so the rule can be tested without a
ledger. The ledger reads sit around it.
"""
from __future__ import annotations

from typing import Any

import frappe
from frappe.utils import flt, get_datetime, now_datetime

TRANSFER_PURPOSE = "Material Transfer for Manufacture"

#: Below this a quantity is rounding, not stock.
EPS = 1e-9

#: What the v15 -> v16 migration stamped on the opening-stock batches it invented for
#: stock that had no batch. Reimplemented here on purpose rather than imported from the
#: store's batch_suggestion module, so the two can change independently.
PLACEHOLDER_MARKER = "PREMIGRATION"

SOURCE_TRANSFERRED = "transferred"
SOURCE_PLACEHOLDER = "placeholder"
SOURCE_FALLBACK = "fallback"


def is_placeholder(batch_no) -> bool:
    return PLACEHOLDER_MARKER in str(batch_no or "").upper()


# ─────────────────────────────── the pure rule ───────────────────────────────


def plan_item(
    need: float,
    lots: list[dict],
    available: dict[str, float],
    order: list[str],
    placeholder: str | None = None,
) -> dict[str, Any]:
    """Split ``need`` across batches.

    ``lots``: this plan's transfers of the item, oldest first, each ``{batch_no, qty}``;
    ``batch_no`` is None for a legacy transfer that carried no batch.
    ``available``: batch -> qty that can be consumed at the posting moment.
    ``order``: every batch with stock in the CSU, oldest batch first (the fallback order).
    ``placeholder``: the item's placeholder batch in the CSU, if it has one.

    Returns ``{"pieces": [{batch_no, qty, source}], "fallback": [{batch_no, qty}],
    "legacy": [{batch_no, qty}] (placeholder takes for unbatched lots), "short": qty not
    covered}``. Pieces are merged per batch, in the order first taken.
    """
    remaining = flt(need)
    left = {b: max(flt(q), 0.0) for b, q in (available or {}).items()}
    pieces: dict[str, dict] = {}
    fallback: list[dict] = []
    legacy: list[dict] = []
    over_lot: list[dict] = []
    transferred = {l.get("batch_no") for l in lots or [] if l.get("batch_no")}
    lot_qty: dict[str, float] = {}
    for l in lots or []:
        if l.get("batch_no"):
            lot_qty[l["batch_no"]] = lot_qty.get(l["batch_no"], 0.0) + flt(l.get("qty"))

    def take(batch_no, qty, source):
        nonlocal remaining
        qty = min(qty, left.get(batch_no, 0.0), remaining)
        if qty <= EPS:
            return 0.0
        left[batch_no] = left.get(batch_no, 0.0) - qty
        remaining -= qty
        if batch_no in pieces:
            pieces[batch_no]["qty"] += qty
        else:
            pieces[batch_no] = {"batch_no": batch_no, "qty": qty, "source": source}
        return qty

    # 1 + 2: the plan's own lots, oldest transfer first.
    for lot in lots or []:
        if remaining <= EPS:
            break
        want = flt(lot.get("qty"))
        if lot.get("batch_no"):
            take(lot["batch_no"], want, SOURCE_TRANSFERRED)
        elif placeholder:
            got = take(placeholder, want, SOURCE_PLACEHOLDER)
            if got > EPS:
                legacy.append({"batch_no": placeholder, "qty": got})

    # 3: whatever is still short, from the rest of the CSU, oldest batch first. A batch the
    # plan did transfer is still its own batch even past the lot's qty; anything else is
    # recorded as a fallback.
    for batch_no in order or []:
        if remaining <= EPS:
            break
        is_own = batch_no in transferred
        got = take(
            batch_no,
            remaining,
            SOURCE_TRANSFERRED if is_own else SOURCE_FALLBACK,
        )
        if got > EPS and not is_own:
            fallback.append({"batch_no": batch_no, "qty": got})
        elif got > EPS:
            # Past this WO's own lot of the batch: may be another plan's share of it.
            over_lot.append({"batch_no": batch_no, "qty": got, "lot": lot_qty[batch_no]})

    return {
        "pieces": list(pieces.values()),
        "fallback": fallback,
        "legacy": legacy,
        "over_lot": over_lot,
        "short": remaining if remaining > EPS else 0.0,
    }


def balance_floor(movements: list[dict], moment) -> dict[str, float]:
    """batch -> the lowest running balance from ``moment`` onward.

    ``movements`` are signed ledger qtys per batch, in posting order. Everything posted at
    or before ``moment`` makes up the opening balance; every later movement can only lower
    what may be taken at ``moment`` without a later entry going negative.
    """
    moment = get_datetime(moment) if moment else now_datetime()
    bal: dict[str, float] = {}
    floor: dict[str, float] = {}
    started: set[str] = set()
    for m in movements or []:
        b = m["batch_no"]
        when = get_datetime(m["posting_datetime"])
        bal[b] = bal.get(b, 0.0) + flt(m["qty"])
        if when <= moment:
            floor[b] = bal[b]
        else:
            if b not in started:
                started.add(b)
                floor.setdefault(b, bal[b] - flt(m["qty"]))
            floor[b] = min(floor[b], bal[b])
    return {b: max(q, 0.0) for b, q in floor.items()}


# ─────────────────────────────── ledger reads ────────────────────────────────


def transferred_lots(work_order: str, wip: str) -> list[dict]:
    """The plan's transferred lots into its CSU, oldest transfer first.

    One row per (inward ledger entry, batch). ``batch_no`` is None for a legacy transfer
    whose ledger entry carried no batch.
    """
    rows = frappe.db.sql(
        """SELECT sle.voucher_no, sle.posting_datetime, sle.creation, sle.item_code,
                  COALESCE(sbe.batch_no, NULLIF(sle.batch_no, '')) AS batch_no,
                  COALESCE(sbe.qty, sle.actual_qty) AS qty
           FROM `tabStock Ledger Entry` sle
           JOIN `tabStock Entry` se ON se.name = sle.voucher_no
           LEFT JOIN `tabSerial and Batch Entry` sbe
             ON sbe.parent = sle.serial_and_batch_bundle
           WHERE se.work_order = %s AND se.purpose = %s AND se.docstatus = 1
             AND sle.voucher_type = 'Stock Entry' AND sle.is_cancelled = 0
             AND sle.warehouse = %s AND sle.actual_qty > 0
           ORDER BY sle.posting_datetime, sle.creation, sbe.idx""",
        (work_order, TRANSFER_PURPOSE, wip),
        as_dict=True,
    )
    return [
        {
            "item_code": r.item_code,
            "batch_no": r.batch_no or None,
            "qty": flt(r.qty),
            "voucher_no": r.voucher_no,
            "posting_datetime": r.posting_datetime,
        }
        for r in rows
        if flt(r.qty) > 0
    ]


def batch_movements(item_code: str, warehouse: str) -> list[dict]:
    """Every batch movement of an item in a warehouse, in posting order."""
    return frappe.db.sql(
        """SELECT sle.posting_datetime, sle.creation,
                  COALESCE(sbe.batch_no, NULLIF(sle.batch_no, '')) AS batch_no,
                  COALESCE(sbe.qty, sle.actual_qty) AS qty
           FROM `tabStock Ledger Entry` sle
           LEFT JOIN `tabSerial and Batch Entry` sbe
             ON sbe.parent = sle.serial_and_batch_bundle
           WHERE sle.is_cancelled = 0 AND sle.item_code = %s AND sle.warehouse = %s
             AND COALESCE(sbe.batch_no, NULLIF(sle.batch_no, '')) IS NOT NULL
           ORDER BY sle.posting_datetime, sle.creation""",
        (item_code, warehouse),
        as_dict=True,
    )


def global_batch_totals(batches: list[str]) -> dict[str, float]:
    """batch -> its total across every warehouse, from submitted, uncancelled bundles.

    ERPNext v16 refuses any posting that leaves a batch's total negative, whatever one
    warehouse holds. A batch moved out of stores that never held it (live, Sept 2026) can
    show stock in a CSU while its total is negative; consuming it then fails the tank mix.
    """
    if not batches:
        return {}
    rows = frappe.db.sql(
        """SELECT sbe.batch_no, SUM(sbe.qty) AS qty
           FROM `tabSerial and Batch Entry` sbe
           JOIN `tabSerial and Batch Bundle` sbb ON sbb.name = sbe.parent
           WHERE sbb.docstatus = 1 AND sbb.is_cancelled = 0 AND sbe.batch_no IN %(b)s
           GROUP BY sbe.batch_no""",
        {"b": tuple(batches)},
    )
    return {r[0]: flt(r[1]) for r in rows}


def without_claims(available: dict[str, float], claimed: dict[str, float]) -> tuple[dict, list]:
    """``(left, reserved)``: each batch less what other plans claim of it (never below 0), and
    the batches that lost something to a claim. Pure."""
    left, reserved = {}, []
    for b, q in (available or {}).items():
        c = flt((claimed or {}).get(b))
        left[b] = max(flt(q) - c, 0.0)
        if c > EPS and flt(q) > EPS:
            reserved.append(b)
    return left, reserved


def reserved_note(item_code: str, reserved: dict[str, list[dict]]) -> str:
    from upande_scp.serverscripts.spray_plan_creator.batch_claims import holders_text

    parts = "; ".join(f"batch {b} is reserved for {holders_text(hs)}" for b, hs in sorted(reserved.items()))
    return f"{item_code}: {parts}"


def cap_by_totals(available: dict[str, float], totals: dict[str, float]) -> tuple[dict, dict]:
    """``(capped, blocked)``: each batch limited to its total across all stores.

    ``blocked`` lists batches that hold stock here but whose total is too low to use
    (batch -> total), for the fix-it message. A batch with no total row is left as is.
    """
    capped, blocked = {}, {}
    for b, q in (available or {}).items():
        if b in totals:
            usable = max(min(flt(q), flt(totals[b])), 0.0)
            if flt(q) > EPS and usable < flt(q) - EPS:
                blocked[b] = flt(totals[b])
            capped[b] = usable
        else:
            capped[b] = flt(q)
    return capped, blocked


def negative_total_note(item_code: str, blocked: dict[str, float]) -> str:
    parts = ", ".join(f"{b} (total {flt(t):g})" for b, t in sorted(blocked.items()))
    return (
        f"{item_code}: batch {parts} has stock in this CSU but its total across all "
        "stores is too low, because it was issued from stores that never held it. Ask "
        "the store to correct the batch on those transfers"
    )


def qty_precision() -> int:
    """The precision a Manufacture row's qty is stored at."""
    from frappe.model.meta import get_field_precision

    return get_field_precision(frappe.get_meta("Stock Entry Detail").get_field("qty"))


def is_batch_item(item_code: str) -> bool:
    return bool(frappe.get_cached_value("Item", item_code, "has_batch_no"))


def resolve_item(
    work_order: str, wip: str, item_code: str, need: float, moment=None, lots=None
) -> dict[str, Any]:
    """The batches one chemical of one plan is consumed from, read off the ledger."""
    if lots is None:
        lots = [l for l in transferred_lots(work_order, wip) if l["item_code"] == item_code]
    local = balance_floor(batch_movements(item_code, wip), moment)
    available, blocked = cap_by_totals(
        local, global_batch_totals([b for b, q in local.items() if q > EPS])
    )
    # Another open plan's claim is not this plan's to take.
    from upande_scp.serverscripts.spray_plan_creator import batch_claims

    claims = batch_claims.csu_claims(item_code, wip, exclude_wo=work_order)
    available, reserved = without_claims(available, {b: batch_claims.total(hs) for b, hs in claims.items()})
    with_stock = [b for b, q in available.items() if q > EPS]
    meta = {}
    if with_stock:
        for r in frappe.get_all(
            "Batch",
            filters={"name": ["in", with_stock]},
            fields=["name", "creation", "expiry_date"],
        ):
            meta[r.name] = r
    order = sorted(
        with_stock,
        key=lambda b: (str(meta[b].creation) if b in meta else "9999", b),
    )
    placeholder = next(
        (b for b in order if is_placeholder(b)), None
    )
    plan = plan_item(need, lots, available, order, placeholder)
    plan["pieces"] = round_pieces(plan["pieces"], need, qty_precision())
    plan["available_total"] = sum(available[b] for b in with_stock)
    plan["blocked_by_total"] = blocked
    plan["reserved_by_others"] = {b: claims[b] for b in reserved}
    plan["expiry"] = {b: (meta[b].expiry_date if b in meta else None) for b in with_stock}
    return plan


def resolve_consumption(
    work_order: str, wip: str, needs: dict[str, float], moment=None
) -> dict[str, dict]:
    """item -> plan, for every batch-tracked item in ``needs``. Others are left out."""
    lots = transferred_lots(work_order, wip)
    out = {}
    for item_code, need in needs.items():
        if flt(need) <= 0 or not is_batch_item(item_code):
            continue
        out[item_code] = resolve_item(
            work_order, wip, item_code, need, moment,
            lots=[l for l in lots if l["item_code"] == item_code],
        )
    return out


def fallback_note(item_code: str, batch_no: str, qty: float) -> str:
    return (
        f"took {flt(qty):g} of {item_code} from batch {batch_no} — "
        "not transferred for this WO"
    )


def placeholder_note(item_code: str, batch_no: str, qty: float) -> str:
    return (
        f"took {flt(qty):g} of {item_code} from placeholder batch {batch_no} — "
        "the transfer for this WO carried no batch"
    )


def over_lot_note(item_code: str, batch_no: str, qty: float, lot: float) -> str:
    return (
        f"took {flt(qty):g} of {item_code} from batch {batch_no} beyond the "
        f"{flt(lot):g} transferred for this WO"
    )


def round_pieces(pieces: list[dict], need: float, precision: int) -> list[dict]:
    """Pieces at the row's qty precision, summing to ``need`` at that precision.

    A piece that rounds to nothing is dropped (a zero-qty row is refused), and the
    rounding residue goes to the largest piece so the total still equals the need —
    otherwise the row (rounded by ERPNext) and its bundle would disagree.
    """
    out = []
    for p in pieces or []:
        q = flt(p["qty"], precision)
        if q > 0:
            out.append(dict(p, qty=q))
    if out:
        residue = flt(flt(need, precision) - sum(p["qty"] for p in out), precision)
        if residue:
            big = max(out, key=lambda p: p["qty"])
            big["qty"] = flt(big["qty"] + residue, precision)
            out = [p for p in out if p["qty"] > 0]
    return out


def notes_for(item_code: str, plan: dict) -> list[str]:
    notes = [fallback_note(item_code, f["batch_no"], f["qty"]) for f in plan.get("fallback") or []]
    for p in plan.get("legacy") or []:
        notes.append(placeholder_note(item_code, p["batch_no"], p["qty"]))
    for p in plan.get("over_lot") or []:
        notes.append(over_lot_note(item_code, p["batch_no"], p["qty"], p["lot"]))
    return notes
