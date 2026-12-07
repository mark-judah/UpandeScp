import json
import os

import frappe

no_cache = 1


def _read_manifest():
	"""Read Vite manifest if present so we can resolve hashed asset names.

	The Vite config writes fixed names (scp.js / scp.css) so this is mostly a
	belt-and-braces helper for future hashed builds.
	"""
	app_path = frappe.get_app_path("upande_scp")
	manifest_path = os.path.join(app_path, "public", "dist", ".vite", "manifest.json")
	if not os.path.exists(manifest_path):
		return {}
	try:
		with open(manifest_path, "r", encoding="utf-8") as fh:
			return json.load(fh)
	except (OSError, ValueError):
		return {}


def _safe_call(fn, *args, **kwargs):
	"""Best-effort prefetch — never let a server-side hiccup break page render.

	The React app already falls back to fetching each endpoint on its own if
	the inlined payload is missing or empty, so a failure here just means the
	first paint pays a network round-trip instead of being instant."""
	try:
		return fn(*args, **kwargs)
	except Exception:
		frappe.log_error(title="scp_app prefetch failed")
		return None


def _build_prefetch():
	"""Resolve the long-lived reference payloads ApplicationPlan / Dashboard
	read on mount, so the HTML shell ships them inline. Keyed to match the
	``cached()`` keys in ``frontend/src/lib/scouting-api.ts`` — the client
	seeds its in-memory cache from these on boot.
	"""
	from upande_scp.serverscripts.scouting import scouting_metrics_api as api

	return {
		"plan_bootstrap": _safe_call(api.get_application_plan_bootstrap),
		"beds_by_gh": _greenhouse_beds(_safe_call(api.get_beds_by_greenhouse, active_only=1)),
		"farms_and_warehouses": _safe_call(api.get_farms_and_warehouses),
		"map_settings": _safe_call(api.get_map_settings),
	}


# Bed units that are cells of a block's Hexa → Triad grid, not greenhouse beds.
_GRID_UNIT_TYPES = frozenset({"Hexa"})


def _greenhouse_beds(beds):
	"""The prefetched bed list without the Hexa grid cells of block-grown crops. Only the
	greenhouse bed plan (ApplicationPlan) reads ``beds_by_gh``, and block-grown crops are planned
	by block (their Application Plan is the block heatmap page); on a farm surveyed into Hexas
	(Mutara: ~70k of them) the cells made this inline JSON 7.5 MB, shipped and parsed on every
	page load. ``get_beds_by_greenhouse`` itself is unchanged."""
	if not isinstance(beds, dict):
		return beds
	out = {}
	for gh, rows in beds.items():
		kept = [r for r in rows or [] if (r or {}).get("unit_type") not in _GRID_UNIT_TYPES]
		if kept:
			out[gh] = kept
	return out


def _bed_crop_slugs():
	from upande_scp.serverscripts.common import crop_catalog, site_capabilities

	enabled = set(site_capabilities.enabled_crops())
	return [c.lower().replace(" ", "-") for c in crop_catalog.bed_crops() if c in enabled]


def _trap_crop_slugs():
	from upande_scp.serverscripts.common import crop_catalog, site_capabilities

	# Intersection: the site must run traps and the crop, and the crop must have a trap.
	if not site_capabilities.has("traps"):
		return []
	enabled = set(site_capabilities.enabled_crops())
	return [c.lower().replace(" ", "-") for c in crop_catalog.trap_crops() if c in enabled]


def _capabilities():
	from upande_scp.serverscripts.common import site_capabilities

	return site_capabilities.as_dict()


def _biologicals():
	from upande_scp.serverscripts.biologicals import availability

	return availability.bootstrap_payload()


def get_context(context):
	if frappe.session.user == "Guest":
		raise frappe.PermissionError(_("Login required"))

	context.no_cache = 1
	context.show_sidebar = 0

	manifest = _read_manifest()
	entry = manifest.get("index.html") or manifest.get("src/main.tsx") or {}

	js_file = entry.get("file") or "scp.js"
	css_files = entry.get("css") or [manifest.get("style.css", {}).get("file") or "scp.css"]

	# Vite hashes the entry filename (scp-[hash].js / scp-[hash].css), so the
	# URL itself busts the browser cache on every build. A ?v= suffix on the
	# entry script would create two distinct module URLs — chunks import the
	# entry by its bare hashed name, while the <script> tag would carry the
	# query — and the browser would instantiate React twice, crashing hooks
	# with the "Invalid hook call" / error #321.
	context.scp_js = "/assets/upande_scp/dist/" + js_file
	context.scp_css = "/assets/upande_scp/dist/" + css_files[0]

	user_id = frappe.session.user
	user_doc = frappe.db.get_value(
		"User", user_id, ["full_name", "user_image", "desk_theme"], as_dict=True
	) or {}
	user_roles = list(frappe.get_roles(user_id) or [])
	# Frappe doesn't include 'Administrator' in get_roles() output for the
	# Administrator user - they're a special case that bypasses role checks.
	# We surface it explicitly so frontend role gates honour the pseudo-role.
	if user_id == "Administrator" and "Administrator" not in user_roles:
		user_roles.append("Administrator")
	csrf_token = frappe.sessions.get_csrf_token()
	context.bootstrap_json = json.dumps(
		{
			"user": user_id,
			"full_name": user_doc.get("full_name") or user_id,
			"user_image": user_doc.get("user_image") or "",
			# Light / Dark / Automatic: what "ERP mode" follows in Settings > Accessibility.
			"desk_theme": user_doc.get("desk_theme") or "Light",
			"site_name": frappe.local.site,
			"roles": user_roles,
			"csrf_token": csrf_token,
			# Crops planned greenhouse -> bed; every other crop is planned by block.
			"bed_crops": _safe_call(_bed_crop_slugs) or [],
			# Crops whose farms have traps (the Traps page is listed only for these).
			"trap_crops": _safe_call(_trap_crop_slugs),
			# What this site runs: {crops, crop_slugs, features}. Explicit settings
			# (Scouting and Crop Protection Settings > Site), not guessed from data.
			# null when the lookup failed: the app then behaves as before.
			"capabilities": _safe_call(_capabilities),
			# Predators set up (linked Item Group + a predator item) and the crops with
			# population; the Biological pages are listed only for these. null = lookup failed.
			"biologicals": _safe_call(_biologicals),
		}
	)
	context.desk_theme = user_doc.get("desk_theme") or "Light"
	context.prefetch_json = json.dumps(_build_prefetch(), default=str)
	context.csrf_token = csrf_token
	return context


def _(msg):
	return frappe._(msg)
