"""Who sees the Biological pages: configured predators, and population for the crop.

The Biological Applicators page (and the Biologicals page) are not for every site and every
crop. They appear for a crop only when ALL of these hold:

1. the ``biologicals`` site capability is on (Settings: "This site uses predators");
2. at least one Item Group is linked as a biological group (Settings, explicitly: the seeded
   "Biologicals" group is NOT assumed here, a site opts in by linking it);
3. at least one Predator has a stock item inside a linked group (or one of its sub-groups);
4. (applicators page only) the crop has POPULATION: biological activity on one of its farms.

Population is read from the data, whatever the crop's structure (greenhouse bed, avocado
tree, coffee hexa/triad), because every one of them is a Warehouse place under a Farm that
belongs to the crop:

* a Biological Request, Duty or Release on one of the crop's farms, or
* a predator count (Predators Scouting Entry) on a Scouting Entry whose crop, or whose
  station (greenhouse or block), belongs to the crop.

The Biologicals page (releases) only needs 1 to 3: it is where the first release is made, so
requiring population there would hide the page that creates it.

One cheap, cached answer per site (5 minutes, busted when settings, predators, requests or
releases change) travels with the page bootstrap as ``biologicals``: ``{setup, crop_slugs}``.
"""

from __future__ import annotations

import frappe

from upande_scp.serverscripts.common import site_capabilities
from upande_scp.serverscripts.common.cache_utils import K_BIO_AVAILABILITY, TTL_SHORT, get_or_set

SETTINGS = "Scouting and Crop Protection Settings"
GROUP_TABLE = "Crop Protection Item Group"
GROUP_FIELD = "biological_item_groups"
MANAGER_ROLES = ("SCP General Manager", "System Manager", "SCP CEO")


def linked_groups() -> list[str]:
	"""Item Groups explicitly linked as biological. No fallback to a seeded group."""
	return frappe.db.sql(
		f"SELECT item_group FROM `tab{GROUP_TABLE}` WHERE parenttype = %s AND parentfield = %s "
		"AND IFNULL(item_group, '') != '' ORDER BY idx",
		(SETTINGS, GROUP_FIELD),
		pluck=True,
	)


def _with_descendants(groups) -> list[str]:
	from frappe.utils.nestedset import get_descendants_of

	out = list(groups)
	for g in groups:
		out.extend(get_descendants_of("Item Group", g) or [])
	return list(dict.fromkeys(out))


def predators_linked(groups=None) -> int:
	"""Predators whose item sits in a linked group."""
	groups = _with_descendants(linked_groups() if groups is None else groups)
	if not groups:
		return 0
	return frappe.db.sql(
		"SELECT COUNT(*) FROM `tabPredator` p JOIN `tabItem` i ON i.name = p.item WHERE i.item_group IN %s",
		(tuple(groups),),
	)[0][0]


def population_crops(farm_crop, farms_with_activity, entry_rows) -> set[str]:
	"""Pure. Crops with biological population.

	``farm_crop``            {farm: crop}
	``farms_with_activity``  farms that have a request, duty or release
	``entry_rows``           (entry_crop, station_crop) of scouting entries that counted predators:
	                         the entry's own crop, else the crop of its greenhouse/block ("" when unknown).
	"""
	crops = {farm_crop[f] for f in farms_with_activity if f in farm_crop}
	for entry_crop, station_crop in entry_rows:
		if entry_crop or station_crop:
			crops.add(entry_crop or station_crop)
	return crops


def _population() -> set[str]:
	from upande_scp.serverscripts.common import crop_catalog

	farm_crop = crop_catalog.catalog().get("farm_crop", {})
	farms: set[str] = set()
	for dt in ("Biological Request", "Biological Duty", "Biological Release"):
		if frappe.db.table_exists(dt):
			farms.update(
				frappe.db.sql(f"SELECT DISTINCT farm FROM `tab{dt}` WHERE IFNULL(farm, '') != ''", pluck=True)
			)
	rows = []
	if frappe.db.table_exists("Predators Scouting Entry"):
		raw = frappe.db.sql(
			"""SELECT DISTINCT IFNULL(se.crop_scouted, ''), COALESCE(NULLIF(se.greenhouse, ''), se.block, '')
			   FROM `tabPredators Scouting Entry` pse
			   JOIN `tabScouting Entry` se ON se.name = pse.parent
			   WHERE se.is_evaluation = 0 AND IFNULL(pse.count, 0) > 0"""
		)
		stations = {s for _c, s in raw if s}
		crop_of = crop_catalog.crops_for_greenhouses(stations) if stations else {}
		rows = [(crop_catalog.canonical(c) if c else "", crop_of.get(s) or "") for c, s in raw]
	return population_crops(farm_crop, farms, rows)


def _build() -> dict:
	groups = linked_groups()
	setup = bool(groups) and predators_linked(groups) > 0
	crops = sorted(_population()) if setup else []
	return {"setup": setup, "crops": crops}


def availability() -> dict:
	"""``{"setup": bool, "crops": [crop names with population]}``; cached 5 minutes."""
	if not site_capabilities.has("biologicals"):
		return {"setup": False, "crops": []}
	return get_or_set(K_BIO_AVAILABILITY, _build, ttl=TTL_SHORT)


def bootstrap_payload() -> dict:
	"""For the page bootstrap: ``setup`` and the route slugs of enabled crops with population."""
	data = availability()
	enabled = set(site_capabilities.enabled_crops())
	return {
		"setup": data["setup"],
		"crop_slugs": [site_capabilities.slug(c) for c in data["crops"] if c in enabled],
	}


# --- Settings card ------------------------------------------------------------------

def _assert_manager():
	user = frappe.session.user
	if user != "Administrator" and not (set(frappe.get_roles(user)) & set(MANAGER_ROLES)):
		frappe.throw("Only a general manager can change the biological setup.", frappe.PermissionError)


@frappe.whitelist()
def get_biological_setup():
	"""What the Settings card shows: the switch, the linked groups, every Item Group to pick."""
	_assert_manager()
	groups = linked_groups()
	data = availability()
	return {
		"uses_predators": site_capabilities.has("biologicals"),
		"groups": groups,
		"item_groups": frappe.get_all("Item Group", pluck="name", order_by="name asc", limit_page_length=0),
		"predators": frappe.db.count("Predator"),
		"predators_linked": predators_linked(groups),
		"crops": data["crops"],
		"setup": data["setup"],
	}


@frappe.whitelist()
def save_biological_setup(uses_predators=1, groups=None):
	"""Set the switch and replace the linked Item Groups. Direct writes, like the capability
	defaults, so the rest of the settings Single is not re-validated or rewritten."""
	_assert_manager()
	raw = frappe.parse_json(groups) if isinstance(groups, str) else (groups or [])
	names = [g for g in dict.fromkeys(raw) if g]
	missing = [g for g in names if not frappe.db.exists("Item Group", g)]
	if missing:
		frappe.throw("Unknown Item Group: " + ", ".join(missing))
	frappe.db.set_single_value(SETTINGS, "cap_biologicals", 1 if int(uses_predators or 0) else 0)
	frappe.db.delete(GROUP_TABLE, {"parent": SETTINGS, "parenttype": SETTINGS, "parentfield": GROUP_FIELD})
	for idx, g in enumerate(names, 1):
		frappe.get_doc({"doctype": GROUP_TABLE, "parent": SETTINGS, "parenttype": SETTINGS,
		                "parentfield": GROUP_FIELD, "idx": idx, "item_group": g}).db_insert()
	site_capabilities.clear_cache()
	frappe.cache().delete_value(K_BIO_AVAILABILITY)
	return get_biological_setup()
