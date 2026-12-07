"""Biological duties: what an applicator does in the field, and the Biological Applicators page.

After a request is approved and its stock transferred into the greenhouse, each applicator has
a Biological Duty. The scout app lists them (`get_my_biological_duties`), the applicator scans the
duty's QR, and `issue_biological_duty` issues the stock out of the greenhouse warehouse as a
Biological Release with the applicator as the one who issued it. Offline replay is safe: a repeated
`client_id` returns the first release.

Both mobile endpoints answer in `frappe.response["data"]`, the envelope the handset reads.
"""

from __future__ import annotations

import frappe
from frappe.utils import add_days, flt, get_datetime, getdate, now_datetime

from upande_scp.serverscripts.common import site_capabilities
from upande_scp.serverscripts.common.timezone import to_site_naive
from upande_scp.serverscripts.biologicals import bio_request as BR

DUTY_FIELDS = ["name", "request", "greenhouse", "warehouse", "applicator", "predator", "stage", "item", "item_name",
               "quantity", "uom", "batch_no", "planned_date", "status", "notes", "release", "issued_at", "on_time",
               "farm"]
RECENT_DAYS = 7


def _out(payload, http=None):
	# Always HTTP 200: the outcome is `status` in the body, so the offline queue decides
	# retry vs drop from that and not from a transport code.
	frappe.response["data"] = payload
	return payload


def _result(status, message, release=None, http=None):
	return _out({"status": status, "message": message, "release": release}, http)


def shape_duty(d, request_notes=None) -> dict:
	return {"duty": d["name"], "request": d["request"], "greenhouse": d["greenhouse"], "warehouse": d["warehouse"],
	        "predator": d["predator"], "stage": d.get("stage") or None, "item": d["item"],
	        "item_name": d.get("item_name") or d["item"], "quantity": flt(d["quantity"]), "uom": d.get("uom") or "",
	        "batch_no": d.get("batch_no") or None, "planned_date": str(d["planned_date"])[:10],
	        "status": d["status"], "qr": d["name"], "notes": d.get("notes") or request_notes or None}


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def get_my_biological_duties():
	"""The logged-in applicator's Scheduled duties, and those Issued in the last 7 days."""
	emp = BR._employee()
	if not emp:
		return _out([])
	since = add_days(now_datetime(), -RECENT_DAYS)
	rows = frappe.get_all("Biological Duty", filters={"applicator": emp, "status": ["in", ["Scheduled", "Issued"]]},
	                      fields=DUTY_FIELDS, order_by="planned_date asc, name asc", limit_page_length=0)
	rows = [r for r in rows if r.status == "Scheduled" or (r.issued_at and get_datetime(r.issued_at) >= since)]
	return _out([shape_duty(r) for r in rows])


def scanned_matches(duty, scanned) -> bool:
	"""The QR is the duty's name; the transfer Stock Entry's name is accepted too."""
	s = (scanned or "").strip()
	if not s:
		return False
	if s == duty.name:
		return True
	entry = frappe.db.get_value("Biological Request", duty.request, "transfer_entry")
	return bool(entry) and s == entry


def is_on_time(issued_at, planned_date) -> bool:
	return getdate(issued_at) <= getdate(planned_date)


def mark_issued(release) -> None:
	duty = frappe.get_doc("Biological Duty", release.duty)
	moment = get_datetime(release.released_at)
	duty.db_set({"status": "Issued", "release": release.name, "issued_at": moment,
	             "on_time": 1 if is_on_time(moment, duty.planned_date) else 0}, update_modified=False)
	open_left = frappe.db.count("Biological Duty", {"request": duty.request, "status": "Scheduled"})
	if not open_left:
		frappe.db.set_value("Biological Request", duty.request, "status", "Issued", update_modified=False)


def mark_scheduled(release) -> None:
	duty = frappe.get_doc("Biological Duty", release.duty)
	duty.db_set({"status": "Scheduled", "release": None, "issued_at": None, "on_time": 0}, update_modified=False)
	if frappe.db.get_value("Biological Request", duty.request, "status") == "Issued":
		frappe.db.set_value("Biological Request", duty.request, "status", "Transferred", update_modified=False)


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def issue_biological_duty(duty=None, scanned=None, client_id=None, issued_at=None, quantity=None):
	"""Issue a duty's stock out of the greenhouse warehouse after the QR scan.
	Idempotent on `client_id` (the offline queue may replay it)."""
	try:
		if client_id:
			have = frappe.db.get_value("Biological Release", {"client_id": client_id}, "name")
			if have:
				return _result("duplicate", "This issue was already recorded.", have)
		if not duty or not frappe.db.exists("Biological Duty", duty):
			return _result("error", "This duty does not exist.", http=404)
		d = frappe.get_doc("Biological Duty", duty)
		emp = BR._employee()
		if not (BR.is_manager() or (emp and emp == d.applicator)):
			return _result("error", "This duty is assigned to someone else.", http=403)
		if d.status == "Issued":
			return _result("duplicate", "This duty was already issued.", d.release)
		if d.status != "Scheduled":
			return _result("error", f"This duty is {d.status}.", http=409)
		if not scanned_matches(d, scanned):
			return _result("error", "The scanned code does not match this duty.", http=400)
		qty = flt(quantity) if quantity not in (None, "") else flt(d.quantity)
		if qty <= 0 or qty > flt(d.quantity) + 1e-9:
			return _result("error", f"Quantity must be more than zero and at most {flt(d.quantity):g}.", http=400)
		moment = to_site_naive(issued_at) or now_datetime()
		rel = frappe.get_doc({
			"doctype": "Biological Release", "greenhouse": d.greenhouse, "predator": d.predator, "stage": d.stage or None,
			"quantity": qty, "uom": d.uom or None, "released_at": moment, "client_id": client_id or None,
			"item": d.item, "batch_no": d.batch_no or None, "store": d.warehouse, "released_by": d.applicator,
			"request": d.request, "duty": d.name, "notes": d.notes})
		rel.flags.ignore_permissions = True
		frappe.db.savepoint("bio_duty_issue")
		try:
			rel.insert()
			rel.submit()
		except Exception:
			frappe.db.rollback(save_point="bio_duty_issue")
			raise
		return _result("success", "Issued.", rel.name)
	except Exception as e:
		expected = isinstance(e, frappe.ValidationError)
		if not expected:
			frappe.log_error(frappe.get_traceback(), "issue_biological_duty")
		return _result("error", frappe.utils.strip_html(str(e)) if expected else "Could not issue this duty.")


# --- Biological Applicators page ------------------------------------------------------

def applicator_kpis(duties, today=None) -> dict:
	"""Pure: totals and one row per applicator from duty dicts
	({applicator, applicator_name, status, planned_date, on_time, quantity, greenhouse, farm, issued_at}).

	``assigned`` = ``issued`` + ``pending`` + ``overdue``: a Scheduled duty is pending until its
	planned day has passed, overdue after. "Places" are the duty's warehouse (greenhouse for bed
	crops, block for tree and hexa crops), counted once issued."""
	today = getdate(today) if today else getdate()
	per: dict = {}
	for d in duties:
		if d["status"] == "Cancelled":
			continue
		r = per.setdefault(d["applicator"], {"employee": d["applicator"], "employee_name": d.get("applicator_name") or d["applicator"],
		                                     "assigned": 0, "issued": 0, "pending": 0, "on_time": 0, "overdue": 0,
		                                     "quantity": 0.0, "last_activity": None, "farms": set(), "_places": {}})
		r["assigned"] += 1
		if d.get("farm"):
			r["farms"].add(d["farm"])
		if d["status"] == "Issued":
			r["issued"] += 1
			r["on_time"] += 1 if d.get("on_time") else 0
			r["quantity"] += flt(d["quantity"])
			p = r["_places"].setdefault(d["greenhouse"], {"place": d["greenhouse"], "issued": 0, "quantity": 0.0})
			p["issued"] += 1
			p["quantity"] += flt(d["quantity"])
			when = str(d["issued_at"])[:19] if d.get("issued_at") else None
			if when and (not r["last_activity"] or when > r["last_activity"]):
				r["last_activity"] = when
		elif getdate(d["planned_date"]) < today:
			r["overdue"] += 1
		else:
			r["pending"] += 1
	rows = []
	for r in per.values():
		places = sorted(r.pop("_places").values(), key=lambda p: (-p["issued"], p["place"]))
		for p in places:
			p["quantity"] = round(p["quantity"], 3)
		r["place_list"] = places
		r["places"] = len(places)
		r["farms"] = sorted(r["farms"])
		r["quantity"] = round(r["quantity"], 3)
		r["on_time_pct"] = round(100.0 * r["on_time"] / r["issued"]) if r["issued"] else None
		rows.append(r)
	rows.sort(key=lambda r: (-r["issued"], -(r["on_time_pct"] or 0), r["employee_name"]))
	for rank, r in enumerate((r for r in rows if r["issued"]), 1):
		r["rank"] = rank
	for r in rows:
		r.setdefault("rank", None)
	live = [d for d in duties if d["status"] != "Cancelled"]
	issued = [d for d in live if d["status"] == "Issued"]
	scheduled = [d for d in live if d["status"] == "Scheduled"]
	overdue = sum(1 for d in scheduled if getdate(d["planned_date"]) < today)
	moments = [str(d["issued_at"])[:19] for d in issued if d.get("issued_at")]
	return {
		"assigned": len(live), "issued": len(issued), "pending": len(scheduled) - overdue, "overdue": overdue,
		"on_time": sum(1 for d in issued if d.get("on_time")),
		"on_time_pct": round(100.0 * sum(1 for d in issued if d.get("on_time")) / len(issued)) if issued else None,
		"quantity": round(sum(flt(d["quantity"]) for d in issued), 3),
		"places": len({d["greenhouse"] for d in issued}), "applicators": len(per),
		"last_activity": max(moments) if moments else None}, rows


@frappe.whitelist()
@site_capabilities.requires("biologicals")
def get_applicators(crop="Rose", farm=None, from_date=None, to_date=None):
	"""KPIs and a row per applicator for duties planned in the range (default: the last 30 days)."""
	sc = BR.scope(crop=crop)
	to_date = to_date or str(getdate())
	from_date = from_date or str(add_days(getdate(to_date), -29))
	filters = {"planned_date": ["between", [from_date, to_date]]}
	from upande_scp.serverscripts.common.place_filter import parse_names
	want = [f for f in parse_names(farm) if sc["farms"] is None or f in sc["farms"]]
	if want:
		filters["farm"] = want[0] if len(want) == 1 else ["in", want]
	elif sc["farms"] is not None:
		filters["farm"] = ["in", sorted(sc["farms"]) or [""]]
	duties = frappe.get_all("Biological Duty", filters=filters,
	                        fields=DUTY_FIELDS + ["applicator_name"], order_by="planned_date desc, name desc",
	                        limit_page_length=0)
	kpis, rows = applicator_kpis(duties)
	images = {r.name: r.image for r in frappe.get_all("Employee", filters={"name": ["in", [r["employee"] for r in rows] or [""]]},
	                                                  fields=["name", "image"], limit_page_length=0)}
	for r in rows:
		r["image"] = images.get(r["employee"]) or ""
	return {"from_date": from_date, "to_date": to_date, "kpis": kpis, "rows": rows,
	        "duties": [shape_duty(d) | {"applicator": d["applicator"], "farm": d.get("farm"), "applicator_name": d.get("applicator_name"),
	                                    "issued_at": str(d.issued_at)[:19] if d.issued_at else None,
	                                    "on_time": bool(d.on_time)} for d in duties[:300]],
	        "farms": sorted(sc["farms"]) if sc["farms"] is not None else None}
