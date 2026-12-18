app_name = "upande_scp"
# What the DESK calls this app. The package is still upande_scp and the React
# app still says Upande SCP in its own headings — this is the name on the desk
# sidebar, the apps screen and the navbar, where the farm is already inside
# Upande's ERP and the prefix says nothing. The logo carries the "Upande" half.
app_title = "SCP"
app_publisher = "Upande"
app_description = "Scouting & Crop Protection Module"
app_email = "info@upande.com"
app_license = "mit"

# Logo shown on the desk app/workspace grid card.
app_logo_url = "/assets/upande_scp/images/upande_logo.png"

# Also surface the app on the /apps launcher screen.
add_to_apps_screen = [
	{
		"name": "upande_scp",
		"logo": "/assets/upande_scp/images/scp_logo.svg",
		"title": "SCP",
		"route": "/app/scp",
	}
]

# Apps
# ------------------

# required_apps = []

# Each item in the list will be shown as an app in the apps page
# add_to_apps_screen = [
# 	{
# 		"name": "upande_scp",
# 		"logo": "/assets/upande_scp/logo.png",
# 		"title": "Upande Scp",
# 		"route": "/upande_scp",
# 		"has_permission": "upande_scp.api.permission.has_app_permission"
# 	}
# ]

# Includes in <head>
# ------------------

# include js, css files in header of desk.html
# app_include_css = "/assets/upande_scp/css/upande_scp.css"
# Same-tab navigation for the /scp_app workspace-sidebar links (Frappe forces
# target="_blank" on URL sidebar items, which we override in scp_desk.js).
app_include_js = [
	"/assets/upande_scp/js/scp_desk.js",
	# The SCP apps-screen tile plays the Upande Webstore animation on hover.
	"/assets/upande_scp/js/scp_logo_motion.js",
]

# include js, css files in header of web template
# web_include_css = "/assets/upande_scp/css/upande_scp.css"
# web_include_js = "/assets/upande_scp/js/upande_scp.js"

# include custom scss in every website theme (without file extension ".scss")
# website_theme_scss = "upande_scp/public/scss/website"

# include js, css files in header of web form
# webform_include_js = {"doctype": "public/js/doctype.js"}
# webform_include_css = {"doctype": "public/css/doctype.css"}

# include js in page
# page_js = {"page" : "public/js/file.js"}

# include js in doctype views
# Desk form scripts (formerly Client Script fixtures, now versioned code).
doctype_js = {
    "Work Order": "public/js/spray_plan_wo_form.js",
    "Item": "public/js/item.js",
    "Spray Product": "public/js/spray_product.js",
    "Warehouse": "public/js/warehouse.js",
    # The "Field units" card; only loads where upande_production installs Production Unit.
    "Production Unit": "public/js/production_unit.js",
    "Pest": "public/js/pest.js",
    "BOM": "public/js/bom.js",
    "Field Unit Automation": "public/js/field_unit_automation.js",
}
doctype_list_js = {"Stock Entry": "public/js/spray_plan_transfers.js"}
# doctype_tree_js = {"doctype" : "public/js/doctype_tree.js"}
# doctype_calendar_js = {"doctype" : "public/js/doctype_calendar.js"}

# Svg Icons
# ------------------
# include app icons in desk: the shared SCP set (stage shapes, weather, notice,
# brand), generated from upande_scp/shared/icons by scripts/build_icons.mjs.
# Use in desk JS as frappe.utils.icon("scp-<category>-<key>"), e.g. "scp-stage-star".
app_include_icons = ["/assets/upande_scp/icons/scp-icons.svg"]

# Home Pages
# ----------

# application home page (will override Website Settings)
# home_page = "login"

# website user home page (by Role)
# role_home_page = {
# 	"Role": "home_page"
# }

# Generators
# ----------

# automatically create page for each record of this doctype
# website_generators = ["Web Page"]

# Jinja
# ----------

# add methods and filters to jinja environment
# jinja = {
# 	"methods": "upande_scp.utils.jinja_methods",
# 	"filters": "upande_scp.utils.jinja_filters"
# }
jinja = {
	"methods": [
		"upande_scp.serverscripts.spray_plan_ops.spray_ticket.ticket_for_print",
	],
}

# Installation
# ------------

# before_install = "upande_scp.install.before_install"
# after_install = "upande_scp.install.after_install"

# Run the canonical pest/disease colour seed on every migrate so a fresh
# install (or a newly added pest doc) gets sensible defaults without manual
# steps. The seed only fills empty colour fields, so operator-set overrides
# are preserved.
after_migrate = [
	# Spray Product Type is a list; keep the seed types present on a fresh install.
	"upande_scp.upande_scp.doctype.spray_product_type.spray_product_type.ensure_product_types",
	"upande_scp.serverscripts.scouting.observation_colors.after_migrate",
	# Declare SCP's Stock Entry fields before the layout pass, so the enforcer
	# has something to place. Stock Entry is shared with three other installed
	# apps, so these must be rebuilt rather than assumed to exist.
	"upande_scp.serverscripts.store.stock_entry_fields.ensure_scp_stock_entry_fields",
	# Every other SCP custom field on a shared doctype (Work Order, BOM, Farm,
	# Warehouse, Item, Notification Log). These used to ship as a Custom Field
	# fixture; a fixture only restores what some site last exported, which is how
	# `Work Order.workflow_state` and `Farm.spray_plan_approvers` came to be
	# missing on a fresh install. Declared in code so every site converges.
	"upande_scp.serverscripts.common.custom_fields.ensure_scp_custom_fields",
	# Crop Scouted.production_field_crop (above, only with upande_production): fill the
	# blank links the items decide unambiguously. Never overwrites a manager's choice.
	"upande_scp.serverscripts.common.crop_groups.after_migrate",
	# upande_asset is optional and may be installed after SCP: make sure its
	# Asset Check Sheet carries the phone's client-id field whenever it is there.
	"upande_scp.serverscripts.asset_checks.setup.after_migrate",
	# The four spray-flow Stock Entry Types. A patch creates these too, but a
	# fresh install marks every patch as done without running it, so the seed
	# never happened on a new site — and approve_and_forward cannot create its
	# transfer without them. See that function's docstring.
	"upande_scp.serverscripts.store.spray_stock_types.ensure_spray_stock_entry_types",
	# The tank-mix Item Group and UOM. These were hardcoded strings ("Chemical
	# Mix", "Tank Mix (1000L)") and are now settings, so the records the settings
	# point at have to exist. See common/tank_mix.py.
	"upande_scp.serverscripts.common.tank_mix.ensure_tank_mix_conventions",
	# The `custom_farm` links on BOM / Spray Team. Declared in code rather than
	# shipped as fixtures because fixture sync OVERWRITES, and a site may already
	# carry its own `custom_farm` on these shared doctypes — this creates only
	# where absent. Must precede the layout pass, same as the Stock Entry fields.
	"upande_scp.serverscripts.common.farm_fields.ensure_farm_fields",
	"upande_scp.serverscripts.common.scouting_tab_layout.enforce",
	# `Bed.unit_type` belongs to upande_core and ships with Bed + Row only. Coffee
	# units are Bands, so SCP appends that option itself rather than editing another
	# app's doctype. Append-only, so a site's own options survive.
	"upande_scp.serverscripts.geo.field_unit_types.after_migrate",
	# The block-grown crops' map geometry (index + per-block lattices) on disk, so a cache clear
	# or a deploy never makes a map load rebuild ~400k triangles (field_store).
	"upande_scp.serverscripts.geo.field_lattice.warm_after_migrate",
	# Scout capture defaults (photos / comments on, max count 15) as real rows on
	# the Single: a missing Check row is cast to 0 on load, so a farm that never
	# opened the settings page would otherwise be switched off by its first save.
	"upande_scp.serverscripts.scouting.capture_settings.ensure_defaults",
	# What the site runs (crops + capabilities, Site tab): fills blanks only, from what
	# the site has now, so an existing site keeps everything and the stored setting is
	# the truth from then on. See common/site_capabilities.py.
	"upande_scp.serverscripts.common.site_capabilities.after_migrate",
]

before_uninstall = [
	"upande_scp.serverscripts.store.stock_entry_fields.remove_scp_stock_entry_fields",
	"upande_scp.serverscripts.common.custom_fields.remove_scp_custom_fields",
]

# Uninstallation
# ------------

# before_uninstall = "upande_scp.uninstall.before_uninstall"
# after_uninstall = "upande_scp.uninstall.after_uninstall"

# Integration Setup
# ------------------
# To set up dependencies/integrations with other apps
# Name of the app being installed is passed as an argument

# before_app_install = "upande_scp.utils.before_app_install"
# after_app_install = "upande_scp.utils.after_app_install"

# Integration Cleanup
# -------------------
# To clean up dependencies/integrations with other apps
# Name of the app being uninstalled is passed as an argument

# before_app_uninstall = "upande_scp.utils.before_app_uninstall"
# after_app_uninstall = "upande_scp.utils.after_app_uninstall"

# Desk Notifications
# ------------------
# See frappe.core.notifications.get_notification_config

# notification_config = "upande_scp.notifications.get_notification_config"

# Permissions
# -----------
# Permissions evaluated in scripted ways

# Row-level visibility for chemical loans: a planner may only ever load requests
# their farms raised or were asked for. Enforced here, not in the UI — filtering
# client-side would leave the rows readable over the REST API.
permission_query_conditions = {
    "Chemical Transfer Request": (
        "upande_scp.serverscripts.spray_plan_creator.loaning_v2.permission_query"
    ),
}

# permission_query_conditions = {
# 	"Event": "frappe.desk.doctype.event.event.get_permission_query_conditions",
# }
#
# has_permission = {
# 	"Event": "frappe.desk.doctype.event.event.has_permission",
# }

# DocType Class
# ---------------
# Override standard doctype classes

# override_doctype_class = {
# 	"ToDo": "custom_app.overrides.CustomToDo"
# }
override_doctype_class = {
	"Stock Entry": "upande_scp.serverscripts.store.spray_stock_entry.SprayStockEntry",
}

# Link an Item to its Chemical / Foliar sidecar on the Item dashboard.
override_doctype_dashboards = {
	"Item": "upande_scp.serverscripts.common.crop_protection.item_dashboard",
}

# Document Events
# ---------------
# Hook on document methods and events

# doc_events = {
# 	"*": {
# 		"on_update": "method",
# 		"on_cancel": "method",
# 		"on_trash": "method"
# 	}
# }

# Invalidate cached dashboard/map payloads when underlying master data changes.
_SCP_CACHE_INVALIDATOR = "upande_scp.serverscripts.common.cache_utils.invalidate_on_change"
_SCP_REALTIME_DIRTY = "upande_scp.serverscripts.common.cache_utils.publish_scouting_dirty"
_SCP_ALIAS_INVALIDATOR = (
    "upande_scp.serverscripts.mobile.greenhouse_alias.clear_cache_on_event"
)
_SCP_CACHE_EVENTS = {
    "on_update": _SCP_CACHE_INVALIDATOR,
    "on_trash": _SCP_CACHE_INVALIDATOR,
}
# Scouting docs also push a "dirty" realtime nudge so live clients can advance
# their delta watermark without polling. on_update covers create + edit; the
# dedicated on_trash entry below ensures deletes still fire even though the
# parent on_update may not.
_SCP_SCOUTING_EVENTS = {
    "on_update": [_SCP_CACHE_INVALIDATOR, _SCP_REALTIME_DIRTY],
    "on_trash": [_SCP_CACHE_INVALIDATOR, _SCP_REALTIME_DIRTY],
    "after_insert": _SCP_REALTIME_DIRTY,
}
doc_events = {
    # Spray-check override rows are signed by whoever saves them (Desk/REST
    # cannot forge another user's override). Limited to spray plans inside.
    "Work Order": {
        "validate": [
            "upande_scp.serverscripts.spray_compliance.api.stamp_overrides",
            # The real stock gate: ledger minus other plans' reservations.
            "upande_scp.serverscripts.spray_plan_creator.reservations.enforce_stock_gate",
        ],
        "before_update_after_submit": "upande_scp.serverscripts.spray_compliance.api.stamp_overrides",
        # The spray-window forecast, kept on the plan at submit (warn-only context).
        "before_submit": "upande_scp.serverscripts.common.weather_window.stamp_snapshot",
        # Live Spray Plan Approvals: tell approvers a plan arrived / moved.
        "after_insert": "upande_scp.serverscripts.spray_plan_ops.approval_realtime.after_insert",
        "on_submit": [
            "upande_scp.serverscripts.spray_plan_ops.approval_realtime.on_submit",
            "upande_scp.serverscripts.spray_plan_creator.batch_claims.notify_work_order",
        ],
        # Every open planning screen refreshes the batches' "free" figures (no queue).
        "on_update": [
            "upande_scp.serverscripts.spray_plan_ops.approval_realtime.on_update",
            "upande_scp.serverscripts.spray_plan_creator.batch_claims.notify_work_order",
        ],
        "on_update_after_submit": "upande_scp.serverscripts.spray_plan_creator.batch_claims.notify_work_order",
        "on_cancel": "upande_scp.serverscripts.spray_plan_creator.batch_claims.notify_work_order",
    },
    "Employee": _SCP_CACHE_EVENTS,
    "Pest": _SCP_CACHE_EVENTS,
    "Plant Disease": _SCP_CACHE_EVENTS,
    "Predator": _SCP_CACHE_EVENTS,
    "Biological Request": _SCP_CACHE_EVENTS,
    "Biological Release": _SCP_CACHE_EVENTS,
    "Weed": _SCP_CACHE_EVENTS,
    "Incident": _SCP_CACHE_EVENTS,
    "Physiological Disorder": _SCP_CACHE_EVENTS,
    "Pests Stages": _SCP_CACHE_EVENTS,
    # Stage roles / weights (stage & variety, piece 4) drive live-pest prevalence.
    "Stage": _SCP_CACHE_EVENTS,
    "Pest Filter": _SCP_CACHE_EVENTS,
    "Disease Stages": _SCP_CACHE_EVENTS,
    "Predator Stages": _SCP_CACHE_EVENTS,
    "Zone": _SCP_CACHE_EVENTS,
    "Bed": _SCP_CACHE_EVENTS,
    "Trap": _SCP_CACHE_EVENTS,
    # Plus the duplicate-greenhouse map: a Warehouse created, renamed or
    # deleted can make a bedless twin appear or disappear, and the map behind
    # `greenhouse_alias` must not outlive that by an hour.
    "Warehouse": {
        **_SCP_CACHE_EVENTS,
        "after_insert": _SCP_ALIAS_INVALIDATOR,
        "after_rename": _SCP_ALIAS_INVALIDATOR,
        "on_update": [_SCP_CACHE_INVALIDATOR, _SCP_ALIAS_INVALIDATOR],
        "on_trash": [_SCP_CACHE_INVALIDATOR, _SCP_ALIAS_INVALIDATOR],
    },
    "Farm": {
        **_SCP_CACHE_EVENTS,
        "validate": [
            "upande_scp.upande_scp.doctype.farm_spray_plan_creator.farm_spray_plan_creator.validate_farm_spray_plan_creators",
            "upande_scp.upande_scp.doctype.farm_spray_plan_approver.farm_spray_plan_approver.validate_farm_spray_plan_approvers",
            "upande_scp.upande_scp.doctype.farm_spray_supervisor.farm_spray_supervisor.validate_farm_spray_supervisors",
        ],
    },
    "Spray Equipment Details": _SCP_CACHE_EVENTS,
    "Item": {
        **_SCP_CACHE_EVENTS,
        "after_insert": "upande_scp.serverscripts.common.crop_protection.on_item_after_insert",
        # Follow the Item's group in and out of the configured chemical/foliar
        # sets. Only `after_insert` was hooked, so an Item moved INTO a
        # configured group later got no Spray Product, and one moved OUT kept a
        # live record that still showed up in every picker.
        "on_update": "upande_scp.serverscripts.common.crop_protection.on_item_update",
    },
    "Orchard Tree": _SCP_CACHE_EVENTS,
    "Triad": {
        # Triads are a Hexa block's prevalence stations too: drop its grid.
        "on_update": [
            "upande_scp.serverscripts.mobile.geo_utils.clear_triad_cache_on_event",
            _SCP_CACHE_INVALIDATOR,
        ],
        "on_trash": [
            "upande_scp.serverscripts.mobile.geo_utils.clear_triad_cache_on_event",
            _SCP_CACHE_INVALIDATOR,
        ],
    },
    # These four were declared in cache_utils' invalidation map but never
    # hooked, so their entries were dead code and the cache never flushed for
    # them. Map Settings was the visible one: setting a farm's coordinates left
    # `get_map_settings` serving the old (0, 0) for a TTL_LONG window, so the
    # maps still opened on open ocean long after the data was fixed.
    "Map Settings": _SCP_CACHE_EVENTS,
    "Farm Map Coordinate": _SCP_CACHE_EVENTS,
    "Cost Center": _SCP_CACHE_EVENTS,
    "Disease Filter": _SCP_CACHE_EVENTS,
    "Crop Scouted": _SCP_CACHE_EVENTS,
    # A shared farm's blocks follow what is planted on them (crop_catalog). These
    # are upande_production's; without it they never fire.
    "Production Crop Cycle": _SCP_CACHE_EVENTS,
    "Production Unit": _SCP_CACHE_EVENTS,
    "Tank And Valve": _SCP_CACHE_EVENTS,
    "Scouting and Crop Protection Settings": _SCP_CACHE_EVENTS,
    "Spray Plan Allowed Farm": _SCP_CACHE_EVENTS,
    "Spray Plan Exclude Keyword": _SCP_CACHE_EVENTS,
    # Scouting payload cache invalidation + realtime "dirty" nudge.
    # Child-table edits don't always touch the parent's `modified`, so each
    # is hooked individually — the invalidator bumps the cache version stamp,
    # and publish_scouting_dirty nudges live clients to re-sync the affected
    # month (see docs/data_caching.md L4 section).
    "Scouting Entry": {
        **_SCP_SCOUTING_EVENTS,
        # Scout evaluation: tag an evaluator's entry (never counted elsewhere) and file it
        # under their Open evaluation for the day.
        "before_insert": "upande_scp.serverscripts.scouting.evaluation.tag_entry",
        "after_insert": [
            _SCP_REALTIME_DIRTY,
            "upande_scp.serverscripts.scouting.evaluation.ensure_open_evaluation",
        ],
        # Block crops: queue the block's cumulative per-ha recompute (enqueue
        # only; never inline in the scout's save).
        "on_update": [
            _SCP_CACHE_INVALIDATOR,
            _SCP_REALTIME_DIRTY,
            "upande_scp.serverscripts.scouting.cumulative_per_ha.on_scouting_entry",
        ],
    },
    # A decided pest confirmation completes (submits) its Scouting Entry.
    "Pest Confirmation": {
        "on_update": "upande_scp.serverscripts.scouting.confirmation.on_assignment_update",
    },
    "Pests Scouting Entry": _SCP_SCOUTING_EVENTS,
    "Diseases Scouting Entry": _SCP_SCOUTING_EVENTS,
    "Trap Scouting Entry": _SCP_SCOUTING_EVENTS,
    # The Data quality / Scouts figures read the entry's fix-to-zone distance from
    # its Metadata row, which the mobile sync inserts after the entry — drop that
    # capture date's quality partials when it lands or changes.
    "Scouting Entry Metadata": {
        "on_update": "upande_scp.serverscripts.common.cache_utils.invalidate_quality_for_doc",
        "on_trash": "upande_scp.serverscripts.common.cache_utils.invalidate_quality_for_doc",
    },
    # Stamp Application Floor Plan Work Orders with their lifecycle state when
    # related Stock Entries are submitted (e.g. Material Transfer for
    # Manufacture -> "Chemical Issued"). Material Issue is fired later from
    # end_spray_session, not from this hook.
    "Stock Entry": {
        "before_validate": [
            # The plan's farm (its greenhouse's Warehouse.custom_farm) on the Farm
            # accounting dimension, parent and rows, not the creator's default
            # User Permission. Runs first so later hooks copy the right farm.
            "upande_scp.serverscripts.store.farm_dimension.stamp",
            # Safety net: force any AFP Manufacture (desk, API, console, mobile)
            # to consume what was transferred into the CSU, not the template BOM.
            "upande_scp.serverscripts.spray_plan_creator.stock_entry_state.before_validate",
            # Block groups: a plan over 2+ joined blocks has its expense posting
            # (the Chemical Spray issue) split by area across the blocks' cost
            # centres. No-op for 0-1 blocks; idempotent.
            "upande_scp.serverscripts.spray_plan_creator.block_groups.split_stock_entry",
        ],
        "on_submit": [
            # A batch another open plan transferred into its CSU (and has not mixed yet) is
            # reserved for it: refuse any entry that eats into it, naming the plan.
            "upande_scp.serverscripts.spray_plan_creator.batch_claims.guard_stock_entry",
            "upande_scp.serverscripts.spray_plan_creator.stock_entry_state.on_submit",
            # Capture chemical-store baselines when stock is received in.
            "upande_scp.serverscripts.spray_plan_creator.loaning.capture_baseline_on_receipt",
            "upande_scp.serverscripts.spray_plan_creator.batch_claims.notify_stock_entry",
        ],
        "on_cancel": "upande_scp.serverscripts.spray_plan_creator.batch_claims.notify_stock_entry",
    },
    # Sprayer exposure ledger: a submitted logsheet writes one row per person
    # x product; a cancelled one removes them. Never blocks the submit.
    "Spray Application Logsheet": {
        "on_submit": "upande_scp.serverscripts.sprayers.exposure.on_submit",
        "on_cancel": "upande_scp.serverscripts.sprayers.exposure.on_cancel",
    },
    # A saved team re-syncs its members (and anyone just removed) into the
    # sprayer register.
    "Spray Team": {
        "on_update": "upande_scp.serverscripts.sprayers.register.on_spray_team_update",
    },
    # Purchase Receipts into a farm chemical store also refresh the baseline.
    "Purchase Receipt": {
        "on_submit": [
            "upande_scp.serverscripts.spray_plan_creator.loaning.capture_baseline_on_receipt",
            # An Ordered procurement cycle moves to Received on its first receipt.
            "upande_scp.serverscripts.store.procurement.on_purchase_receipt_submit",
        ],
    },
}

# Scheduled Tasks
# ---------------


scheduler_events = {
    "cron": {
        # Scout greeting: lifetime-entry baseline for entry milestones (one scan)
        "0 22 * * 0": [
            "upande_scp.serverscripts.scouts.greeting.build_lifetime_baseline"
        ],
        # Every configurable report email (daily scouting summary, weekly trap,
        # coverage, block, spray records, avocado scouts, KEPHIS FCM): one
        # dispatcher reads each report's frequency / day / time from Settings
        # (defaults = the old crons, EAT) and sends what is due, once.
        "*/15 * * * *": [
            "upande_scp.serverscripts.reports.schedule.dispatch"
        ],
        # Manager emails with the pest/disease photos scouts took on general
        # observations (one per entry, pest and stage, after the photos settle).
        "*/5 * * * *": [
            "upande_scp.serverscripts.scouting.pest_mail.notify_observation_photos",
            # A zero-tolerance find still without its photo goes out without one.
            "upande_scp.serverscripts.scouting.zero_tolerance.sweep",
        ],
        # Keep the dashboard aggregates warm. The invalidation stamp bumps at
        # most once per DASH_AGG_BUMP_DEBOUNCE (20 min); running every 10 min
        # means a bump is re-warmed before the next operator opens a dashboard.
        # Every run after the first in a window is a plain Redis read.
        # Measured cold vs warm on kaitetv16: 16,178 ms vs 2,555 ms.
        "*/10 * * * *": [
            "upande_scp.serverscripts.dashboard_aggregates.prewarm.prewarm_dashboard_aggregates",
            # Tell production when a sprayed house is safe to re-enter / harvest.
            "upande_scp.serverscripts.spray_plan_creator.reentry.notify_cleared",
        ],
    },
    "daily": [
        "upande_scp.serverscripts.scouting.scouting_prewarm.daily_prewarm",
        # Cancel AFP spray plans left unapproved for more than 3 days.
        "upande_scp.serverscripts.spray_plan_creator.maintenance.auto_cancel_dormant_plans",
        # Refine every trap's GPS-estimated fixed location with the day's fixes
        # (Manual locations are never touched).
        "upande_scp.serverscripts.traps.trap_location.daily_refresh",
        # Refresh the sprayer register from Employees / teams / logsheets and
        # roll each sprayer's 30-day exposure window forward.
        "upande_scp.serverscripts.sprayers.register.daily",
        # IT monitor: expire phone events past the retention window (setting
        # it_event_retention_days, default 60) and refresh stored device statuses.
        "upande_scp.serverscripts.it_monitor.ingest.daily",
        # Delete procurement practice cycles nobody has touched for 14 days.
        "upande_scp.serverscripts.store.procurement.purge_stale_practice_cycles",
    ],
    "hourly": [
        # Greenhouse sensors: temperature minus dew point <= 2 C for 2 h raises
        # one "scout for downy mildew" notice per greenhouse per day. A no-op
        # on a site without the sensors app.
        "upande_scp.serverscripts.common.condensation.hourly",
        # Keep the current + previous ISO week of scouting payload warm in Redis
        # all day (per-week cache TTL is 1h; writes bust the active week).
        "upande_scp.serverscripts.scouting.scouting_prewarm.hourly_prewarm",
        # Expire chemical loan requests that sat unanswered past their timeout.
        "upande_scp.serverscripts.spray_plan_creator.loaning.expire_dormant_requests",
        # Daily Chemical Planning Progress Update — sends at the GM-configured
        # EAT hour (self-gated; once per day).
        "upande_scp.serverscripts.reports.send_chemical_progress_email.send_chemical_progress_email",
        # Thresholds → Scouting Alerts → in-app notifications (category
        # "scouting", never email). Self-gated: one run per 50 min across workers.
        "upande_scp.serverscripts.scouting.thresholds_check.run_threshold_check",
        # Hourly notification summaries (per crop and notice, from the notification
        # event log). The fixed 17:00 alert digest (scouting.alert_digest.send_alert_digest)
        # is retired: alerts are the "threshold_alert" notice, whose level and time
        # are now set per crop; its code stays for the renderer and its tests.
        "upande_scp.serverscripts.notify.digest.run_hourly",
    ],
    # Daily / weekly / monthly notification summaries run from the 15-minute
    # dispatcher above (reports.schedule.dispatch -> notify.digest.run_slots).
    "weekly": [
        # Notification events older than 400 days.
        "upande_scp.serverscripts.notify.digest.purge_weekly",
    ],
}

# scheduler_events = {
# 	"all": [
# 		"upande_scp.tasks.all"
# 	],
# 	"daily": [
# 		"upande_scp.tasks.daily"
# 	],
# 	"hourly": [
# 		"upande_scp.tasks.hourly"
# 	],
# 	"weekly": [
# 		"upande_scp.tasks.weekly"
# 	],
# 	"monthly": [
# 		"upande_scp.tasks.monthly"
# 	],
# }

# Testing
# -------

# before_tests = "upande_scp.install.before_tests"

# Overriding Methods
# ------------------------------

# Crop access gate.
#
# A user sees the crops grown on farms belonging to their Employee's company, and to
# every company beneath it in the tree. `crop_scope` resolves that chain; these two
# hooks apply it to everything generic — list views, link dropdowns, standard reports,
# REST, and the workspace's crop tiles, which need no change of their own because the
# SCP Navigation block reads `Crop Scouted` through a permission-checked
# `frappe.db.get_list`.
#
# Hooks cannot reach `frappe.get_all` or raw SQL, which is most of this app's read
# path, so SCP's own endpoints opt in by calling `crop_scope` directly. See
# docs/superpowers/specs/2026-08-28-crop-access-gate-design.md.
_SCOPE = "upande_scp.serverscripts.common.crop_scope"

# Added to the dict above (Chemical Transfer Request), not replacing it: a second plain
# assignment here used to drop the chemical-loan farm filter silently.
permission_query_conditions.update({
	"Crop Scouted": f"{_SCOPE}.crop_query_condition",
	"Scouting Entry": f"{_SCOPE}.scouting_entry_query_condition",
	# Only Application Floor Plans are scoped — see `work_order_query_condition`.
	"Work Order": f"{_SCOPE}.work_order_query_condition",
	# A crop group is seen through the crops it holds (common/crop_groups).
	"SCP Crop Group": "upande_scp.serverscripts.common.crop_groups.group_query_condition",
})

has_permission = {
	"Crop Scouted": f"{_SCOPE}.crop_has_permission",
	"Scouting Entry": f"{_SCOPE}.scouting_entry_has_permission",
	"Work Order": f"{_SCOPE}.work_order_has_permission",
	"SCP Crop Group": "upande_scp.serverscripts.common.crop_groups.group_has_permission",
}

# Bare-path aliases for the handset.
#
# The Upande-Scout app posts to short paths like `/api/method/start_work_order`, which
# Frappe only resolves via an API-type Server Script. Those scripts were dropped on
# 2026-07-17 (`57e09ce`) after an audit that found "no in-repo caller" — true of this
# repository, and false of the app, which is where the callers live. Every handset lost
# its spray list and its bed lookups.
#
# `frappe.handler.execute_cmd` consults this map before the Server Script map and before
# `get_attr`, so aliasing here fixes the binaries already in the field without a rebuild,
# and keeps the implementations as versioned, greppable, testable code.
#
# Anything added here MUST stay: a build in the field can outlive several releases, and
# these paths are its only way in.
override_whitelisted_methods = {
	"fetchScheduledApplications": (
		"upande_scp.serverscripts.mobile.scheduled_applications.fetchScheduledApplications"
	),
	"fetchGreenhouseBeds": (
		"upande_scp.serverscripts.mobile.greenhouse_beds.fetchGreenhouseBeds"
	),
	"start_work_order": (
		"upande_scp.serverscripts.mobile.start_work_order.start_work_order"
	),
	"update_work_order_dates": (
		"upande_scp.serverscripts.mobile.start_work_order.update_work_order_dates"
	),
	"update_work_order_team": (
		"upande_scp.serverscripts.spray_plan_creator.spray_session.update_work_order_team"
	),
}
#
# each overriding function accepts a `data` argument;
# generated from the base implementation of the doctype dashboard,
# along with any modifications made in other Frappe apps
# override_doctype_dashboards = {
# 	"Task": "upande_scp.task.get_dashboard_data"
# }

# exempt linked doctypes from being automatically cancelled
#
# auto_cancel_exempted_doctypes = ["Auto Repeat"]

# Ignore links to specified DocTypes when deleting documents
# -----------------------------------------------------------

# ignore_links_on_delete = ["Communication", "ToDo"]

# Request Events
# ----------------
# before_request = ["upande_scp.utils.before_request"]
# after_request = ["upande_scp.utils.after_request"]

# TEMP: diagnose mobile 403s on the spray-session/start path.
# Disabled: the upande_scp.diagnostics module was never committed (local-only),
# so these references 500 every request on any environment that lacks it. Restore
# the module first, then re-enable.
# before_request = ["upande_scp.diagnostics.request_log.before_request"]
# after_request = ["upande_scp.diagnostics.request_log.after_request"]

# Job Events
# ----------
# before_job = ["upande_scp.utils.before_job"]
# after_job = ["upande_scp.utils.after_job"]

# User Data Protection
# --------------------

# user_data_fields = [
# 	{
# 		"doctype": "{doctype_1}",
# 		"filter_by": "{filter_by}",
# 		"redact_fields": ["{field_1}", "{field_2}"],
# 		"partial": 1,
# 	},
# 	{
# 		"doctype": "{doctype_2}",
# 		"filter_by": "{filter_by}",
# 		"partial": 1,
# 	},
# 	{
# 		"doctype": "{doctype_3}",
# 		"strict": False,
# 	},
# 	{
# 		"doctype": "{doctype_4}"
# 	}
# ]

# Authentication and authorization
# --------------------------------

# auth_hooks = [
# 	"upande_scp.auth.validate"
# ]

# Automatically update python controller files with type annotations for this app.
# export_python_type_annotations = True

# default_log_clearing_doctypes = {
# 	"Logging DocType Name": 30  # days to retain logs
# }
# Clean-URL rewrites for the legacy desk www pages (rose_scouting,
# avocado_scouts_map, observations_map, new_application_floor_plan, etc.)
# were removed once the React app (/scp_app) became the sole UI. Kept as an
# empty list so the hook stays declared.
website_route_rules = []

fixtures = [
    # NOTE: reference data no longer shipped as fixtures — populate per site:
    #   * Stage catalog        -> patch seed_stage_catalog.py (+ docs/reference-data-seeding.md)
    #   * Crop Scouted         -> docs/reference-data-seeding.md
    # Trap Report Settings was removed entirely (feature retired).
    # Desk workspace custom blocks (SCP Dashboard / Scout Map / Navigation).
    {"doctype": "Custom HTML Block"},
    # NOTE: Custom Fields are no longer shipped as fixtures. Every SCP custom
    # field on a shared doctype is declared in code and rebuilt on
    # after_migrate:
    #   * serverscripts/common/custom_fields.py    — Work Order, BOM, Farm,
    #     Warehouse, Item, Notification Log (+ their child tables)
    #   * serverscripts/store/stock_entry_fields.py — Stock Entry
    #   * serverscripts/common/farm_fields.py       — custom_farm on BOM /
    #     Spray Team (create-only, never overwrites a site's own)
    # A fixture only restores what some site last exported, so a field that was
    # never exported is absent on every fresh install — which is how
    # `Work Order.workflow_state` and `Farm.spray_plan_approvers` went missing
    # on staging. Declaring them converges every site.
    # NOTE: Client Scripts are no longer shipped as fixtures. Desk form scripts
    # now live in code under public/js/ wired via doctype_js above. The legacy
    # "Spray Plan Approval v7" list-view approval UI was dropped (the React
    # Approvals page replaces it).
    # NOTE: Server Scripts are no longer shipped as fixtures. The only live one
    # ("Zone Atomation Tool" / createBedsAndZones) was moved into code at
    # upande_scp.upande_scp.doctype.field_unit_automation.field_unit_automation.run; the
    # rest were dead (their callers were the removed www pages).
    # NOTE: the "Spray Plan" Print Format is no longer a fixture — it's a
    # standard app print format in code at
    # upande_scp/upande_scp/print_format/spray_plan/spray_plan.json.
    {
        # Workflow State master data — the Frappe Workflow itself was deleted
        # (see delete_application_floor_plan_workflow patch), but the
        # workflow_state Custom Field on Work Order still holds these values,
        # set/read by the spray-plan code. These records back that field.
        "doctype": "Workflow State",
        "filters": [["name", "in", [
            "Pending Submission", "Awaiting Approval", "Approved",
            "Chemical Issued", "Tank Mix Manufactured", "Spraying In Progress", "Completed"
        ]]]
    },
    # Role definitions owned by this app. Mobile chemical/spray-application
    # flow runs as Spray Supervisor.
    {
        "doctype": "Role",
        "filters": [["name", "in", [
            "SCP General Manager", "SCP Spray Supervisor", "SCP Spray Plan Creator",
            "SCP Spray Plan Approver", "SCP Scout", "SCP Chemical Store Keeper",
            "SCP Scouting User", "SCP Production Supervisor", "SCP Farm Manager", "SCP CEO",
            "SCP Scouting Evaluator"
        ]]]
    }
    # NOTE: We deliberately do NOT export permissions (Custom DocPerm) from
    # this app. Role permissions are managed per-site, not shipped as fixtures.
    # {
    #     "doctype": "Insights Workbook",
    #     "filters": [
    #         ["title", "=", "Scouting & Crop Protection"]
    #     ]
    # },
    # {
    #     "doctype": "Insights Query v3",
    #     "filters": [
    #             ["title", "in", [
    #                "Physiological Disorder Trends",
    #                 "Total Greenhouses",
    #                 "Application Floor Plan Schedule",
    #                 "Application Floor Plans Status",
    #                 "Total Greenhouses Scouted",
    #                 "Bed Coverage",
    #                 "Daily Chemical Cost",
    #                 "Monthly Chemical Usage",
    #                 "Daily Chemical Usage",
    #                 "Weed Trends",
    #                 "Predator Trends By Stage",
    #                 "Pest Trends By Stage",
    #                 "Disease Trends By Stage",
    #                 "Scout Movement",
    #                 "Scout Performance",
    #                 "Greenhouse Coverage Percentage",
    #                 "Minutes Per Bed",
    #                 "Incident Observations",
    #                 "Physiological Observations",
    #                 "Predator Observations",
    #                 "Weeds Observations",
    #                 "Disease Observations",
    #                 "Pest Observations"
    #             ]]
    #         ]
    # },
    # {
    #     "doctype": "Insights Chart v3",
    #     "filters": [
    #             ["title", "in", [
    #                 "Physiological Disorder Trends",
    #                 "Weed Trends",
    #                 "Predator Trends By Stage",
    #                 "Pest Trends By Stage",
    #                 "Disease Trends By Stage",
    #                 "Application Schedule",
    #                 "Application Floor Plan Tiles",
    #                 "Total Greenhouses Scouted",
    #                 "Bed Coverage",
    #                 "Total Greenhouses",
    #                 "Daily Chemical Cost",
    #                 "Monthly Chemical Usage",
    #                 "Daily Chemical Usage",
    #                 "Scout Movement (Total Zones Covered Every 5 minutes)",
    #                 "Scout Performance",
    #                 "Greenhouse Coverage Percentage(Beds)",
    #                 "Minutes Per Bed",
    #                 "Incident Observations Per greenhouse",
    #                 "Physiological Observations Per Greenhouse",
    #                 "Predator Observations Per Greenhouse",
    #                 "Weed Observations Per Greenhouse",
    #                 "Disease Observations Per Greenhouse",
    #                 "Pest Observations Per Greenhouse"
    #             ]]
    #         ]
    # },
    # {
    #     "doctype": "Insights Dashboard v3",
    #     "filters": [
    #             ["title", "in", [
    #                "Scouting Observation Trends",
    #                "Chemicals Dashboard",
    #                "Scouting Efficiency Dashboard"
    #             ]]
    #         ]
    # }
]
