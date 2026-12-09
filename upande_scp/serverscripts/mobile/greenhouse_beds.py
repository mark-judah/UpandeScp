"""The field units under one station, for the handset.

Like `scheduled_applications.py`, this was an API-type Server Script at the bare path
`/api/method/fetchGreenhouseBeds`, dropped on 2026-07-17 in `57e09ce` on the grounds
that no in-repo caller remained. The caller was in the *other* repo: `configure.tsx`,
`(tabs)/index.tsx`, `profile/index.tsx` and `profile/cached-data.tsx` all reach it,
the last two to show and rebuild the offline cache.

`get_farm_data_bundle` genuinely does supersede it for the configure flow — one call
per farm instead of two per leaf — but superseding is not the same as removing, and
the per-station calls are still how the app refreshes a single station.

One field is added to the deleted script's payload: `unit_type`, so the phone can call
a unit a bed, a row or a band (`fieldUnits.ts`). It is additive — a client that does
not know the field ignores it, and one that does defaults to "Bed" when it is absent.
"""

from __future__ import annotations

import frappe

#: `unit_type` distinguishes a rose bed from an avocado row from a coffee band; they
#: all live in `tabBed`. Kept in step with `get_farm_data_bundle._BED_FIELDS`.
_FIELDS = ("name", "bed", "unit_type")


@frappe.whitelist()
def fetchGreenhouseBeds(greenhouse_name=None):
	"""Every field unit belonging to one station.

	Returns `[]` for an unknown station rather than throwing: the app calls this while
	walking a cached hierarchy, and a station renamed in the office should cost the
	scout one empty list, not a crash on the configure screen.
	"""
	greenhouse_name = greenhouse_name or frappe.form_dict.get("greenhouse_name")
	if not greenhouse_name:
		# The deleted script answered with a message and no data. Preserved, because
		# the app distinguishes "no beds" from "you asked wrong" only by this.
		frappe.response["message"] = (
			"Greenhouse name parameter 'greenhouse_name' is missing."
		)
		return []

	from upande_scp.serverscripts.mobile.get_farm_data_bundle import (
		_PARTITION_FIELDS,
		_partition_of,
		_zones_per_side,
	)

	part_fields = [f for f in _PARTITION_FIELDS if frappe.db.has_column("Bed", f)]
	beds = frappe.get_all(
		"Bed",
		filters={"greenhouse": greenhouse_name},
		fields=list(_FIELDS) + ["bed_length"] + part_fields,
		order_by="bed asc",
		limit_page_length=0,
	)
	if any(b.get("unit_type") == "Hexa" for b in beds):
		# A Hexa/Triad block: nothing to pick (the Triad comes from GPS on save), and
		# an old phone that gets no units hides the bed/row picker.
		beds = []
	zones = _zones_per_side([greenhouse_name]).get(greenhouse_name)
	for i, bed in enumerate(beds):
		# Same keys as the farm bundle: section, side, length, zone count only for a
		# partitioned bed, so every other station's payload is what it was.
		extra = _partition_of(bed, zones)
		beds[i] = frappe._dict(
			{"name": bed.name, "bed": bed.bed, "unit_type": bed.get("unit_type") or "Bed", **extra}
		)

	# `frappe.response.data`, matching the contract the app reads.
	frappe.response["data"] = beds
	return beds
