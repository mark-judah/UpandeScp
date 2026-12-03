"""Crop-protection finance report (roadmap item 9, ported from mona).

Three layers:

* the attribution rule and the F2 "count each unit once" matrix, as pure
  functions;
* the report builder over synthetic lines, so every figure is known in advance
  (reconciliation, split marking, cost per target, zero valuation, scoping);
* the endpoint over kaitet.local itself — its total must equal an independent
  ledger query, or the SQL and the F2 filter have drifted apart.
"""

import unittest

import frappe

from upande_scp.serverscripts.reports import finances

FROM_DATE, TO_DATE = "2020-01-01", "2030-12-31"


# ---------------------------------------------------------------------------
# attribution (F3)
# ---------------------------------------------------------------------------
class TestAttribute(unittest.TestCase):
	def test_product_targets_pin_the_cost_down(self):
		buckets, split = finances._attribute("chemical", {"Thrips"}, ["Thrips", "Botrytis"])
		self.assertEqual(buckets, ["Thrips"])
		self.assertFalse(split)

	def test_chemical_without_a_matching_target_is_split_across_the_plan(self):
		buckets, split = finances._attribute("chemical", {"Aphids"}, ["Thrips", "Botrytis"])
		self.assertEqual(buckets, ["Thrips", "Botrytis"])
		self.assertTrue(split)

	def test_foliar_without_a_matching_target_is_nutrition(self):
		buckets, split = finances._attribute("foliar", set(), ["Thrips"])
		self.assertEqual(buckets, [finances.NUTRITION])
		self.assertFalse(split)

	def test_no_plan_targets_is_unattributed_for_every_kind(self):
		self.assertEqual(finances._attribute("chemical", {"Thrips"}, []), ([], False))
		self.assertEqual(finances._attribute("foliar", set(), []), ([], False))


# ---------------------------------------------------------------------------
# F2 — count each unit once, where it leaves the store for use
# ---------------------------------------------------------------------------
def _is_wip(name):
	return "CSU" in (name or "")


class TestCounted(unittest.TestCase):
	def _line(self, entry_type, purpose, s_wh="Chemical Store Chepsito - KR"):
		return {"stock_entry_type": entry_type, "purpose": purpose, "s_warehouse": s_wh}

	def test_transfer_for_manufacture_counts(self):
		line = self._line("CSU Chemical Transfer", "Material Transfer for Manufacture")
		self.assertTrue(finances._counted(line, _is_wip))
		line = self._line("Material Transfer for Manufacture", "Material Transfer for Manufacture")
		self.assertTrue(finances._counted(line, _is_wip))

	def test_csu_to_csu_transfer_is_not_counted_twice(self):
		line = self._line("CSU Chemical Transfer", "Material Transfer for Manufacture",
			"Chepsito CSU Phase 1 - KR")
		self.assertFalse(finances._counted(line, _is_wip))

	def test_wip_matcher_matches_csu1_style_names_but_not_focus(self):
		m = finances._wip_matcher()
		for n in ("CSU1", "Chepsito CSU Phase 1 - KR", "CSU_2 - KR", "csu"):
			self.assertTrue(m(n), n)
		for n in ("Focus Store - KR", "Chemical Store - KR", None):
			self.assertFalse(m(n), n)

	def test_material_issue_from_a_store_counts(self):
		self.assertTrue(finances._counted(self._line("Material Issue", "Material Issue"), _is_wip))

	def test_chemical_spray_from_a_store_counts(self):
		line = self._line("Chemical Spray", "Material Issue", "Chepsito GH 17 - KR")
		self.assertTrue(finances._counted(line, _is_wip))

	def test_chemical_spray_from_a_csu_is_already_counted_by_its_transfer(self):
		line = self._line("Chemical Spray", "Material Issue", "Chepsito CSU Phase 1 - KR")
		self.assertFalse(finances._counted(line, _is_wip))

	def test_any_issue_out_of_a_wip_area_is_already_counted(self):
		line = self._line("Material Issue", "Material Issue", "Torongo CSU Phase 3 - KR")
		self.assertFalse(finances._counted(line, _is_wip))

	def test_moves_mixes_and_receipts_never_count(self):
		for entry_type, purpose in (
			("Chemical Loaning", "Material Transfer"),
			("Material Transfer", "Material Transfer"),
			("Chemical Mixing", "Manufacture"),
			("Manufacture", "Manufacture"),
			("Material Receipt", "Material Receipt"),
		):
			with self.subTest(entry_type=entry_type):
				self.assertFalse(finances._counted(self._line(entry_type, purpose), _is_wip))

	def test_a_custom_excluded_type_stays_excluded_whatever_its_purpose(self):
		# Loaning is a farm-to-farm move even if a site maps it to an issue.
		line = self._line("Chemical Loaning", "Material Issue")
		self.assertFalse(finances._counted(line, _is_wip))


# ---------------------------------------------------------------------------
# the builder over known lines (F3, F4, F5)
# ---------------------------------------------------------------------------
def _l(**kw):
	base = {
		"stock_entry": "SE-1",
		"posting_date": "2026-09-01",
		"stock_entry_type": "CSU Chemical Transfer",
		"purpose": "Material Transfer for Manufacture",
		"s_warehouse": "Chemical Store A",
		"item_code": "CHEM-A",
		"item_name": "Chem A",
		"item_group": "CHEMICALS",
		"qty": 1.0,
		"stock_uom": "Litre",
		"amount": 100.0,
		"cost_center": "Main - X",
		"greenhouse": "A GH 01",
		"targets": "Thrips",
		"gh_farm": "FarmA",
		"src_farm": "FarmA",
	}
	base.update(kw)
	return base


PRODUCT_TARGETS = {"CHEM-A": {"Thrips"}, "CHEM-B": set(), "FOL-A": set()}


def _build(lines, **kw):
	return finances._build(
		lines,
		pests={"Thrips", "Aphids"},
		diseases={"Botrytis"},
		product_targets=lambda code: PRODUCT_TARGETS.get(code, set()),
		classify=lambda group: "foliar" if group == "Fertilizer" else "chemical",
		is_wip=_is_wip,
		**kw,
	)


class TestBuild(unittest.TestCase):
	def setUp(self):
		self.lines = [
			# attributed: CHEM-A treats Thrips
			_l(amount=300.0),
			# split: CHEM-B has no targets, plan has Thrips + Botrytis
			_l(item_code="CHEM-B", item_name="Chem B", amount=200.0, targets="Thrips\nBotrytis"),
			# foliar, no matching target -> Nutrition
			_l(item_code="FOL-A", item_name="Fol A", item_group="Fertilizer", amount=50.0),
			# second farm, attributed to Thrips
			_l(greenhouse="B GH 02", gh_farm="FarmB", src_farm="FarmB", amount=150.0),
			# store issue without a work order -> unattributed under its store's farm
			_l(stock_entry_type="Material Issue", purpose="Material Issue", greenhouse=None,
			   targets=None, gh_farm=None, src_farm="FarmA", cost_center="Store CC", amount=80.0),
			# husbandry op in the targets is not a spend target -> unattributed
			_l(targets="Re-bending", amount=20.0),
			# zero valuation -> listed, counts 0
			_l(stock_entry="SE-ZERO", amount=0.0, qty=2.0),
			# excluded: loaning and a spray out of the CSU
			_l(stock_entry_type="Chemical Loaning", purpose="Material Transfer", amount=999.0),
			_l(stock_entry_type="Chemical Spray", purpose="Material Issue",
			   s_warehouse="A CSU Phase 1", amount=777.0),
		]
		self.report = _build(self.lines)

	def test_grand_total_counts_only_the_included_lines(self):
		self.assertAlmostEqual(self.report["grand_total"], 300 + 200 + 50 + 150 + 80 + 20)

	def test_kind_totals_sum_to_the_grand_total(self):
		self.assertAlmostEqual(self.report["totals_by_kind"]["chemical"], 750.0)
		self.assertAlmostEqual(self.report["totals_by_kind"]["foliar"], 50.0)

	def test_cells_reconcile_and_carry_their_provenance(self):
		farm_a = next(f for f in self.report["farms"] if f["farm"] == "FarmA")
		row = next(r for r in farm_a["rows"] if r["kind"] == "chemical")
		thrips = row["costs"]["Thrips"]
		self.assertAlmostEqual(thrips["value"], 400.0)  # 300 + half of 200
		self.assertAlmostEqual(thrips["attributed"], 300.0)
		self.assertAlmostEqual(thrips["split"], 100.0)
		self.assertEqual(thrips["split_items"], ["CHEM-B"])
		self.assertAlmostEqual(row["costs"]["Botrytis"]["split"], 100.0)
		self.assertAlmostEqual(row["total"], 500.0)
		foliar = next(r for r in farm_a["rows"] if r["kind"] == "foliar")
		self.assertAlmostEqual(foliar["costs"][finances.NUTRITION]["value"], 50.0)

	def test_unattributed_spend_keeps_its_farm_and_cost_centre(self):
		got = {(u["farm"], u["cost_center"], u["kind"]): u["value"] for u in self.report["unattributed"]}
		self.assertEqual(got, {("FarmA", "Store CC", "chemical"): 80.0, ("FarmA", "Main - X", "chemical"): 20.0})

	def test_unattributed_says_which_material_request_and_who_issued_it(self):
		lines = [
			_l(stock_entry="SE-1", stock_entry_type="Material Issue", purpose="Material Issue", greenhouse=None,
			   targets=None, gh_farm=None, src_farm="FarmA", cost_center="Store CC", amount=80.0,
			   material_request="MR-1", requested_by="Jane Req", issued_by="keeper@x", issued_by_name="Kim Keeper"),
			_l(stock_entry="SE-2", stock_entry_type="Material Issue", purpose="Material Issue", greenhouse=None,
			   targets=None, gh_farm=None, src_farm="FarmA", cost_center="Store CC", amount=20.0,
			   material_request="MR-1", requested_by="Jane Req", issued_by="keeper@x", issued_by_name="Kim Keeper"),
			_l(stock_entry="SE-3", stock_entry_type="Material Issue", purpose="Material Issue", greenhouse=None,
			   targets=None, gh_farm=None, src_farm="FarmA", cost_center="Store CC", amount=5.0,
			   issued_by="other@x", issued_by_name="Otto"),
		]
		r = _build(lines)
		top = r["unattributed"][0]
		self.assertEqual((top["material_request"], top["requested_by"], top["issued_by_name"]), ("MR-1", "Jane Req", "Kim Keeper"))
		self.assertAlmostEqual(top["value"], 100.0)
		self.assertEqual(top["stock_entries"], ["SE-1", "SE-2"])
		self.assertIsNone(r["unattributed"][1]["material_request"])
		by_mr = {m["material_request"]: m for m in r["unattributed_by_mr"]}
		self.assertEqual((by_mr["MR-1"]["value"], by_mr["MR-1"]["stock_entries"]), (100.0, 2))
		self.assertEqual(by_mr[None]["value"], 5.0)
		by_who = {m["issued_by"]: m["value"] for m in r["unattributed_by_issuer"]}
		self.assertEqual(by_who, {"keeper@x": 100.0, "other@x": 5.0})
		# the totals are unchanged by the breakdown
		self.assertAlmostEqual(r["grand_total"], 105.0)

	def test_foliar_by_greenhouse_lists_every_foliar_that_reached_a_house(self):
		lines = [
			_l(item_code="FOL-A", item_name="Fol A", item_group="Fertilizer", amount=50.0, qty=2.0),
			_l(item_code="FOL-A", item_name="Fol A", item_group="Fertilizer", amount=30.0, qty=1.0, targets=None),
			_l(item_code="FOL-B", item_name="Fol B", item_group="Fertilizer", amount=10.0, qty=1.0),
			_l(item_code="FOL-A", item_name="Fol A", item_group="Fertilizer", amount=7.0, greenhouse=None),
			_l(amount=300.0),  # a chemical: not in the foliar list
		]
		r = _build(lines)
		self.assertEqual(len(r["foliar_by_greenhouse"]), 1)
		gh = r["foliar_by_greenhouse"][0]
		self.assertAlmostEqual(gh["value"], 90.0)  # the no-targets foliar still counts for its house
		self.assertEqual([(i["item_code"], i["value"], i["qty"]) for i in gh["items"]], [("FOL-A", 80.0, 3.0), ("FOL-B", 10.0, 1.0)])

	def test_cost_per_target_answers_what_treating_a_pest_cost(self):
		per = {t["target"]: t for t in self.report["cost_per_target"]}
		self.assertEqual(set(per), {"Thrips", "Botrytis"})  # Nutrition is not a pest
		self.assertAlmostEqual(per["Thrips"]["value"], 550.0)
		self.assertAlmostEqual(per["Thrips"]["split"], 100.0)
		self.assertEqual(per["Thrips"]["kind"], "pest")
		self.assertEqual(per["Thrips"]["houses"], 2)
		self.assertEqual(per["Botrytis"]["kind"], "disease")
		self.assertAlmostEqual(per["Thrips"]["share"] + per["Botrytis"]["share"], 1.0)
		self.assertEqual(self.report["cost_per_target"][0]["target"], "Thrips")

	def test_zero_valuation_rows_are_listed_not_hidden(self):
		self.assertEqual(len(self.report["no_valuation"]), 1)
		nv = self.report["no_valuation"][0]
		self.assertEqual(nv["stock_entry"], "SE-ZERO")
		self.assertEqual(nv["qty"], 2.0)
		self.assertEqual(nv["greenhouse"], "A GH 01")

	def test_untargeted_products_are_listed(self):
		codes = {u["item_code"] for u in self.report["untargeted_items"]}
		self.assertEqual(codes, {"CHEM-B", "FOL-A"})
		self.assertEqual(self.report["item_names"]["CHEM-B"], "Chem B")

	def test_farm_scope_drops_other_farms_everywhere(self):
		report = _build(self.lines, farm_scope={"FarmB"})
		self.assertEqual([f["farm"] for f in report["farms"]], ["FarmB"])
		self.assertEqual(report["unattributed"], [])
		self.assertAlmostEqual(report["grand_total"], 150.0)
		self.assertEqual(report["no_valuation"], [])

	def test_an_empty_scope_reports_nothing(self):
		report = _build(self.lines, farm_scope=set())
		self.assertEqual(report["grand_total"], 0.0)
		self.assertEqual(report["farms"], [])


# ---------------------------------------------------------------------------
# the endpoint over kaitet.local
# ---------------------------------------------------------------------------
class TestRealData(unittest.TestCase):
	@classmethod
	def setUpClass(cls):
		frappe.set_user("Administrator")
		cls.report = finances.chemical_cost_by_target(FROM_DATE, TO_DATE)

	def test_grand_total_matches_an_independent_ledger_query(self):
		from upande_scp.serverscripts.common import crop_protection

		wip = finances._wip_matcher()
		groups = crop_protection.product_groups()
		rows = frappe.db.sql(
			"""
			SELECT se.stock_entry_type, se.purpose, sed.s_warehouse, sed.amount
			FROM `tabStock Entry` se
			JOIN `tabStock Entry Detail` sed ON sed.parent = se.name
			JOIN `tabItem` i ON i.name = sed.item_code
			WHERE se.docstatus = 1 AND i.item_group IN %(g)s
			  AND se.posting_date BETWEEN %(f)s AND %(t)s
			""",
			{"g": groups, "f": FROM_DATE, "t": TO_DATE},
			as_dict=True,
		)
		expected = 0.0
		for r in rows:
			if r.stock_entry_type in ("Chemical Loaning", "Chemical Mixing"):
				continue
			if r.purpose in ("Material Transfer for Manufacture", "Material Issue") and not wip(r.s_warehouse):
				expected += float(r.amount or 0)
		self.assertAlmostEqual(self.report["grand_total"], expected, delta=1.0)
		self.assertGreater(expected, 0, "fixture check: kaitet.local has crop-protection spend")

	def test_kind_totals_and_cells_reconcile(self):
		self.assertAlmostEqual(
			sum(self.report["totals_by_kind"].values()), self.report["grand_total"], delta=1.0
		)
		for farm in self.report["farms"]:
			for row in farm["rows"]:
				self.assertAlmostEqual(sum(c["value"] for c in row["costs"].values()), row["total"], places=1)
				for cell in row["costs"].values():
					self.assertAlmostEqual(cell["attributed"] + cell["split"], cell["value"], places=1)

	def test_kaitet_has_zero_valuation_lines_and_lists_them(self):
		self.assertTrue(self.report["no_valuation"])

	def test_crop_scope_limits_the_farms(self):
		from upande_scp.serverscripts.common import crop_scope

		report = finances.chemical_cost_by_target(FROM_DATE, TO_DATE, crop="rose")
		rose = crop_scope.farms_for_crop("Rose")
		for farm in report["farms"]:
			self.assertIn(farm["farm"], rose)
		for u in report["unattributed"]:
			self.assertIn(u["farm"], rose)
		self.assertLessEqual(report["grand_total"], self.report["grand_total"] + 0.01)

	def test_refused_without_a_finance_role(self):
		try:
			frappe.set_user("Guest")
			with self.assertRaises(frappe.PermissionError):
				finances.chemical_cost_by_target(FROM_DATE, TO_DATE)
		finally:
			frappe.set_user("Administrator")


class TestRequesterColumnIsOptional(unittest.TestCase):
	"""A site whose Material Request has no requester field must still run the report."""

	def test_no_requester_field_reads_null(self):
		from unittest import mock

		with mock.patch.object(finances.frappe.db, "has_column", lambda *a, **k: False):
			self.assertEqual(finances._requested_by_sql(), "NULL")
			sql = finances._SQL.format(requested_by=finances._requested_by_sql())
			self.assertIn("NULL AS requested_by", sql)
			self.assertNotIn("custom_employee_name", sql)

	def test_the_report_runs_without_the_field(self):
		from unittest import mock

		frappe.set_user("Administrator")
		with mock.patch.object(finances, "_requested_by_sql", lambda: "NULL"):
			report = finances.chemical_cost_by_target(FROM_DATE, TO_DATE)
		self.assertIn("unattributed_by_mr", report)


# ---------------------------------------------------------------------------
# chemicals matrix, unaccounted transfers, stock entry modal
# ---------------------------------------------------------------------------
class TestMatrixAndTransfers(unittest.TestCase):
	def setUp(self):
		self.lines = [
			_l(amount=300.0, qty=3.0),
			_l(item_code="CHEM-B", item_name="Chem B", amount=200.0, targets="Thrips\nBotrytis"),
			_l(item_code="FOL-A", item_name="Fol A", item_group="Fertilizer", amount=50.0),
			_l(greenhouse="B GH 02", gh_farm="FarmB", src_farm="FarmB", amount=150.0),
			_l(stock_entry="SE-ISSUE", stock_entry_type="Material Issue", purpose="Material Issue",
			   greenhouse=None, targets=None, gh_farm=None, src_farm="FarmA", amount=80.0,
			   material_request="MR-1", issued_by="a@x.com", issued_by_name="A"),
			_l(stock_entry="SE-HUSB", targets="Re-bending", amount=20.0),
			_l(stock_entry="SE-ZERO", amount=0.0, qty=2.0),
			_l(stock_entry_type="Chemical Loaning", purpose="Material Transfer", amount=999.0),
		]
		self.collect = {}
		self.report = _build(self.lines, collect=self.collect)
		self.m = finances._matrix(self.collect["lines"], page=1, page_size=100)

	def test_matrix_grand_total_equals_the_report_grand_total(self):
		self.assertAlmostEqual(self.m["grand_total"], self.report["grand_total"], places=1)
		self.assertAlmostEqual(sum(c["value"] for c in self.m["columns"]), self.m["grand_total"], places=1)
		self.assertAlmostEqual(sum(r["value"] for r in self.m["rows"]), self.m["grand_total"], places=1)

	def test_unaccounted_column_matches_the_unattributed_total(self):
		unattr = sum(u["value"] for u in self.report["unattributed"])
		self.assertAlmostEqual(self.m["unaccounted_total"], unattr, places=1)
		self.assertEqual(self.m["columns"][-1]["key"], finances.UNACCOUNTED_KEY)

	def test_cells_hold_cost_and_quantity_per_greenhouse(self):
		a = next(r for r in self.m["rows"] if r["item_code"] == "CHEM-A")
		self.assertEqual(a["cells"]["A GH 01"]["value"], 300.0)
		self.assertEqual(a["cells"]["A GH 01"]["qty"], 5.0)  # 3 + the zero-valued line's 2
		self.assertEqual(a["cells"]["B GH 02"]["value"], 150.0)

	def test_excluded_lines_are_not_in_the_matrix(self):
		self.assertAlmostEqual(self.m["grand_total"], 300 + 200 + 50 + 150 + 80 + 20, places=1)

	def test_rows_are_paged_but_totals_cover_every_row(self):
		p1 = finances._matrix(self.collect["lines"], page=1, page_size=2)
		p2 = finances._matrix(self.collect["lines"], page=2, page_size=2)
		self.assertEqual(len(p1["rows"]), 2)
		self.assertEqual(p1["total_rows"], self.m["total_rows"])
		self.assertEqual(p1["grand_total"], self.m["grand_total"])
		self.assertNotEqual(p1["rows"][0]["item_code"], p2["rows"][0]["item_code"])

	def test_farm_options_ignore_the_farm_filter(self):
		c = {}
		_build(self.lines, farm="FarmA", collect=c)
		self.assertEqual(c["farms"], {"FarmA", "FarmB"})
		self.assertTrue(all(ln["farm"] == "FarmA" for ln in c["lines"]))

	def test_transfer_rows_are_one_per_unaccounted_stock_entry(self):
		rows = finances._transfer_rows(self.collect["lines"])
		self.assertEqual({r["stock_entry"] for r in rows}, {"SE-ISSUE", "SE-HUSB"})
		self.assertAlmostEqual(
			sum(r["value"] for r in rows), sum(u["value"] for u in self.report["unattributed"]), places=1
		)

	def test_transfer_rows_filter_by_request_and_issuer(self):
		lines = self.collect["lines"]
		names = lambda rows: [r["stock_entry"] for r in rows]  # noqa: E731
		self.assertEqual(names(finances._transfer_rows(lines, material_request="MR-1")), ["SE-ISSUE"])
		self.assertEqual(names(finances._transfer_rows(lines, material_request=finances.NONE_KEY)), ["SE-HUSB"])
		self.assertEqual(names(finances._transfer_rows(lines, issued_by="a@x.com")), ["SE-ISSUE"])


class TestMatrixRealData(unittest.TestCase):
	@classmethod
	def setUpClass(cls):
		frappe.set_user("Administrator")

	def test_matrix_grand_total_equals_the_existing_total_for_the_same_filters(self):
		report = finances.chemical_cost_by_target(FROM_DATE, TO_DATE)
		m = finances.chemical_matrix(FROM_DATE, TO_DATE, page=1, page_size=5)
		self.assertAlmostEqual(m["grand_total"], report["grand_total"], delta=1.0)
		self.assertAlmostEqual(m["unaccounted_total"], sum(u["value"] for u in report["unattributed"]), delta=1.0)
		self.assertAlmostEqual(sum(c["value"] for c in m["columns"]), m["grand_total"], delta=1.0)

	def test_same_for_a_crop_and_a_farm_filter(self):
		report = finances.chemical_cost_by_target(FROM_DATE, TO_DATE, crop="rose")
		m = finances.chemical_matrix(FROM_DATE, TO_DATE, crop="rose")
		self.assertAlmostEqual(m["grand_total"], report["grand_total"], delta=1.0)
		if m["farm_options"]:
			farm = m["farm_options"][0]
			r2 = finances.chemical_cost_by_target(FROM_DATE, TO_DATE, farm=farm, crop="rose")
			m2 = finances.chemical_matrix(FROM_DATE, TO_DATE, farm=farm, crop="rose")
			self.assertAlmostEqual(m2["grand_total"], r2["grand_total"], delta=1.0)

	def test_unattributed_transfers_add_up_and_page(self):
		report = finances.chemical_cost_by_target(FROM_DATE, TO_DATE)
		t = finances.unattributed_transfers(FROM_DATE, TO_DATE, page=1, page_size=3)
		self.assertAlmostEqual(t["total_value"], sum(u["value"] for u in report["unattributed"]), delta=1.0)
		self.assertLessEqual(len(t["rows"]), 3)

	def test_stock_entry_detail_for_an_unaccounted_transfer(self):
		t = finances.unattributed_transfers(FROM_DATE, TO_DATE, page=1, page_size=1)
		if not t["rows"]:
			self.skipTest("no unaccounted transfers on this site")
		d = finances.stock_entry_detail(t["rows"][0]["stock_entry"])
		self.assertEqual(d["name"], t["rows"][0]["stock_entry"])
		self.assertTrue(d["items"])
		self.assertTrue(d["posting_date"])
		self.assertTrue(d["made_by"])

	def test_stock_entry_detail_unknown_name_and_no_role(self):
		with self.assertRaises(frappe.DoesNotExistError):
			finances.stock_entry_detail("NO-SUCH-SE")
		try:
			frappe.set_user("Guest")
			calls = (
				(finances.stock_entry_detail, ("X",)),
				(finances.chemical_matrix, (FROM_DATE, TO_DATE)),
				(finances.unattributed_transfers, (FROM_DATE, TO_DATE)),
			)
			for fn, args in calls:
				with self.assertRaises(frappe.PermissionError):
					fn(*args)
		finally:
			frappe.set_user("Administrator")
