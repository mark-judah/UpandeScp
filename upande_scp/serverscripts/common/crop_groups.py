"""User-defined crop groups: several scouted crops behind one section of the app.

A site decides which crops sit together (``SCP Crop Group``): by hand, or copied from
upande_production's own grouping (``Production Section`` — Phases, Pivots — or the
agronomic ``Production Crop Group`` tree). With at least one enabled group the desk's
crop switcher lists groups instead of single crops and the app's route is
``#/<group-slug>/<view>?crops=onion,potato``; a crop in no group keeps its own
section, so nothing disappears. With no groups everything behaves as before.

Rules kept here:

* **Crops are never matched by name.** Production's crops reach SCP's through the
  explicit ``Crop Scouted.production_field_crop`` link (a guarded custom field, only
  where upande_production is installed). ``suggest_production_links`` fills it where
  the items say so unambiguously; anything else is left for a manager.
* **One scouting unit per group.** Crops scouted on zones cannot share a group with
  crops scouted on triads or trees (``crop_profile.primary_unit``). A crop whose unit
  is not known yet (no stations) may join any group, with a warning.
* **One group per crop.** A crop sits in at most one enabled group, as in
  Production, so an old crop link opens exactly one group. Saving refuses a crop
  another group holds (naming it); Copy from Production leaves such a crop where
  it is and says so; ``duplicate_crops`` reports any that slipped in earlier.
* **Scope.** A user sees a group only through the crops they may see
  (``crop_scope.allowed_crops``), and only those crops of it.
* **Production is optional.** Everything production-related is a no-op without it.
"""

from __future__ import annotations

import frappe

from upande_scp.serverscripts.common import crop_profile, crop_scope, planting

DOCTYPE = "SCP Crop Group"
CHILD = "SCP Crop Group Crop"
LINK_FIELD = "production_field_crop"
MANAGER_ROLES = ("SCP General Manager", "System Manager")
RATE_BASES = ("", "Hectarage", "Water")

MANUAL = "Manual"
SOURCE_SECTION = "Production Section"
SOURCE_CROP_GROUP = "Production Crop Group"
SOURCES = (SOURCE_SECTION, SOURCE_CROP_GROUP)

#: How a split group's name reads: "Pivots · Triads".
SPLIT_SEPARATOR = " · "


# ─────────────────────────────── pure helpers ────────────────────────────────


def group_slug(name: str) -> str:
	"""The route segment of a group: the router's crop-slug rule."""
	return crop_profile.slug(name)


def unit_plural(unit: str) -> str:
	return f"{unit}s" if unit else "Unknown unit"


def units_of(crops, units: dict) -> tuple[dict, list]:
	"""``({unit: [crops]}, [crops with no known unit])`` for a group's crops. Pure."""
	by_unit: dict = {}
	unknown: list = []
	for c in crops:
		u = units.get(c) or ""
		if u:
			by_unit.setdefault(u, []).append(c)
		else:
			unknown.append(c)
	return by_unit, unknown


def unit_conflict_message(by_unit: dict) -> str:
	""""Crops scouted on different units …" naming every crop and its unit. Pure."""
	parts = [
		f"{', '.join(crops)} ({unit_plural(unit).lower()})"
		for unit, crops in sorted(by_unit.items())
	]
	return (
		"Crops scouted on different units cannot share a group: "
		+ "; ".join(parts)
		+ ". Put crops scouted by zone, by triad and by tree in separate groups."
	)


def group_unit(crops, units: dict) -> str:
	"""The one unit a valid group's crops share ("" when none is known). Pure."""
	by_unit, _ = units_of(crops, units)
	return next(iter(by_unit), "") if len(by_unit) == 1 else ""


def _base_item(item: str) -> str:
	"""``"Maize - H513"`` -> ``"Maize"``: the item a variety item belongs to
	(``planting.crop_for_item``'s rule)."""
	return (item or "").split(" - ", 1)[0].strip()


def _expand(items) -> set:
	out = set()
	for i in items or ():
		if i:
			out.add(i)
			out.add(_base_item(i))
	return out


def suggest_production_links(crop_items: dict, field_crop_items: dict) -> dict:
	"""``{scp_crop: field_crop or None}``: the one Production Field Crop whose items
	(its product and its varieties' items) meet the SCP crop's ``production_items``.
	``None`` when no field crop or more than one does. Pure.

	``crop_items``        {scp_crop: [item]}   (Crop Scouted.production_items)
	``field_crop_items``  {field_crop: [item]}
	"""
	fc_sets = {fc: _expand(items) for fc, items in field_crop_items.items()}
	out = {}
	for crop, items in crop_items.items():
		mine = _expand(items)
		hits = sorted(fc for fc, s in fc_sets.items() if mine and (mine & s))
		out[crop] = hits[0] if len(hits) == 1 else None
	return out


def crop_owners(groups: list, exclude=None) -> dict:
	"""``{crop: group_name}`` over the enabled groups, leaving out the group named
	``exclude`` (its ``name``). The first group to list a crop is its owner. Pure."""
	out: dict = {}
	for g in groups:
		if not g.get("enabled") or (exclude and g.get("name") == exclude):
			continue
		for c in g.get("crops") or []:
			out.setdefault(c, g["group_name"])
	return out


def duplicate_crops(groups: list) -> list:
	"""``[{"crop", "groups": [group_name, ...]}]`` — crops in more than one enabled
	group, sorted by crop. Pure."""
	seen: dict = {}
	for g in groups:
		if not g.get("enabled"):
			continue
		for c in dict.fromkeys(g.get("crops") or []):
			seen.setdefault(c, []).append(g["group_name"])
	return [{"crop": c, "groups": gs} for c, gs in sorted(seen.items()) if len(gs) > 1]


def owned_elsewhere_message(owned: dict) -> str:
	"""``{crop: other group}`` -> "Onion is already in Pivots. ..." Pure."""
	parts = [f"{c} is already in {g}" for c, g in sorted(owned.items())]
	return "; ".join(parts) + ". A crop can be in only one group: take it out of that group first."


def plan_copy(source: str, records: list, crop_links: dict, units: dict, existing: list) -> dict:
	"""What Copy from Production would do. Pure.

	``records``     [{"name", "sort_order", "field_crops": [field_crop]}] — one per
	                Production Section / Production Crop Group, in order.
	``crop_links``  {scp_crop: field_crop}   (Crop Scouted.production_field_crop)
	``units``       {scp_crop: primary unit or ""}
	``existing``    [{"name", "group_name", "source", "source_name", "enabled", "crops",
	                "rate_basis"?}]

	A record whose crops share one unit becomes one group named after it. A record
	that mixes units is split into one group per unit ("Pivots · Triads"); crops with
	no known unit go with the largest part. Groups already copied from the same
	record are updated (a renamed one keeps its name); a group created for a record
	takes the ``rate_basis`` its earlier groups agree on, so a split keeps the
	setting; copied groups the plan no longer
	produces are ``stale`` (disabled on apply, never deleted). Manual groups are never
	touched: a plan whose name a manual group already holds is a ``conflict``.

	A crop is in one group only: a crop an enabled group of another source (Manual,
	or the other Production source) already holds stays there and is listed under
	``skipped``; so is a crop a record earlier in the plan already took. Groups of
	this same source don't claim crops — the plan rewrites them — so a rerun gives
	the same plan.
	"""
	by_fc: dict = {}
	for crop, fc in crop_links.items():
		if fc:
			by_fc.setdefault(fc, []).append(crop)

	mine = [g for g in existing if g.get("source") == source]
	taken = {g["group_name"].lower(): g for g in existing}
	others = crop_owners([g for g in existing if g.get("source") != source])
	claimed: dict = {}
	used: set = set()
	groups: list = []
	unmapped: list = []
	skipped: list = []

	for rec in records:
		crops: list = []
		missing: list = []
		for fc in rec.get("field_crops") or []:
			linked = sorted(by_fc.get(fc) or [])
			if not linked:
				missing.append(fc)
			for c in linked:
				if c not in crops:
					crops.append(c)
		if missing:
			unmapped.append({"source_name": rec["name"], "field_crops": missing})
		free = []
		for c in crops:
			holder = others.get(c) or claimed.get(c)
			if holder:
				skipped.append({"crop": c, "group_name": holder, "source_name": rec["name"]})
			else:
				free.append(c)
				claimed[c] = rec["name"]
		crops = free
		if not crops:
			continue

		by_unit, unknown = units_of(crops, units)
		if len(by_unit) <= 1:
			parts = [(rec["name"], crops, next(iter(by_unit), ""), "")]
		else:
			order = sorted(by_unit, key=lambda u: (-len(by_unit[u]), u))
			parts = []
			for u in order:
				part = list(by_unit[u]) + (unknown if u == order[0] else [])
				parts.append((f"{rec['name']}{SPLIT_SEPARATOR}{unit_plural(u)}", part, u, "split"))

		same_record = [g for g in mine if g.get("source_name") == rec["name"]]
		# A new group from a record (a split, or a split merging back) keeps the dosing
		# the record's earlier groups agreed on; groups that disagree pass on nothing.
		bases = {g.get("rate_basis") or "" for g in same_record} - {""}
		inherited_basis = next(iter(bases)) if len(bases) == 1 else ""
		for name, part, unit, why in parts:
			match = next(
				(g for g in same_record if g["group_name"].lower() == name.lower() and g["name"] not in used),
				None,
			)
			if match is None and len(parts) == 1:
				free = [g for g in same_record if g["name"] not in used]
				match = free[0] if len(free) == 1 else None
			note = ""
			if why == "split":
				note = (
					f"{rec['name']} mixes scouting units; these are its "
					f"{unit_plural(unit).lower()} crops"
				)
				if unknown and part[-len(unknown):] == unknown:
					note += f" (with {', '.join(unknown)}, whose unit is not known yet)"
				note += "."
			elif unknown:
				note = f"Unit not known yet for {', '.join(unknown)}."

			if match is not None:
				used.add(match["name"])
				before = list(match.get("crops") or [])
				added = [c for c in part if c not in before]
				removed = [c for c in before if c not in part]
				action = "update" if (added or removed or not match.get("enabled")) else "unchanged"
				groups.append(
					{
						"action": action,
						"name": match["name"],
						"group_name": match["group_name"],
						"source_name": rec["name"],
						"crops": part,
						"unit": unit,
						"added": added,
						"removed": removed,
						"sort_order": rec.get("sort_order") or 0,
						"note": note,
					}
				)
				continue

			holder = taken.get(name.lower())
			if holder is not None and holder["name"] not in {g["name"] for g in mine}:
				groups.append(
					{
						"action": "conflict",
						"name": holder["name"],
						"group_name": name,
						"source_name": rec["name"],
						"crops": part,
						"unit": unit,
						"added": [],
						"removed": [],
						"sort_order": rec.get("sort_order") or 0,
						"note": f"A {holder.get('source') or MANUAL} group is already called {name}; it is left alone.",
					}
				)
				continue
			groups.append(
				{
					"action": "create",
					"name": None,
					"group_name": name,
					"source_name": rec["name"],
					"crops": part,
					"unit": unit,
					"added": list(part),
					"removed": [],
					"sort_order": rec.get("sort_order") or 0,
					"note": note,
					"rate_basis": inherited_basis,
				}
			)

	stale = [
		{"name": g["name"], "group_name": g["group_name"], "source_name": g.get("source_name")}
		for g in mine
		if g["name"] not in used and g.get("enabled")
	]
	return {"source": source, "groups": groups, "unmapped": unmapped, "stale": stale, "skipped": skipped}


def run_scope(allowed):
	"""The crops a user may see AND the site runs (``allowed`` ``None`` = unrestricted)."""
	from upande_scp.serverscripts.common import site_capabilities

	on = set(site_capabilities.enabled_crops())
	return on if allowed is None else {c for c in allowed if c in on}


def visible_groups(groups: list, allowed) -> list:
	"""The groups a user sees and, in each, only the crops they may see. ``allowed``
	``None`` is unrestricted. A group left with no crop is dropped. Pure."""
	out = []
	for g in groups:
		crops = [c for c in g.get("crops") or [] if allowed is None or c in allowed]
		if crops:
			out.append({**g, "crops": crops})
	return out


# ─────────────────────────────── data loads ──────────────────────────────────


def _can_manage(user: str | None = None) -> bool:
	user = user or frappe.session.user
	if user == "Administrator":
		return True
	return bool(set(frappe.get_roles(user)) & set(MANAGER_ROLES))


def _assert_manager() -> None:
	if not _can_manage():
		frappe.throw(
			"Only an SCP General Manager or a System Manager can change crop groups.",
			frappe.PermissionError,
		)


def link_field_ready() -> bool:
	"""Production is installed and the Crop Scouted link exists."""
	return planting.production_available() and frappe.get_meta("Crop Scouted").has_field(LINK_FIELD)


def load_groups() -> list:
	"""Every group with its crops in order, unscoped (raw SQL: no permission hook)."""
	if not frappe.db.table_exists(DOCTYPE):
		return []
	rows = frappe.db.sql(
		f"""select name, group_name, enabled, sort_order, source, source_name, rate_basis
		    from `tab{DOCTYPE}` order by sort_order asc, group_name asc""",
		as_dict=True,
	)
	crops: dict = {}
	for r in frappe.db.sql(
		f"""select parent, crop from `tab{CHILD}`
		    where parenttype = %s order by parent, idx""",
		(DOCTYPE,),
		as_dict=True,
	):
		crops.setdefault(r.parent, []).append(r.crop)
	return [
		{
			"name": r.name,
			"group_name": r.group_name,
			"slug": group_slug(r.group_name),
			"enabled": int(r.enabled or 0),
			"sort_order": int(r.sort_order or 0),
			"source": r.source or MANUAL,
			"source_name": r.source_name or "",
			"rate_basis": r.rate_basis or "",
			"crops": crops.get(r.name, []),
		}
		for r in rows
	]


def _crop_links() -> dict:
	if not link_field_ready():
		return {}
	return {
		r.name: r.get(LINK_FIELD)
		for r in frappe.db.sql(
			f"select name, `{LINK_FIELD}` from `tabCrop Scouted`", as_dict=True
		)
	}


def _source_records(source: str) -> list:
	"""``[{"name", "sort_order", "field_crops"}]`` from upande_production."""
	if source == SOURCE_SECTION:
		sections = frappe.get_all(
			"Production Section",
			filters={"enabled": 1},
			fields=["name", "sort_order"],
			order_by="sort_order asc, name asc",
			limit_page_length=0,
		)
		rows = frappe.get_all(
			"Production Section Crop",
			filters={"parenttype": "Production Section"},
			fields=["parent", "field_crop"],
			order_by="parent asc, idx asc",
			limit_page_length=0,
		)
		by = {}
		for r in rows:
			if r.field_crop:
				by.setdefault(r.parent, []).append(r.field_crop)
		return [
			{"name": s.name, "sort_order": s.sort_order or 0, "field_crops": by.get(s.name, [])}
			for s in sections
		]
	if source == SOURCE_CROP_GROUP:
		nodes = frappe.get_all(
			"Production Crop Group",
			fields=["name", "lft", "rgt", "sort_order"],
			order_by="lft asc",
			limit_page_length=0,
		)
		crops = frappe.get_all(
			"Production Field Crop",
			filters={"enabled": 1},
			fields=["name", "crop_group"],
			order_by="name asc",
			limit_page_length=0,
		)
		pos = {n.name: (n.lft or 0, n.rgt or 0) for n in nodes}
		out = []
		for n in nodes:
			lo, hi = pos[n.name]
			mine = [
				c.name
				for c in crops
				if c.crop_group in pos and lo <= pos[c.crop_group][0] and pos[c.crop_group][1] <= hi
			]
			out.append({"name": n.name, "sort_order": n.sort_order or 0, "field_crops": mine})
		return out
	frappe.throw(f"Unknown source: {source}. Use {SOURCE_SECTION} or {SOURCE_CROP_GROUP}.")
	return []


def _load_production_items() -> tuple[dict, dict]:
	"""``({scp_crop: [item]}, {field_crop: [item]})`` for ``suggest_production_links``."""
	crop_items: dict = {}
	for r in frappe.get_all(
		"SCP Crop Production Item",
		filters={"parenttype": "Crop Scouted"},
		fields=["parent", "item"],
		limit_page_length=0,
	):
		crop_items.setdefault(r.parent, []).append(r.item)
	fc_items: dict = {}
	for r in frappe.get_all(
		"Production Field Crop", fields=["name", "product"], limit_page_length=0
	):
		fc_items.setdefault(r.name, [])
		if r.product:
			fc_items[r.name].append(r.product)
	for r in frappe.get_all(
		"Production Variety",
		filters={"field_crop": ["is", "set"]},
		fields=["field_crop", "item"],
		limit_page_length=0,
	):
		if r.item and r.field_crop in fc_items:
			fc_items[r.field_crop].append(r.item)
	return crop_items, fc_items


# ─────────────────────────────── production link ─────────────────────────────


def autolink_production_crops(apply: bool = True) -> dict:
	"""Fill ``Crop Scouted.production_field_crop`` where it is blank and the items
	point at exactly one Production Field Crop. Never overwrites a value a manager
	set. ``{"linked": {crop: field_crop}, "unmatched": [crop]}``; a no-op without
	upande_production."""
	if not link_field_ready():
		return {"linked": {}, "unmatched": []}
	current = _crop_links()
	crop_items, fc_items = _load_production_items()
	suggested = suggest_production_links(
		{c: crop_items.get(c, []) for c in current}, fc_items
	)
	linked, unmatched = {}, []
	for crop, link in current.items():
		if link:
			continue
		fc = suggested.get(crop)
		if not fc:
			unmatched.append(crop)
			continue
		linked[crop] = fc
		if apply:
			frappe.db.set_value("Crop Scouted", crop, LINK_FIELD, fc, update_modified=False)
	return {"linked": linked, "unmatched": sorted(unmatched)}


def after_migrate():
	"""Fill the production links the items decide (blank ones only)."""
	try:
		autolink_production_crops(apply=True)
	except Exception:
		frappe.log_error(title="crop_groups: autolink", message=frappe.get_traceback())


# ─────────────────────────────── validation ──────────────────────────────────


def validate_group(doc) -> None:
	"""``SCP Crop Group.validate``: a name, no repeated crop, a slug no other group
	has, no crop another enabled group holds (when this one is enabled), and one
	scouting unit across the crops."""
	doc.group_name = (doc.group_name or "").strip()
	if not doc.group_name:
		frappe.throw("A crop group needs a name.")
	if not doc.source:
		doc.source = MANUAL
	seen, rows = set(), []
	for row in doc.get("crops") or []:
		if row.crop and row.crop not in seen:
			seen.add(row.crop)
			rows.append(row)
	doc.set("crops", rows)

	slug = group_slug(doc.group_name)
	for other in load_groups():
		if other["name"] != doc.name and other["slug"] == slug:
			frappe.throw(
				f"{other['group_name']} already uses the address /{slug}; pick another name."
			)

	crops = [r.crop for r in rows]
	if not crops:
		return
	if int(doc.enabled or 0):
		owners = crop_owners(load_groups(), exclude=doc.name)
		owned = {c: owners[c] for c in crops if c in owners}
		if owned:
			frappe.throw(owned_elsewhere_message(owned), title="Crop already in a group")
	units = crop_profile.primary_units(crops)
	by_unit, unknown = units_of(crops, units)
	if len(by_unit) > 1:
		frappe.throw(unit_conflict_message(by_unit), title="Different scouting units")
	if unknown and not frappe.flags.in_test:
		frappe.msgprint(
			f"The scouting unit of {', '.join(unknown)} is not known yet (no scouted "
			"stations). It is allowed in this group; check it once its stations exist.",
			indicator="orange",
			alert=True,
		)


# ─────────────────────────────── endpoints ───────────────────────────────────


@frappe.whitelist()
def get_crop_groups(include_disabled=0, with_settings=0) -> dict:
	"""The crop groups this user sees, each with only the crops they may see.

	``{"groups": [...], "production_available": bool, "can_manage": bool}``; with
	``with_settings`` (the Settings card) also ``crops`` — every visible crop with its
	primary unit and Production link — and ``field_crops``."""
	allowed = crop_scope.allowed_crops(frappe.session.user)
	groups = load_groups()
	if not int(include_disabled or 0):
		groups = [g for g in groups if g["enabled"]]
	if int(with_settings or 0):
		# The Settings card edits the groups: it sees every crop in them, a crop the site
		# has switched off included, so saving a group never drops one.
		groups = visible_groups(groups, allowed)
	else:
		# Navigation: only the crops this site runs. A group keeps its other crops when one
		# is switched off; a group left with none is dropped.
		groups = visible_groups(groups, run_scope(allowed))
	out = {
		"groups": groups,
		"production_available": planting.production_available(),
		"can_manage": _can_manage(),
	}
	if not int(with_settings or 0):
		return out

	profiles = [p for p in crop_profile.compute_profiles() if allowed is None or p["crop"] in allowed]
	links = _crop_links()
	# The enabled group each crop is in (unscoped: a crop hidden from this user's
	# view of a group is still taken).
	owners = crop_owners(load_groups())
	units = {p["crop"]: p.get("primary_unit") or "" for p in profiles}
	for g in groups:
		g["unit"] = group_unit(g["crops"], units)
	out["crops"] = [
		{
			"crop": p["crop"],
			"label": p["label"],
			"slug": p["slug"],
			"primary_unit": p.get("primary_unit") or "",
			"block_grown": p["block_grown"],
			"production_field_crop": links.get(p["crop"]) or "",
			"group": owners.get(p["crop"]) or "",
		}
		for p in profiles
	]
	out["field_crops"] = (
		frappe.get_all("Production Field Crop", pluck="name", order_by="name asc", limit_page_length=0)
		if link_field_ready()
		else []
	)
	return out


def _parse_list(value) -> list:
	return crop_scope.crop_list(value)


@frappe.whitelist(methods=["POST"])
def save_crop_group(group_name, crops=None, enabled=1, sort_order=None, name=None, rate_basis=None) -> dict:
	"""Create or update a group. A manager scoped to some crops keeps the crops of
	the group they cannot see — saving never drops a crop somebody else put there.

	``rate_basis`` ("", "Hectarage" or "Water"; blank = the farm rule) is how the
	group's spray chemicals are dosed; omitted (None) leaves the stored value alone."""
	_assert_manager()
	if rate_basis is not None and rate_basis not in RATE_BASES:
		frappe.throw(f"Dose chemicals by must be blank, Hectarage or Water, not {rate_basis}.")
	allowed = crop_scope.allowed_crops(frappe.session.user)
	wanted = _parse_list(crops)
	for c in wanted:
		crop_scope.assert_crop(c)
		if not frappe.db.exists("Crop Scouted", c):
			frappe.throw(f"Unknown crop: {c}.")
	group_name = (group_name or "").strip()
	if name and group_name and group_name != name:
		# autoname is the group name: a rename moves the record first.
		name = rename_crop_group(name, group_name)["name"]
	if name:
		doc = frappe.get_doc(DOCTYPE, name)
		hidden = [r.crop for r in doc.crops if allowed is not None and r.crop not in allowed]
	else:
		doc = frappe.new_doc(DOCTYPE)
		doc.source = MANUAL
		hidden = []
	doc.group_name = group_name
	doc.enabled = 1 if int(enabled or 0) else 0
	if rate_basis is not None:
		doc.rate_basis = rate_basis
	if sort_order is not None and str(sort_order).strip() != "":
		doc.sort_order = int(sort_order)
	elif not name:
		doc.sort_order = max([g["sort_order"] for g in load_groups()] or [0]) + 1
	doc.set("crops", [])
	for c in wanted + [h for h in hidden if h not in wanted]:
		doc.append("crops", {"crop": c})
	doc.save(ignore_permissions=True)
	return {"name": doc.name}


@frappe.whitelist(methods=["POST"])
def rename_crop_group(name, group_name) -> dict:
	_assert_manager()
	group_name = (group_name or "").strip()
	if not group_name:
		frappe.throw("A crop group needs a name.")
	if group_name == name:
		return {"name": name}
	slug = group_slug(group_name)
	for other in load_groups():
		if other["name"] != name and other["slug"] == slug:
			frappe.throw(f"{other['group_name']} already uses the address /{slug}; pick another name.")
	new = frappe.rename_doc(DOCTYPE, name, group_name, force=True)
	frappe.db.set_value(DOCTYPE, new, "group_name", group_name)
	return {"name": new}


@frappe.whitelist(methods=["POST"])
def reorder_crop_groups(names) -> dict:
	"""Set ``sort_order`` 1..n in the order given."""
	_assert_manager()
	for i, n in enumerate(_parse_list(names), start=1):
		if frappe.db.exists(DOCTYPE, n):
			frappe.db.set_value(DOCTYPE, n, "sort_order", i)
	return {"ok": True}


@frappe.whitelist(methods=["POST"])
def delete_crop_group(name) -> dict:
	_assert_manager()
	frappe.delete_doc(DOCTYPE, name, ignore_permissions=True)
	return {"ok": True}


@frappe.whitelist(methods=["POST"])
def set_production_crop(crop, field_crop=None) -> dict:
	"""Set (or clear) the SCP crop's Production Field Crop."""
	_assert_manager()
	if not link_field_ready():
		frappe.throw("upande_production is not installed on this site.")
	crop_scope.assert_crop(crop)
	field_crop = (field_crop or "").strip() or None
	if field_crop and not frappe.db.exists("Production Field Crop", field_crop):
		frappe.throw(f"Unknown Production Field Crop: {field_crop}.")
	frappe.db.set_value("Crop Scouted", crop, LINK_FIELD, field_crop)
	return {"crop": crop, "production_field_crop": field_crop or ""}


@frappe.whitelist()
def copy_from_production(source=SOURCE_SECTION, apply=0) -> dict:
	"""One SCP Crop Group per Production Section (or Production Crop Group).

	``apply=0`` returns the plan only (``plan_copy``: groups to create / update /
	leave, crops with no linked SCP crop under ``unmapped``, ``stale`` groups and
	``conflicts``). ``apply=1`` carries it out. Rerunnable: it updates only the groups
	copied from the same source and never touches a Manual one. Blank production
	links that the items decide are filled first (they are reported under
	``autolinked``).
	"""
	_assert_manager()
	if source not in SOURCES:
		frappe.throw(f"Unknown source: {source}. Use {SOURCE_SECTION} or {SOURCE_CROP_GROUP}.")
	if not link_field_ready():
		return {
			"source": source,
			"production_available": False,
			"groups": [],
			"unmapped": [],
			"stale": [],
			"skipped": [],
			"autolinked": {},
			"applied": False,
		}
	do_apply = bool(int(apply or 0))
	auto = autolink_production_crops(apply=do_apply)
	links = {**_crop_links(), **auto["linked"]}
	units = crop_profile.primary_units()
	plan = plan_copy(source, _source_records(source), links, units, load_groups())
	plan["production_available"] = True
	plan["autolinked"] = auto["linked"]
	plan["applied"] = False
	if not do_apply:
		return plan

	for g in plan["groups"]:
		if g["action"] == "create":
			doc = frappe.new_doc(DOCTYPE)
			doc.group_name = g["group_name"]
			doc.source = source
			doc.source_name = g["source_name"]
			doc.enabled = 1
			doc.sort_order = g["sort_order"]
			if g.get("rate_basis") and frappe.db.has_column(DOCTYPE, "rate_basis"):
				doc.rate_basis = g["rate_basis"]
			for c in g["crops"]:
				doc.append("crops", {"crop": c})
			doc.insert(ignore_permissions=True)
			g["name"] = doc.name
		elif g["action"] == "update":
			doc = frappe.get_doc(DOCTYPE, g["name"])
			doc.enabled = 1
			doc.source_name = g["source_name"]
			doc.set("crops", [])
			for c in g["crops"]:
				doc.append("crops", {"crop": c})
			doc.save(ignore_permissions=True)
	for s in plan["stale"]:
		frappe.db.set_value(DOCTYPE, s["name"], "enabled", 0)
	plan["applied"] = True
	return plan


def check_duplicate_crops(verbose: bool = True) -> list:
	"""Crops in more than one enabled group (``duplicate_crops``). Reports only —
	nothing is changed; a manager decides which group keeps each crop. Run by the
	``crop_groups_one_group_per_crop`` patch and by
	``bench --site <site> execute upande_scp.serverscripts.common.crop_groups.check_duplicate_crops``."""
	dups = duplicate_crops(load_groups())
	if verbose:
		if dups:
			for d in dups:
				print(f"SCP Crop Group: {d['crop']} is in {', '.join(d['groups'])} — keep it in one.")
		else:
			print("SCP Crop Group: every crop is in at most one group.")
	if dups:
		frappe.log_error(
			title="SCP Crop Group: crops in more than one group",
			message="\n".join(f"{d['crop']}: {', '.join(d['groups'])}" for d in dups),
		)
	return dups


# ─────────────────────────────── permission hooks ────────────────────────────


def group_query_condition(user: str | None = None) -> str:
	"""``permission_query_conditions`` for SCP Crop Group: a group is seen through
	the crops the user may see."""
	crops = crop_scope.allowed_crops(user)
	if crops is None:
		return ""
	if not crops:
		return "1=0"
	names = ", ".join(frappe.db.escape(c) for c in sorted(crops))
	return (
		f"exists (select 1 from `tab{CHILD}` gc where gc.parent = `tab{DOCTYPE}`.name "
		f"and gc.parenttype = '{DOCTYPE}' and gc.crop in ({names}))"
	)


def group_has_permission(doc, ptype: str = "read", user: str | None = None) -> bool:
	crops = crop_scope.allowed_crops(user)
	if crops is None:
		return True
	mine = [r.crop for r in (doc.get("crops") or [])]
	# A new group with no crops yet is the creator's to fill.
	return not mine or any(c in crops for c in mine)
