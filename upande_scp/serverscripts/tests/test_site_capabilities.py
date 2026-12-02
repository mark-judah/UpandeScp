"""site_capabilities: what a site runs, and the server refusing what it doesn't.

Runs under plain pytest or `bench run-tests`: the stored settings and the crop
catalog are patched, so no site (and no migrate) is needed."""

from unittest.mock import patch

import frappe
import pytest

from upande_scp.serverscripts.common import site_capabilities as SC

CATALOG = {"crops": ["Avocado", "Coffee", "Rose"]}


def stored(flags=None, crops=()):
	return {"flags": {cap: None for cap in SC.CAPABILITIES} | (flags or {}), "crops": list(crops)}


@pytest.fixture
def site():
	"""Install a stored setting for one test: `site(flags, crops)`."""

	def install(flags=None, crops=()):
		SC.clear_cache()
		frappe.local.flags[SC._CACHE_ATTR] = stored(flags, crops)

	with patch(
		"upande_scp.serverscripts.common.crop_catalog.catalog", return_value=CATALOG
	):
		yield install
	SC.clear_cache()


def test_unset_means_everything_on(site):
	site()
	assert all(SC.has(cap) for cap in SC.CAPABILITIES)
	assert SC.enabled_crops() == ["Avocado", "Coffee", "Rose"]


def test_a_switched_off_capability_is_off_and_others_stay_on(site):
	site({"traps": False, "finances": True})
	assert SC.has("traps") is False
	assert SC.has("finances") is True
	assert SC.has("spraying") is True


def test_unknown_capability_is_an_error_not_a_yes(site):
	site()
	with pytest.raises(ValueError):
		SC.has("tarps")


def test_configured_crops_narrow_the_catalog(site):
	site(crops=["Rose"])
	assert SC.enabled_crops() == ["Rose"]
	assert SC.crop_enabled("rose") is True
	assert SC.crop_enabled("Avocado") is False
	assert SC.crop_enabled("") is True  # the back-compat "no crop" call


def test_resolve_crops_is_case_insensitive_and_drops_unknown():
	assert SC.resolve_crops(["rose", "Ghost"], ["Rose", "Coffee"]) == ["Rose"]
	assert SC.resolve_crops([], ["Rose", "Coffee"]) == ["Coffee", "Rose"]


def test_as_dict_carries_crops_slugs_and_features(site):
	site({"procurement": False}, crops=["Rose", "Coffee"])
	d = SC.as_dict()
	assert d["crops"] == ["Coffee", "Rose"]
	assert d["crop_slugs"] == ["coffee", "rose"]
	assert d["features"]["procurement"] is False
	assert d["features"]["traps"] is True
	assert set(d["features"]) == set(SC.CAPABILITIES)


def test_require_capability_refuses_when_off(site):
	site({"finances": False})
	with pytest.raises(frappe.PermissionError):
		SC.require_capability("finances")
	SC.require_capability("traps")  # still on: no raise


def test_require_capability_refuses_a_disabled_crop(site):
	site(crops=["Rose"])
	with pytest.raises(frappe.PermissionError):
		SC.require_capability("traps", crop="Avocado")
	SC.require_capability("traps", crop="Rose")


def test_requires_decorator_guards_the_function(site):
	calls = []

	@SC.requires("traps")
	def endpoint(x):
		calls.append(x)
		return x

	site({"traps": False})
	with pytest.raises(frappe.PermissionError):
		endpoint(1)
	assert calls == []
	site({"traps": True})
	assert endpoint(2) == 2


def test_flag_parsing():
	assert SC._as_flag(None) is None
	assert SC._as_flag("") is None
	assert SC._as_flag("0") is False
	assert SC._as_flag("1") is True
	assert SC._as_flag(1.0) is True


def test_every_view_maps_to_a_known_capability():
	assert set(SC.VIEW_CAPABILITY.values()) <= set(SC.CAPABILITIES)


def test_view_enabled(site):
	site({"traps": False})
	assert SC.view_enabled("traps") is False
	assert SC.view_enabled("dashboard") is True  # owned by no capability


def test_the_gated_endpoints_are_decorated():
	"""Hiding in the UI must not leave the API open: the main endpoints of the
	traps, application plan and finances areas refuse when the capability is off."""
	from upande_scp.serverscripts.reports import finance_budget, finances
	from upande_scp.serverscripts.scouting import scouting_metrics_api
	from upande_scp.serverscripts.spray_plan_creator import bootstrap
	from upande_scp.serverscripts.traps import trap_location, trap_reading
	from upande_scp.serverscripts.finance import budgets
	from upande_scp.serverscripts.store import procurement

	by_cap = {
		"traps": [trap_location.get_trap_locations, trap_reading.get_latest_trap_reading,
			scouting_metrics_api.get_traps_by_greenhouse],
		"spraying": [bootstrap.fetch_creator_bootstrap, scouting_metrics_api.get_application_plan_bootstrap],
		"finances": [finances.chemical_cost_by_target, finance_budget.budget_vs_actual,
			budgets.cycle_money, budgets.draft_budgets],
		"procurement": [procurement.list_cycles, procurement.create_cycle],
	}
	for cap, fns in by_cap.items():
		SC.clear_cache()
		frappe.local.flags[SC._CACHE_ATTR] = stored({cap: False})
		for fn in fns:
			with pytest.raises(frappe.PermissionError):
				fn()  # refused before any argument is used
	SC.clear_cache()


def test_ensure_defaults_fills_blanks_only():
	"""Capabilities with a stored row are untouched; the rest get 1."""
	meta = type("M", (), {"get_field": lambda self, f: object()})()
	written = []
	with patch.object(SC.frappe.db, "exists", return_value=True), patch.object(
		SC.frappe, "get_meta", return_value=meta
	), patch.object(
		SC.frappe.db, "sql", return_value=[("cap_traps",), ("cap_finances",)]
	), patch.object(
		SC.frappe.db, "set_single_value", side_effect=lambda dt, f, v: written.append((f, v))
	), patch.object(SC.frappe.db, "table_exists", return_value=False):
		SC.ensure_defaults()
	fields = {f for f, _ in written}
	assert "cap_traps" not in fields and "cap_finances" not in fields
	assert "cap_spraying" in fields and all(v == 1 for _, v in written)
	SC.clear_cache()
