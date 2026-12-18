"""Chemical procurement: farm requirements → review → one order → apportioned split.

The flow this replaces was manual at both ends. Planners raised orders for
everything, somebody merged them into one Material Request by hand, the purchase
landed in a single chemical store, and getting it out to the other farms was
whatever the store keeper remembered to do. Nothing recorded what a farm was
actually entitled to, so "which farm is using more than it budgeted" had no
answer.

What happens here:

1. **Each farm states its own requirement** — one `Chemical Purchase Requirement`
   per farm per cycle, with a line per chemical or foliar.
2. **Review 1, the General Manager** confirms each farm's requirement. Rejecting
   does NOT hand the lines back for free editing: the planner must raise a
   `Chemical Requirement Amendment`, so a change has a request, an author and a
   decision instead of appearing silently. A planner never approves a requirement.
3. **Review 2, the GM** closes collecting, sees consolidated totals and makes the
   financial call — a new absolute total or a signed percentage change (up or down),
   per chemical. Once a line is marked final it is locked.
4. **One Material Request** for the whole cycle, delivering into the general
   store (or, with no general store, into each farm's own store).
5. **The receipt is apportioned** back to the farms proportionally, in amounts the
   store can physically measure. By default that is the plain rule — each share
   rounded down, and whatever will not divide evenly stays in the general store. The
   GM can switch on balancing (``allocation_balancing_enabled``), which additionally
   hands the leftover measurable amounts to the farms with the largest fractions and
   remembers each farm's shortfall as a credit against its next request. See
   ``apportion`` for both.
6. **Transfers** move each farm's allocation from the general store to its own.

The cycle moves through a strict sequence (``STATUSES``): Collecting, Consolidation,
Ordered, Received, Allocated, Transferred, Closed. Every endpoint checks the status, so
a step cannot run out of order. With no general store the Allocated and Transferred
steps are skipped (Received goes straight to Closed).

Two rules run through all of it:

* **Nothing changes an allocation silently.** Every change is written to
  `Chemical Allocation Change` (what, who, from, to) and the affected farm's
  planners are notified. A planner discovering a changed allocation by noticing
  the stock did not match is the failure this exists to prevent.
* **A budget cut is not a debt.** Where credits are in use at all, only the
  rounding residue carries. The GM's adjustment is a decision; if cuts carried
  forward, every one would quietly return as next cycle's entitlement.
"""
from __future__ import annotations

import json

import frappe
from upande_scp.serverscripts.common import site_capabilities
from frappe.utils import cint, flt, getdate, now_datetime, nowdate

from upande_scp.serverscripts.common import crop_catalog, crop_scope
from upande_scp.serverscripts.common.notifications import (
	notify as _notify,
	users_for_farm,
	users_for_role,
)
from upande_scp.serverscripts.finance.cost_centres import farm_company as _farm_company
from upande_scp.serverscripts.spray_plan_creator.loaning import (
	ELEVATED,
	_ensure_creator,
)
from upande_scp.serverscripts.spray_plan_creator.loaning_v2 import (
	farm_company,
	item_kind,
	store_for,
)
from upande_scp.serverscripts.store.apportion import (
	CREDIT_EPSILON,
	MODE_BALANCED,
	MODE_SIMPLE,
	apportion,
	default_step_for_uom,
	resolve_adjustment,
)
from upande_scp.serverscripts.store import procurement_setup
from upande_scp.serverscripts.store.procurement_setup import general_store_for

CYCLE = "Chemical Procurement Cycle"
REQUIREMENT = "Chemical Purchase Requirement"
AMENDMENT = "Chemical Requirement Amendment"
CREDIT = "Chemical Allocation Credit"
CHANGE = "Chemical Allocation Change"

#: Requirement statuses a planner may still edit the lines of. Anything else needs
#: an amendment — that is the whole point of having one.
EDITABLE_STATES = ("Draft",)

#: Only these requirements count towards the consolidated total. A requirement
#: still in Draft is not a claim on the budget.
COUNTED_STATES = ("Planner Approved",)

#: The strict sequence a cycle follows. With no general store, Allocated and
#: Transferred are skipped (Received goes straight to Closed).
STATUSES = ("Collecting", "Consolidation", "Ordered", "Received", "Allocated", "Transferred", "Closed")
NO_STORE_SKIPS = ("Allocated", "Transferred")

#: Requirement statuses the GM still has to decide.
UNDECIDED_STATES = ("Submitted", "Amendment Requested")

PURCHASING_ROLES = ("Purchase Manager", "Purchase User")
PLANNER_ROLE = "SCP Spray Plan Creator"


# ─────────────────────────────── guards ──────────────────────────────────────


def _is_gm(user: str | None = None) -> bool:
	return bool(set(frappe.get_roles(user or frappe.session.user)) & ELEVATED)


def _assert_gm(what: str = "do this") -> None:
	if not _is_gm():
		frappe.throw(
			f"Only the SCP General Manager can {what}.", frappe.PermissionError
		)


GM_ROLE = "SCP General Manager"


def visible_farms(crop: str | None = None) -> set[str] | None:
	"""The farms this user may read or act on in procurement; None is unrestricted.

	* Administrator / System Manager: everything (narrowed to the crop's farms when
	  a crop is given).
	* SCP General Manager: every farm of their own company or companies, within the
	  crop. Never another company's.
	* anyone else (a spray plan creator): only the farms they are rostered on, again
	  within their company and the crop.

	`crop` is the page's route crop. An empty set means nothing is visible.
	"""
	user = frappe.session.user
	canon = crop_catalog.resolve_crop(crop) if crop else None
	if crop_scope.is_unrestricted(user) or GM_ROLE in frappe.get_roles(user):
		return crop_scope.scoped_farms(canon or None, user)
	return crop_scope.visible_farms("spray_plan_creators", canon or None, user)


def visible_companies(crop: str | None = None) -> set[str] | None:
	"""Companies whose cycles this user may see: those of their visible farms, plus
	the GM's own companies and the companies whose general store they keep."""
	farms = visible_farms(crop)
	if farms is None:
		return None
	user = frappe.session.user
	cos = {c for c in (_farm_company(f) for f in farms) if c}
	if not crop and GM_ROLE in frappe.get_roles(user):
		cos |= crop_scope.allowed_companies(user) or set()
	for wh in frappe.get_all("Farm Store Keeper", filters={"user": user}, pluck="warehouse"):
		c = wh and frappe.db.get_value("Warehouse", wh, "company")
		if c:
			cos.add(c)
	return cos


def assert_farm_scope(farm: str, crop: str | None = None) -> None:
	allowed = visible_farms(crop)
	if allowed is not None and farm not in allowed:
		frappe.throw(f"You are not assigned to {farm}.", frappe.PermissionError)


def assert_company_scope(company: str | None, crop: str | None = None) -> None:
	allowed = visible_companies(crop)
	if allowed is not None and company not in allowed:
		frappe.throw(f"{company or 'That company'} is not one of your companies.", frappe.PermissionError)


def assert_cycle_access(cycle: str, crop: str | None = None) -> str:
	"""Refuse a cycle of a company the user may not see. Returns the cycle's company."""
	company = frappe.db.get_value(CYCLE, cycle, "company")
	if company is None and not frappe.db.exists(CYCLE, cycle):
		frappe.throw(f"{cycle} does not exist.", frappe.DoesNotExistError)
	assert_company_scope(company, crop)
	return company


def _assert_farm_in_cycle(farm: str, company: str | None) -> None:
	"""A cycle is one company's: a farm of another company cannot take part in it."""
	owner = _farm_company(farm)
	if company and owner != company:
		frappe.throw(
			f"{farm} belongs to {owner or 'no company'}, but this cycle is {company}'s.",
			frappe.PermissionError,
		)


def _counted_farm_ok(farm: str, company: str | None) -> bool:
	return not company or _farm_company(farm) == company


def _assert_collecting(cycle: str, what: str):
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, "Collecting", what)
	return doc


def _assert_can_edit(req) -> None:
	"""A planner may edit their own farm's requirement, while it is editable."""
	_ensure_creator()
	assert_farm_scope(req.farm)
	_assert_collecting(req.cycle, "change a requirement")
	if req.status not in EDITABLE_STATES:
		frappe.throw(
			f"{req.name} is {req.status.lower()} and can no longer be edited "
			"directly. Request an amendment instead — that keeps a record of what "
			"changed and why.",
		)


def _assert_line_open(cycle_doc, item_code: str):
	"""Refuse to touch a line the GM has already approved as final."""
	for line in cycle_doc.lines:
		if line.item_code == item_code:
			if line.final_approved:
				frappe.throw(
					f"{item_code} was approved as final on {cycle_doc.name}. A final "
					"figure is not changed — raise an amendment if it must move.",
				)
			return line
	frappe.throw(f"{item_code} is not on {cycle_doc.name}.")


# ──────────────────────── practice cycles ────────────────────────────────────
# A practice cycle is an ordinary cycle with is_practice = 1, used to train on the live
# site. It must never create or submit an ERPNext document (Material Request, Purchase
# Receipt, Stock Entry, Budget, ledger) and never write the credit ledger.

PRACTICE_PREFIX = "Practice: "
PRACTICE_DAYS = 14
_PRACTICE_DOCTYPES = (CYCLE, REQUIREMENT, AMENDMENT, CHANGE)


def is_practice(cycle: str | None) -> bool:
	return bool(cycle) and bool(frappe.db.get_value(CYCLE, cycle, "is_practice"))


def _practice_ref(ref_doctype: str | None, ref_name: str | None) -> bool:
	if not ref_doctype or not ref_name or ref_doctype not in _PRACTICE_DOCTYPES:
		return False
	return bool(frappe.db.get_value(ref_doctype, ref_name, "is_practice"))


def notify(users, subject, body="", ref_doctype=None, ref_name=None, category=None, link=None):
	"""common.notifications.notify, with "Practice: " put on notices about a practice cycle."""
	if _practice_ref(ref_doctype, ref_name) and not subject.startswith(PRACTICE_PREFIX):
		subject = PRACTICE_PREFIX + subject
	return _notify(
		users, subject, body, ref_doctype=ref_doctype, ref_name=ref_name,
		category=category, link=link,
	)


def _assert_practice(doc, what: str) -> None:
	if not doc.is_practice:
		frappe.throw(f"{what} is only for practice cycles. {doc.name} is a real cycle.")


def _assert_not_practice(doc, what: str, instead: str) -> None:
	if doc.is_practice:
		frappe.throw(f"{doc.name} is a practice cycle, so it cannot {what}. {instead}")


# ──────────────────────── audit trail + notification ─────────────────────────


def log_change(
	cycle: str | None,
	what: str,
	qty_from: float,
	qty_to: float,
	item_code: str | None = None,
	farm: str | None = None,
	reason: str | None = None,
	notify_farms: bool = True,
) -> str:
	"""Record an allocation/quantity change and tell the affected planners.

	Deliberately one function: a change that is logged but not announced, or
	announced but not logged, is the half-measure that makes an audit trail
	untrustworthy. The notification names the amount, the actor and the direction
	because "your allocation changed" on its own is not actionable.
	"""
	doc = frappe.get_doc({
		"doctype": CHANGE,
		"cycle": cycle,
		"item_code": item_code,
		"farm": farm,
		"what": what,
		"qty_from": flt(qty_from),
		"qty_to": flt(qty_to),
		"changed_by": frappe.session.user,
		"changed_on": now_datetime(),
		"reason": reason,
		"is_practice": 1 if is_practice(cycle) else 0,
	})
	doc.flags.ignore_permissions = True
	doc.insert(ignore_permissions=True)

	if notify_farms and farm:
		actor = frappe.db.get_value("User", frappe.session.user, "full_name") or frappe.session.user
		label = frappe.db.get_value("Item", item_code, "item_name") or item_code or "—"
		subject = f"{what}: {label} {flt(qty_from):g} → {flt(qty_to):g}"
		body = (
			f"{actor} changed the {what.lower()} for {label} at {farm} from "
			f"{flt(qty_from):g} to {flt(qty_to):g}."
		)
		if reason:
			body += f"\n\nReason: {reason}"
		recipients = notify(
			users_for_farm(farm),
			subject,
			body,
			ref_doctype=CHANGE,
			ref_name=doc.name,
			category="procurement",
		)
		if recipients:
			frappe.db.set_value(
				CHANGE, doc.name, "notified", ", ".join(recipients),
				update_modified=False,
			)
	return doc.name


# ─────────────────────────────── cycles ──────────────────────────────────────


def allocation_mode() -> str:
	"""Which split the GM has chosen. Simple unless they turned balancing on.

	Read fresh on every allocation rather than stored on the cycle: the setting is a
	policy, and a GM who switches it expects the next split to follow — not for old
	cycles to keep running the old rule invisibly. The mode used IS recorded in the
	preview and in the change log, so a past allocation stays explicable.
	"""
	try:
		enabled = frappe.db.get_single_value(
			"Scouting and Crop Protection Settings", "allocation_balancing_enabled"
		)
	except Exception:
		# A site whose settings predate the field gets the default, not an error.
		return MODE_SIMPLE
	return MODE_BALANCED if enabled else MODE_SIMPLE


def _has_field(doctype: str, fieldname: str) -> bool:
	"""Whether this site actually has a field.

	Custom fields with no owning module exist only where somebody added them, so
	an app that writes to one has to check first or it breaks every site that
	never had it.
	"""
	return bool(frappe.get_meta(doctype).get_field(fieldname))


def _company_farms(company: str) -> list[str]:
	"""Farms that have a store of this company."""
	if not company:
		return []
	return sorted(set(frappe.get_all(
		"Warehouse",
		filters={"company": company, "custom_farm": ("is", "set")},
		pluck="custom_farm",
	)))


def _gms_for(company: str | None) -> list[str]:
	"""General Managers whose companies include this one."""
	out = []
	for user in users_for_role(GM_ROLE):
		allowed = crop_scope.allowed_companies(user)
		if allowed is None or not company or company in allowed:
			out.append(user)
	return out


def _planners_for(company: str | None) -> list[str]:
	"""Planners and keepers of the company's farms."""
	users: set[str] = set()
	for farm in _company_farms(company):
		users |= set(users_for_farm(farm))
	return sorted(users)


def _purchasing_for(company: str | None) -> list[str]:
	users: set[str] = set()
	for role in PURCHASING_ROLES:
		users |= set(users_for_role(role))
	return sorted(users)


def _tell(users, subject: str, body: str, cycle: str) -> list[str]:
	"""One stage-change notice, linked to the cycle."""
	return notify(
		users, subject, body, ref_doctype=CYCLE, ref_name=cycle, category="procurement"
	)


def _assert_status(doc, allowed, what: str) -> None:
	"""Refuse a step the cycle is not at. `allowed` is a status or a tuple of them."""
	allowed = (allowed,) if isinstance(allowed, str) else tuple(allowed)
	if doc.status in allowed:
		return
	where = " or ".join(allowed)
	frappe.throw(
		f"{doc.name} is {doc.status}, so you cannot {what} now. "
		f"This step is only available while the cycle is {where}.",
	)


def _is_single_store(doc) -> bool:
	return bool(doc.single_general_store)


def _cycle_store_for(doc, item_code: str) -> str | None:
	"""The cycle's general store that receives this item (fertilizer or chemical)."""
	if item_kind(item_code) == "foliar":
		return doc.fertilizer_general_store or doc.chemical_general_store or doc.general_store
	return doc.chemical_general_store or doc.general_store


def _companies_in_view(crop: str | None = None) -> list[str]:
	allowed = visible_companies(crop)
	return [
		c for c in frappe.get_all("Company", pluck="name", order_by="name asc")
		if allowed is None or c in allowed
	]


@frappe.whitelist()
@site_capabilities.requires("procurement")
def companies_for_cycle(crop: str | None = None) -> list[dict]:
	"""Companies the caller can see, with whether procurement is set up for each.

	An unconfigured company is listed too (`configured` false), so the page can say
	"set up the general stores first" instead of pretending the company is absent.
	"""
	out = []
	for company in _companies_in_view(crop):
		row = procurement_setup.store_setup(company)
		chem = row.chemical_general_store if row else None
		out.append({
			"company": company,
			"configured": procurement_setup.is_configured(company),
			"single_general_store": int(bool(row and row.single_general_store)),
			"chemical_general_store": chem,
			"fertilizer_general_store": (row.fertilizer_general_store or chem) if row else None,
			"general_store": chem,
		})
	return out


def _resolve_cycle_company(company: str | None) -> str:
	"""The company a new cycle runs in: the one named, else the GM's only configured one."""
	if company:
		assert_company_scope(company)
		return company
	visible = _companies_in_view()
	configured = [c for c in visible if procurement_setup.is_configured(c)]
	if len(visible) == 1:
		return visible[0]
	if len(configured) == 1:
		return configured[0]
	if not configured:
		frappe.throw(
			"Procurement is not set up for any of your companies. Open Procurement, "
			"choose the general stores and the cost centre, then open the cycle.",
		)
	frappe.throw(
		"You have more than one company. Choose which one this cycle is for: "
		+ ", ".join(configured) + ".",
	)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def create_cycle(
	cycle_name: str,
	period_start: str,
	period_end: str,
	company: str | None = None,
	practice=0,
) -> str:
	_assert_gm("open a procurement cycle")
	practice = 1 if cint(practice) else 0
	company = _resolve_cycle_company(company)
	if not procurement_setup.is_configured(company):
		frappe.throw(
			f"Procurement is not set up for {company}. Open Procurement, choose the "
			"general stores and the cost centre, then open the cycle.",
		)
	start, end = getdate(period_start), getdate(period_end)
	if end < start:
		frappe.throw("The period ends before it starts. Check the dates.")
	clash = frappe.db.sql(
		"""SELECT name FROM `tabChemical Procurement Cycle`
		   WHERE company = %s AND status != 'Closed' AND is_practice = 0
		     AND period_start <= %s AND period_end >= %s LIMIT 1""",
		(company, end, start),
	)
	if clash and not practice:
		frappe.throw(
			f"{clash[0][0]} is still open for {company} and overlaps these dates. "
			"Close it first, or choose a period after it.",
		)

	setup = procurement_setup.store_setup(company)
	single = int(bool(setup.single_general_store))
	chem = setup.chemical_general_store if single else None
	doc = frappe.get_doc({
		"doctype": CYCLE,
		"cycle_name": cycle_name,
		"company": company,
		"period_start": start,
		"period_end": end,
		"status": "Collecting",
		"single_general_store": single,
		"chemical_general_store": chem,
		"fertilizer_general_store": (setup.fertilizer_general_store or chem) if single else None,
		"cost_center": setup.cost_center if single else None,
		"general_store": chem,
		"is_practice": practice,
	})
	doc.insert(ignore_permissions=True)
	_tell(
		_planners_for(company),
		f"Requirements are open for {cycle_name}",
		f"Enter and submit your farm's chemical and fertilizer needs for {start} to {end}.",
		doc.name,
	)
	frappe.db.commit()
	return doc.name


@frappe.whitelist()
@site_capabilities.requires("procurement")
def list_cycles(status: str | None = None, limit: int = 20, crop: str | None = None) -> list[dict]:
	"""Cycles of the companies this user may see for this crop — no others."""
	filters = {}
	if status:
		filters["status"] = status
	allowed = visible_companies(crop)
	if allowed is not None:
		if not allowed:
			return []
		filters["company"] = ("in", sorted(allowed))
	return frappe.get_all(
		CYCLE,
		filters=filters,
		fields=[
			"name", "cycle_name", "company", "period_start", "period_end",
			"status", "general_store", "material_request", "single_general_store",
			"chemical_general_store", "fertilizer_general_store", "cost_center", "is_practice",
		],
		order_by="period_start desc",
		limit_page_length=int(limit or 20),
	)


# ───────────────────────── requirements (per farm) ───────────────────────────


def _requirement_dict(doc) -> dict:
	return {
		"name": doc.name,
		"farm": doc.farm,
		"cycle": doc.cycle,
		"status": doc.status,
		"reviewed_by": doc.reviewed_by,
		"reviewed_on": str(doc.reviewed_on) if doc.reviewed_on else None,
		"rejection_reason": doc.rejection_reason,
		"notes": doc.notes,
		"items": [
			{
				"item_code": r.item_code,
				"item_name": r.item_name,
				"uom": r.uom,
				"requested_qty": flt(r.requested_qty),
				"suggested_qty": flt(r.suggested_qty),
				"kind": r.kind,
				"note": r.note,
			}
			for r in doc.items
		],
	}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def my_requirement(cycle: str, farm: str, crop: str | None = None) -> dict:
	"""The farm's requirement for this cycle, created as a Draft if absent."""
	_ensure_creator()
	assert_farm_scope(farm, crop)
	_assert_farm_in_cycle(farm, assert_cycle_access(cycle, crop))
	name = frappe.db.get_value(
		REQUIREMENT, {"cycle": cycle, "farm": farm, "status": ("!=", "Superseded")}, "name"
	)
	if name:
		return _requirement_dict(frappe.get_doc(REQUIREMENT, name))

	_assert_collecting(cycle, "start a requirement")
	doc = frappe.get_doc({
		"doctype": REQUIREMENT,
		"cycle": cycle,
		"farm": farm,
		"company": farm_company(farm),
		"status": "Draft",
		"is_practice": 1 if is_practice(cycle) else 0,
	})
	doc.insert(ignore_permissions=True)
	frappe.db.commit()
	return _requirement_dict(doc)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def save_requirement(name: str, items, notes: str | None = None) -> dict:
	"""Replace the requirement's lines. Only while it is still editable."""
	doc = frappe.get_doc(REQUIREMENT, name)
	_assert_can_edit(doc)

	if isinstance(items, str):
		items = json.loads(items or "[]")

	doc.items = []
	for row in items or []:
		code = (row.get("item_code") or "").strip()
		qty = flt(row.get("requested_qty"))
		if not code or qty <= 0:
			continue
		doc.append("items", {
			"item_code": code,
			"uom": row.get("uom") or frappe.db.get_value("Item", code, "stock_uom"),
			"requested_qty": qty,
			"kind": item_kind(code),
			"note": row.get("note"),
		})
	doc.total_lines = len(doc.items)
	if notes is not None:
		doc.notes = notes
	doc.save(ignore_permissions=True)
	frappe.db.commit()
	return _requirement_dict(doc)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def submit_requirement(name: str) -> dict:
	doc = frappe.get_doc(REQUIREMENT, name)
	_assert_can_edit(doc)
	if not doc.items:
		frappe.throw("Add at least one chemical before submitting.")
	doc.status = "Submitted"
	doc.save(ignore_permissions=True)
	_tell(
		_gms_for(_cycle_company(doc.cycle)),
		f"{doc.farm} submitted its requirement",
		f"{doc.name} for {doc.cycle} is waiting for your review.",
		doc.cycle,
	)
	frappe.db.commit()
	return _requirement_dict(doc)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def review_requirement(name: str, decision: str, reason: str | None = None) -> dict:
	"""Review 1, by the General Manager. `decision` is "approve" or "reject".

	A rejection is a full stop, not an invitation to edit: the requirement goes to
	Rejected and the planner's only route forward is an amendment request. A planner
	never approves a requirement, their own or anyone else's.
	"""
	_assert_gm("review a farm's requirement")
	doc = frappe.get_doc(REQUIREMENT, name)
	assert_company_scope(_cycle_company(doc.cycle))
	_assert_collecting(doc.cycle, "review a requirement")
	if doc.status not in ("Submitted", "Amendment Requested"):
		frappe.throw(f"{name} is {doc.status.lower()}; there is nothing to review.")

	decision = (decision or "").lower()
	if decision not in ("approve", "reject"):
		frappe.throw("Decision must be approve or reject.")
	if decision == "reject" and not (reason or "").strip():
		frappe.throw("Say why it is rejected — the planner needs it to amend.")

	doc.status = "Planner Approved" if decision == "approve" else "Rejected"
	doc.reviewed_by = frappe.session.user
	doc.reviewed_on = now_datetime()
	doc.rejection_reason = reason if decision == "reject" else None
	doc.save(ignore_permissions=True)

	notify(
		users_for_farm(doc.farm),
		f"Requirement {doc.name} {doc.status.lower()}",
		(reason or f"{doc.farm}'s requirement for {doc.cycle} was {doc.status.lower()}."),
		ref_doctype=REQUIREMENT,
		ref_name=doc.name,
		category="procurement",
	)
	frappe.db.commit()
	return _requirement_dict(doc)


# ──────────────────────── structured amendments ──────────────────────────────


@frappe.whitelist()
@site_capabilities.requires("procurement")
def request_amendment(requirement: str, items, reason: str) -> str:
	"""Ask for named lines to change, with the current and proposed quantities.

	The document could be edited in place; the point is that it is not. An
	amendment carries who asked, what they want each figure to become, and why,
	so the trail survives the change.
	"""
	if not (reason or "").strip():
		frappe.throw("An amendment needs a reason.")
	req = frappe.get_doc(REQUIREMENT, requirement)
	_ensure_creator()
	assert_farm_scope(req.farm)
	_assert_collecting(req.cycle, "request an amendment")

	if isinstance(items, str):
		items = json.loads(items or "[]")
	if not items:
		frappe.throw("Name at least one line to amend.")

	current = {r.item_code: flt(r.requested_qty) for r in req.items}
	doc = frappe.get_doc({
		"doctype": AMENDMENT,
		"requirement": req.name,
		"farm": req.farm,
		"cycle": req.cycle,
		"status": "Pending",
		"requested_by": frappe.session.user,
		"requested_on": now_datetime(),
		"reason": reason,
		"is_practice": 1 if is_practice(req.cycle) else 0,
	})
	for row in items:
		code = (row.get("item_code") or "").strip()
		if not code:
			continue
		doc.append("items", {
			"item_code": code,
			"current_qty": current.get(code, 0.0),
			"proposed_qty": flt(row.get("proposed_qty")),
			"uom": row.get("uom") or frappe.db.get_value("Item", code, "stock_uom"),
			"reason": row.get("reason"),
		})
	if not doc.items:
		frappe.throw("Name at least one line to amend.")
	doc.insert(ignore_permissions=True)

	frappe.db.set_value(REQUIREMENT, req.name, "status", "Amendment Requested")
	notify(
		users_for_farm(req.farm),
		f"Amendment requested on {req.name}",
		f"{len(doc.items)} line(s). Reason: {reason}",
		ref_doctype=AMENDMENT,
		ref_name=doc.name,
		category="procurement",
	)
	frappe.db.commit()
	return doc.name


@frappe.whitelist()
@site_capabilities.requires("procurement")
def decide_amendment(name: str, decision: str, note: str | None = None) -> dict:
	"""Grant or decline an amendment. Granting applies it and logs every line.

	Applied here rather than by letting the requester save the requirement: the
	change and its record are written together, so there is no state where the
	quantity has moved but nothing says who moved it.
	"""
	_assert_gm("decide an amendment")
	doc = frappe.get_doc(AMENDMENT, name)
	if doc.status != "Pending":
		frappe.throw(f"{name} was already {doc.status.lower()}.")
	assert_company_scope(_cycle_company(doc.cycle))
	_assert_collecting(doc.cycle, "decide an amendment")

	decision = (decision or "").lower()
	if decision not in ("grant", "decline"):
		frappe.throw("Decision must be grant or decline.")

	req = frappe.get_doc(REQUIREMENT, doc.requirement)
	if decision == "grant":
		lines = {r.item_code: r for r in req.items}
		for row in doc.items:
			before = flt(lines[row.item_code].requested_qty) if row.item_code in lines else 0.0
			if row.item_code in lines:
				lines[row.item_code].requested_qty = flt(row.proposed_qty)
			else:
				req.append("items", {
					"item_code": row.item_code,
					"uom": row.uom,
					"requested_qty": flt(row.proposed_qty),
					"kind": item_kind(row.item_code),
				})
			log_change(
				req.cycle, "Amendment Granted", before, flt(row.proposed_qty),
				item_code=row.item_code, farm=req.farm,
				reason=row.reason or doc.reason,
			)
		req.total_lines = len(req.items)
		# Back to Submitted, not Draft: the amendment settled the numbers, so what
		# it needs now is review 1 again — not another round of free editing.
		req.status = "Submitted"
		req.save(ignore_permissions=True)
	else:
		log_change(
			req.cycle, "Amendment Declined", 0, 0, farm=req.farm,
			reason=note or doc.reason, notify_farms=True,
		)
		frappe.db.set_value(REQUIREMENT, req.name, "status", "Rejected")

	doc.status = "Granted" if decision == "grant" else "Declined"
	doc.decided_by = frappe.session.user
	doc.decided_on = now_datetime()
	doc.decision_note = note
	doc.save(ignore_permissions=True)
	frappe.db.commit()
	return {"name": doc.name, "status": doc.status, "requirement": req.name}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def list_amendments(
	cycle: str | None = None, status: str | None = None, crop: str | None = None
) -> list[dict]:
	filters = {}
	if cycle:
		assert_cycle_access(cycle, crop)
		filters["cycle"] = cycle
	if status:
		filters["status"] = status
	allowed = visible_farms(crop)
	if allowed is not None:
		filters["farm"] = ("in", list(allowed) or [""])
	rows = frappe.get_all(
		AMENDMENT,
		filters=filters,
		fields=[
			"name", "requirement", "farm", "cycle", "status", "reason",
			"requested_by", "requested_on", "decided_by", "decision_note",
		],
		order_by="creation desc",
	)
	for r in rows:
		r["items"] = frappe.get_all(
			"Chemical Requirement Amendment Item",
			filters={"parent": r.name},
			fields=["item_code", "item_name", "current_qty", "proposed_qty", "uom", "reason"],
			order_by="idx asc",
		)
	return rows


# ──────────────────── closing collecting + the GM's adjustment ───────────────


def _build_lines(doc) -> None:
	"""Rebuild the cycle's lines from the approved requirements (no save, no status).

	Totals are recomputed from the requirements each time. Lines already approved as
	final keep their approved quantity: that figure is settled and re-consolidating
	must not quietly move it.
	"""
	# Only the cycle's own company: a requirement from a farm of another company is
	# never part of this cycle's total, whatever got filed against it.
	reqs = [
		r.name for r in frappe.get_all(
			REQUIREMENT,
			filters={"cycle": doc.name, "status": ("in", COUNTED_STATES)},
			fields=["name", "farm"],
		)
		if _counted_farm_ok(r.farm, doc.company)
	]
	totals: dict[str, float] = {}
	if reqs:
		rows = frappe.get_all(
			"Chemical Purchase Requirement Item",
			filters={"parent": ("in", reqs)},
			fields=["item_code", "uom", "requested_qty"],
		)
		for r in rows:
			totals[r.item_code] = totals.get(r.item_code, 0.0) + flt(r.requested_qty)

	# Snapshot what the GM has already decided, then rebuild the table. Rebuilding
	# rather than patching in place keeps the row order meaningful (biggest ask
	# first) without leaving stale idx values behind.
	prior = {
		l.item_code: {
			"reduction_mode": l.reduction_mode,
			"reduction_value": flt(l.reduction_value),
			"allocation_step": flt(l.allocation_step),
			"approved_qty": flt(l.approved_qty),
			"allocated_total": flt(l.allocated_total),
			"remainder": flt(l.remainder),
			"final_approved": int(l.final_approved or 0),
			"total_requested": flt(l.total_requested),
			"uom": l.uom,
		}
		for l in doc.lines
	}
	# A chemical nobody asks for any more drops off, unless its figure was
	# approved as final, in which case it is already a commitment.
	codes = sorted(totals, key=lambda c: (-totals[c], c)) + sorted(
		c for c, p in prior.items() if c not in totals and p["final_approved"]
	)

	doc.lines = []
	for code in codes:
		p = prior.get(code, {})
		uom = p.get("uom") or frappe.db.get_value("Item", code, "stock_uom")
		total = flt(totals.get(code, p.get("total_requested", 0.0)))
		row = {
			"item_code": code,
			"uom": uom,
			"total_requested": total,
			"reduction_mode": p.get("reduction_mode") or "None",
			"reduction_value": p.get("reduction_value", 0.0),
			"allocation_step": p.get("allocation_step") or default_step_for_uom(uom),
			"allocated_total": p.get("allocated_total", 0.0),
			"remainder": p.get("remainder", 0.0),
			"final_approved": p.get("final_approved", 0),
		}
		if p.get("final_approved"):
			# A final figure is kept exactly as approved.
			row["approved_qty"] = p["approved_qty"]
		else:
			try:
				row["approved_qty"] = resolve_adjustment(
					total, row["reduction_mode"], row["reduction_value"]
				)
			except ValueError:
				# The earlier adjustment no longer fits the refreshed total (for
				# example nobody asks for it now): back to the plain total.
				row["reduction_mode"], row["reduction_value"] = "None", 0.0
				row["approved_qty"] = total
		doc.append("lines", row)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def close_collecting(cycle: str) -> dict:
	"""Collecting -> Consolidation. The GM has decided every submitted requirement.

	Refused while a submitted requirement is undecided, and when nothing is approved
	(there would be nothing to order). Drafts are left out; their planners are told.
	"""
	_assert_gm("close collecting")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, "Collecting", "close collecting")

	reqs = [
		r for r in frappe.get_all(
			REQUIREMENT,
			filters={"cycle": cycle, "status": ("!=", "Superseded")},
			fields=["name", "farm", "status"],
		)
		if _counted_farm_ok(r.farm, doc.company)
	]
	waiting = [r for r in reqs if r.status in UNDECIDED_STATES]
	if waiting:
		frappe.throw(
			f"{len(waiting)} requirement(s) are waiting for your review "
			f"({', '.join(sorted(r.farm for r in waiting))}). Approve or reject each one "
			"before closing collecting.",
		)
	if not [r for r in reqs if r.status in COUNTED_STATES]:
		frappe.throw(
			"No requirement is approved yet, so there is nothing to consolidate. "
			"Approve at least one farm's requirement first.",
		)

	left_out = [r for r in reqs if r.status == "Draft"]
	_build_lines(doc)
	doc.status = "Consolidation"
	doc.save(ignore_permissions=True)

	for r in left_out:
		_tell(
			users_for_farm(r.farm),
			f"{r.farm} was left out of {doc.cycle_name}",
			f"Collecting closed before {r.farm}'s requirement was submitted, so it is not in this order.",
			cycle,
		)
	counted = sorted(r.farm for r in reqs if r.status in COUNTED_STATES)
	_tell(
		_planners_for(doc.company),
		f"Collecting is closed for {doc.cycle_name}",
		f"{len(counted)} farm(s) are in the order"
		+ (f"; left out: {', '.join(sorted(r.farm for r in left_out))}." if left_out else "."),
		cycle,
	)
	frappe.db.commit()
	return get_cycle(cycle)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def reopen_collecting(cycle: str) -> dict:
	"""Consolidation -> Collecting, while no Material Request has been raised.

	The lines stay but are unlocked, so the GM's adjustments are kept and re-resolve
	against the new totals when collecting closes again.
	"""
	_assert_gm("reopen collecting")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, "Consolidation", "reopen collecting")
	if doc.material_request and frappe.db.exists("Material Request", doc.material_request):
		frappe.throw(f"{doc.material_request} has already been raised, so collecting cannot be reopened.")
	for l in doc.lines:
		l.final_approved = 0
	doc.status = "Collecting"
	doc.save(ignore_permissions=True)
	_tell(
		_planners_for(doc.company),
		f"Requirements are open again for {doc.cycle_name}",
		"The General Manager reopened collecting. Submit any change before it closes again.",
		cycle,
	)
	frappe.db.commit()
	return get_cycle(cycle)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def consolidate(cycle: str) -> dict:
	"""Refresh the totals from the approved requirements. Only in Consolidation.

	Re-runnable there. Closing collecting does the first consolidation; this is for a
	GM who wants the totals recomputed. Final lines keep their figure.
	"""
	_assert_gm("consolidate a cycle")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, "Consolidation", "consolidate")
	_build_lines(doc)
	doc.save(ignore_permissions=True)
	frappe.db.commit()
	return get_cycle(cycle)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def set_reduction(cycle: str, item_code: str, mode: str, value=None, reason: str | None = None) -> dict:
	"""Review 2: the GM's call on one chemical, up or down. Only in Consolidation.

	`Absolute` is the new total (0 or more); `Percentage` is a signed change (+20
	raises 20%, -15 cuts 15%). An increase is split across farms in proportion to
	what each asked, so a line nobody asked for cannot be raised.
	"""
	_assert_gm("adjust a chemical's total")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, "Consolidation", "adjust a chemical")
	line = _assert_line_open(doc, item_code)

	if mode not in ("None", "Absolute", "Percentage"):
		frappe.throw("Adjustment mode must be None, Absolute or Percentage.")
	try:
		approved = resolve_adjustment(line.total_requested, mode, value)
	except ValueError as e:
		frappe.throw(f"{item_code}: {e}.")

	before = flt(line.approved_qty)
	line.reduction_mode = mode
	line.reduction_value = 0.0 if mode == "None" else flt(value)
	line.approved_qty = approved
	doc.save(ignore_permissions=True)

	if abs(line.approved_qty - before) > CREDIT_EPSILON:
		# Every farm that asked for this chemical is affected, so every one of
		# their planners hears about it, with the numbers, not just the fact.
		for farm in _farms_requesting(cycle, item_code):
			log_change(
				cycle, "Approved Total", before, flt(line.approved_qty),
				item_code=item_code, farm=farm, reason=reason,
			)
	frappe.db.commit()
	return get_cycle(cycle)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def finalise_line(cycle: str, item_code: str) -> dict:
	"""Lock a line: "the one approved as final is not changed". Only in Consolidation."""
	_assert_gm("approve a figure as final")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, "Consolidation", "lock a line")
	line = _assert_line_open(doc, item_code)
	line.final_approved = 1
	doc.save(ignore_permissions=True)
	log_change(
		cycle, "Approved Total", flt(line.approved_qty), flt(line.approved_qty),
		item_code=item_code, reason="approved as final", notify_farms=False,
	)
	frappe.db.commit()
	return get_cycle(cycle)


def _cycle_company(cycle: str) -> str | None:
	return frappe.db.get_value(CYCLE, cycle, "company")


def _farms_requesting(cycle: str, item_code: str) -> list[str]:
	rows = frappe.db.sql(
		"""SELECT DISTINCT r.farm
		   FROM `tabChemical Purchase Requirement Item` i
		   JOIN `tabChemical Purchase Requirement` r ON r.name = i.parent
		   WHERE r.cycle = %s AND i.item_code = %s AND r.status IN %s""",
		(cycle, item_code, COUNTED_STATES),
		as_dict=True,
	)
	company = _cycle_company(cycle)
	return [r.farm for r in rows if r.farm and _counted_farm_ok(r.farm, company)]


def _received_by_item(cycle_doc) -> dict[str, float]:
	"""Quantity received per item, from the submitted Purchase Receipts of the cycle's
	Material Request, in the line's own UOM (the receipt's stock_qty divided by the
	item's conversion for that UOM)."""
	if cycle_doc.is_practice:
		# A practice cycle has no Purchase Receipts: the simulated delivery is on its lines.
		return {l.item_code: flt(l.received_qty) for l in cycle_doc.lines if flt(l.received_qty) > 0}
	mr = cycle_doc.material_request
	if not mr:
		return {}
	from upande_scp.serverscripts.finance import accounts as acc

	rows = frappe.db.sql(
		"""SELECT pri.item_code, SUM(pri.stock_qty) q
		   FROM `tabPurchase Receipt Item` pri
		   JOIN `tabPurchase Receipt` pr ON pr.name = pri.parent
		   WHERE pri.material_request = %s AND pr.docstatus = 1
		   GROUP BY pri.item_code""",
		(mr,),
		as_dict=True,
	)
	uoms = {l.item_code: l.uom for l in cycle_doc.lines}
	return {
		r.item_code: round(flt(r.q) / acc.uom_factor(r.item_code, uoms.get(r.item_code)), 9)
		for r in rows
	}


def step_states(status: str, single_general_store: bool) -> list[dict]:
	"""The step bar for a status. Pure. No-store cycles do not show the two skipped steps."""
	keys = [s for s in STATUSES if single_general_store or s not in NO_STORE_SKIPS]
	at = keys.index(status) if status in keys else -1
	if status in NO_STORE_SKIPS and not single_general_store:
		at = -1
	out = []
	for i, key in enumerate(keys):
		if status == "Closed":
			state = "done"
		elif i < at:
			state = "done"
		elif i == at:
			state = "current"
		else:
			state = "todo"
		out.append({"key": key.lower(), "label": key, "state": state})
	return out


def _stage(doc) -> dict:
	"""Where the cycle is, who it waits on, what to do next, and what blocks it."""
	single = _is_single_store(doc)
	status = doc.status
	blockers: list[str] = []
	waiting_on = next_action = ""

	if status == "Collecting":
		reqs = [
			r for r in frappe.get_all(
				REQUIREMENT, filters={"cycle": doc.name, "status": ("!=", "Superseded")},
				fields=["farm", "status"],
			) if _counted_farm_ok(r.farm, doc.company)
		]
		waiting = [r for r in reqs if r.status in UNDECIDED_STATES]
		approved = [r for r in reqs if r.status in COUNTED_STATES]
		if waiting:
			blockers.append(f"{len(waiting)} requirement{'s are' if len(waiting) != 1 else ' is'} waiting for your review")
		if not approved:
			blockers.append("No requirement is approved yet")
		waiting_on = "Planners, then the General Manager"
		next_action = "Review each farm's requirement, then close collecting."
	elif status == "Consolidation":
		live = [l for l in doc.lines if flt(l.approved_qty) > 0]
		open_ = [l for l in live if not l.final_approved]
		if not live:
			blockers.append("Nothing is approved to order")
		if open_:
			blockers.append(f"Lock every line first ({len(open_)} open)")
		if not single and not _multiple_items_allowed():
			blockers.append(
				"Buying Settings must allow an item more than once in a transaction "
				"(a row per item and farm)"
			)
		waiting_on = "General Manager"
		next_action = "Adjust each chemical, lock it, then raise the order."
	elif status == "Ordered":
		if doc.is_practice:
			waiting_on = "General Manager"
			next_action = "Practice: click Simulate delivery to receive the ordered quantities."
		else:
			if not doc.material_request:
				blockers.append("No Material Request is linked")
			elif not _received_by_item(doc):
				blockers.append("Nothing has been received against the Material Request yet")
			waiting_on = "Purchasing"
			next_action = (
				"Submit the Material Request and raise the purchase order. The cycle moves on "
				"when the first Purchase Receipt is submitted, or click Mark received."
			)
	elif status == "Received":
		waiting_on = "General Manager"
		next_action = "Publish the allocation." if single else "Close the cycle."
	elif status == "Allocated":
		waiting_on = "the general store keeper (or the General Manager)"
		next_action = "Transfer the allocation to the farm stores."
		unmapped = _unmapped_allocations(doc)
		if unmapped:
			blockers.append(
				"No store is mapped for " + ", ".join(unmapped)
				+ ". Map the farm's chemical or fertilizer store, then transfer again."
			)
	elif status == "Transferred":
		waiting_on = "General Manager"
		next_action = "Close the cycle."
	return {
		"status": status,
		"steps": step_states(status, single),
		"waiting_on": waiting_on,
		"next_action": next_action,
		"blockers": blockers,
	}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def get_cycle(cycle: str, crop: str | None = None) -> dict:
	assert_cycle_access(cycle, crop)
	doc = frappe.get_doc(CYCLE, cycle)
	visible = visible_farms(crop)
	received = _received_by_item(doc)
	return {
		"name": doc.name,
		"cycle_name": doc.cycle_name,
		"company": doc.company,
		"period_start": str(doc.period_start) if doc.period_start else None,
		"period_end": str(doc.period_end) if doc.period_end else None,
		"status": doc.status,
		"is_practice": int(bool(doc.is_practice)),
		"general_store": doc.general_store,
		"chemical_general_store": doc.chemical_general_store,
		"fertilizer_general_store": doc.fertilizer_general_store,
		"single_general_store": int(bool(doc.single_general_store)),
		"cost_center": doc.cost_center,
		"material_request": doc.material_request,
		"notes": doc.notes,
		"stage": _stage(doc),
		# Who may press Transfer: the GM, or the keeper of this cycle's general store.
		"can_transfer": int(_is_gm() or _keeps_cycle_store(doc)),
		"keeps_store": int(_keeps_cycle_store(doc)),
		"lines": [
			{
				"item_code": l.item_code,
				"item_name": l.item_name,
				"uom": l.uom,
				"total_requested": flt(l.total_requested),
				"reduction_mode": l.reduction_mode,
				"reduction_value": flt(l.reduction_value),
				"approved_qty": flt(l.approved_qty),
				"received_qty": flt(received.get(l.item_code)),
				"allocation_step": flt(l.allocation_step),
				"allocated_total": flt(l.allocated_total),
				"remainder": flt(l.remainder),
				"final_approved": bool(l.final_approved),
			}
			for l in doc.lines
		],
		"allocations": [
			{
				"item_code": a.item_code,
				"farm": a.farm,
				"uom": a.uom,
				"requested_qty": flt(a.requested_qty),
				"credit_in": flt(a.credit_in),
				"basis_qty": flt(a.basis_qty),
				"allocated_qty": flt(a.allocated_qty),
				"steps": int(a.steps or 0),
				"credit_out": flt(a.credit_out),
				"target_warehouse": a.target_warehouse,
				"stock_entry": a.stock_entry,
				"transferred": bool(a.transferred),
			}
			for a in doc.allocations
			if visible is None or a.farm in visible
		],
	}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def requirements_for(cycle: str, crop: str | None = None) -> list[dict]:
	"""Every farm's requirement on a cycle, scoped to what the user may see."""
	company = assert_cycle_access(cycle, crop)
	filters = {"cycle": cycle}
	allowed = visible_farms(crop)
	if allowed is not None:
		filters["farm"] = ("in", list(allowed) or [""])
	rows = frappe.get_all(
		REQUIREMENT,
		filters=filters,
		fields=["name", "farm", "status", "total_lines", "reviewed_by", "rejection_reason"],
		order_by="farm asc",
	)
	rows = [r for r in rows if _counted_farm_ok(r.farm, company)]
	for r in rows:
		r["items"] = frappe.get_all(
			"Chemical Purchase Requirement Item",
			filters={"parent": r.name},
			fields=["item_code", "item_name", "uom", "requested_qty", "kind", "note"],
			order_by="idx asc",
		)
	return rows


# ─────────────────────────── the Material Request ────────────────────────────


def _mr_rows(cycle: str) -> dict:
	"""The Material Request's rows, costed. Writes nothing.

	One general store: one row per item, delivering to the chemical or fertilizer general
	store by the item's kind and booked to the cycle's cost centre. No general store: one
	row per item and farm, delivering to the farm's own store on the farm's cost centre
	(which needs Buying Settings to allow an item more than once). The quantities are the
	allocation the cycle would publish, with the rounding remainder on the largest share,
	so they add up to exactly what was approved.
	"""
	from upande_scp.serverscripts.finance import budgets

	data = budgets.cycle_lines(cycle)
	doc = data["doc"]
	single = _is_single_store(doc)
	rows = []
	for l in data["lines"]:
		if flt(l["approved_qty"]) <= 0:
			continue
		rows.append({
			"item_code": l["item_code"],
			"item_name": l["item_name"],
			"qty": flt(l["approved_qty"]),
			"uom": l["uom"] or frappe.db.get_value("Item", l["item_code"], "stock_uom"),
			"farm": l["farm"],
			"cost_center": l["cost_center"],
			"business_unit": l.get("business_unit"),
			"expense_account": l["account"],
			# per line UOM (stock rate x conversion factor), so qty x rate is the cost
			"conversion_factor": flt(l.get("conversion_factor")) or 1.0,
			"rate": flt(l["rate"]),
			"amount": round(flt(l["approved_qty"]) * flt(l["rate"]), 2),
			"rate_source": l["rate_source"],
			"account_source": l["account_source"],
		})
	warnings = list(data["warnings"])
	blocked: list[str] = []
	missing_cc: list[str] = []
	if single:
		rows = _one_row_per_item(rows)
		cc = doc.cost_center or (procurement_setup.store_setup(doc.company) or {}).get("cost_center")
		for r in rows:
			r["cost_center"] = cc
			r["warehouse"] = _cycle_store_for(doc, r["item_code"])
			if not r["warehouse"]:
				blocked.append(f"{r['item_code']} has no general store to be received into")
		if not cc:
			blocked.append("The cycle has no cost centre. Set one in the procurement setup.")
	else:
		if not _multiple_items_allowed():
			blocked.append(
				"With no general store the request needs a row per item and farm, but Buying "
				"Settings does not allow an item more than once in a transaction. Ask an "
				"administrator to turn on 'Allow Item to be added multiple times in a transaction'."
			)
		for r in rows:
			if not r["farm"]:
				blocked.append(
					f"{r['item_code']}: {r['qty']:g} is approved but no farm asked for it. "
					"Set it to what the farms asked, or 0."
				)
				continue
			r["warehouse"] = store_for(r["farm"], r["item_code"])
			if not r["warehouse"]:
				blocked.append(f"{r['farm']} has no store for {r['item_code']} to deliver into")
			if not r["cost_center"]:
				missing_cc.append(f"{r['item_code']} for {r['farm']}")
	return {
		"doc": doc, "rows": rows, "warnings": warnings, "missing_cost_center": missing_cc,
		"per_farm": not single, "blocked": blocked,
	}


def _multiple_items_allowed() -> bool:
	"""ERPNext refuses a repeated item on an MR or PO unless Buying Settings allows it."""
	return bool(frappe.db.get_single_value("Buying Settings", "allow_multiple_items"))


def _one_row_per_item(rows: list[dict]) -> list[dict]:
	"""Fold item x farm rows back to one per item. Pure.

	The farm and cost centre survive only where every farm on the item agrees, so
	nothing is attributed to a farm that did not ask for it.
	"""
	out: dict[str, dict] = {}
	for r in rows:
		o = out.get(r["item_code"])
		if o is None:
			out[r["item_code"]] = {**r, "farms": [r["farm"]] if r["farm"] else []}
			continue
		o["qty"] = round(o["qty"] + r["qty"], 9)
		o["amount"] = round(o["amount"] + r["amount"], 2)
		if r["farm"] and r["farm"] not in o["farms"]:
			o["farms"].append(r["farm"])
		if o["farm"] != r["farm"]:
			o["farm"] = None
		if o["cost_center"] != r["cost_center"]:
			o["cost_center"] = None
		if o.get("business_unit") != r.get("business_unit"):
			o["business_unit"] = None
	return list(out.values())


@frappe.whitelist()
@site_capabilities.requires("procurement")
def preview_material_request(cycle: str) -> dict:
	"""The rows `create_material_request` would write, without writing anything."""
	_assert_gm("preview the Material Request")
	assert_cycle_access(cycle)
	return _mr_preview(cycle)


def _mr_preview(cycle: str) -> dict:
	out = _mr_rows(cycle)
	rows = out["rows"]
	return {
		"cycle": cycle,
		"rows": rows,
		"per_farm": out["per_farm"],
		"total": round(sum(r["amount"] for r in rows), 2),
		"warnings": out["warnings"],
		"blocked": out["blocked"],
		"missing_cost_center": out["missing_cost_center"],
	}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def create_material_request(cycle: str, schedule_date: str | None = None) -> str | dict:
	"""One Material Request for the whole cycle. Only in Consolidation, every line locked.

	One document rather than one per chemical or per farm: that consolidation is
	the manual step this feature exists to remove, and a single MR is what the
	purchasing side already expects. With one general store it has a row per chemical
	(chemical or fertilizer store by kind, the cycle's cost centre); with none it has a
	row per chemical and farm, delivering to each farm's own store.

	Left as a **draft** on purpose. Submitting is purchasing's decision, made in
	ERPNext with its own validations (price lists, letter heads, approvals), and
	auto-submitting from a crop-protection screen would remove that checkpoint
	from a document that commits money.

	Raising it moves the cycle to Ordered, which drafts the fiscal year's Budgets (B3)
	for the GM to review and submit in ERPNext, and tells purchasing.
	"""
	_assert_gm("raise the Material Request")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, "Consolidation", "raise the Material Request")
	if doc.material_request and frappe.db.exists("Material Request", doc.material_request):
		frappe.throw(
			f"{cycle} already has {doc.material_request}. Amend that request rather "
			"than raising a second one for the same cycle.",
		)
	live = [l for l in doc.lines if flt(l.approved_qty) > 0]
	if not live:
		frappe.throw("Nothing approved to order yet.")
	open_ = [l for l in live if not l.final_approved]
	if open_:
		frappe.throw(f"Lock every line first ({len(open_)} still open).")

	built = _mr_rows(cycle)
	if built["blocked"]:
		frappe.throw(" ".join(built["blocked"]))
	if doc.is_practice:
		# Practice: show the Material Request that would be raised, create nothing (no MR,
		# no Budget, no budget warning). The cycle still moves on so the rest can be rehearsed.
		preview = _mr_preview(cycle)
		doc.status = "Ordered"
		doc.save(ignore_permissions=True)
		_tell(
			_gms_for(doc.company),
			f"The order for {doc.cycle_name} was simulated",
			"No Material Request was created. Click Simulate delivery to carry on.",
			cycle,
		)
		frappe.db.commit()
		return {"simulated": True, "material_request": None, "preview": preview}
	# ERPNext refuses a Required By date before the request's own date, so a cycle
	# whose period has already ended asks for delivery today.
	when = schedule_date or max(getdate(doc.period_end or nowdate()), getdate(nowdate()))
	warehouses = {r["warehouse"] for r in built["rows"]}
	mr = frappe.get_doc({
		"doctype": "Material Request",
		"material_request_type": "Purchase",
		"company": doc.company,
		"transaction_date": nowdate(),
		"schedule_date": when,
	})
	if len(warehouses) == 1:
		mr.set_warehouse = next(iter(warehouses))
	purpose = f"Chemical procurement cycle {doc.name} ({doc.cycle_name})"
	has_farm_dim = _has_field("Material Request Item", "farm")
	for r in built["rows"]:
		row = {
			"item_code": r["item_code"],
			"qty": r["qty"],
			"uom": r["uom"],
			"warehouse": r["warehouse"],
			"schedule_date": when,
			"conversion_factor": r.get("conversion_factor") or 1,
			"rate": r["rate"],
		}
		if r.get("business_unit") and _has_field("Material Request Item", "business_unit"):
			row["business_unit"] = r["business_unit"]
		if r["cost_center"]:
			row["cost_center"] = r["cost_center"]
		if r["expense_account"]:
			row["expense_account"] = r["expense_account"]
		if has_farm_dim and r["farm"]:
			row["farm"] = r["farm"]
		if _has_field("Material Request Item", "custom_purpose"):
			row["custom_purpose"] = purpose
		mr.append("items", row)

	# Some sites add their own mandatory fields to Material Request — kaitet makes
	# `custom_farm` required. They are site customisations (no owning module), so
	# they are filled when present and never assumed.
	if _has_field("Material Request", "custom_purpose"):
		mr.custom_purpose = "Production"
	if _has_field("Material Request", "custom_farm"):
		farms = {r["farm"] for r in built["rows"] if r["farm"]}
		if len(farms) == 1:
			mr.custom_farm = farms.pop()
		else:
			# A consolidated order belongs to the company, not to one farm; each row
			# names its own farm instead. Mandatory-checking is waived for the header.
			mr.flags.ignore_mandatory = True

	mr.flags.ignore_permissions = True
	mr.insert(ignore_permissions=True)
	_restamp_mr_rows(mr, built["rows"])

	if built["missing_cost_center"]:
		from upande_scp.serverscripts.finance import cost_centres

		# ERPNext fills a blank row cost centre with the company default on
		# validate; the note says so, which is the difference between a fallback
		# and a silent one (B9).
		cost_centres.report_missing(
			mr,
			"procurement rows " + ", ".join(built["missing_cost_center"]),
			fallback=cost_centres.company_default(doc.company),
		)
	if built["warnings"]:
		mr.add_comment("Comment", "SCP costing: " + "; ".join(built["warnings"]))
	_warn_over_budget(cycle, mr)

	doc.material_request = mr.name
	doc.status = "Ordered"
	doc.save(ignore_permissions=True)

	_draft_budgets_on_approval(doc)
	_tell(
		_purchasing_for(doc.company),
		f"A Material Request is ready for {doc.cycle_name}",
		f"{mr.name} was raised as a draft. Submit it and raise the purchase order.",
		cycle,
	)
	frappe.db.commit()
	return mr.name


@frappe.whitelist()
@site_capabilities.requires("procurement")
def cancel_order(cycle: str) -> dict:
	"""Ordered -> Consolidation, when purchasing will not buy what was raised.

	A draft Material Request is deleted (a draft commits nothing). A submitted one has
	to be cancelled by purchasing first, so this screen never undoes a purchasing
	decision; once anything has been received the order cannot be taken back here.
	The lines are unlocked so the GM can adjust and raise again.
	"""
	_assert_gm("take back an order")
	assert_cycle_access(cycle)
	frappe.db.get_value(CYCLE, cycle, "name", for_update=True)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, "Ordered", "take back the order")
	mr = doc.material_request
	if mr and not doc.is_practice and frappe.db.exists("Material Request", mr):
		if _received_by_item(doc):
			frappe.throw(f"Stock has already been received against {mr}, so the order cannot be taken back.")
		docstatus = frappe.db.get_value("Material Request", mr, "docstatus")
		if docstatus == 1:
			frappe.throw(
				f"{mr} has been submitted. Ask purchasing to cancel it first, then take the order back."
			)
		if docstatus == 0:
			# Unlink first: the cycle's own link would block deleting the draft.
			frappe.db.set_value(CYCLE, cycle, "material_request", None, update_modified=False)
			frappe.delete_doc("Material Request", mr, ignore_permissions=True)
	doc.reload()
	doc.material_request = None
	for l in doc.lines:
		l.final_approved = 0
	doc.status = "Consolidation"
	doc.save(ignore_permissions=True)
	frappe.db.commit()
	return get_cycle(cycle)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def mark_received(cycle: str) -> dict:
	"""Ordered -> Received by hand, when something has arrived against the request.

	Normally this happens by itself when the first Purchase Receipt is submitted.
	"""
	_assert_gm("mark a cycle received")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_not_practice(doc, "be marked received", "Use Simulate delivery instead.")
	_assert_status(doc, "Ordered", "mark it received")
	if not any(q > 0 for q in _received_by_item(doc).values()):
		frappe.throw(
			f"Nothing has been received against {doc.material_request or 'the Material Request'} "
			"yet. Submit a Purchase Receipt for it first.",
		)
	_move_to_received(doc)
	frappe.db.commit()
	return get_cycle(cycle)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def simulate_delivery(cycle: str, received=None) -> dict:
	"""Practice only: Ordered -> Received without a Purchase Receipt.

	`received` is {item_code: qty}; an item left out receives what was ordered (the approved
	quantity), so passing less than ordered rehearses a short delivery. The figures are
	stored on the cycle's own lines, which is where a practice cycle reads them from.
	"""
	_assert_gm("simulate a delivery")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_practice(doc, "Simulating a delivery")
	_assert_status(doc, "Ordered", "simulate a delivery")
	if isinstance(received, str):
		received = json.loads(received or "{}")
	received = received or {}
	known = {l.item_code for l in doc.lines}
	unknown = sorted(set(received) - known)
	if unknown:
		frappe.throw(f"{', '.join(unknown)} is not on {doc.name}.")
	for l in doc.lines:
		qty = flt(received.get(l.item_code, l.approved_qty))
		if qty < 0:
			frappe.throw(f"The quantity received for {l.item_code} cannot be negative.")
		l.received_qty = qty
	if not any(flt(l.received_qty) > 0 for l in doc.lines):
		frappe.throw("Receive something: every quantity is zero.")
	_move_to_received(doc)
	frappe.db.commit()
	return get_cycle(cycle)


def _move_to_received(doc) -> None:
	doc.status = "Received"
	doc.save(ignore_permissions=True)
	_tell(
		_gms_for(doc.company),
		f"{doc.cycle_name} has been received",
		"The purchase has arrived. "
		+ ("Publish the allocation." if _is_single_store(doc) else "Close the cycle."),
		doc.name,
	)


def on_purchase_receipt_submit(doc, method=None) -> None:
	"""Purchase Receipt on_submit: an Ordered cycle whose Material Request this receipt
	names moves to Received. Best-effort: a receipt must never fail because of this."""
	try:
		mrs = {r.material_request for r in doc.items if r.get("material_request")}
		if not mrs:
			return
		for name in frappe.get_all(
			CYCLE, filters={"material_request": ("in", list(mrs)), "status": "Ordered"}, pluck="name"
		):
			frappe.db.savepoint("scp_receipt_hook")
			try:
				_move_to_received(frappe.get_doc(CYCLE, name))
			except Exception:
				# Undo only this cycle's half-written change; the receipt goes through.
				frappe.db.rollback(save_point="scp_receipt_hook")
				frappe.log_error(title="SCP procurement receipt hook", message=frappe.get_traceback())
	except Exception:
		frappe.log_error(title="SCP procurement receipt hook", message=frappe.get_traceback())


def _restamp_mr_rows(mr, rows) -> None:
	"""Put back what ERPNext's own defaults overwrote on insert.

	MR validation fills cost centre and expense account from item and company
	defaults where it thinks they are missing; the farm's figures are the point of
	B2, so they are written back row by row if anything moved them.
	"""
	changed = False
	for item, r in zip(mr.items, rows):
		for field in ("cost_center", "expense_account", "business_unit", "conversion_factor", "rate"):
			want = r.get(field)
			if want and item.get(field) != want:
				item.set(field, want)
				changed = True
	if changed:
		mr.save(ignore_permissions=True)


def _warn_over_budget(cycle: str, mr=None) -> list[str]:
	"""B5: name the farms whose committed value for the year exceeds their Budget.

	Warns, never blocks (B1): the note goes on the MR and to the screen.
	"""
	from upande_scp.serverscripts.finance import budgets

	if not site_capabilities.has("finances"):
		return []
	try:
		money = budgets.cycle_money(cycle)
	except Exception:
		frappe.log_error(title=f"SCP cycle money {cycle}", message=frappe.get_traceback())
		return []
	over = [f for f in money["farms"] if f["over_budget"]]
	if not over:
		return []
	msg = "Over budget: " + "; ".join(
		f"{f['farm']} commits {f['fy_committed']:,.0f} this year against a budget of {f['budget']:,.0f}"
		for f in over
	)
	if mr is not None:
		mr.add_comment("Comment", msg)
	frappe.msgprint(msg, title="Budget warning", indicator="orange")
	return [f["farm"] for f in over]


def _draft_budgets_on_approval(doc) -> None:
	"""B3: approving the cycle drafts its Budgets. Never blocks the approval."""
	from upande_scp.serverscripts.finance import budgets

	if not site_capabilities.has("finances"):
		return
	try:
		out = budgets.draft_budgets(doc.name)
	except Exception:
		frappe.log_error(title=f"SCP draft budgets {doc.name}", message=frappe.get_traceback())
		doc.add_comment("Comment", "Draft budgets could not be written; see the Error Log.")
		return
	made = [r for r in out.get("rows", []) if r.get("action") in ("create", "update")]
	lines = [
		f"{r['action']} {r.get('budget') or ''}: {r['cost_center']} / {r['account']} = {r['amount']:,.2f}"
		+ (f" ({r['warning']})" if r.get("warning") else "")
		for r in out.get("rows", [])
	]
	lines += [f"skipped {s.get('farm')} {s.get('item_code')}: {s.get('why')}" for s in out.get("skipped", [])]
	if out.get("error"):
		lines.append(out["error"])
	if lines:
		doc.add_comment(
			"Comment",
			f"Draft budgets for {out.get('fiscal_year') or 'no fiscal year'} "
			f"({len(made)} written): " + "; ".join(lines),
		)


# ──────────────────────── allocation + carry-forward ─────────────────────────


def credits_for(item_code: str) -> dict[str, float]:
	"""Carried credits per farm for one item."""
	rows = frappe.get_all(
		CREDIT, filters={"item_code": item_code}, fields=["farm", "credit_qty"]
	)
	return {r.farm: flt(r.credit_qty) for r in rows if r.farm}


def _requested_by_farm(cycle: str, item_code: str) -> dict[str, float]:
	rows = frappe.db.sql(
		"""SELECT r.farm, SUM(i.requested_qty) q
		   FROM `tabChemical Purchase Requirement Item` i
		   JOIN `tabChemical Purchase Requirement` r ON r.name = i.parent
		   WHERE r.cycle = %s AND i.item_code = %s AND r.status IN %s
		   GROUP BY r.farm""",
		(cycle, item_code, COUNTED_STATES),
		as_dict=True,
	)
	company = _cycle_company(cycle)
	return {r.farm: flt(r.q) for r in rows if r.farm and _counted_farm_ok(r.farm, company)}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def preview_allocation(cycle: str, crop: str | None = None) -> dict:
	"""`_preview_allocation`, for the caller: their company's cycle, their farms' rows.

	The split follows what was received (from the Purchase Receipts), once something
	has been. The split itself is always computed over every farm of the cycle's
	company (a farm's share depends on the others'); only what is shown is narrowed.
	Not available when the company receives into no general store.
	"""
	assert_cycle_access(cycle, crop)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_single_store(doc, "preview an allocation")
	out = _preview_allocation(cycle, use_receipts=doc.status in RECEIPT_STATES)
	# The store keeper hands out every farm's share, so sees them all.
	visible = None if _keeps_cycle_store(doc) else visible_farms(crop)
	if visible is not None:
		for line in out["lines"]:
			line["allocations"] = [a for a in line["allocations"] if a["farm"] in visible]
			line["carried_forward"] = {
				f: q for f, q in line["carried_forward"].items() if f in visible
			}
	return out


RECEIPT_STATES = ("Received", "Allocated", "Transferred", "Closed")


def _assert_single_store(doc, what: str) -> None:
	if not _is_single_store(doc):
		frappe.throw(
			f"{doc.company} receives into no general store, so there is nothing to {what}. "
			"The purchase went straight to the farm stores.",
		)


def _preview_allocation(cycle: str, received=None, use_receipts: bool = False) -> dict:
	"""What the split would look like, without writing anything.

	`received` optionally maps item_code -> quantity actually received. With
	`use_receipts` it is read from the cycle's Purchase Receipts instead: the split
	must follow what arrived, not what was hoped for. With neither, the approved
	quantity is split (budget and consolidation views).

	The mode is reported alongside the numbers so the screen can say which rule
	produced them; a split nobody can account for is worse than a cruder one.
	"""
	doc = frappe.get_doc(CYCLE, cycle)
	if isinstance(received, str):
		received = json.loads(received or "{}")
	if received is None and use_receipts:
		received = {l.item_code: 0.0 for l in doc.lines} | _received_by_item(doc)
	received = received or {}
	mode = allocation_mode()

	# Once published, the ledger already holds this cycle's credit_out, so a re-publish
	# must start from the credit_in it used the first time, not from the ledger.
	# Only a published split (Allocated onwards) has fed the ledger; rows written earlier
	# are provisional and must not stand in for the ledger.
	stored_in: dict[str, dict[str, float]] = {}
	if doc.status in ("Allocated", "Transferred", "Closed"):
		for a in doc.allocations:
			stored_in.setdefault(a.item_code, {})[a.farm] = flt(a.credit_in)

	out = []
	for line in doc.lines:
		qty = flt(received.get(line.item_code, line.approved_qty))
		step = flt(line.allocation_step) or default_step_for_uom(line.uom)
		result = apportion(
			_requested_by_farm(cycle, line.item_code),
			qty,
			step,
			# Simple mode ignores credits, but they are still read so the screen can
			# show what a farm is owed even while balancing is switched off.
			carried=stored_in.get(line.item_code) or credits_for(line.item_code),
			mode=mode,
		)
		out.append({
			"item_code": line.item_code,
			"item_name": line.item_name,
			"uom": line.uom,
			"received": qty,
			"step": step,
			"distributed": result.distributed,
			"remainder": result.remainder,
			"allocations": [
				{
					"farm": a.farm,
					"requested": a.requested,
					"credit_in": a.credit_in,
					"basis": a.basis,
					"allocated": a.allocated,
					"steps": a.steps,
					"credit_out": a.credit_out,
				}
				for a in result.allocations
			],
			"carried_forward": result.carried_forward,
		})
	return {"cycle": cycle, "mode": mode, "lines": out}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def publish_allocation(cycle: str) -> dict:
	"""Commit the split of what was received: write the allocation rows and, in balanced
	mode, the credits. Only in Received or Allocated, and never once a row has moved.

	In **balanced** mode credits are replaced wholesale from `carried_forward` rather
	than incremented, because that map is complete — it already contains the farms
	that sat the cycle out, so adding to the old value would double-count them.

	In **simple** mode the ledger is not touched at all. Not "written as empty":
	`_write_credits` deletes any farm absent from the map, so passing an empty map
	would wipe credits earned while balancing was on, and switching it back on would
	resume from an emptied ledger.
	"""
	_assert_gm("publish an allocation")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(doc, ("Received", "Allocated"), "publish the allocation")
	_assert_single_store(doc, "allocate")
	moved = [a for a in doc.allocations if a.transferred]
	if moved:
		frappe.throw(
			f"{len(moved)} allocation row(s) have already been transferred to the farm "
			"stores, so the split can no longer change.",
		)
	first_publish = doc.status == "Received"
	preview = _preview_allocation(cycle, use_receipts=True)
	mode = preview.get("mode", MODE_SIMPLE)

	before = {(a.item_code, a.farm): flt(a.allocated_qty) for a in doc.allocations}
	doc.allocations = []
	for line in preview["lines"]:
		code = line["item_code"]
		for a in line["allocations"]:
			# A farm that asked and got nothing keeps its row. That row is the answer
			# to "why is this still in the general store?", and in simple mode there
			# is no credit to carry the fact instead.
			if a["requested"] <= 0 and a["allocated"] <= 0:
				continue
			doc.append("allocations", {
				"item_code": code,
				"farm": a["farm"],
				"uom": line["uom"],
				"requested_qty": a["requested"],
				"credit_in": a["credit_in"],
				"basis_qty": a["basis"],
				"allocated_qty": a["allocated"],
				"steps": a["steps"],
				"credit_out": a["credit_out"],
				"target_warehouse": store_for(a["farm"], code),
			})
		for l in doc.lines:
			if l.item_code == code:
				l.allocated_total = line["distributed"]
				l.remainder = line["remainder"]
		if mode == MODE_BALANCED and not doc.is_practice:
			_write_credits(code, line["carried_forward"], cycle, line["uom"])

	doc.status = "Allocated"
	doc.save(ignore_permissions=True)
	if first_publish:
		for farm in sorted({a.farm for a in doc.allocations if flt(a.allocated_qty) > 0}):
			_tell(
				users_for_farm(farm),
				f"{farm}'s allocation is ready for {doc.cycle_name}",
				"The allocation was published. The stock follows when it is transferred to your store.",
				cycle,
			)
		keepers = sorted(set(frappe.get_all(
			"Farm Store Keeper", filters={"warehouse": ["in", _cycle_stores(doc)]}, pluck="user",
		))) if _cycle_stores(doc) else []
		if keepers:
			_tell(
				keepers,
				f"{doc.cycle_name}: allocation ready to transfer",
				"The General Manager published the allocation. Open Procurement → Allocation and "
				"transfer each farm's share from the general store to its own store.",
				cycle,
			)

	# The mode goes in the reason so a past allocation stays explicable after the
	# setting changes — otherwise the figures would look arbitrary in hindsight.
	why = f"{mode} allocation"
	for a in doc.allocations:
		was = before.get((a.item_code, a.farm), 0.0)
		if abs(flt(a.allocated_qty) - was) > CREDIT_EPSILON:
			log_change(
				cycle, "Allocation", was, flt(a.allocated_qty),
				item_code=a.item_code, farm=a.farm, reason=why,
			)
	frappe.db.commit()
	return get_cycle(cycle)


def _write_credits(item_code: str, carried: dict, cycle: str, uom: str | None) -> None:
	"""Persist the carry-forward ledger for one item.

	Farms whose credit has settled get their row deleted rather than zeroed: a
	long tail of zero rows would bury the ones the general store keeper actually
	needs to act on.
	"""
	carried = {f: flt(q) for f, q in (carried or {}).items()}
	existing = {
		r.farm: r.name
		for r in frappe.get_all(CREDIT, filters={"item_code": item_code}, fields=["name", "farm"])
	}
	for farm, qty in carried.items():
		if abs(qty) <= CREDIT_EPSILON:
			continue
		if farm in existing:
			frappe.db.set_value(CREDIT, existing[farm], {
				"credit_qty": qty,
				"last_cycle": cycle,
				"updated_on": now_datetime(),
			}, update_modified=False)
		else:
			row = frappe.get_doc({
				"doctype": CREDIT,
				"farm": farm,
				"item_code": item_code,
				"uom": uom,
				"credit_qty": qty,
				"last_cycle": cycle,
				"updated_on": now_datetime(),
			})
			row.insert(ignore_permissions=True)
	for farm, name in existing.items():
		if abs(carried.get(farm, 0.0)) <= CREDIT_EPSILON:
			frappe.delete_doc(CREDIT, name, force=True, ignore_permissions=True)


def _make_transfer_entry(doc, farm: str, rows) -> str:
	"""Create and submit one Material Transfer for a farm's rows of one kind; its name."""
	se = frappe.get_doc({
		"doctype": "Stock Entry",
		"stock_entry_type": "Material Transfer",
		"purpose": "Material Transfer",
		"company": doc.company,
		"posting_date": nowdate(),
	})
	for a in rows:
		se.append("items", {
			"item_code": a.item_code,
			"qty": flt(a.allocated_qty),
			"uom": a.uom or frappe.db.get_value("Item", a.item_code, "stock_uom"),
			"stock_uom": frappe.db.get_value("Item", a.item_code, "stock_uom"),
			"conversion_factor": 1,
			"s_warehouse": _cycle_store_for(doc, a.item_code),
			"t_warehouse": a.target_warehouse,
		})
	se.flags.ignore_permissions = True
	se.insert(ignore_permissions=True)
	se.submit()
	return se.name


@frappe.whitelist()
@site_capabilities.requires("procurement")
def transfer_allocation(cycle: str) -> dict:
	"""Move each farm's allocation out of the general store into its own. Only in Allocated.

	One Stock Entry per farm and store kind: the farm is the unit the movement is about,
	and a keeper receiving eight chemicals wants one document to check against, not
	eight. Each row's `transferred` flag and Stock Entry link are saved the moment its
	entry submits, so a failure part-way leaves the finished farms recorded and a retry
	moves only the rest. Rows with no target store are skipped and reported rather than
	silently dropped — an unmapped farm is a configuration problem somebody has to see.
	"""
	assert_cycle_access(cycle)
	# Lock the cycle row first: two clicks at once must not both see a row as
	# untransferred and post the stock twice.
	frappe.db.get_value(CYCLE, cycle, "name", for_update=True)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_may_transfer(doc)
	_assert_status(doc, "Allocated", "transfer the allocation")
	_refresh_target_stores(doc)
	_assert_single_store(doc, "transfer")
	if not (doc.chemical_general_store or doc.general_store):
		frappe.throw("This cycle has no general store to transfer from.")
	if doc.is_practice:
		return _simulate_transfer(doc)

	groups: dict[tuple, list] = {}
	skipped = []
	for a in doc.allocations:
		if a.transferred or flt(a.allocated_qty) <= 0:
			continue
		if not a.target_warehouse:
			skipped.append({"farm": a.farm, "item_code": a.item_code,
			                "why": "no store mapped for this item's kind"})
			continue
		groups.setdefault((a.farm, item_kind(a.item_code)), []).append(a)

	entries = []
	for (farm, kind), rows in sorted(groups.items()):
		frappe.db.savepoint("scp_transfer")
		try:
			name = _make_transfer_entry(doc, farm, rows)
		except Exception:
			# Only this entry is undone; the farms already moved stay moved and recorded.
			frappe.db.rollback(save_point="scp_transfer")
			frappe.db.commit()
			raise
		for a in rows:
			frappe.db.set_value(
				"Chemical Procurement Allocation", a.name,
				{"stock_entry": name, "transferred": 1}, update_modified=False,
			)
			a.stock_entry, a.transferred = name, 1
		frappe.db.commit()
		entries.append({"farm": farm, "stock_entry": name, "lines": len(rows)})
		_tell(
			users_for_farm(farm),
			f"Chemical allocation transferred to {farm}",
			f"{len(rows)} line(s) moved from the general store — {name}.",
			cycle,
		)

	status = doc.status
	if not _pending_transfers(cycle):
		status = "Transferred"
		frappe.db.set_value(CYCLE, cycle, "status", status)
	frappe.db.commit()
	return {"cycle": cycle, "entries": entries, "skipped": skipped, "status": status}


def _refresh_target_stores(doc) -> None:
	"""Fill a target store that was unmapped at publish time but is mapped now.

	The store is copied onto the row when the split is published; a farm whose
	fertilizer store was only mapped afterwards would otherwise stay skipped for good.
	"""
	for a in doc.allocations:
		if a.transferred or a.target_warehouse or flt(a.allocated_qty) <= 0:
			continue
		store = store_for(a.farm, a.item_code)
		if store:
			frappe.db.set_value(
				"Chemical Procurement Allocation", a.name, "target_warehouse", store,
				update_modified=False,
			)
			a.target_warehouse = store


def _pending_transfers(cycle: str) -> list[str]:
	"""Rows still to move, including any whose farm has no store mapped yet: those keep
	the cycle in Allocated with a blocker naming the farm, and the next transfer picks
	the store up once it is mapped (`_refresh_target_stores`)."""
	return frappe.get_all(
		"Chemical Procurement Allocation",
		filters={"parent": cycle, "transferred": 0, "allocated_qty": (">", 0)},
		pluck="name",
	)


def _unmapped_allocations(doc) -> list[str]:
	return sorted({
		a.farm for a in doc.allocations
		if not a.transferred and flt(a.allocated_qty) > 0 and not a.target_warehouse
	})


def _simulate_transfer(doc) -> dict:
	"""Practice: mark the rows transferred and show the Stock Entries that would post."""
	groups: dict[tuple, list] = {}
	for a in doc.allocations:
		if a.transferred or flt(a.allocated_qty) <= 0 or not a.target_warehouse:
			continue
		groups.setdefault((a.farm, item_kind(a.item_code)), []).append(a)
	entries = []
	for (farm, kind), rows in sorted(groups.items()):
		entries.append({
			"farm": farm,
			"from_warehouse": _cycle_store_for(doc, rows[0].item_code),
			"to_warehouse": rows[0].target_warehouse,
			"items": [
				{
					"item_code": a.item_code,
					"qty": flt(a.allocated_qty),
					"uom": a.uom or frappe.db.get_value("Item", a.item_code, "stock_uom"),
				}
				for a in rows
			],
		})
		for a in rows:
			frappe.db.set_value(
				"Chemical Procurement Allocation", a.name,
				{"transferred": 1, "stock_entry": None}, update_modified=False,
			)
		_tell(
			users_for_farm(farm),
			f"Chemical allocation transferred to {farm}",
			f"{len(rows)} line(s) would move from the general store. Nothing was posted.",
			doc.name,
		)
	status = doc.status
	if not _pending_transfers(doc.name):
		status = "Transferred"
		frappe.db.set_value(CYCLE, doc.name, "status", status)
	frappe.db.commit()
	return {"simulated": True, "cycle": doc.name, "entries": entries, "skipped": [], "status": status}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def close_cycle(cycle: str) -> dict:
	"""Close the cycle: from Transferred, or from Received when there is no general store."""
	_assert_gm("close a cycle")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_status(
		doc, ("Transferred",) if _is_single_store(doc) else ("Received",), "close the cycle"
	)
	frappe.db.set_value(CYCLE, cycle, "status", "Closed")
	frappe.db.commit()
	return get_cycle(cycle)


# ───────────────────── the general store keeper's view ───────────────────────


@frappe.whitelist()
@site_capabilities.requires("procurement")
def pool_status(company: str | None = None, crop: str | None = None) -> dict:
	"""What is sitting in the general store, and who is owed it.

	The keeper's question is not "how much is here" but "why is it here and who
	should get it next" — so on-hand and the outstanding credits are one view.
	"""
	company = _pool_company(company, crop)
	store = general_store_for(company)
	on_hand = []
	stores = sorted({w for w in (store, general_store_for(company, "foliar")) if w})
	if stores:
		on_hand = frappe.get_all(
			"Bin",
			filters={"warehouse": ("in", stores), "actual_qty": (">", 0)},
			fields=["item_code", "actual_qty", "stock_uom"],
			order_by="actual_qty desc",
		)
	credits = frappe.get_all(
		CREDIT,
		fields=["farm", "item_code", "item_name", "uom", "credit_qty", "last_cycle"],
		order_by="item_code asc, credit_qty desc",
	)
	# This company's farms only; the keeper (and the GM) see all of them, a planner
	# just their own.
	seen = visible_farms(crop)
	credits = [
		c for c in credits
		if _counted_farm_ok(c.farm, company) and (
			seen is None or c.farm in seen or (store and _keeper_of(store))
		)
	]
	owed: dict[str, float] = {}
	for c in credits:
		if flt(c.credit_qty) > 0:
			owed[c.item_code] = owed.get(c.item_code, 0.0) + flt(c.credit_qty)
	return {
		"store": store,
		"on_hand": on_hand,
		"credits": credits,
		"owed_by_item": owed,
		# The keeper needs to know whether these credits will actually be applied:
		# with balancing off they are on hold, and saying otherwise would have them
		# expecting a farm's next allocation to absorb stock it will not.
		"mode": allocation_mode(),
	}


#: What counts as consumption (B10): product leaving stock for use, not moving.
#: A Chemical Spray is a Material Issue. The raw chemicals of a tank mix leave
#: stock on the Manufacture (``Chemical Mixing``) in the CSU — the spray issues the
#: mix, not the chemical — so that consumption is counted where it happens.
CONSUMPTION_PURPOSES = ("Material Issue", "Manufacture")


def _farm_consumption_warehouses(farm: str) -> list[str]:
	"""The farm's stores (both kinds) and its CSUs."""
	from upande_scp.serverscripts.common import stores as farm_stores
	from upande_scp.serverscripts.reports.finances import _wip_matcher

	whs = set(farm_stores.farm_stores(farm, "chemical") + farm_stores.farm_stores(farm, "foliar"))
	is_wip = _wip_matcher()
	whs |= {
		w for w in frappe.get_all("Warehouse", filters={"custom_farm": farm, "is_group": 0}, pluck="name")
		if is_wip(w)
	}
	return sorted(whs)


def _consumed(warehouses: list[str], item_codes: list[str], start, end) -> dict[str, float]:
	"""Consumption (B10) per item over a window: issues and tank-mix manufacture out of
	`warehouses`, not transfers or loans. One query for all the items."""
	if not (warehouses and item_codes and start and end):
		return {}
	rows = frappe.db.sql(
		"""SELECT sle.item_code, COALESCE(SUM(-sle.actual_qty), 0) q
		   FROM `tabStock Ledger Entry` sle
		   JOIN `tabStock Entry` se ON se.name = sle.voucher_no
		   WHERE sle.voucher_type = 'Stock Entry'
		     AND se.purpose IN %s
		     AND IFNULL(se.stock_entry_type, '') != 'Chemical Loaning'
		     AND sle.item_code IN %s AND sle.warehouse IN %s
		     AND sle.posting_date BETWEEN %s AND %s
		     AND sle.actual_qty < 0 AND sle.is_cancelled = 0
		   GROUP BY sle.item_code""",
		(CONSUMPTION_PURPOSES, tuple(item_codes), tuple(warehouses), start, end),
		as_dict=True,
	)
	return {r.item_code: flt(r.q) for r in rows}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def consumption_vs_allocation(cycle: str, crop: str | None = None) -> list[dict]:
	"""Allocation against what each farm actually consumed — the budget question.

	Consumption (B10) is product used: issues (a Chemical Spray included) and the
	tank-mix manufacture, out of the farm's stores and CSUs. Moving stock between
	the farm's own stores — store to CSU, a loan out — is not consumption, and
	counting it made every CSU top-up look like use.

	Borrowed stock still counts once it is used: a farm that borrows has consumed
	more than it was allocated, and the reconciliation should say so.
	"""
	assert_cycle_access(cycle, crop)
	doc = frappe.get_doc(CYCLE, cycle)
	if doc.is_practice:
		return []  # a rehearsal's split says nothing about real consumption
	start, end = doc.period_start, doc.period_end
	visible = visible_farms(crop)
	out = []
	where: dict[str, list[str]] = {}
	for a in doc.allocations:
		if visible is not None and a.farm not in visible:
			continue
		consumed = 0.0
		if a.farm not in where:
			where[a.farm] = _farm_consumption_warehouses(a.farm)
		whs = where[a.farm]
		if whs and start and end:
			consumed = _consumed(whs, [a.item_code], start, end).get(a.item_code, 0.0)
		out.append({
			"farm": a.farm,
			"item_code": a.item_code,
			"allocated": flt(a.allocated_qty),
			"consumed": consumed,
			"over": round(consumed - flt(a.allocated_qty), 6),
		})
	return out


# ───────────────── requests against the general-store pool ──────────────────
# Step 8 of the flow: what could not be apportioned sits in the general store, and
# a planner who needs some of it asks the keeper for it.
#
# These reuse `Chemical Transfer Request` rather than introducing a parallel
# doctype. A pool draw IS a directed request whose lender happens to be the shared
# store: same lines, same per-line decisions, same history. What differs is that
# there is no lender farm (`from_general_store` marks it) and the decision belongs
# to the store keeper, not to another farm's planner.

TRANSFER_REQUEST = "Chemical Transfer Request"


def _pool_company(company: str | None, crop: str | None = None) -> str | None:
	"""The company a pool call is about: the one asked for, refused if it is not the
	caller's; else their default, else the first company they may see."""
	if company:
		assert_company_scope(company, crop)
		return company
	allowed = visible_companies(crop)
	default = frappe.defaults.get_user_default("Company")
	if allowed is None or default in allowed:
		return default
	return sorted(allowed)[0] if allowed else None


def _pool_on_hand(store: str, item_code: str) -> float:
	if not store:
		return 0.0
	return flt(
		frappe.db.get_value("Bin", {"warehouse": store, "item_code": item_code}, "actual_qty")
	)


def _reserved_from_pool(store: str, item_code: str, exclude: str | None = None) -> float:
	"""Approved-but-not-yet-moved quantity already promised out of the pool.

	Without this, two planners can each be approved for the last 5 kg and the
	second transfer fails at the stock ledger — after the keeper has already told
	them yes.
	"""
	rows = frappe.db.sql(
		"""SELECT COALESCE(SUM(i.approved_qty), 0) q
		   FROM `tabChemical Transfer Request Item` i
		   JOIN `tabChemical Transfer Request` r ON r.name = i.parent
		   WHERE r.from_general_store = 1 AND r.lender_warehouse = %s
		     AND i.item_code = %s AND i.status = 'Approved'
		     AND (i.stock_entry IS NULL OR i.stock_entry = '')
		     AND r.name != %s""",
		(store, item_code, exclude or ""),
		as_dict=True,
	)
	return flt(rows[0]["q"]) if rows else 0.0


def _cycle_stores(doc) -> list[str]:
	return sorted({s for s in (doc.chemical_general_store, doc.fertilizer_general_store, doc.general_store) if s})


def _keeps_cycle_store(doc, user: str | None = None) -> bool:
	"""Whether this user keeps the general store a cycle receives into.

	The keeper runs the distribution step: they see every farm's share (they hand it
	out) and post the transfer. Nothing else in the cycle is theirs.
	"""
	stores = _cycle_stores(doc)
	if not stores:
		return False
	return bool(frappe.get_all(
		"Farm Store Keeper",
		filters={"user": user or frappe.session.user, "warehouse": ["in", stores]},
		limit=1,
	))


def _assert_may_transfer(doc) -> None:
	if _is_gm() or _keeps_cycle_store(doc):
		return
	frappe.throw(
		"Only the SCP General Manager or the keeper of "
		+ (" / ".join(_cycle_stores(doc)) or "the general store")
		+ " can transfer this allocation.",
		frappe.PermissionError,
	)


def _keeper_of(store: str, user: str | None = None) -> bool:
	"""Whether this user keeps that store."""
	user = user or frappe.session.user
	if _is_gm(user):
		return True
	return bool(
		frappe.db.exists("Farm Store Keeper", {"warehouse": store, "user": user})
	)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def pool_availability(company: str | None = None, item_codes=None, crop: str | None = None) -> dict:
	"""Pool stock for named items, net of what is already promised."""
	store = general_store_for(_pool_company(company, crop))
	if isinstance(item_codes, str):
		item_codes = json.loads(item_codes or "[]")
	out = {}
	for code in item_codes or []:
		on_hand = _pool_on_hand(store, code)
		reserved = _reserved_from_pool(store, code)
		out[code] = {
			"on_hand": on_hand,
			"reserved": reserved,
			"available": round(on_hand - reserved, 6),
			"uom": frappe.db.get_value("Item", code, "stock_uom"),
		}
	return {"store": store, "items": out}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def request_from_pool(requesting_farm: str, items, reason: str | None = None) -> dict:
	"""A planner asks the general store keeper for stock from the shared pool."""
	_ensure_creator()
	assert_farm_scope(requesting_farm)
	if isinstance(items, str):
		items = json.loads(items or "[]")
	if not items:
		frappe.throw("Name at least one chemical to request.")

	company = farm_company(requesting_farm)
	store = general_store_for(company)
	if not store:
		frappe.throw(
			f"{company or 'This company'} has no general store, so there is no pool "
			"to draw from.",
		)

	doc = frappe.get_doc({
		"doctype": TRANSFER_REQUEST,
		"requesting_farm": requesting_farm,
		"from_general_store": 1,
		"lender_warehouse": store,
		"workflow_state": "Pending Approval",
		"reason": reason,
	})
	short = []
	for row in items:
		code = (row.get("item_code") or "").strip()
		qty = flt(row.get("requested_qty"))
		if not code or qty <= 0:
			continue
		available = _pool_on_hand(store, code) - _reserved_from_pool(store, code)
		if qty > available:
			short.append(code)
		doc.append("items", {
			"item_code": code,
			"uom": row.get("uom") or frappe.db.get_value("Item", code, "stock_uom"),
			"requested_qty": qty,
			"status": "Pending",
			"lender_on_hand": available,
		})
	if not doc.items:
		frappe.throw("Name at least one chemical to request.")
	doc.flags.ignore_mandatory = True
	doc.insert(ignore_permissions=True)

	credits = {
		r.item_code: flt(r.credit_qty)
		for r in frappe.get_all(
			CREDIT,
			filters={"farm": requesting_farm,
			         "item_code": ("in", [i.item_code for i in doc.items])},
			fields=["item_code", "credit_qty"],
		)
	}
	owed = ", ".join(f"{k} {v:g}" for k, v in credits.items() if v > 0)
	notify(
		_keepers_of(store),
		f"{requesting_farm} is asking for {len(doc.items)} item(s) from the pool",
		(reason or "") + (f"\n\nAlready owed to this farm: {owed}." if owed else ""),
		ref_doctype=TRANSFER_REQUEST,
		ref_name=doc.name,
		category="transfer",
	)
	frappe.db.commit()
	# `short` is reported, not refused: the keeper may know stock is arriving, and
	# a planner should not have to guess the pool's contents to ask a question.
	return {"name": doc.name, "over_available": short, "credits": credits}


def _keepers_of(store: str) -> list[str]:
	users = frappe.get_all("Farm Store Keeper", filters={"warehouse": store}, pluck="user")
	return users or []


@frappe.whitelist()
@site_capabilities.requires("procurement")
def list_pool_requests(box: str = "incoming", crop: str | None = None) -> list[dict]:
	"""`incoming` = waiting on the keeper; `outgoing` = raised by my farms.

	Only requests of the caller's companies (by the pool the request draws on), and
	for `outgoing` only their own farms'.
	"""
	filters = {"from_general_store": 1}
	allowed_cos = visible_companies(crop)
	if allowed_cos is not None:
		stores = [general_store_for(c, k) for c in allowed_cos for k in ("chemical", "foliar")]
		filters["lender_warehouse"] = ("in", sorted({w for w in stores if w}) or [""])
	if box == "outgoing":
		allowed = visible_farms(crop)
		if allowed is not None:
			filters["requesting_farm"] = ("in", list(allowed) or [""])
	rows = frappe.get_all(
		TRANSFER_REQUEST,
		filters=filters,
		fields=[
			"name", "requesting_farm", "lender_warehouse", "workflow_state",
			"reason", "rejected_reason", "creation", "owner",
		],
		order_by="creation desc",
		limit_page_length=100,
	)
	for r in rows:
		r["items"] = frappe.get_all(
			"Chemical Transfer Request Item",
			filters={"parent": r.name},
			fields=[
				"item_code", "item_name", "uom", "requested_qty", "status",
				"approved_qty", "lender_on_hand", "stock_entry",
			],
			order_by="idx asc",
		)
	return rows


@frappe.whitelist()
@site_capabilities.requires("procurement")
def decide_pool_request(request: str, decisions, reason: str | None = None) -> dict:
	"""The general store keeper's per-line decision, then one Stock Entry.

	Availability is re-checked here rather than trusted from request time: the
	pool is shared, and the number the planner saw may be minutes old.
	"""
	doc = frappe.get_doc(TRANSFER_REQUEST, request)
	if not doc.from_general_store:
		frappe.throw(f"{request} is not a pool request.")
	assert_company_scope(frappe.db.get_value("Warehouse", doc.lender_warehouse, "company"))
	if not _keeper_of(doc.lender_warehouse):
		frappe.throw(
			"Only the keeper of the general store can decide this request.",
			frappe.PermissionError,
		)
	if doc.workflow_state not in ("Pending Approval", "Draft"):
		frappe.throw(f"{request} is already {doc.workflow_state.lower()}.")

	if isinstance(decisions, str):
		decisions = json.loads(decisions or "[]")
	wanted = {d.get("item_code"): d for d in decisions or []}
	if not wanted:
		frappe.throw("Nothing decided.")

	for row in doc.items:
		d = wanted.get(row.item_code)
		if not d:
			continue
		status = d.get("status")
		if status not in ("Approved", "Rejected"):
			frappe.throw(f"{row.item_code}: decide Approved or Rejected.")
		if status == "Rejected":
			row.status = "Rejected"
			row.approved_qty = 0
			continue
		qty = flt(d.get("approved_qty") or row.requested_qty)
		available = _pool_on_hand(doc.lender_warehouse, row.item_code) - _reserved_from_pool(
			doc.lender_warehouse, row.item_code, exclude=doc.name
		)
		if qty > available:
			frappe.throw(
				f"{row.item_code}: only {available:g} is still free in the pool "
				f"(the rest is already promised).",
			)
		row.status = "Approved"
		row.approved_qty = qty

	approved = [r for r in doc.items if r.status == "Approved" and flt(r.approved_qty) > 0]
	if approved:
		se = _move_from_pool(doc, approved)
		for r in approved:
			r.stock_entry = se
		doc.workflow_state = "Fulfilled"
	else:
		doc.workflow_state = "Rejected"
		doc.rejected_reason = reason
	doc.flags.ignore_mandatory = True
	doc.save(ignore_permissions=True)

	notify(
		users_for_farm(doc.requesting_farm),
		f"Pool request {doc.name} {doc.workflow_state.lower()}",
		"\n".join(
			f"{r.item_code}: {r.status}"
			+ (f" {flt(r.approved_qty):g} {r.uom or ''}" if r.status == "Approved" else "")
			for r in doc.items
		),
		ref_doctype=TRANSFER_REQUEST,
		ref_name=doc.name,
		category="transfer",
	)
	frappe.db.commit()
	return {"name": doc.name, "state": doc.workflow_state}


def _move_from_pool(doc, rows) -> str:
	"""One Material Transfer out of the pool into the farm's own stores.

	Per-row target warehouse, because a chemical and a foliar in the same request
	belong in different stores at the destination.
	"""
	company = frappe.db.get_value("Warehouse", doc.lender_warehouse, "company")
	se = frappe.get_doc({
		"doctype": "Stock Entry",
		"stock_entry_type": "Material Transfer",
		"purpose": "Material Transfer",
		"company": company,
		"posting_date": nowdate(),
	})
	for r in rows:
		target = store_for(doc.requesting_farm, r.item_code)
		if not target:
			frappe.throw(
				f"{doc.requesting_farm} has no store for {r.item_code}, so there is "
				"nowhere to transfer it to.",
			)
		se.append("items", {
			"item_code": r.item_code,
			"qty": flt(r.approved_qty),
			"uom": r.uom or frappe.db.get_value("Item", r.item_code, "stock_uom"),
			"stock_uom": frappe.db.get_value("Item", r.item_code, "stock_uom"),
			"conversion_factor": 1,
			"s_warehouse": doc.lender_warehouse,
			"t_warehouse": target,
		})
	se.flags.ignore_permissions = True
	se.insert(ignore_permissions=True)
	se.submit()
	return se.name


# ─────────────────────── per-farm quantities by item (Review) ────────────────

#: A requirement the GM can already see an ask from, though it may not count yet.
BREAKDOWN_STATES = ("Submitted", "Amendment Requested") + COUNTED_STATES


@frappe.whitelist()
@site_capabilities.requires("procurement")
def item_breakdown(cycle: str, crop: str | None = None) -> dict:
	"""Each requested chemical with a column per requesting farm: what the farm asked
	for and, once the cycle is consolidated, the farm's share of the approved figure
	(after the GM's cut), the totals, and their value (qty x the commit's rate).

	Shown before a requirement is approved, so a farm's ask counts only when its
	requirement is Planner Approved (`counted`); the others are shown but marked. Only
	the cycle's company's farms, and only the ones the caller may see — totals are of
	those farms.
	"""
	from upande_scp.serverscripts.finance import accounts as acc
	from upande_scp.serverscripts.finance.budgets import (
		PUBLISHED_STATES,
		_published_preview,
		fold_remainder,
	)

	company = assert_cycle_access(cycle, crop)
	visible = visible_farms(crop)
	reqs = [
		r for r in frappe.get_all(
			REQUIREMENT,
			filters={"cycle": cycle, "status": ("in", BREAKDOWN_STATES)},
			fields=["name", "farm", "status"],
			order_by="farm asc",
		)
		if _counted_farm_ok(r.farm, company) and (visible is None or r.farm in visible)
	]
	by_req = {r.name: r for r in reqs}
	rows = frappe.get_all(
		"Chemical Purchase Requirement Item",
		filters={"parent": ("in", list(by_req) or [""])},
		fields=["parent", "item_code", "item_name", "uom", "requested_qty"],
		order_by="idx asc",
	) if by_req else []

	doc = frappe.get_doc(CYCLE, cycle)
	approved: dict[tuple, float] = {}
	if doc.lines:
		preview = (
			_published_preview(doc) if doc.status in PUBLISHED_STATES and doc.allocations
			else _preview_allocation(cycle)
		)
		for pl in preview["lines"]:
			for farm, q in fold_remainder(pl["allocations"], pl["remainder"]).items():
				approved[(pl["item_code"], farm)] = q

	items: dict[str, dict] = {}
	for r in rows:
		req = by_req[r.parent]
		it = items.get(r.item_code)
		if it is None:
			rate = acc.resolve_rate(r.item_code, company)
			it = items[r.item_code] = {
				"item_code": r.item_code,
				"item_name": r.item_name or r.item_code,
				"uom": r.uom,
				"rate": flt(rate["rate"]) * acc.uom_factor(r.item_code, r.uom),
				"rate_source": rate["source"],
				"by_farm": {},
			}
		cell = it["by_farm"].setdefault(req.farm, {
			"requested": 0.0, "approved": None, "status": req.status,
			"counted": req.status in COUNTED_STATES,
		})
		cell["requested"] += flt(r.requested_qty)
		if cell["counted"] and (r.item_code, req.farm) in approved:
			cell["approved"] = approved[(r.item_code, req.farm)]

	out = []
	for it in sorted(items.values(), key=lambda i: i["item_name"].lower()):
		cells = it["by_farm"].values()
		it["total_requested"] = sum(c["requested"] for c in cells)
		has_approved = any(c["approved"] is not None for c in cells)
		it["total_approved"] = sum(c["approved"] or 0.0 for c in cells) if has_approved else None
		it["requested_value"] = round(it["total_requested"] * it["rate"], 2)
		it["approved_value"] = (
			round(it["total_approved"] * it["rate"], 2) if it["total_approved"] is not None else None
		)
		out.append(it)
	return {
		"cycle": cycle,
		"currency": frappe.db.get_value("Company", company, "default_currency") or "KES",
		"farms": [{"farm": r.farm, "status": r.status, "requirement": r.name} for r in reqs],
		"items": out,
	}


# ───────────────────────── the planner's farm list + insights ────────────────


@frappe.whitelist()
@site_capabilities.requires("procurement")
def my_farms(crop: str | None = None, cycle: str | None = None) -> dict:
	"""Farms the picker may offer: the caller's visible farms for this crop, and — when a
	cycle is given — only that cycle's company's, since a cycle is one company's."""
	_ensure_creator()
	farms = visible_farms(crop)
	if farms is None:
		farms = set(frappe.get_all("Farm", pluck="name"))
	if cycle:
		company = assert_cycle_access(cycle, crop)
		farms = {f for f in farms if _counted_farm_ok(f, company)}
	return {"farms": sorted(farms)}


INSIGHT_WEEKS = 8


@frappe.whitelist()
@site_capabilities.requires("procurement")
def insights(farm: str, item_codes, cycle: str | None = None, weeks: int = INSIGHT_WEEKS) -> dict:
	"""What a planner wants to know when they add a chemical: on hand, recent use, what
	the farm was approved last cycle, what it is owed, and the going rate.

	Batched per farm and item list. Consumption is the commit's definition
	(``_consumed``: issues and tank-mix manufacture, not transfers) over the last
	`weeks` weeks, across the farm's stores and CSUs. "Last approved" is the farm's
	allocated share in the most recent published cycle of the farm's company other than
	this one. The rate is per the item's stock UOM.
	"""
	from datetime import timedelta

	from upande_scp.serverscripts.common import stores as farm_stores
	from upande_scp.serverscripts.finance import accounts as acc

	_ensure_creator()
	assert_farm_scope(farm)
	if isinstance(item_codes, str):
		item_codes = json.loads(item_codes or "[]")
	codes = sorted({c for c in item_codes or [] if c})
	company = _farm_company(farm)
	end = getdate(nowdate())
	start = end - timedelta(weeks=int(weeks or INSIGHT_WEEKS))
	if not codes:
		return {"farm": farm, "weeks": int(weeks), "currency": None, "items": {}}

	whs = sorted(set(farm_stores.farm_stores(farm, "chemical") + farm_stores.farm_stores(farm, "foliar")))
	on_hand: dict[str, float] = {}
	if whs:
		for r in frappe.db.sql(
			"""SELECT item_code, SUM(actual_qty) q FROM `tabBin`
			   WHERE warehouse IN %s AND item_code IN %s GROUP BY item_code""",
			(tuple(whs), tuple(codes)),
			as_dict=True,
		):
			on_hand[r.item_code] = flt(r.q)
	used = _consumed(_farm_consumption_warehouses(farm), codes, start, end)

	last: dict[str, dict] = {}
	if company:
		rows = frappe.db.sql(
			"""SELECT a.item_code, a.allocated_qty, a.uom, c.name cycle
			   FROM `tabChemical Procurement Allocation` a
			   JOIN `tabChemical Procurement Cycle` c ON c.name = a.parent
			   WHERE c.company = %s AND c.is_practice = 0
			     AND c.status IN ('Allocated', 'Transferred', 'Closed')
			     AND a.farm = %s AND a.item_code IN %s AND c.name != %s
			   ORDER BY c.period_start DESC, c.creation DESC""",
			(company, farm, tuple(codes), cycle or ""),
			as_dict=True,
		)
		for r in rows:
			last.setdefault(r.item_code, {"qty": flt(r.allocated_qty), "cycle": r.cycle, "uom": r.uom})

	out = {}
	for code in codes:
		rate = acc.resolve_rate(code, company) if company else {"rate": 0.0, "source": None}
		out[code] = {
			"on_hand": on_hand.get(code, 0.0),
			"consumed": used.get(code, 0.0),
			"last_approved": last.get(code, {}).get("qty"),
			"last_cycle": last.get(code, {}).get("cycle"),
			"credit": credits_for(code).get(farm, 0.0),
			"rate": flt(rate.get("rate")),
			"rate_source": rate.get("source"),
			"uom": frappe.db.get_value("Item", code, "stock_uom"),
		}
	currency = frappe.db.get_value("Company", company, "default_currency") if company else None
	return {"farm": farm, "weeks": int(weeks or INSIGHT_WEEKS), "currency": currency or "KES", "items": out}


# ───────────────────────── ending a practice run ─────────────────────────────


def _delete_practice(cycle: str) -> dict:
	"""Delete one practice cycle and everything tied to it. Caller checks it is practice."""
	deleted: dict[str, int] = {}
	linked = [(CYCLE, cycle)]
	children = {dt: frappe.get_all(dt, filters={"cycle": cycle}, pluck="name") for dt in (REQUIREMENT, AMENDMENT, CHANGE)}
	for dt, names in children.items():
		linked += [(dt, n) for n in names]
	# Notices about the cycle or any of its records (each is linked to the record it names).
	# Collected first: deleting a document also drops notices linked to it.
	logs = set()
	for dt, n in linked:
		logs |= set(frappe.get_all(
			"Notification Log", filters={"document_type": dt, "document_name": n}, pluck="name",
		))
	if logs:
		frappe.db.delete("Notification Log", {"name": ("in", list(logs))})
	deleted["Notification Log"] = len(logs)
	for dt, names in children.items():
		for n in names:
			frappe.delete_doc(dt, n, force=True, ignore_permissions=True, delete_permanently=True)
		deleted[dt] = len(names)
	frappe.delete_doc(CYCLE, cycle, force=True, ignore_permissions=True, delete_permanently=True)
	deleted[CYCLE] = 1
	return deleted


@frappe.whitelist()
@site_capabilities.requires("procurement")
def end_practice(cycle: str) -> dict:
	"""Delete a practice cycle and every record tied to it. Refused on a real cycle."""
	_assert_gm("end a practice run")
	assert_cycle_access(cycle)
	doc = frappe.get_doc(CYCLE, cycle)
	_assert_practice(doc, "Ending a practice run")
	deleted = _delete_practice(cycle)
	frappe.db.commit()
	return {"deleted": deleted}


def purge_stale_practice_cycles() -> int:
	"""Daily: delete practice cycles not modified for PRACTICE_DAYS days. Returns how many."""
	from frappe.utils import add_days

	cutoff = add_days(now_datetime(), -PRACTICE_DAYS)
	stale = [
		name for name in frappe.get_all(
			CYCLE, filters={"is_practice": 1, "modified": ("<", cutoff)}, pluck="name",
		)
		# A practice run where planners are still editing is not stale.
		if not frappe.db.exists(
			"Chemical Purchase Requirement", {"cycle": name, "modified": (">=", cutoff)}
		)
	]
	for name in stale:
		_delete_practice(name)
	if stale:
		frappe.db.commit()
	return len(stale)
