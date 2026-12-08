"""Crop groups on a site: the one-unit rule on save, Copy from Production (rerun,
manual groups, no production), scope, and a group's dashboard.

Everything a test writes is rolled back in tearDown.
"""

import json
import unittest
from unittest.mock import patch

import frappe

from upande_scp.serverscripts.common import crop_groups as G
from upande_scp.serverscripts.common import custom_fields as CF

UNITS = "upande_scp.serverscripts.common.crop_profile.primary_units"
ALLOWED = "upande_scp.serverscripts.common.crop_scope.allowed_crops"
PRODUCTION = "upande_scp.serverscripts.common.planting.production_available"


def _crops(n):
	crops = frappe.get_all("Crop Scouted", pluck="name", order_by="name asc", limit=n)
	if len(crops) < n:
		raise unittest.SkipTest(f"needs {n} scouted crops")
	return crops


def _two_crops():
	return _crops(2)


def _new_group(name, crops):
	doc = frappe.new_doc(G.DOCTYPE)
	doc.group_name = name
	for c in crops:
		doc.append("crops", {"crop": c})
	return doc


class _Rollback(unittest.TestCase):
	"""Starts from no groups at all (the site's own come back on rollback)."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("crop_groups_test")
		frappe.db.delete(G.CHILD, {"parenttype": G.DOCTYPE})
		frappe.db.delete(G.DOCTYPE)

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback(save_point="crop_groups_test")


class TestOneUnitPerGroup(_Rollback):
	def test_crops_on_different_units_are_refused_with_names(self):
		a, b = _two_crops()
		with patch(UNITS, return_value={a: "Zone", b: "Triad"}):
			with self.assertRaises(frappe.ValidationError) as ctx:
				_new_group("_Test Mixed", [a, b]).insert()
		msg = str(ctx.exception)
		self.assertIn(f"{a} (zones)", msg)
		self.assertIn(f"{b} (triads)", msg)

	def test_same_unit_and_unknown_unit_are_allowed(self):
		a, b = _two_crops()
		with patch(UNITS, return_value={a: "Triad", b: ""}):
			doc = _new_group("_Test Same", [a, b, a]).insert()
		self.assertEqual([r.crop for r in doc.crops], [a, b])  # the repeat is dropped

	def test_two_groups_cannot_share_an_address(self):
		a, _ = _two_crops()
		with patch(UNITS, return_value={}):
			_new_group("_Test Slug", [a]).insert()
			with self.assertRaises(frappe.ValidationError):
				_new_group("_test  slug", [a]).insert()


class TestOneGroupPerCrop(_Rollback):
	def test_a_crop_in_another_group_is_refused_naming_it(self):
		a, b = _two_crops()
		with patch(UNITS, return_value={}):
			_new_group("_Test First", [a]).insert()
			with self.assertRaises(frappe.ValidationError) as ctx:
				G.save_crop_group("_Test Second", crops=json.dumps([a, b]))
		self.assertIn(f"{a} is already in _Test First", str(ctx.exception))

	def test_a_disabled_group_holds_nothing_until_enabled(self):
		a, _ = _two_crops()
		with patch(UNITS, return_value={}):
			off = _new_group("_Test Off", [a])
			off.enabled = 0
			off.insert()
			_new_group("_Test On", [a]).insert()
			off.reload()
			off.enabled = 1
			with self.assertRaises(frappe.ValidationError):
				off.save()

	def test_resaving_a_group_with_its_own_crops_is_fine(self):
		a, b = _two_crops()
		with patch(UNITS, return_value={}):
			_new_group("_Test Self", [a, b]).insert()
			G.save_crop_group("_Test Self", crops=json.dumps([b, a]), name="_Test Self")

	def test_duplicates_are_reported_not_changed(self):
		a, _ = _two_crops()
		with patch(UNITS, return_value={}):
			_new_group("_Test One", [a]).insert()
			other = _new_group("_Test Two", [a])
			other.flags.ignore_validate = True
			other.insert()
		before = G.load_groups()
		with patch.object(frappe, "log_error"):
			dups = G.check_duplicate_crops(verbose=False)
		self.assertEqual(dups, [{"crop": a, "groups": ["_Test One", "_Test Two"]}])
		self.assertEqual(G.load_groups(), before)

	def test_the_settings_list_names_each_crops_group(self):
		a, _ = _two_crops()
		with patch(UNITS, return_value={}):
			_new_group("_Test Owner", [a]).insert()
		crops = {c["crop"]: c for c in G.get_crop_groups(with_settings=1)["crops"]}
		self.assertEqual(crops[a]["group"], "_Test Owner")


class TestCopyFromProduction(_Rollback):
	def setUp(self):
		super().setUp()
		if not G.link_field_ready():
			raise unittest.SkipTest("upande_production is not installed")

	def _groups(self):
		return {g["group_name"]: g for g in G.load_groups()}

	def test_apply_then_rerun_changes_nothing(self):
		G.copy_from_production(G.SOURCE_SECTION, apply=1)
		first = self._groups()
		again = G.copy_from_production(G.SOURCE_SECTION, apply=0)
		self.assertEqual({g["action"] for g in again["groups"]} - {"conflict"}, {"unchanged"})
		G.copy_from_production(G.SOURCE_SECTION, apply=1)
		self.assertEqual(self._groups(), first)

	def test_dry_run_writes_nothing(self):
		before = self._groups()
		plan = G.copy_from_production(G.SOURCE_SECTION, apply=0)
		self.assertFalse(plan["applied"])
		self.assertEqual(self._groups(), before)

	def test_a_manual_group_is_never_touched(self):
		a, _ = _two_crops()
		with patch(UNITS, return_value={}):
			_new_group("_Test Manual", [a]).insert()
		G.copy_from_production(G.SOURCE_SECTION, apply=1)
		manual = self._groups()["_Test Manual"]
		self.assertEqual((manual["source"], manual["crops"], manual["enabled"]), ("Manual", [a], 1))

	def test_a_crop_a_manual_group_holds_is_skipped_and_reruns_agree(self):
		links = G._crop_links()
		held = next((c for c, fc in sorted(links.items()) if fc), None)
		if not held:
			self.skipTest("no crop linked to Production")
		with patch(UNITS, return_value={}):
			_new_group("_Test Holder", [held]).insert()
		plan = G.copy_from_production(G.SOURCE_SECTION, apply=1)
		self.assertIn(held, [s["crop"] for s in plan["skipped"]])
		for g in G.load_groups():
			if g["group_name"] != "_Test Holder" and g["enabled"]:
				self.assertNotIn(held, g["crops"])
		again = G.copy_from_production(G.SOURCE_SECTION, apply=0)
		self.assertEqual({g["action"] for g in again["groups"]} - {"conflict"}, {"unchanged"})
		self.assertEqual(again["skipped"], plan["skipped"])
		self.assertEqual(G.check_duplicate_crops(verbose=False), [])

	def test_copied_groups_hold_linked_crops_only(self):
		plan = G.copy_from_production(G.SOURCE_SECTION, apply=1)
		links = G._crop_links()
		for g in plan["groups"]:
			if g["action"] == "conflict":
				continue
			fcs = {links.get(c) for c in g["crops"]}
			rec = [r for r in G._source_records(G.SOURCE_SECTION) if r["name"] == g["source_name"]][0]
			self.assertTrue(fcs <= set(rec["field_crops"]), g)

	def test_mixed_units_split_on_apply(self):
		recs = G._source_records(G.SOURCE_SECTION)
		big = max(recs, key=lambda r: len(r["field_crops"]))
		links = G._crop_links()
		crops = sorted(c for c, fc in links.items() if fc in big["field_crops"])
		if len(crops) < 2:
			self.skipTest("no section with two linked crops")
		units = {c: ("Zone" if i == 0 else "Triad") for i, c in enumerate(crops)}
		with patch(UNITS, return_value=units):
			plan = G.copy_from_production(G.SOURCE_SECTION, apply=1)
		mine = [g for g in plan["groups"] if g["source_name"] == big["name"] and g["action"] != "conflict"]
		self.assertEqual({g["unit"] for g in mine}, {"Zone", "Triad"})
		for g in mine:
			self.assertIn(G.SPLIT_SEPARATOR, g["group_name"])
			self.assertTrue(frappe.db.exists(G.DOCTYPE, g["name"]))


class TestWithoutProduction(_Rollback):
	def test_copy_is_a_no_op(self):
		before = G.load_groups()
		with patch(PRODUCTION, return_value=False):
			out = G.copy_from_production(G.SOURCE_SECTION, apply=1)
			self.assertFalse(out["production_available"])
			self.assertEqual(out["groups"], [])
			self.assertEqual(G.autolink_production_crops(), {"linked": {}, "unmatched": []})
			self.assertFalse(G.get_crop_groups()["production_available"])
		self.assertEqual(G.load_groups(), before)

	def test_the_link_field_is_declared_only_with_production(self):
		real = frappe.db.exists

		def exists(dt, name=None, *a, **k):
			if dt == "DocType" and name in ("Production Field Crop", "Production Unit"):
				return None
			return real(dt, name, *a, **k)

		with patch.object(frappe.db, "exists", side_effect=exists):
			spec = CF._field_spec()
		self.assertEqual(spec["Crop Scouted"], [])


class TestScope(_Rollback):
	def test_a_user_sees_groups_through_their_crops_only(self):
		a, b, c = _crops(3)
		with patch(UNITS, return_value={}):
			_new_group("_Test Scoped", [a, b]).insert()
			_new_group("_Test Hidden", [c]).insert()
		with patch(ALLOWED, return_value={a}):
			out = {g["group_name"]: g for g in G.get_crop_groups()["groups"]}
			self.assertEqual(out["_Test Scoped"]["crops"], [a])
			self.assertNotIn("_Test Hidden", out)
			cond = G.group_query_condition("someone@example.com")
			self.assertIn(frappe.db.escape(a), cond)
			self.assertFalse(G.group_has_permission(frappe.get_doc(G.DOCTYPE, "_Test Hidden")))
		with patch(ALLOWED, return_value=set()):
			self.assertEqual(G.group_query_condition("someone@example.com"), "1=0")

	def test_a_scoped_manager_keeps_the_crops_they_cannot_see(self):
		a, b = _two_crops()
		with patch(UNITS, return_value={}):
			_new_group("_Test Keep", [a, b]).insert()
			with patch(ALLOWED, return_value={a}):
				G.save_crop_group("_Test Keep", crops=json.dumps([a]), name="_Test Keep")
		self.assertEqual(
			sorted(r.crop for r in frappe.get_doc(G.DOCTYPE, "_Test Keep").crops), sorted([a, b])
		)


class TestGroupDashboard(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")

	def test_several_crops_add_up_and_count_scouts_once(self):
		from upande_scp.serverscripts import dashboard_aggregates as D

		crops = frappe.get_all("Crop Scouted", pluck="name", order_by="name asc", limit=3)
		if len(crops) < 2:
			self.skipTest("needs two scouted crops")
		base = {"from_date": "2026-01-01", "to_date": "2026-12-31"}
		multi = D.overview(**base, crop=json.dumps(crops))
		singles = [D.overview(**base, crop=c) for c in crops]
		self.assertEqual(
			multi["rangeTotals"]["pests"], sum(s["rangeTotals"]["pests"] for s in singles)
		)
		self.assertLessEqual(multi["kpis"]["totalScouts"], sum(s["kpis"]["totalScouts"] for s in singles))
		self.assertGreaterEqual(multi["kpis"]["totalScouts"], max(s["kpis"]["totalScouts"] for s in singles))
		self.assertFalse(any(k.startswith("_") for k in multi))
		self.assertFalse(any(k.startswith("_") for k in singles[0]))

	def test_a_single_crop_view_refuses_several(self):
		from upande_scp.serverscripts import dashboard_aggregates as D

		crops = frappe.get_all("Crop Scouted", pluck="name", limit=2)
		if len(crops) < 2:
			self.skipTest("needs two scouted crops")
		# Heatmaps still show one crop at a time (Trends and Traps take a group).
		with self.assertRaises(frappe.ValidationError):
			D.heatmaps_grid(from_date="2026-01-01", to_date="2026-01-31", crop=json.dumps(crops))


class TestRateBasis(_Rollback):
	def test_save_and_load_rate_basis(self):
		(a,) = _crops(1)
		name = G.save_crop_group("_Test Dose", crops=json.dumps([a]), rate_basis="Water")["name"]
		row = next(g for g in G.get_crop_groups(include_disabled=1)["groups"] if g["name"] == name)
		self.assertEqual(row["rate_basis"], "Water")
		# omitted leaves it alone (rename / reorder / copy callers)
		G.save_crop_group("_Test Dose", crops=json.dumps([a]), name=name)
		self.assertEqual(frappe.db.get_value(G.DOCTYPE, name, "rate_basis"), "Water")
		# blank clears it
		G.save_crop_group("_Test Dose", crops=json.dumps([a]), name=name, rate_basis="")
		self.assertFalse(frappe.db.get_value(G.DOCTYPE, name, "rate_basis"))

	def test_junk_rate_basis_is_refused(self):
		(a,) = _crops(1)
		with self.assertRaises(frappe.ValidationError):
			G.save_crop_group("_Test Junk", crops=json.dumps([a]), rate_basis="junk")
		self.assertFalse(frappe.db.exists(G.DOCTYPE, "_Test Junk"))
