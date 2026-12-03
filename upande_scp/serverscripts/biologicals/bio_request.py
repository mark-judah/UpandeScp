"""Biological requests: planning predators into a greenhouse, and the approval that moves the stock.

The flow, beside the spray plan (and kept apart from it: a request is not a Work Order):

1. A spray plan creator picks biologicals from the biological Item Groups (the same picker
   flow as spray products) for a greenhouse, names the biological applicators (Employees,
   in most cases scouts) and a planned date. Where the system has marked a hot spot or an
   area of prevalence for a pest, `suggestions` offers the predators that target it.
2. An approver (farm approver, general manager) approves. Approval posts a **Material
   Transfer** from the farm's chemical store into the greenhouse (or block) warehouse and
   writes one **Biological Duty** per item and applicator.
3. Each applicator scans the duty's QR on the phone (`duties.issue_biological_duty`), which
   issues the stock OUT of that warehouse as a Biological Release.

Warnings use the kill-rate table (`Active Ingredient Predator Impact`), see `release.py`.
Everything here is behind the `biologicals` site capability.
"""

from __future__ import annotations

import json

import frappe
from frappe.utils import add_days, flt, get_datetime, getdate, now_datetime, nowdate

from upande_scp.serverscripts.common import crop_catalog, crop_scope, site_capabilities, stores
from upande_scp.serverscripts.common import crop_protection as cp

MANAGER_ROLES = ("SCP General Manager", "System Manager", "SCP CEO")
CREATOR_ROLE = "SCP Spray Plan Creator"
APPROVER_ROLE = "SCP Spray Plan Approver"
SUPERVISOR_ROLE = "SCP Spray Supervisor"
#: role -> the Farm roster that scopes it.
ROSTERS = {CREATOR_ROLE: "spray_plan_creators", APPROVER_ROLE: "spray_plan_approvers",
           SUPERVISOR_ROLE: "spray_supervisors"}
OPEN_STATES = ("Pending Approval", "Approved", "Transferred")
ROSE = ("rose", "roses")
SCOUT_ROLE = "SCP Scout"


def _list(v):
	if v is None or v == "":
		return []
	return frappe.parse_json(v) if isinstance(v, str) else list(v)


def _roles(user=None):
	user = user or frappe.session.user
	return set(frappe.get_roles(user)), user


def is_manager(user=None) -> bool:
	roles, user = _roles(user)
	return user == "Administrator" or bool(roles & set(MANAGER_ROLES))


def scope(user=None, crop=None) -> dict:
	"""{"manager": bool, "farms": set | None (every farm)}. Refuses anyone without a role."""
	roles, user = _roles(user)
	crop = crop_catalog.resolve_crop(crop, user) if crop else None
	if is_manager(user):
		return {"manager": True, "farms": crop_scope.visible_farms(None, crop, user)}
	rosters = tuple(f for r, f in ROSTERS.items() if r in roles)
	if rosters:
		return {"manager": False, "farms": crop_scope.visible_farms(rosters, crop, user)}
	frappe.throw("You do not have access to biological requests.", frappe.PermissionError)


def _farm_ok(sc, farm) -> bool:
	return sc["farms"] is None or farm in sc["farms"]


def _employee(user=None):
	return frappe.db.get_value("Employee", {"user_id": user or frappe.session.user, "status": "Active"}, "name")


def can_create(farm, user=None) -> bool:
	roles, user = _roles(user)
	if is_manager(user):
		return True
	if CREATOR_ROLE not in roles:
		return False
	return bool(frappe.db.exists("Farm Spray Plan Creator", {"parent": farm, "parenttype": "Farm", "user": user}))


def can_approve(farm, user=None) -> bool:
	roles, user = _roles(user)
	if is_manager(user):
		return True
	if APPROVER_ROLE not in roles:
		return False
	return bool(frappe.db.exists("Farm Spray Plan Approver", {"parent": farm, "parenttype": "Farm", "user": user}))


# --- picker and config -------------------------------------------------------

def predator_for_item(item):
	return frappe.db.get_value("Predator", {"item": item}, "name")


def biological_items(q=None, limit=50, store=None) -> list[dict]:
	"""Items in the biological Item Groups, the way `list_chemical_items` serves spray products."""
	groups = cp.biological_groups()
	if not groups:
		return []
	or_filters = [["Item", "item_name", "like", f"%{q}%"], ["Item", "name", "like", f"%{q}%"]] if q else None
	rows = frappe.get_all("Item", filters=[["Item", "disabled", "=", 0], ["Item", "item_group", "in", groups]],
	                      or_filters=or_filters, fields=["name", "item_name", "stock_uom", "item_group"],
	                      order_by="item_name asc", limit_page_length=int(limit) or 50)
	out = []
	for r in rows:
		pred = predator_for_item(r.name)
		stages = frappe.get_all("Predator Stages", filters={"parent": pred, "parenttype": "Predator"},
		                        pluck="stage", order_by="idx asc") if pred else []
		bal = None
		if store:
			bal = flt(frappe.db.get_value("Bin", {"item_code": r.name, "warehouse": store}, "actual_qty"))
		out.append({"item_code": r.name, "item_name": r.item_name, "stock_uom": r.stock_uom, "item_group": r.item_group,
		            "predator": pred, "stages": stages, "uoms": cp.item_uom_options(r.name), "balance": bal})
	return out


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def list_biological_items(q=None, limit=50, store=None):
	scope()
	return biological_items(q, limit, store or None)


def _houses_for(sc, crop="Rose"):
	houses = crop_catalog.greenhouses_for_crop(crop) or []
	rows = frappe.get_all("Warehouse", filters={"name": ["in", sorted(houses) or [""]], "warehouse_type": "Greenhouse",
	                                            "is_group": 0, "disabled": 0},
	                      fields=["name", "custom_farm"], order_by="name asc")
	return [r for r in rows if r.custom_farm and _farm_ok(sc, r.custom_farm)]


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def get_request_config(crop="Rose"):
	"""What the request dialog offers: greenhouses the user may plan for, each with its store."""
	sc = scope(crop=crop)
	gh = [{"name": r.name, "farm": r.custom_farm, "store": stores.primary_store(r.custom_farm, "chemical"),
	       "can_create": can_create(r.custom_farm), "can_approve": can_approve(r.custom_farm)}
	      for r in _houses_for(sc, crop)]
	return {"greenhouses": gh, "can_create": any(g["can_create"] for g in gh),
	        "can_approve": any(g["can_approve"] for g in gh), "today": nowdate()}


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def search_applicators(q=None, greenhouse=None, limit=40):
	"""Active employees of the greenhouse's company, scouts first."""
	scope()
	company = frappe.db.get_value("Warehouse", greenhouse, "company") if greenhouse else None
	like = f"%{(q or '').strip()}%"
	rows = frappe.db.sql(
		"""select e.name, e.employee_name, e.designation, e.image,
		          (select count(*) from `tabHas Role` hr where hr.parenttype='User' and hr.parent = e.user_id
		            and hr.role = %(role)s) is_scout
		   from `tabEmployee` e
		   where e.status = 'Active' and (%(company)s = '' or e.company = %(company)s)
		     and (e.name like %(like)s or e.employee_name like %(like)s)
		   order by is_scout desc, e.employee_name asc limit %(lim)s""",
		{"role": SCOUT_ROLE, "company": company or "", "like": like, "lim": int(limit)}, as_dict=True)
	return [{"employee": r.name, "employee_name": r.employee_name, "designation": r.designation,
	         "image": r.image, "is_scout": bool(r.is_scout)} for r in rows]


# --- suggestions from hot spots ----------------------------------------------

def predators_for_pest(pest, prey_stage=None) -> list[dict]:
	"""Predators that target `pest`, best efficacy first, with their stock item."""
	rows = frappe.db.sql(
		"""select p.name predator, p.item, t.efficacy, t.prey_stage
		   from `tabPredator Targets` t join `tabPredator` p on p.name = t.parent
		   where t.parenttype = 'Predator' and t.pest = %(pest)s and ifnull(p.item, '') <> ''
		   order by t.efficacy desc, p.name""", {"pest": pest}, as_dict=True)
	out = []
	for r in rows:
		if prey_stage and r.prey_stage and r.prey_stage != prey_stage:
			continue
		item = frappe.db.get_value("Item", r.item, ["item_name", "stock_uom"], as_dict=True) or {}
		out.append({"predator": r.predator, "item": r.item, "item_name": item.get("item_name") or r.item,
		            "uom": item.get("stock_uom"), "efficacy": r.efficacy or "", "prey_stage": r.prey_stage or ""})
	return out


def suggestion_rows(alerts, requested=None) -> list[dict]:
	"""Pure shaping: each pest alert that a predator targets becomes a suggestion."""
	requested = requested or {}
	out = []
	for a in alerts:
		if (a.get("kind") or "").lower() != "pest" or not a.get("observation"):
			continue
		preds = predators_for_pest(a["observation"], a.get("stage"))
		if not preds:
			continue
		asked = [p for p in preds if (a["warehouse"], p["predator"]) in requested]
		out.append({
			"alert": a["name"], "greenhouse": a["warehouse"], "farm": a.get("farm"), "observation": a["observation"],
			"stage": a.get("stage") or "", "alert_type": a.get("alert_type"), "section_label": a.get("section_label") or "",
			"action": a.get("action"), "band": a.get("band"), "value": a.get("value"), "unit": a.get("unit"),
			"predators": preds,
			"requested_on": min((requested[(a["warehouse"], p["predator"])] for p in asked), default=None)})
	return out


def _recently_requested(greenhouses, days=14) -> dict:
	if not greenhouses:
		return {}
	rows = frappe.db.sql(
		"""select r.greenhouse, i.predator, max(r.planned_date) planned
		   from `tabBiological Request` r join `tabBiological Request Item` i on i.parent = r.name
		   where r.greenhouse in %(g)s and r.status in ('Pending Approval', 'Approved', 'Transferred', 'Issued')
		     and r.planned_date >= %(since)s group by r.greenhouse, i.predator""",
		{"g": tuple(greenhouses), "since": add_days(nowdate(), -days)}, as_dict=True)
	return {(r.greenhouse, r.predator): str(r.planned) for r in rows}


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def suggestions(crop="Rose", farm=None, greenhouse=None):
	"""Open pest alerts (greenhouse-wide and hot spots) that a predator targets, so the planner
	can ask for biologicals there in one click."""
	sc = scope(crop=crop)
	from upande_scp.serverscripts.scouting import thresholds_check as T
	alerts = [a for a in T.open_alerts(crop, farm, greenhouse) if _farm_ok(sc, a.get("farm"))]
	return suggestion_rows(alerts, _recently_requested({a["warehouse"] for a in alerts}))


# --- warnings ------------------------------------------------------------------

def request_warnings(greenhouse, rows, when) -> list[str]:
	"""Sprays still harmful to the predators being asked for (with their kill rate)."""
	from upande_scp.serverscripts.biologicals import release as REL
	from upande_scp.serverscripts.spray_compliance import rules as R
	out = []
	for r in rows:
		for h in REL.harmful_sprays(greenhouse, r["predator"], r.get("stage") or None, when):
			out.append(f"{h['product']} ({h['ingredient']}) sprayed on {h['when'][:10]} is {R.CLASS_NAMES[h['cls']]} "
			           f"to {r['predator']}{' (' + r['stage'] + ')' if r.get('stage') else ''}; its residue stays "
			           f"harmful until about {h['harmful_until']}.")
	return out


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def check_request(greenhouse, items, planned_date=None):
	scope()
	rows = [_row(i) for i in _list(items)]
	when = get_datetime(f"{planned_date or nowdate()} 12:00:00")
	return {"warnings": request_warnings(greenhouse, rows, when)}


# --- create / approve -------------------------------------------------------------

def _row(i) -> dict:
	item = i.get("item_code") or i.get("item")
	pred = i.get("predator") or predator_for_item(item)
	if not item or not pred:
		frappe.throw(f"{item or 'This item'} is not linked to a predator. Link it on the Predator first.",
		             title="No predator")
	return {"item": item, "predator": pred, "stage": i.get("stage") or None, "quantity": flt(i.get("quantity")),
	        "uom": i.get("uom") or frappe.db.get_value("Item", item, "stock_uom")}


def _validate_greenhouse(greenhouse, warehouse):
	wh = frappe.db.get_value("Warehouse", greenhouse, ["custom_farm", "warehouse_type"], as_dict=True)
	if not wh or wh.warehouse_type != "Greenhouse" or not wh.custom_farm:
		frappe.throw(f"{greenhouse} is not a greenhouse of a farm.")
	if crop_catalog.crop_for_greenhouse(greenhouse) and (crop_catalog.crop_for_greenhouse(greenhouse) or "").lower() not in ROSE:
		frappe.throw("Biological requests are for roses greenhouses only for now.")
	if warehouse and warehouse != greenhouse:
		t = frappe.db.get_value("Warehouse", warehouse, ["custom_farm", "warehouse_type"], as_dict=True)
		if not t or t.custom_farm != wh.custom_farm or t.warehouse_type not in ("Greenhouse", "Block"):
			frappe.throw(f"{warehouse} is not a greenhouse or block of {wh.custom_farm}.")
	return wh.custom_farm


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def create_request(greenhouse, planned_date, items, applicators, warehouse=None, reason=None, alert=None):
	"""Raise a request for approval. `items` = [{item_code, quantity, uom?, stage?}],
	`applicators` = [employee]. Returns the name and the warnings (the request still goes ahead)."""
	farm = _validate_greenhouse(greenhouse, warehouse)
	if not can_create(farm):
		frappe.throw(f"You cannot plan biologicals for farm {farm}.", frappe.PermissionError)
	rows = [_row(i) for i in _list(items)]
	people = list(dict.fromkeys(e for e in _list(applicators) if e))
	if not rows:
		frappe.throw("Pick at least one biological.")
	if not people:
		frappe.throw("Add at least one applicator.")
	for r in rows:
		if r["quantity"] <= 0:
			frappe.throw(f"Enter a quantity for {r['item']}.")
		if r["stage"]:
			stages = frappe.get_all("Predator Stages", filters={"parent": r["predator"]}, pluck="stage")
			if stages and r["stage"] not in stages:
				frappe.throw(f"{r['predator']} has no stage {r['stage']}. Pick one of: {', '.join(stages)}.")
	for e in people:
		if frappe.db.get_value("Employee", e, "status") != "Active":
			frappe.throw(f"{e} is not an active employee.")
	if getdate(planned_date) < getdate(nowdate()):
		frappe.throw("The planned date is in the past.")
	store = stores.primary_store(farm, "chemical")
	if not store:
		frappe.throw(f"Farm {farm} has no store mapped. Set its chemical store on the Farm.", title="No store")
	doc = frappe.get_doc({
		"doctype": "Biological Request", "greenhouse": greenhouse, "warehouse": warehouse or greenhouse,
		"planned_date": planned_date, "requested_by": frappe.session.user, "reason": reason, "alert": alert or None,
		"source_store": store, "status": "Pending Approval", "farm": farm,
		"crop": crop_catalog.crop_for_greenhouse(greenhouse) or "",
		"items": [{"predator": r["predator"], "stage": r["stage"], "item": r["item"], "quantity": r["quantity"],
		           "uom": r["uom"]} for r in rows],
		"applicators": [{"employee": e} for e in people]})
	doc.flags.ignore_permissions = True
	doc.insert()
	return {"name": doc.name, "warnings": request_warnings(greenhouse, rows, f"{planned_date} 12:00:00")}


def _pick_batch(item, store, need):
	"""The batch of `item` in `store` that holds `need` (soonest expiry first); None for an item
	without batches. A zero-valued batch is never offered, no override."""
	if not frappe.db.get_value("Item", item, "has_batch_no"):
		return None
	from upande_scp.serverscripts.store.batch_stock import available_in_store
	batches = available_in_store([(item, store)]).get((item, store), [])
	ok = [b for b in batches if not b["zero_valued"] and b["qty"] >= need]
	if not ok:
		if any(b["zero_valued"] for b in batches):
			frappe.throw(f"{item} in {store} is valued at zero, and a zero-valued batch is never issued. "
			             "Ask the store to receive it with a rate, then approve again.", title="Stock has no value")
		frappe.throw(f"No batch of {item} in {store} holds {need:g}. Receive stock into the store first.",
		             title="Not enough stock")
	ok.sort(key=lambda b: (b["expiry_date"] or get_datetime("2999-12-31").date(), str(b["created"])))
	return ok[0]["batch_no"]


def _factor(item, uom, stock_uom):
	if uom == stock_uom:
		return 1.0
	f = frappe.db.get_value("UOM Conversion Detail", {"parent": item, "uom": uom}, "conversion_factor")
	if not f:
		frappe.throw(f"{item} has no conversion from {uom} to {stock_uom}. Add it on the Item.")
	return flt(f)


def split_quantity(qty, parts) -> list[float]:
	"""Share `qty` between `parts` applicators: whole units stay whole (5 over 2 = 3 and 2)."""
	qty = flt(qty)
	if parts <= 1:
		return [qty]
	if qty == int(qty):
		base, extra = divmod(int(qty), parts)
		return [float(base + (1 if i < extra else 0)) for i in range(parts)]
	share = round(qty / parts, 3)
	out = [share] * parts
	out[-1] = round(qty - share * (parts - 1), 3)
	return out


def _post_transfer(req) -> str:
	from upande_scp.serverscripts.finance import accounts, cost_centres
	company = frappe.db.get_value("Warehouse", req.source_store, "company")
	rows = []
	for r in req.items:
		stock_uom = frappe.db.get_value("Item", r.item, "stock_uom")
		factor = _factor(r.item, r.uom or stock_uom, stock_uom)
		need = flt(r.quantity) * factor
		have = flt(frappe.db.get_value("Bin", {"item_code": r.item, "warehouse": req.source_store}, "actual_qty"))
		if have < need:
			frappe.throw(f"{req.source_store} holds {have:g} {stock_uom} of {r.item}; this request needs {need:g}.",
			             title="Not enough stock")
		batch = _pick_batch(r.item, req.source_store, need)
		r.batch_no = batch
		row = {"item_code": r.item, "qty": flt(r.quantity), "uom": r.uom or stock_uom, "stock_uom": stock_uom,
		       "conversion_factor": factor, "s_warehouse": req.source_store, "t_warehouse": req.warehouse}
		if batch:
			row.update(batch_no=batch, use_serial_batch_fields=1)
		rows.append(row)
	se = frappe.get_doc({
		"doctype": "Stock Entry", "stock_entry_type": "Material Transfer", "purpose": "Material Transfer",
		"company": company, "posting_date": nowdate(), "from_warehouse": req.source_store,
		"to_warehouse": req.warehouse, "farm": req.farm,
		"remarks": f"Biological request {req.name}: biologicals into {req.warehouse}", "items": rows})
	se.flags.ignore_permissions = True
	se.insert()
	for r in se.items:
		if flt(r.basic_rate) <= 0:
			frappe.throw(f"{r.item_code} in {req.source_store} has no value (rate 0), and a zero-valued item is never "
			             "transferred. Ask the store to receive it with a rate, then approve again.",
			             title="Stock has no value")
	se.submit()
	return se.name


def make_duties(req) -> list[str]:
	"""One duty per item and applicator; the item's quantity is shared between the applicators."""
	people = [a.employee for a in req.applicators]
	names = []
	for r in req.items:
		for emp, qty in zip(people, split_quantity(r.quantity, len(people))):
			if qty <= 0:
				continue
			d = frappe.get_doc({"doctype": "Biological Duty", "request": req.name, "greenhouse": req.greenhouse,
			                    "warehouse": req.warehouse, "farm": req.farm, "applicator": emp,
			                    "planned_date": req.planned_date, "status": "Scheduled", "predator": r.predator,
			                    "stage": r.stage, "item": r.item, "quantity": qty, "uom": r.uom, "batch_no": r.batch_no,
			                    "notes": req.reason})
			d.flags.ignore_permissions = True
			d.insert()
			names.append(d.name)
	return names


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def approve_request(name):
	"""Approve: transfer the stock from the store to the greenhouse and schedule the duties."""
	req = frappe.get_doc("Biological Request", name)
	if not can_approve(req.farm):
		frappe.throw(f"You cannot approve biologicals for farm {req.farm}.", frappe.PermissionError)
	if req.status != "Pending Approval":
		frappe.throw(f"This request is {req.status}; only a request awaiting approval can be approved.")
	frappe.db.savepoint("bio_approve")
	try:
		entry = _post_transfer(req)
		req.transfer_entry = entry
		req.status = "Transferred"
		req.approved_by = frappe.session.user
		req.approved_on = now_datetime()
		req.flags.ignore_permissions = True
		req.save()
		duties = make_duties(req)
	except Exception:
		frappe.db.rollback(save_point="bio_approve")
		raise
	return {"name": req.name, "status": req.status, "transfer_entry": entry, "duties": duties}


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def reject_request(name, reason=None):
	req = frappe.get_doc("Biological Request", name)
	if not can_approve(req.farm):
		frappe.throw(f"You cannot decide biologicals for farm {req.farm}.", frappe.PermissionError)
	if req.status != "Pending Approval":
		frappe.throw(f"This request is {req.status}.")
	req.db_set({"status": "Rejected", "rejected_reason": reason or "", "approved_by": frappe.session.user,
	            "approved_on": now_datetime()})
	return {"name": name, "status": "Rejected"}


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def cancel_request(name):
	"""The creator (or an approver) withdraws a request that is still awaiting approval."""
	req = frappe.get_doc("Biological Request", name)
	if not (can_create(req.farm) or can_approve(req.farm)):
		frappe.throw("You cannot cancel this request.", frappe.PermissionError)
	if req.status != "Pending Approval":
		frappe.throw(f"This request is {req.status} and can no longer be cancelled.")
	req.db_set("status", "Cancelled")
	return {"name": name, "status": "Cancelled"}


# --- reading -----------------------------------------------------------------------

def _shape(req_rows) -> list[dict]:
	names = [r.name for r in req_rows]
	items, people, duties = {}, {}, {}
	if names:
		for r in frappe.get_all("Biological Request Item", filters={"parent": ["in", names]},
		                        fields=["parent", "predator", "stage", "item", "item_name", "quantity", "uom", "batch_no"],
		                        order_by="idx asc", limit_page_length=0):
			items.setdefault(r.parent, []).append(r)
		for r in frappe.get_all("Biological Request Applicator", filters={"parent": ["in", names]},
		                        fields=["parent", "employee", "employee_name"], order_by="idx asc", limit_page_length=0):
			people.setdefault(r.parent, []).append(r)
		for r in frappe.get_all("Biological Duty", filters={"request": ["in", names]},
		                        fields=["request", "status"], limit_page_length=0):
			duties.setdefault(r.request, []).append(r.status)
	out = []
	for r in req_rows:
		d = duties.get(r.name, [])
		out.append({**r, "items": items.get(r.name, []), "applicators": people.get(r.name, []),
		            "duties": len(d), "duties_issued": d.count("Issued")})
	return out


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def list_requests(crop="Rose", status=None, farm=None, with_warnings=0):
	"""Requests on the user's farms, newest first. `with_warnings` adds the kill-rate warnings
	to the ones awaiting approval (the approval view)."""
	sc = scope(crop=crop)
	filters = {}
	if status:
		filters["status"] = ["in", [s for s in str(status).split(",") if s]]
	if farm:
		filters["farm"] = farm
	elif sc["farms"] is not None:
		filters["farm"] = ["in", sorted(sc["farms"]) or [""]]
	rows = frappe.get_all("Biological Request", filters=filters,
	                      fields=["name", "greenhouse", "warehouse", "farm", "status", "planned_date", "requested_by",
	                              "reason", "alert", "source_store", "approved_by", "approved_on", "transfer_entry",
	                              "rejected_reason", "creation"],
	                      order_by="creation desc", limit_page_length=200)
	out = _shape(rows)
	for r in out:
		r["can_approve"] = can_approve(r["farm"])
		r["can_cancel"] = can_create(r["farm"]) or r["can_approve"]
		if int(with_warnings or 0) and r["status"] == "Pending Approval":
			r["warnings"] = request_warnings(r["greenhouse"], r["items"], f"{r['planned_date']} 12:00:00")
	return out
