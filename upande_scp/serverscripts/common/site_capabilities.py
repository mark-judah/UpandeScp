"""What this site runs: which crops, and which areas of SCP.

One main branch serves every client site, so what a site runs is configuration,
stored on the **Site** tab of Scouting and Crop Protection Settings. It is not
guessed from data (Livestock guessed dairy vs beef from milk records and every new
site came up as beef) and not decided by a branch.

* ``enabled_crops()``  the crops this site runs (canonical ``Crop Scouted`` names).
* ``has(cap)``         is one capability switched on.
* ``as_dict()``        both, as the ``capabilities`` object the web bootstrap and the
                       mobile bootstrap send.
* ``require_capability(cap)`` / ``@requires(cap)``  server enforcement: hiding a page
                       in the UI must not leave its API open.

This is a SITE-wide narrowing. Per-user narrowing (the company a user's employee
belongs to, ``crop_scope``) and data-driven narrowing (``crop_catalog.trap_crops``)
still apply on top: the effective answer for a user is the intersection.

ABSENT MEANS TODAY'S BEHAVIOUR. A Single's unset Check loads as 0, so every
reader goes to ``tabSingles`` directly (the same reason as ``capture_settings``):
no row means on, and an empty crop table means every crop. ``after_migrate``
(``ensure_defaults``) writes the rows once, filling blanks only, so from then on
the stored setting is the truth.

Cached per request on ``frappe.local.flags``; ``clear_cache()`` after a write.
"""

from __future__ import annotations

import functools

import frappe

SETTINGS = "Scouting and Crop Protection Settings"
CROP_TABLE = "SCP Enabled Crop"
CROP_FIELD = "enabled_crops"

#: capability -> (settings field, what it covers).
CAPABILITIES = {
	"traps": ("cap_traps", "Traps"),
	"field_structure": ("cap_field_structure", "Field structure (trees, triads, zones, beds)"),
	"spraying": ("cap_spraying", "Spraying and application plans"),
	"procurement": ("cap_procurement", "Procurement"),
	"finances": ("cap_finances", "Finances"),
	"schedule": ("cap_schedule", "Schedule"),
	"personnel": ("cap_personnel", "Personnel"),
	"biologicals": ("cap_biologicals", "Biologicals"),
}

#: The SPA views each capability owns. The React app keeps the same map
#: (``lib/capabilities.ts``); ``crop_navigation`` uses this one for the desk tiles.
VIEW_CAPABILITY = {
	"traps": "traps",
	"structure": "field_structure",
	"application-plan": "spraying",
	"approvals": "spraying",
	"spraying": "spraying",
	"reentry": "spraying",
	"postponements": "spraying",
	"tank-mixes": "spraying",
	"historical": "spraying",
	"spray-plan-transfers": "spraying",
	"chemical-dashboard": "spraying",
	"chemical-progress": "spraying",
	"labels": "spraying",
	"creator-stock": "spraying",
	"spray-plan-access": "spraying",
	"chemical-loaning": "procurement",
	"procurement": "procurement",
	"finances": "finances",
	"schedule": "schedule",
	"scouts": "personnel",
	"scouting-evaluation": "personnel",
	"sprayers": "personnel",
	"supervisors": "personnel",
	"teams": "personnel",
	"chemicals": "spraying",
	"biologicals": "biologicals",
	"biological-applicators": "biologicals",
}

_CACHE_ATTR = "_scp_site_capabilities"


def clear_cache() -> None:
	frappe.local.flags.pop(_CACHE_ATTR, None)


def _stored() -> dict:
	"""``{"flags": {cap: bool|None}, "crops": [names]}`` straight from the database."""
	cached = frappe.local.flags.get(_CACHE_ATTR)
	if cached is not None:
		return cached

	fields = [f for f, _label in CAPABILITIES.values()]
	rows = frappe.db.sql(
		"SELECT field, value FROM tabSingles WHERE doctype = %s AND field IN %s",
		(SETTINGS, tuple(fields)),
	)
	raw = {field: value for field, value in rows}
	flags = {cap: _as_flag(raw.get(field)) for cap, (field, _l) in CAPABILITIES.items()}

	crops: list[str] = []
	if frappe.db.table_exists(CROP_TABLE):
		crops = frappe.db.sql(
			f"SELECT crop FROM `tab{CROP_TABLE}` WHERE parenttype = %s AND parentfield = %s "
			"AND IFNULL(crop, '') != '' ORDER BY idx",
			(SETTINGS, CROP_FIELD),
			pluck=True,
		)

	out = {"flags": flags, "crops": list(crops)}
	frappe.local.flags[_CACHE_ATTR] = out
	return out


def _as_flag(value):
	"""``None`` when nothing is stored (reads as on), else the stored 0/1."""
	if value is None or value == "":
		return None
	try:
		return bool(int(float(value)))
	except (TypeError, ValueError):
		return None


def resolve_crops(configured, catalog_crops) -> list[str]:
	"""Pure. The enabled crops: the configured ones that the catalog knows (with the
	catalog's spelling), or every catalog crop when none are configured."""
	catalog_crops = [c for c in catalog_crops if c]
	if not configured:
		return sorted(catalog_crops)
	by_lower = {c.lower(): c for c in catalog_crops}
	picked = {by_lower[c.lower()] for c in configured if c and c.lower() in by_lower}
	return sorted(picked)


def enabled_crops() -> list[str]:
	"""Canonical names of the crops this site runs."""
	from upande_scp.serverscripts.common import crop_catalog

	return resolve_crops(_stored()["crops"], crop_catalog.catalog().get("crops", []))


def crop_enabled(crop) -> bool:
	"""Is ``crop`` (a name or a route slug such as ``rose``) run on this site? A blank
	crop is the back-compat "no crop" call and is allowed."""
	name = (crop or "").strip().lower().replace("-", " ")
	if not name:
		return True
	return any(c.lower() == name for c in enabled_crops())


def has(cap: str) -> bool:
	"""Is this capability on? Unset reads on (today's behaviour). An unknown name is a
	programming error and says so: a typo that read as "on" would open a closed area."""
	if cap not in CAPABILITIES:
		raise ValueError(f"{cap!r} is not a site capability; expected one of {', '.join(CAPABILITIES)}")
	value = _stored()["flags"].get(cap)
	return True if value is None else value


def view_enabled(view: str) -> bool:
	"""Is the capability that owns this SPA view on? A view no capability owns is open."""
	cap = VIEW_CAPABILITY.get(view)
	return True if cap is None else has(cap)


def slug(crop: str) -> str:
	return crop.lower().replace(" ", "-")


def as_dict() -> dict:
	"""The ``capabilities`` object: ``crops`` (names), ``crop_slugs`` (route form) and
	``features`` ({capability: bool})."""
	crops = enabled_crops()
	return {
		"crops": crops,
		"crop_slugs": [slug(c) for c in crops],
		"features": {cap: has(cap) for cap in CAPABILITIES},
	}


def require_capability(cap: str, crop=None) -> None:
	"""Refuse the call when the capability (or, with ``crop``, that crop) is off."""
	if not has(cap):
		frappe.throw(
			f"{CAPABILITIES[cap][1]} is not enabled on this site.", frappe.PermissionError
		)
	if crop and not crop_enabled(crop):
		frappe.throw(f"{crop} is not enabled on this site.", frappe.PermissionError)


def assert_crop_enabled(crop) -> None:
	if crop and not crop_enabled(crop):
		frappe.throw(f"{crop} is not enabled on this site.", frappe.PermissionError)


def requires(cap: str):
	"""Decorator form of ``require_capability``. Goes UNDER ``@frappe.whitelist()``."""
	if cap not in CAPABILITIES:
		raise ValueError(f"{cap!r} is not a site capability")

	def deco(fn):
		@functools.wraps(fn)
		def wrapper(*args, **kwargs):
			require_capability(cap)
			return fn(*args, **kwargs)

		return wrapper

	return deco


def ensure_defaults() -> list:
	"""``after_migrate``: write what is missing, never touch what is stored.

	Every capability with no row gets 1 (the site behaves as it did); an empty crop
	table gets every crop the catalog knows. Direct writes, no document save, so
	nothing else on the Single is re-validated or rewritten."""
	if not frappe.db.exists("DocType", SETTINGS):
		return []
	meta = frappe.get_meta(SETTINGS)
	written = []
	present = {
		r[0]
		for r in frappe.db.sql(
			"SELECT field FROM tabSingles WHERE doctype = %s", SETTINGS
		)
	}
	for cap, (field, _l) in CAPABILITIES.items():
		if meta.get_field(field) is None or field in present:
			continue
		frappe.db.set_single_value(SETTINGS, field, 1)
		written.append(field)

	if frappe.db.table_exists(CROP_TABLE) and meta.get_field(CROP_FIELD) is not None:
		have = frappe.db.count(CROP_TABLE, {"parenttype": SETTINGS, "parentfield": CROP_FIELD})
		if not have:
			for idx, crop in enumerate(frappe.get_all("Crop Scouted", pluck="name", order_by="name"), 1):
				frappe.get_doc(
					{
						"doctype": CROP_TABLE,
						"parent": SETTINGS,
						"parenttype": SETTINGS,
						"parentfield": CROP_FIELD,
						"idx": idx,
						"crop": crop,
					}
				).db_insert()
				written.append(f"{CROP_FIELD}:{crop}")
	clear_cache()
	return written


def enable_new_crop(crop: str) -> bool:
	"""A ``Crop Scouted`` just created joins the site's crop list (``after_insert``).

	The rule for crops added after the first migrate: the stored list holds what the site
	runs, and a crop someone unticks stays off; but creating a crop is itself the decision
	to run it, so a new crop is appended (it would otherwise be refused everywhere until
	someone thought to tick it on the Site tab). An empty list already means every crop,
	so nothing is written then. Returns whether a row was added."""
	if not crop or not frappe.db.table_exists(CROP_TABLE):
		return False
	if frappe.get_meta(SETTINGS).get_field(CROP_FIELD) is None:
		return False
	have = frappe.db.sql(
		f"SELECT crop, idx FROM `tab{CROP_TABLE}` WHERE parenttype = %s AND parentfield = %s",
		(SETTINGS, CROP_FIELD),
	)
	if not have or any((c or "").lower() == crop.lower() for c, _i in have):
		return False
	frappe.get_doc(
		{
			"doctype": CROP_TABLE,
			"parent": SETTINGS,
			"parenttype": SETTINGS,
			"parentfield": CROP_FIELD,
			"idx": max(int(i or 0) for _c, i in have) + 1,
			"crop": crop,
		}
	).db_insert()
	frappe.clear_document_cache(SETTINGS, SETTINGS)
	clear_cache()
	return True


def forget_crop(crop: str) -> None:
	"""A ``Crop Scouted`` being deleted leaves the site's crop list (``on_trash``)."""
	if not crop or not frappe.db.table_exists(CROP_TABLE):
		return
	frappe.db.delete(CROP_TABLE, {"parenttype": SETTINGS, "parentfield": CROP_FIELD, "crop": crop})
	frappe.clear_document_cache(SETTINGS, SETTINGS)
	clear_cache()


def after_migrate() -> None:
	ensure_defaults()
