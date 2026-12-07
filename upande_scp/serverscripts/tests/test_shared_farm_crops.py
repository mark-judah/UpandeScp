"""A farm several crops share (Mutara: avocado phases and vegetable pivots).

Each crop gets the blocks planted with it, so its per-ha figures divide by its
own area and its weekly prevalence counts its own triads; a crop group's figures
are those crops' figures added up. Reads mutara.local's seeded data and skips
where it is absent.

Run: bench --site mutara.local run-tests --app upande_scp \
        --module upande_scp.serverscripts.tests.test_shared_farm_crops
"""

import json
import unittest

import frappe

from upande_scp.serverscripts import dashboard_aggregates as DA
from upande_scp.serverscripts.common import crop_catalog
from upande_scp.serverscripts.dashboard_aggregates import _prevalence_rows as R

PIVOTS = ["Cabbage", "Maize", "Onion", "Passion Fruit", "Potato"]
RANGE = {"from_date": "2026-11-01", "to_date": "2026-11-30", "farm": "", "greenhouse": "",
         "observation": "", "section": "", "stage": ""}


class TestSharedFarm(unittest.TestCase):
	def setUp(self):
		if not frappe.db.exists("Warehouse", "P1-B10 - MUT") or not all(
			frappe.db.exists("Crop Scouted", c) for c in PIVOTS
		):
			self.skipTest("mutara seed data absent")
		frappe.set_user("Administrator")
		crop_catalog.invalidate_catalog()

	def test_each_crop_owns_only_its_planted_blocks(self):
		from upande_scp.serverscripts.common import planting

		houses = crop_catalog.catalog()["houses"]
		seen = {}
		for crop in PIVOTS + ["Avocado"]:
			blocks = [h for h in houses.get(crop, [])
			          if frappe.db.get_value("Warehouse", h, "warehouse_type") == "Block"]
			if crop in PIVOTS:
				self.assertTrue(blocks, crop)
			planted = planting.crops_for_stations(blocks)
			self.assertEqual({planted[b] for b in blocks} - {crop}, set(), crop)
			for b in blocks:
				self.assertNotIn(b, seen, f"{b} under {seen.get(b)} and {crop}")
				seen[b] = crop

	def test_triads_are_a_hexa_blocks_stations(self):
		grid = R._load_grid("P1-B10 - MUT")
		self.assertEqual(len(grid), frappe.db.count("Triad", {"block": "P1-B10 - MUT"}))

	def test_each_pivot_crop_has_its_own_per_ha_and_weekly_figures(self):
		for crop in PIVOTS:
			p = DA.pests(crop=crop, force=1, **RANGE)
			self.assertTrue(p.get("perHa") and p["perHa"]["trend"], crop)
			self.assertTrue(p["dailyPercent"], crop)

	def test_the_group_adds_up_its_crops(self):
		singles = {c: DA.pests(crop=c, force=1, **RANGE) for c in PIVOTS}
		group = DA.pests(crop=json.dumps(PIVOTS), force=1, **RANGE)
		by_week = {t["week"]: t for t in group["perHa"]["trend"]}
		for week, t in by_week.items():
			parts = [x for p in singles.values() for x in p["perHa"]["trend"] if x["week"] == week]
			cum = sum(x["cumulative"] or 0 for x in parts)
			area = sum(x["areaHa"] or 0 for x in parts)
			self.assertAlmostEqual(t["cumulative"], cum, places=2)
			self.assertAlmostEqual(t["areaHa"], area, places=2)
			self.assertAlmostEqual(t["value"], round(cum / area, 2), places=2)
		for row in group["dailyPercent"]:
			parts = [x for p in singles.values() for x in p["dailyPercent"] if x["week"] == row["week"]]
			self.assertEqual(row["stations"], sum(x["stations"] for x in parts))

	def test_the_group_trends_add_up(self):
		rng = {"from_date": RANGE["from_date"], "to_date": RANGE["to_date"]}
		singles = [DA.trends(crop=c, force=1, **rng) for c in PIVOTS]
		group = DA.trends(crop=json.dumps(PIVOTS), **rng)
		for key, col in (("byAny", 2), ("byKindName", 3), ("byKindNameStage", 4), ("scoutedByStation", 2)):
			self.assertEqual(sum(r[col] for r in group[key]), sum(r[col] for p in singles for r in p[key]), key)
		self.assertEqual(sorted(group["vocab"]["stations"]), sorted(s for p in singles for s in p["vocab"]["stations"]))
		self.assertFalse(any(k.startswith("_") for k in group))

	def test_the_group_traps_add_up(self):
		rng = {"from_date": RANGE["from_date"], "to_date": RANGE["to_date"], "farm": "", "greenhouse": ""}
		singles = [DA.traps(crop=c, force=1, **rng) for c in PIVOTS]
		group = DA.traps(crop=json.dumps(PIVOTS), **rng)
		self.assertEqual(group["kpis"]["totalCatches"], sum(p["kpis"]["totalCatches"] for p in singles))
