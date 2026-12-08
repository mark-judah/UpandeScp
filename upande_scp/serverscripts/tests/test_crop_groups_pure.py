"""Crop groups, the pure parts: the crop-list normaliser, the production links, the
copy plan (including the one-unit-per-group split) and the dashboard merge."""

import unittest

from upande_scp.serverscripts.common import crop_groups as G
from upande_scp.serverscripts.common import crop_profile as CP
from upande_scp.serverscripts.common.crop_scope import crop_list
from upande_scp.serverscripts.dashboard_aggregates import _multi_crop as M


class TestCropList(unittest.TestCase):
	def test_shapes(self):
		self.assertEqual(crop_list(None), [])
		self.assertEqual(crop_list(""), [])
		self.assertEqual(crop_list("  Onion "), ["Onion"])
		self.assertEqual(crop_list('["Onion", "Potato", "Onion", ""]'), ["Onion", "Potato"])
		self.assertEqual(crop_list(["Potato", " Onion", None]), ["Potato", "Onion"])
		self.assertEqual(crop_list(("A",)), ["A"])

	def test_a_name_with_a_comma_is_one_crop(self):
		self.assertEqual(crop_list("Beans, French"), ["Beans, French"])

	def test_a_broken_json_list_is_read_as_a_name(self):
		self.assertEqual(crop_list("[Onion"), ["[Onion"])


class TestStationUnit(unittest.TestCase):
	def test_unit_rules(self):
		u = lambda name, t="Block": CP.station_unit(
			{"name": name, "warehouse_type": t}, {"T"}, {"R", "T"}, {"Z"}, "Greenhouse"
		)
		self.assertEqual(u("T"), "Triad")  # a triad grid wins over trees
		self.assertEqual(u("R"), "Tree")
		self.assertEqual(u("GH", "Greenhouse"), "Zone")
		self.assertEqual(u("Z", "Other"), "Zone")
		self.assertIsNone(u("bare"))

	def test_profile_primary_unit_is_the_most_common(self):
		stations = [
			{"name": "B1", "warehouse_type": "Block", "custom_farm": "M"},
			{"name": "B2", "warehouse_type": "Block", "custom_farm": "M"},
			{"name": "B3", "warehouse_type": "Block", "custom_farm": "M"},
		]
		wh = {s["name"]: {"parent_warehouse": None, "warehouse_type": "Block"} for s in stations}
		out = CP.build_profiles(
			[{"name": "Onion"}, {"name": "Fallow"}],
			{},
			stations,
			{"B1": "Onion", "B2": "Onion", "B3": "Onion"},
			wh,
			"Greenhouse",
			{"B1": "Triad", "B2": "Triad", "B3": None},
		)
		by = {p["crop"]: p for p in out}
		self.assertEqual(by["Onion"]["primary_unit"], "Triad")
		self.assertEqual(by["Fallow"]["primary_unit"], "")


class TestProductionLinks(unittest.TestCase):
	FC = {
		"Avocado": ["Hass Avocado", "Fuerte Avocado"],
		"Maize": ["Maize", "Maize - H513"],
		"Potato": ["Potatoes", "Potatoes - Shangi"],
	}

	def test_items_decide_the_link(self):
		out = G.suggest_production_links(
			{
				"Avocado": ["Hass Avocado"],
				"Corn": ["Maize"],  # named differently, linked by its item
				"Potato": ["Potatoes - Markies"],  # a variety item follows its base item
				"Rose": [],
			},
			self.FC,
		)
		self.assertEqual(out, {"Avocado": "Avocado", "Corn": "Maize", "Potato": "Potato", "Rose": None})

	def test_an_ambiguous_match_is_left_blank(self):
		out = G.suggest_production_links({"Mix": ["Maize", "Potatoes"]}, self.FC)
		self.assertIsNone(out["Mix"])


SECTIONS = [
	{"name": "Phases", "sort_order": 1, "field_crops": ["Avocado"]},
	{"name": "Pivots", "sort_order": 2, "field_crops": ["Cabbage", "Maize", "Onion", "Lettuce"]},
]
LINKS = {"Avocado": "Avocado", "Cabbage": "Cabbage", "Corn": "Maize", "Onion": "Onion", "Rose": None}
SAME_UNIT = {"Avocado": "Triad", "Cabbage": "Triad", "Corn": "Triad", "Onion": "Triad"}


def _as_existing(plan, source="Production Section"):
	return [
		{
			"name": g["group_name"],
			"group_name": g["group_name"],
			"source": source,
			"source_name": g["source_name"],
			"enabled": 1,
			"crops": g["crops"],
		}
		for g in plan["groups"]
		if g["action"] in ("create", "update", "unchanged")
	]


class TestPlanCopy(unittest.TestCase):
	def test_one_group_per_section_with_unmapped_production_crops(self):
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, [])
		self.assertEqual(
			[(g["group_name"], g["crops"], g["action"]) for g in plan["groups"]],
			[("Phases", ["Avocado"], "create"), ("Pivots", ["Cabbage", "Corn", "Onion"], "create")],
		)
		self.assertEqual(plan["unmapped"], [{"source_name": "Pivots", "field_crops": ["Lettuce"]}])

	def test_rerun_is_idempotent(self):
		first = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, [])
		again = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, _as_existing(first))
		self.assertEqual({g["action"] for g in again["groups"]}, {"unchanged"})
		self.assertEqual(again["stale"], [])

	def test_rerun_updates_crops_and_keeps_a_renamed_group(self):
		first = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, [])
		existing = _as_existing(first)
		existing[1]["group_name"] = "Vegetables"  # a manager renamed Pivots
		existing[1]["name"] = "Vegetables"
		existing[1]["crops"] = ["Cabbage"]
		again = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, existing)
		piv = again["groups"][1]
		self.assertEqual((piv["action"], piv["name"], piv["added"]), ("update", "Vegetables", ["Corn", "Onion"]))

	def test_manual_groups_are_never_touched(self):
		manual = [{"name": "Pivots", "group_name": "Pivots", "source": "Manual", "source_name": "", "enabled": 1, "crops": ["Onion"]}]
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, manual)
		piv = [g for g in plan["groups"] if g["source_name"] == "Pivots"][0]
		self.assertEqual(piv["action"], "conflict")
		self.assertEqual(plan["stale"], [])

	def test_a_group_the_source_no_longer_makes_is_stale(self):
		existing = [{"name": "Old", "group_name": "Old", "source": "Production Section", "source_name": "Gone", "enabled": 1, "crops": ["Onion"]}]
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, existing)
		self.assertEqual([s["name"] for s in plan["stale"]], ["Old"])

	def test_a_section_mixing_units_is_split_one_group_per_unit(self):
		units = {**SAME_UNIT, "Onion": "Zone", "Corn": ""}
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, units, [])
		piv = [g for g in plan["groups"] if g["source_name"] == "Pivots"]
		self.assertEqual(
			[(g["group_name"], g["crops"], g["unit"]) for g in piv],
			# Unknown-unit Corn joins the largest part; ties go by unit name.
			[("Pivots · Triads", ["Cabbage", "Corn"], "Triad"), ("Pivots · Zones", ["Onion"], "Zone")],
		)
		self.assertTrue(all("mixes scouting units" in g["note"] for g in piv))
		again = G.plan_copy("Production Section", SECTIONS, LINKS, units, _as_existing(plan))
		self.assertEqual({g["action"] for g in again["groups"]}, {"unchanged"})

	def test_a_split_keeps_the_groups_rate_basis(self):
		# Pivots was one group dosed by area; Onion moves to zones, so the copy splits it
		first = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, [])
		existing = _as_existing(first)
		for g in existing:
			g["rate_basis"] = "Hectarage" if g["group_name"] == "Pivots" else ""
		units = {**SAME_UNIT, "Onion": "Zone"}
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, units, existing)
		piv = {g["group_name"]: g for g in plan["groups"] if g["source_name"] == "Pivots"}
		self.assertEqual(piv["Pivots · Triads"]["rate_basis"], "Hectarage")
		self.assertEqual(piv["Pivots · Zones"]["rate_basis"], "Hectarage")
		# Phases had no setting: nothing to pass on
		self.assertNotIn("rate_basis", [g for g in plan["groups"] if g["source_name"] == "Phases"][0])

	def test_split_groups_that_disagree_pass_on_nothing(self):
		units = {**SAME_UNIT, "Onion": "Zone"}
		split = _as_existing(G.plan_copy("Production Section", SECTIONS, LINKS, units, []))
		for g in split:
			g["rate_basis"] = {"Pivots · Triads": "Hectarage", "Pivots · Zones": "Water"}.get(g["group_name"], "")
		# Onion back on triads: the split merges into one new "Pivots" group
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, split)
		piv = [g for g in plan["groups"] if g["source_name"] == "Pivots" and g["action"] == "create"]
		self.assertEqual([(g["group_name"], g["rate_basis"]) for g in piv], [("Pivots", "")])

	def test_unknown_unit_only_is_one_group_with_a_note(self):
		plan = G.plan_copy("Production Section", SECTIONS[1:], LINKS, {}, [])
		self.assertEqual(len(plan["groups"]), 1)
		self.assertIn("not known yet", plan["groups"][0]["note"])


class TestOneGroupPerCrop(unittest.TestCase):
	GROUPS = [
		{"name": "Veg", "group_name": "Veg", "enabled": 1, "crops": ["Onion", "Cabbage"]},
		{"name": "Old", "group_name": "Old", "enabled": 0, "crops": ["Onion"]},
		{"name": "Roots", "group_name": "Roots", "enabled": 1, "crops": ["Potato", "Onion"]},
	]

	def test_owners_count_enabled_groups_only_and_skip_the_group_itself(self):
		self.assertEqual(G.crop_owners(self.GROUPS), {"Onion": "Veg", "Cabbage": "Veg", "Potato": "Roots"})
		self.assertEqual(G.crop_owners(self.GROUPS, exclude="Veg"), {"Potato": "Roots", "Onion": "Roots"})

	def test_duplicates_are_reported(self):
		self.assertEqual(G.duplicate_crops(self.GROUPS), [{"crop": "Onion", "groups": ["Veg", "Roots"]}])
		self.assertEqual(G.duplicate_crops(self.GROUPS[:2]), [])

	def test_message_names_the_other_group(self):
		msg = G.owned_elsewhere_message({"Onion": "Veg"})
		self.assertIn("Onion is already in Veg", msg)
		self.assertIn("only one group", msg)

	def test_copy_leaves_a_crop_another_group_holds_and_says_so(self):
		manual = [{"name": "Mine", "group_name": "Mine", "source": "Manual", "source_name": "", "enabled": 1, "crops": ["Onion"]}]
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, manual)
		piv = [g for g in plan["groups"] if g["source_name"] == "Pivots"][0]
		self.assertEqual((piv["action"], piv["crops"]), ("create", ["Cabbage", "Corn"]))
		self.assertEqual(plan["skipped"], [{"crop": "Onion", "group_name": "Mine", "source_name": "Pivots"}])
		# Rerun with the copy applied: same plan, nothing changes.
		again = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, manual + _as_existing(plan))
		self.assertEqual({g["action"] for g in again["groups"]}, {"unchanged"})
		self.assertEqual(again["skipped"], plan["skipped"])

	def test_a_disabled_group_does_not_hold_its_crops(self):
		off = [{"name": "Mine", "group_name": "Mine", "source": "Manual", "source_name": "", "enabled": 0, "crops": ["Onion"]}]
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, off)
		self.assertEqual(plan["skipped"], [])

	def test_a_crop_in_two_sections_goes_to_the_first(self):
		sections = SECTIONS + [{"name": "Extra", "sort_order": 3, "field_crops": ["Onion"]}]
		plan = G.plan_copy("Production Section", sections, LINKS, SAME_UNIT, [])
		self.assertNotIn("Extra", [g["source_name"] for g in plan["groups"]])
		self.assertEqual(plan["skipped"], [{"crop": "Onion", "group_name": "Pivots", "source_name": "Extra"}])

	def test_other_production_source_holds_its_crops(self):
		tree = [{"name": "Phases", "group_name": "Phases", "source": "Production Crop Group", "source_name": "Fruit", "enabled": 1, "crops": ["Avocado"]}]
		plan = G.plan_copy("Production Section", SECTIONS, LINKS, SAME_UNIT, tree)
		self.assertIn({"crop": "Avocado", "group_name": "Phases", "source_name": "Phases"}, plan["skipped"])


class TestUnitsAndScope(unittest.TestCase):
	def test_conflict_message_names_crops_and_units(self):
		by_unit, unknown = G.units_of(["Rose", "Onion", "Fallow"], {"Rose": "Zone", "Onion": "Triad"})
		self.assertEqual(unknown, ["Fallow"])
		msg = G.unit_conflict_message(by_unit)
		self.assertIn("Onion (triads)", msg)
		self.assertIn("Rose (zones)", msg)

	def test_visible_groups_show_only_allowed_crops(self):
		groups = [{"name": "Pivots", "crops": ["Onion", "Rose"]}, {"name": "Roses", "crops": ["Rose"]}]
		self.assertEqual(G.visible_groups(groups, {"Onion"}), [{"name": "Pivots", "crops": ["Onion"]}])
		self.assertEqual(G.visible_groups(groups, None), groups)
		self.assertEqual(G.visible_groups(groups, set()), [])


class TestDashboardMerge(unittest.TestCase):
	def _overview(self, scouts, days, total, gh):
		return {
			"kpis": {"totalScouts": len(scouts), "zonesScouted": total, "greenhouseCount": 0, "blockCount": len(gh), "highAlerts": 1},
			"daily": [{"date": "2026-11-02", "pests": total, "diseases": 0, "traps": 0}],
			"rangeTotals": {"pests": total, "diseases": 0, "traps": 0},
			"ghHealth": [{"name": g, "pests": 1, "diseases": 0, "traps": 0} for g in gh],
			"topScouts": [], "scoutsPerDay": [], "scoutPerformance": [],
			"recentActivity": [{"name": f"E{total}", "date": "2026-11-02", "time": "08:00:00"}],
			"activeAlerts": [],
			"_sets": {
				"scouts": scouts, "greenhouses": [], "blocks": gh,
				"scoutDays": days,
				"perScout": {s: {"entries": total, "pests": total, "diseases": 0} for s in scouts},
			},
		}

	def test_overview_unions_distinct_counts_and_tags_rows(self):
		a = self._overview(["S1", "S2"], {"2026-11-02": ["S1", "S2"]}, 3, ["B1"])
		b = self._overview(["S2", "S3"], {"2026-11-02": ["S2"]}, 4, ["B2"])
		m = M.merge_overview([("Onion", a), ("Potato", b)])
		self.assertEqual(m["kpis"]["totalScouts"], 3)  # S2 walked both crops: once
		self.assertEqual(m["kpis"]["blockCount"], 2)
		self.assertEqual(m["kpis"]["zonesScouted"], 7)
		self.assertEqual(m["kpis"]["highAlerts"], 2)
		self.assertEqual(m["rangeTotals"]["pests"], 7)
		self.assertEqual(m["scoutsPerDay"], [{"date": "2026-11-02", "scouts": 2}])
		self.assertEqual({r["crop"] for r in m["ghHealth"]}, {"Onion", "Potato"})
		self.assertEqual(m["topScouts"][0], {"scoutId": "S2", "entries": 7})
		self.assertFalse(any(k.startswith("_") for k in m))

	def test_weekly_prevalence_is_station_weighted(self):
		line = M.merge_daily_percent([
			[{"date": "2026-11-02", "week": "2026-W45", "value": 10.0, "margin": 1.0, "reliability": "Good", "stations": 30}],
			[{"date": "2026-11-02", "week": "2026-W45", "value": 40.0, "margin": None, "reliability": "Low", "stations": 10}],
		])
		self.assertEqual(line[0]["value"], 17.5)
		self.assertIsNone(line[0]["margin"])
		self.assertEqual(line[0]["reliability"], "Low")

	def test_kpi_series_unions_distinct_members(self):
		p = lambda v, members: {
			"series": {"scouts": [{"week": "2026-W45", "date": "2026-11-02", "value": v}],
					   "pests": [{"week": "2026-W45", "date": "2026-11-02", "value": v}]},
			"_sets": {"scouts": {"2026-W45": members}},
		}
		m = M.merge_kpi_series([("A", p(2, ["S1", "S2"])), ("B", p(1, ["S2"]))])
		self.assertEqual(m["series"]["scouts"][0]["value"], 2)
		self.assertEqual(m["series"]["pests"][0]["value"], 3)

	def test_same_pest_on_two_crops_stays_two_rows(self):
		row = lambda total: {"name": "Thrips", "total": total, "high": 0, "moderate": 0, "low": 0}
		p = lambda total: {
			"filterOptions": {"pests": ["Thrips"], "sections": [], "stages": [], "stagesByItem": {}},
			"ranking": [row(total)], "distribution": [], "sectionSplit": [{"name": "Leaf", "zones": 1, "pct": 100}],
			"greenhousePressure": [], "dailyPercent": [], "trendSeries": {"rows": [], "keys": []},
			"_sets": {"trend": {"Thrips": {"2026-11-02": total}}},
		}
		m = M.merge_kind("pest", [("Onion", p(5)), ("Potato", p(9))])
		self.assertEqual([(r["crop"], r["total"]) for r in m["ranking"]], [("Potato", 9), ("Onion", 5)])
		self.assertEqual(m["trendSeries"]["rows"], [{"date": "2026-11-02", "Thrips": 14}])
		self.assertEqual(m["sectionSplit"], [{"name": "Leaf", "zones": 2, "pct": 100.0}])


def _trends(stations, farm, obs, rows, prev_farm, weights, label="triad"):
	"""A minimal trends payload: one week, the given stations / observations."""
	return {
		"options": {"farmStations": {farm: {s: 1 for s in stations}}, "pests": {o.split(":", 1)[1]: 1 for o in obs},
		            "diseases": {}, "stagesByObs": {o: ["Adult"] for o in obs}},
		"vocab": {"weeks": ["2026-W47"], "stations": stations, "obs": obs, "stages": ["", "Adult"],
		          "farms": [farm], "reliability": ["Good", "Fair", "Low"]},
		"byAny": [[0, i, 2] for i in range(len(stations))],
		"byKindName": rows,
		"byKindNameStage": [[w, s, o, 1, n] for w, s, o, n in rows],
		"scoutedByStation": [[0, i, 10] for i in range(len(stations))],
		"intensityByStation": [[w, s, o, 1.5] for w, s, o, _n in rows],
		"stationsByFarm": {farm: stations},
		"unitsByStation": {s: 2 for s in stations},
		"allWeeks": ["2026-W47"],
		"unitTotalsByStation": {s: 100 for s in stations},
		"unitLabel": label, "unitLabelPlural": label + "s",
		"sprayEvents": {},
		"prevalenceByStation": [],
		"prevalenceByFarm": prev_farm,
		"signsByStation": [],
		"_sets": {"prevalenceByStation": [], "prevalenceByFarm": weights},
	}


class TestTrendsMerge(unittest.TestCase):
	ONION = _trends(["P1-B5"], "Mutara", ["pest:Thrips"], [[0, 0, 0, 3]], [[0, 0, 0, 20.0, 4.0, 0]], [300])
	CABBAGE = _trends(["P1-B3", "P1-B4"], "Mutara", ["pest:Aphids", "pest:Thrips"],
	                  [[0, 0, 0, 1], [0, 1, 1, 4]], [[0, 0, 1, 10.0, 3.0, 1]], [100])

	def test_counts_add_up_over_one_vocabulary(self):
		m = M.merge_trends([("Onion", self.ONION), ("Cabbage", self.CABBAGE)])
		self.assertEqual(m["vocab"]["stations"], ["P1-B3", "P1-B4", "P1-B5"])
		self.assertEqual(m["vocab"]["obs"], ["pest:Aphids", "pest:Thrips"])
		self.assertEqual(m["vocab"]["stages"][0], "")
		thrips = m["vocab"]["obs"].index("pest:Thrips")
		self.assertEqual(sum(r[3] for r in m["byKindName"] if r[2] == thrips), 7)
		self.assertEqual(sum(r[2] for r in m["scoutedByStation"]), 30)
		self.assertEqual(m["options"]["pests"], {"Thrips": 2, "Aphids": 1})
		self.assertEqual(m["stationsByFarm"], {"Mutara": ["P1-B3", "P1-B4", "P1-B5"]})
		self.assertEqual(m["unitLabel"], "triad")

	def test_a_farm_grown_by_both_crops_is_station_weighted(self):
		m = M.merge_trends([("Onion", self.ONION), ("Cabbage", self.CABBAGE)])
		(row,) = m["prevalenceByFarm"]
		self.assertEqual(row[:3], [0, 0, m["vocab"]["obs"].index("pest:Thrips")])
		self.assertEqual(row[3], 17.5)          # (20 x 300 + 10 x 100) / 400
		self.assertEqual(m["vocab"]["reliability"][row[5]], "Fair")  # the worse of the two

	def test_no_private_keys_and_merged_is_registered(self):
		m = M.merge_trends([("Onion", self.ONION)])
		self.assertFalse(any(k.startswith("_") for k in m))
		self.assertIs(M.MERGERS["trends"], M.merge_trends)
