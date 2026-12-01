"""A plan's claim on the batches it transferred into its CSU, held until it mixes.

The CSU is shared: every plan's chemicals for a phase sit in one warehouse, batch by batch.
Before this, a plan's mix took its own transferred lots first and then *any* batch in the CSU,
so one plan could consume a batch that was transferred for another, and that plan found its
batch gone when it came to mix (live, Torongo CSU Phase 1, Nov 2026).

A **claim** is read off the stock ledger, never stored:

    claim(plan, batch) = what the plan's transfers moved into the CSU of that batch
                         − what the plan's own entries have taken out of the CSU of it

for every open Application Floor Plan (not Completed / Stopped / Closed / Cancelled). It is
released by the plan's mix (its consumption) or by stopping the plan; nothing to clean up.

Only transfers posted on/after the go-live moment (`claims_since`, a site default set by the
patch that ships this) claim: hundreds of old plans were transferred and never recorded a
mix, and letting them claim would lock batches everywhere on day one.

Enforced in two places, both inside the posting transaction:

* `transfer_batches.resolve_item` — a plan's mix never picks stock another plan claims;
* `guard_stock_entry` (Stock Entry on_submit) — no entry (another plan's mix, a manual issue,
  a loan) may leave a CSU batch below what *other* plans claim. It refuses, naming the plan.

Concurrency: the guard locks the item's Bin row in that warehouse (`SELECT … FOR UPDATE`) and
reads balances and claims with locking reads, which see the latest committed rows. Two entries
racing for the last of a batch run one after the other; the second sees the first.
"""
from __future__ import annotations

import frappe
from frappe.utils import flt, get_datetime

AFP = "Application Floor Plan"
TRANSFER_PURPOSE = "Material Transfer for Manufacture"
#: A plan in one of these no longer claims anything.
CLOSED_STATUSES = ("Completed", "Stopped", "Closed", "Cancelled")
#: Site default holding the go-live moment; unset = claims off.
CLAIMS_SINCE_KEY = "scp_batch_claims_since"
EPS = 1e-9


# ─────────────────────────────── pure ───────────────────────────────


def outstanding(lots: list[dict], used: list[dict]) -> dict[tuple[str, str], float]:
    """(work_order, batch) -> qty still claimed.

    ``lots``: transfers in, ``{work_order, batch_no, qty}``; ``used``: that plan's own takes out
    of the CSU, ``{work_order, batch_no, qty}`` (qty positive). A take of a batch the plan never
    transferred claims nothing; a claim never goes below zero.
    """
    held: dict[tuple[str, str], float] = {}
    for l in lots or []:
        if not l.get("batch_no") or flt(l.get("qty")) <= 0:
            continue
        k = (l["work_order"], l["batch_no"])
        held[k] = held.get(k, 0.0) + flt(l["qty"])
    for u in used or []:
        k = (u.get("work_order"), u.get("batch_no"))
        if k in held:
            held[k] -= flt(u.get("qty"))
    return {k: q for k, q in held.items() if q > EPS}


def by_batch(claims: dict[tuple[str, str], float], exclude_wo: str | None = None) -> dict[str, list[dict]]:
    """batch -> [{work_order, qty}] of the claims, leaving out ``exclude_wo``."""
    out: dict[str, list[dict]] = {}
    for (wo, batch), q in sorted(claims.items()):
        if wo == exclude_wo:
            continue
        out.setdefault(batch, []).append({"work_order": wo, "qty": q})
    return out


def total(holders: list[dict]) -> float:
    return sum(flt(h["qty"]) for h in holders or [])


def holders_text(holders: list[dict]) -> str:
    """``MFG-WO-1 (Torongo GH 05 - KR) 1.2, …`` — who holds a batch, for a refusal."""
    return ", ".join(
        f"{h['work_order']}{' (' + h['greenhouse'] + ')' if h.get('greenhouse') else ''} {flt(h['qty']):g}"
        for h in holders or []
    )


def blocked_takes(
    takes: dict[str, float],
    balance: dict[str, float],
    claimed: dict[str, float],
    own: dict[str, float] | None = None,
) -> list[dict]:
    """The batches an entry took more of than was free.

    ``takes``: batch -> qty this entry took; ``balance``: batch -> what is left after it;
    ``claimed``: batch -> what other plans claim; ``own``: batch -> what the entry's own plan
    planned of it. The plan's own planned qty is always its to take; only the rest must come
    out of what other plans' claims leave free. (So if a batch was ever over-committed, the
    first plan to transfer gets it rather than both being refused.) Pure.
    """
    out = []
    own = own or {}
    for b, took in takes.items():
        c = flt(claimed.get(b))
        if took <= EPS or c <= EPS:
            continue
        free_before = flt(balance.get(b)) + took - c
        need_free = max(took - flt(own.get(b)), 0.0)
        if free_before < need_free - 1e-6:
            out.append({"batch_no": b, "took": took, "left": flt(balance.get(b)), "claimed": c,
                        "free": max(free_before, 0.0)})
    return out


# ─────────────────────────────── ledger ───────────────────────────────


def claims_since():
    v = frappe.db.get_default(CLAIMS_SINCE_KEY)
    return get_datetime(v) if v else None


def lock_stock(item_code: str, warehouse: str) -> None:
    """Serialise every claim/consume on this item in this warehouse (the Bin row)."""
    frappe.db.sql(
        "SELECT name FROM `tabBin` WHERE item_code = %s AND warehouse = %s FOR UPDATE",
        (item_code, warehouse),
    )


def _locking(lock: bool) -> str:
    # A locking read always sees the latest committed rows, not the request's snapshot.
    return " LOCK IN SHARE MODE" if lock else ""


def csu_claims(item_code: str, warehouse: str, exclude_wo: str | None = None, lock: bool = False) -> dict[str, list[dict]]:
    """batch -> [{work_order, greenhouse, qty}] that open plans other than ``exclude_wo`` claim
    of ``item_code`` in ``warehouse``. Empty when claims are not live yet."""
    since = claims_since()
    if not since:
        return {}
    lots = frappe.db.sql(
        f"""SELECT se.work_order, sbe.batch_no, sbe.qty
           FROM `tabStock Ledger Entry` sle
           JOIN `tabStock Entry` se ON se.name = sle.voucher_no
           JOIN `tabWork Order` wo ON wo.name = se.work_order
           JOIN `tabSerial and Batch Entry` sbe ON sbe.parent = sle.serial_and_batch_bundle
           WHERE sle.voucher_type = 'Stock Entry' AND sle.is_cancelled = 0
             AND sle.item_code = %(item)s AND sle.warehouse = %(wh)s AND sle.actual_qty > 0
             AND se.docstatus = 1 AND se.purpose = %(purpose)s
             AND sle.posting_datetime >= %(since)s
             AND wo.custom_type = %(afp)s AND wo.docstatus = 1
             AND wo.status NOT IN %(closed)s{_locking(lock)}""",
        {"item": item_code, "wh": warehouse, "purpose": TRANSFER_PURPOSE, "since": since,
         "afp": AFP, "closed": CLOSED_STATUSES},
        as_dict=True,
    )
    if not lots:
        return {}
    wos = tuple({l.work_order for l in lots})
    used = frappe.db.sql(
        f"""SELECT se.work_order, sbe.batch_no, -sbe.qty AS qty
           FROM `tabStock Ledger Entry` sle
           JOIN `tabStock Entry` se ON se.name = sle.voucher_no
           JOIN `tabSerial and Batch Entry` sbe ON sbe.parent = sle.serial_and_batch_bundle
           WHERE sle.voucher_type = 'Stock Entry' AND sle.is_cancelled = 0
             AND sle.item_code = %(item)s AND sle.warehouse = %(wh)s AND sle.actual_qty < 0
             AND se.docstatus = 1 AND se.work_order IN %(wos)s{_locking(lock)}""",
        {"item": item_code, "wh": warehouse, "wos": wos},
        as_dict=True,
    )
    claims = by_batch(outstanding(lots, used), exclude_wo)
    if claims:
        houses = dict(frappe.db.sql(
            "SELECT name, custom_greenhouse FROM `tabWork Order` WHERE name IN %s",
            (tuple({h["work_order"] for hs in claims.values() for h in hs}),),
        ))
        for hs in claims.values():
            for h in hs:
                h["greenhouse"] = houses.get(h["work_order"])
    return claims


def store_claims(item_code: str, warehouse: str, exclude_wo: str | None = None, lock: bool = False) -> dict[str, list[dict]]:
    """batch -> [{work_order, greenhouse, qty}] that plans not yet issued have planned of
    ``item_code`` from the store ``warehouse`` (``reservations`` decides which plans still hold:
    live, inside the reservation window, not yet issued). Rows with no planned batch are left
    out — they hold the item, not a batch."""
    from upande_scp.serverscripts.spray_plan_creator.reservations import _reservation_rows

    since = claims_since()
    if not since:
        return {}
    out: dict[str, list[dict]] = {}
    for r in _reservation_rows([item_code], warehouse, exclude=exclude_wo, lock=lock):
        if not r.get("batch_no") or flt(r.get("required_qty")) <= 0:
            continue
        # Plans saved before go-live were never checked batch by batch and may over-commit one.
        if not r.get("creation") or get_datetime(r["creation"]) < since:
            continue
        out.setdefault(r["batch_no"], []).append({"work_order": r["wo"], "qty": flt(r["required_qty"])})
    if out:
        houses = dict(frappe.db.sql(
            "SELECT name, custom_greenhouse FROM `tabWork Order` WHERE name IN %s",
            (tuple({h["work_order"] for hs in out.values() for h in hs}),),
        ))
        for hs in out.values():
            for h in hs:
                h["greenhouse"] = houses.get(h["work_order"])
    return out


def all_claims(item_code: str, warehouse: str, exclude_wo: str | None = None, lock: bool = False) -> dict[str, list[dict]]:
    """Store-stage (planned) and CSU-stage (transferred, not mixed) claims together."""
    out = csu_claims(item_code, warehouse, exclude_wo, lock)
    for b, hs in store_claims(item_code, warehouse, exclude_wo, lock).items():
        out.setdefault(b, []).extend(hs)
    return out


def batch_balances(item_code: str, warehouse: str, batches: list[str], lock: bool = False) -> dict[str, float]:
    """batch -> what it holds in ``warehouse`` now (submitted, uncancelled bundles)."""
    if not batches:
        return {}
    rows = frappe.db.sql(
        f"""SELECT sbe.batch_no, SUM(sbe.qty)
           FROM `tabSerial and Batch Entry` sbe
           JOIN `tabSerial and Batch Bundle` sbb ON sbb.name = sbe.parent
           WHERE sbb.docstatus = 1 AND sbb.is_cancelled = 0
             AND sbb.item_code = %(item)s AND sbe.warehouse = %(wh)s AND sbe.batch_no IN %(b)s
           GROUP BY sbe.batch_no{_locking(lock)}""",
        {"item": item_code, "wh": warehouse, "b": tuple(batches)},
    )
    return {r[0]: flt(r[1]) for r in rows}


def _takes(voucher_no: str) -> dict[tuple[str, str], dict[str, float]]:
    """(item, warehouse) -> batch -> qty this Stock Entry took out (its outward bundles)."""
    out: dict[tuple[str, str], dict[str, float]] = {}
    for r in frappe.db.sql(
        """SELECT sle.item_code, sle.warehouse, sbe.batch_no, -sbe.qty AS qty
           FROM `tabStock Ledger Entry` sle
           JOIN `tabSerial and Batch Entry` sbe ON sbe.parent = sle.serial_and_batch_bundle
           WHERE sle.voucher_type = 'Stock Entry' AND sle.voucher_no = %s
             AND sle.is_cancelled = 0 AND sle.actual_qty < 0""",
        (voucher_no,),
        as_dict=True,
    ):
        if r.batch_no and flt(r.qty) > 0:
            d = out.setdefault((r.item_code, r.warehouse), {})
            d[r.batch_no] = d.get(r.batch_no, 0.0) + flt(r.qty)
    return out


def _own_planned(work_order: str | None, item_code: str, warehouse: str) -> dict[str, float]:
    """batch -> what ``work_order`` itself planned of ``item_code`` from ``warehouse``."""
    if not work_order or not frappe.db.has_column("Work Order Item", "custom_batch_no"):
        return {}
    out: dict[str, float] = {}
    for r in frappe.get_all(
        "Work Order Item",
        filters={"parent": work_order, "item_code": item_code, "source_warehouse": warehouse},
        fields=["custom_batch_no", "required_qty"],
    ):
        if r.custom_batch_no:
            out[r.custom_batch_no] = out.get(r.custom_batch_no, 0.0) + flt(r.required_qty)
    return out


def guard_stock_entry(doc, method=None) -> None:
    """Stock Entry on_submit: refuse an entry that ate into a batch other plans claim — planned
    from a store, or transferred into a CSU and not mixed yet."""
    if doc.docstatus != 1 or not claims_since():
        return
    if frappe.flags.in_patch or frappe.flags.in_migrate or frappe.flags.in_install:
        return
    problems = []
    for (item, wh), takes in _takes(doc.name).items():
        lock_stock(item, wh)
        claims = all_claims(item, wh, exclude_wo=doc.get("work_order"), lock=True)
        if not claims:
            continue
        claimed = {b: total(hs) for b, hs in claims.items()}
        balance = batch_balances(item, wh, list(takes), lock=True)
        own = _own_planned(doc.get("work_order"), item, wh)
        for p in blocked_takes(takes, balance, claimed, own):
            problems.append(
                f"{item} batch {p['batch_no']} in {wh} is reserved for "
                f"{holders_text(claims[p['batch_no']])}: only "
                f"{p['free']:g} of it is free, this takes {p['took']:g}."
            )
    if problems:
        frappe.throw(
            "This stock is reserved for other plans and cannot be used here. "
            "Pick another batch.<br>" + "<br>".join(problems),
            title="Batch reserved for another plan",
        )


# ─────────────────────────────── live refresh ───────────────────────────────

CLAIMS_EVENT = "scp:stock_claims"


def _publish(warehouses, items) -> None:
    warehouses = sorted({w for w in warehouses if w})
    items = sorted({i for i in items if i})
    if warehouses and items:
        # After commit: a screen that refetches must see the change, and a rolled-back save
        # must not announce anything.
        frappe.publish_realtime(
            CLAIMS_EVENT, {"warehouses": warehouses, "items": items}, after_commit=True
        )


def notify_work_order(doc, method=None) -> None:
    """A plan was saved, submitted, stopped or cancelled: what it holds may have changed."""
    if doc.get("custom_type") != AFP:
        return
    rows = doc.get("required_items") or []
    _publish(
        [r.source_warehouse for r in rows] + [doc.get("wip_warehouse")],
        [r.item_code for r in rows],
    )


def notify_stock_entry(doc, method=None) -> None:
    """A transfer, mix or issue moved stock: every store and CSU it touched, every item."""
    rows = doc.get("items") or []
    _publish(
        [r.s_warehouse for r in rows] + [r.t_warehouse for r in rows],
        [r.item_code for r in rows],
    )
