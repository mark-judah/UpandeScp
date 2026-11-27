"""Index and version of a farm's Hexa → Triad geometry (the block-grown crops' maps).

The geometry itself travels as the lattice it was cut on (``field_lattice.get_field_lattice``):
the browser first asks ``get_field_index`` how many Triads / Hexas each block has (to plan the
background load and word the map), then loads every block's lattice. Both are versioned by the
data (row counts and newest ``modified`` of Triads and block outlines, plus a stamp bumped by
``regenerate_hexa_grid``), so a cached answer is never served for changed data.
"""

import hashlib

import frappe

from upande_scp.serverscripts.common.cache_utils import TTL_LONG

K_GEO_STAMP = "scp:field_geo_stamp_v1"
K_INDEX = "scp:field_geo_index_v1"
FORMAT_TAG = "lat1"  # bump when the encoding changes: it is part of the version hash


def bump_geo_version() -> None:
	frappe.cache().set_value(K_GEO_STAMP, frappe.generate_hash(length=8))


def _version(farm):
	t = frappe.db.sql("select count(*), max(modified) from `tabTriad` where (%(f)s = '' or farm = %(f)s)", {"f": farm or ""})[0]
	w = frappe.db.sql(
		"select count(*), max(modified) from `tabWarehouse` where custom_raw_geojson is not null and custom_raw_geojson != ''"
		" and (%(f)s = '' or custom_farm = %(f)s)", {"f": farm or ""},
	)[0]
	stamp = frappe.cache().get_value(K_GEO_STAMP) or ""
	return hashlib.sha1(f"{FORMAT_TAG}|{t}|{w}|{stamp}".encode()).hexdigest()[:16]


def _counts(farm):
	"""{block: [triads, hexas]} for the farm (all farms when blank)."""
	rows = frappe.db.sql(
		"select block, count(*), count(distinct `row`) from `tabTriad` where (%(f)s = '' or farm = %(f)s) group by block",
		{"f": farm or ""},
	)
	return {b: [int(n), int(h)] for b, n, h in rows if b}


@frappe.whitelist()
def get_field_index(farm=None):
	"""Per block, how many Triads and Hexas it has - no geometry. The browser plans the farm's
	background load from it and, from the total, how close triangles start to draw."""
	farm = (farm or "").strip()
	version = _version(farm)
	cache = frappe.cache()
	key = f"{K_INDEX}:{farm}:{version}"
	counts = cache.get_value(key)
	if counts is None:
		counts = _counts(farm)
		cache.set_value(key, counts, expires_in_sec=TTL_LONG)
	return {
		"version": version,
		"counts": counts,
		"triads": sum(c[0] for c in counts.values()),
		"hexas": sum(c[1] for c in counts.values()),
	}
