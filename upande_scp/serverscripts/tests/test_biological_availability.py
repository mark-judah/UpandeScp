"""Who sees the Biological pages: predator setup and per-crop population.

Pure / patched, no site needed:

    PYTHONPATH=$PWD ../../env/bin/python -m pytest upande_scp/serverscripts/tests/test_biological_availability.py -q
"""

from types import SimpleNamespace
from unittest import mock

import frappe
import pytest

from upande_scp.serverscripts.biologicals import availability as A

FARM_CROP = {"Karen": "Rose", "Mutara": "Avocado", "Kapchorua": "Coffee"}


def test_population_from_farm_activity_any_structure():
	# a request/duty/release on a rose farm (bed), an avocado farm (tree) and a coffee farm (hexa)
	assert A.population_crops(FARM_CROP, {"Karen", "Mutara", "Kapchorua"}, []) == {"Rose", "Avocado", "Coffee"}


def test_population_ignores_farms_with_no_crop():
	assert A.population_crops(FARM_CROP, {"Nowhere"}, []) == set()


def test_population_from_predator_counts_uses_entry_crop_then_station_crop():
	rows = [("Avocado", ""), ("", "Coffee"), ("", "")]
	assert A.population_crops(FARM_CROP, set(), rows) == {"Avocado", "Coffee"}


def test_no_activity_no_population():
	assert A.population_crops(FARM_CROP, set(), []) == set()


@pytest.fixture
def site():
	started = []

	def install(*, cap=True, groups=("Biologicals",), linked=1, crops=("Avocado",), enabled=("Avocado", "Rose")):
		stack = [
			mock.patch.object(A.site_capabilities, "has", return_value=cap),
			mock.patch.object(A.site_capabilities, "enabled_crops", return_value=list(enabled)),
			mock.patch.object(A, "linked_groups", return_value=list(groups)),
			mock.patch.object(A, "predators_linked", return_value=linked),
			mock.patch.object(A, "_population", return_value=set(crops)),
			# no cache in a unit test: build every time
			mock.patch.object(A, "get_or_set", side_effect=lambda _k, builder, ttl=0: builder()),
		]
		for p in stack:
			p.start()
			started.append(p)

	yield install
	for p in started:
		p.stop()


def test_set_up_with_population_lists_only_those_crops(site):
	site()
	assert A.bootstrap_payload() == {"setup": True, "crop_slugs": ["avocado"]}


def test_no_linked_group_means_not_set_up_even_with_activity(site):
	site(groups=())
	assert A.bootstrap_payload() == {"setup": False, "crop_slugs": []}


def test_linked_group_but_no_predator_item_is_not_set_up(site):
	site(linked=0)
	assert A.bootstrap_payload() == {"setup": False, "crop_slugs": []}


def test_capability_off_hides_everything(site):
	site(cap=False)
	assert A.bootstrap_payload() == {"setup": False, "crop_slugs": []}


def test_a_crop_the_site_does_not_run_is_not_listed(site):
	site(crops=("Avocado", "Coffee"), enabled=("Avocado",))
	assert A.bootstrap_payload()["crop_slugs"] == ["avocado"]


def test_setup_endpoints_refuse_a_plain_user():
	with mock.patch.object(frappe, "session", SimpleNamespace(user="someone@example.com")), mock.patch(
		"frappe.get_roles", return_value=["SCP Scout"]
	), mock.patch.object(frappe, "throw", side_effect=lambda msg, exc=frappe.ValidationError: (_ for _ in ()).throw(exc(msg))):
		with pytest.raises(frappe.PermissionError):
			A.get_biological_setup()
		with pytest.raises(frappe.PermissionError):
			A.save_biological_setup(1, "[]")
