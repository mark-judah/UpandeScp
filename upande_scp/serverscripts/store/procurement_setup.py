"""Where procurement receives stock: the per-company general-store setting.

One row per company in `Scouting and Crop Protection Settings` → Procurement stores. A company with
no row is "not set up"; the cycle refuses to start there. Reads are cheap and unwhitelisted so the
cycle code can use them; the whitelisted endpoints serve the Procurement page's setup card.
"""

import frappe

from upande_scp.serverscripts.common import crop_scope, site_capabilities

SETTINGS = "Scouting and Crop Protection Settings"
TABLE = "procurement_stores"
EDIT_ROLES = {"SCP General Manager", "System Manager", "Administrator"}
_FIELDS = (
	"company",
	"single_general_store",
	"chemical_general_store",
	"fertilizer_general_store",
	"cost_center",
)


def _can_edit(user: str | None = None) -> bool:
	return bool(set(frappe.get_roles(user or frappe.session.user)) & EDIT_ROLES)


def _rows() -> list:
	return frappe.get_all(
		"SCP Procurement Store",
		filters={"parenttype": SETTINGS, "parent": SETTINGS, "parentfield": TABLE},
		fields=list(_FIELDS),
		order_by="idx asc",
	)


def store_setup(company: str) -> frappe._dict | None:
	"""The company's row, or None when it has not been set up."""
	for r in _rows():
		if r.company == company:
			return frappe._dict(r)
	return None


def general_store_for(company: str, kind: str = "chemical") -> str | None:
	"""The general store that receives `kind` ("chemical" or "foliar"); None without one."""
	row = store_setup(company)
	if not row or not row.single_general_store:
		return None
	if kind == "foliar":
		return row.fertilizer_general_store or row.chemical_general_store or None
	return row.chemical_general_store or None


def is_configured(company: str) -> bool:
	row = store_setup(company)
	if not row:
		return False
	if not row.single_general_store:
		return True
	return bool(row.chemical_general_store and row.cost_center)


def _summary(company: str) -> dict:
	row = store_setup(company)
	return {
		"company": company,
		"configured": is_configured(company),
		"single_general_store": int(bool(row and row.single_general_store)),
		"chemical_general_store": (row.chemical_general_store if row else None),
		"fertilizer_general_store": (row.fertilizer_general_store if row else None),
		"cost_center": (row.cost_center if row else None),
	}


@frappe.whitelist()
@site_capabilities.requires("procurement")
def get_setup(company: str | None = None) -> dict:
	allowed = crop_scope.allowed_companies()
	names = [c for c in frappe.get_all("Company", pluck="name", order_by="name asc")]
	if allowed is not None:
		names = [c for c in names if c in allowed]
	if company:
		names = [c for c in names if c == company]
	return {
		"companies": [_summary(c) for c in names],
		"can_edit": _can_edit(),
		"allow_multiple_items": bool(
			frappe.db.get_single_value("Buying Settings", "allow_multiple_items")
		),
	}


def _assert_may_see(company: str) -> None:
	allowed = crop_scope.allowed_companies()
	if allowed is not None and company not in allowed:
		frappe.throw(f"You do not have access to {company}.", frappe.PermissionError)


@frappe.whitelist()
@site_capabilities.requires("procurement")
def setup_options(company: str) -> dict:
	_assert_may_see(company)
	whs = frappe.get_all(
		"Warehouse",
		filters={"company": company, "is_group": 0, "disabled": 0},
		fields=["name", "custom_farm as farm"]
		if frappe.db.has_column("Warehouse", "custom_farm")
		else ["name"],
		order_by="name asc",
	)
	ccs = frappe.get_all(
		"Cost Center",
		filters={"company": company, "is_group": 0, "disabled": 0},
		fields=["name"],
		order_by="name asc",
	)
	return {
		"warehouses": [{"name": w.name, "farm": w.get("farm")} for w in whs],
		"cost_centers": [{"name": c.name} for c in ccs],
	}


def _check_warehouse(wh: str | None, company: str, label: str) -> None:
	if not wh:
		return
	d = frappe.db.get_value("Warehouse", wh, ["company", "is_group"], as_dict=True)
	if not d:
		frappe.throw(f"The {label} {wh} does not exist.")
	if d.company != company:
		frappe.throw(f"The {label} {wh} belongs to {d.company}, not {company}. Pick one of {company}'s stores.")
	if d.is_group:
		frappe.throw(f"The {label} {wh} is a group. Pick a store that holds stock.")


@frappe.whitelist()
@site_capabilities.requires("procurement")
def save_setup(
	company: str,
	single_general_store,
	chemical_general_store: str | None = None,
	fertilizer_general_store: str | None = None,
	cost_center: str | None = None,
) -> dict:
	if not _can_edit():
		frappe.throw("Only the SCP General Manager can change the procurement stores.", frappe.PermissionError)
	_assert_may_see(company)
	if not frappe.db.exists("Company", company):
		frappe.throw(f"Company {company} does not exist.")
	if isinstance(single_general_store, str):
		single_general_store = single_general_store.strip().lower() in ("1", "true", "yes")
	single = 1 if single_general_store else 0
	chemical_general_store = chemical_general_store or None
	fertilizer_general_store = fertilizer_general_store or None
	cost_center = cost_center or None

	if single and not chemical_general_store:
		frappe.throw("Choose the chemical general store, or answer No to receive straight into each farm.")
	if single and not cost_center:
		frappe.throw("Choose the cost centre that purchases for the general store book to.")
	_check_warehouse(chemical_general_store, company, "chemical general store")
	_check_warehouse(fertilizer_general_store, company, "fertilizer general store")
	if cost_center:
		cc = frappe.db.get_value("Cost Center", cost_center, ["company", "is_group"], as_dict=True)
		if not cc:
			frappe.throw(f"The cost centre {cost_center} does not exist.")
		if cc.company != company:
			frappe.throw(f"The cost centre {cost_center} belongs to {cc.company}, not {company}.")
		if cc.is_group:
			frappe.throw(f"The cost centre {cost_center} is a group. Pick a cost centre that is not a group.")

	values = {
		"company": company,
		"single_general_store": single,
		"chemical_general_store": chemical_general_store,
		"fertilizer_general_store": fertilizer_general_store,
		"cost_center": cost_center,
	}
	settings = frappe.get_doc(SETTINGS)
	row = next((r for r in settings.get(TABLE) or [] if r.company == company), None)
	if row:
		row.update(values)
	else:
		settings.append(TABLE, values)
	settings.flags.ignore_permissions = True
	settings.save()
	frappe.db.commit()
	return _summary(company)
