"""Trap catches as their own per-ha source, beside the scouts' tree observations.

The pure rules run anywhere; the site class writes a throw-away trap and reading
into a March round on a real avocado block and rolls everything back.
"""

import unittest
from unittest import mock

import frappe

from upande_scp.serverscripts.scouting import trap_per_ha as T

BACTO, CERA = "Fruit fly (Bactocera)", "Fruit fly (Ceratitis)"


class TestWhichPestATrapCounts(unittest.TestCase):
    def test_a_mapped_trap_counts_only_its_pests(self):
        m = {"Ceratitis": {CERA}}
        self.assertTrue(T.counts_for("Ceratitis", CERA, m))
        self.assertFalse(T.counts_for("Ceratitis", "FCM", m))

    def test_an_unmapped_trap_type_counts_every_pest(self):
        self.assertTrue(T.counts_for("General", "Thrips", {"Ceratitis": {CERA}}))
        self.assertTrue(T.counts_for(None, "Thrips", {}))


class TestCoverage(unittest.TestCase):
    def test_own_block_first_then_covers_deduped_and_areas_added(self):
        traps = [{"name": "T", "greenhouse": "D6", "covers": ["D7", "D8", "D6"]}]
        got = T.coverage(traps, {"D6": 1.46, "D7": 1.19, "D8": 0.91})
        self.assertEqual(got["T"], {"blocks": ["D6", "D7", "D8"], "area_ha": 3.56})

    def test_unknown_areas_are_left_out_and_none_when_all_unknown(self):
        self.assertEqual(T.coverage([{"name": "T", "greenhouse": "A", "covers": ["B"]}], {"A": 2.0, "B": None})["T"]["area_ha"], 2.0)
        self.assertIsNone(T.coverage([{"name": "T", "greenhouse": "A", "covers": []}], {"A": None})["T"]["area_ha"])


class TestTagSources(unittest.TestCase):
    def fig(self, obs, per_ha, source="tree", thr=0.0):
        return {"block": "B", "kind": "pest", "observation": obs, "per_ha": per_ha, "cumulative": per_ha,
                "area_ha": 1.0, "threshold_per_ha": thr, "source": source}

    def test_no_trap_figures_leaves_the_tree_figures_untouched(self):
        tree = {"B": [self.fig("Thrips", 2.0)]}
        self.assertEqual(T.tag_sources(tree, {}), tree)

    def test_both_sources_get_labels_and_a_total(self):
        tree = {"B": [self.fig(BACTO, 4.4, thr=0)], "C": [self.fig("Thrips", 1.0)]}
        trap = {"B": [self.fig(BACTO, 1.12, "trap", thr=1.0)]}
        got = {f["observation"]: f for f in T.tag_sources(tree, trap)["B"]}
        self.assertEqual(set(got), {f"{BACTO} · traps", f"{BACTO} · trees", f"{BACTO} · total"})
        self.assertAlmostEqual(got[f"{BACTO} · total"]["per_ha"], 5.52)
        self.assertEqual(got[f"{BACTO} · total"]["threshold_per_ha"], 0)
        self.assertEqual(got[f"{BACTO} · total"]["source"], "total")
        self.assertEqual(got[f"{BACTO} · traps"]["threshold_per_ha"], 1.0)
        # Thrips has no trap anywhere: its label stays as it was.
        self.assertEqual([f["observation"] for f in T.tag_sources(tree, trap)["C"]], ["Thrips"])

    def test_labels_can_follow_a_wider_set_of_trapped_observations(self):
        """A report labels every week alike: a week with no trap reading still says '· trees'."""
        tree = {"B": [self.fig(BACTO, 2.0)]}
        got = T.tag_sources(tree, {}, trapped={("pest", BACTO)})
        self.assertEqual([f["observation"] for f in got["B"]], [f"{BACTO} · trees"])

    def test_a_trap_only_observation_has_no_total_line(self):
        got = T.tag_sources({}, {"B": [self.fig(BACTO, 1.0, "trap")]})
        self.assertEqual([f["observation"] for f in got["B"]], [f"{BACTO} · traps"])


class TestTrapFiguresOnSite(unittest.TestCase):
    """One trap in a real avocado block covering two more blocks."""

    def setUp(self):
        frappe.set_user("Administrator")
        self.addCleanup(frappe.db.rollback)
        for p in (mock.patch("frappe.db.commit"),):
            p.start()
            self.addCleanup(p.stop)
        from upande_scp.serverscripts.common import crop_catalog

        blocks = [b for b in crop_catalog.greenhouses_for_crop("Avocado")
                  if frappe.db.get_value("Warehouse", b, "custom_area_ha")]
        if len(blocks) < 3:
            self.skipTest("needs three avocado blocks with an area")
        for pest in (BACTO, CERA):
            if not frappe.db.exists("Pest", pest):
                self.skipTest(f"no Pest {pest} on this site")
        self.blocks = blocks[:3]
        self.areas = {b: float(frappe.db.get_value("Warehouse", b, "custom_area_ha")) for b in self.blocks}
        self.farm = frappe.db.get_value("Warehouse", self.blocks[0], "custom_farm")
        settings = frappe.get_single("Scouting and Crop Protection Settings")
        settings.set("trap_type_pests", [{"trap_type": "Bactrocera", "pest": BACTO}])
        settings.flags.ignore_mandatory = True
        settings.save(ignore_permissions=True)
        self.trap = frappe.get_doc({
            "doctype": "Trap", "farm": self.farm, "greenhouse": self.blocks[0], "trap_number": "ZZ test McPhail",
            "location": "Outdoor", "type": "Bactrocera",
            "covers_blocks": [{"block": self.blocks[1]}, {"block": self.blocks[2]}],
        }).insert(ignore_permissions=True, ignore_links=True)

    def reading(self, day, rows):
        frappe.get_doc({
            "doctype": "Scouting Entry", "naming_series": "SCE-.YYYY.-", "greenhouse": self.blocks[0],
            "crop_scouted": "Avocado", "date_of_capture": day, "time_of_capture": "09:00:00",
            "trap_scouting_entry": [{"trap": self.trap.name, "pest": p, "count": n, "location": "Outdoor"} for p, n in rows],
        }).insert(ignore_permissions=True, ignore_links=True, ignore_mandatory=True)

    def test_catch_is_spread_over_the_covered_area_and_off_target_is_counted_apart(self):
        self.reading("2026-03-03", [(BACTO, 3), (CERA, 2), ("FCM", 0)])
        self.reading("2026-03-05", [(BACTO, 1)])
        figs, off = T.trap_figures("Avocado", self.blocks, "2026-03-02", "2026-03-08")
        area = round(sum(self.areas.values()), 4)
        for b in self.blocks:
            mine = [f for f in figs[b] if f["observation"] == BACTO]
            self.assertEqual(len(mine), 1, b)
            f = mine[0]
            self.assertEqual((f["source"], f["cumulative"], f["trap"]), ("trap", 4.0, self.trap.name))
            self.assertAlmostEqual(f["area_ha"], area, places=3)
            self.assertAlmostEqual(f["per_ha"], round(4 / area, 2), places=2)
        self.assertEqual(off, 1)  # the 2 Ceratitis on a Bactrocera trap; the 0 FCM is no reading

    def test_two_traps_on_one_block_show_the_worse_not_the_sum(self):
        other = frappe.get_doc({"doctype": "Trap", "farm": self.farm, "greenhouse": self.blocks[0],
                                "trap_number": "ZZ test McPhail 2", "location": "Outdoor", "type": "Bactrocera"}
                               ).insert(ignore_permissions=True, ignore_links=True)
        self.reading("2026-03-03", [(BACTO, 4)])
        frappe.get_doc({
            "doctype": "Scouting Entry", "naming_series": "SCE-.YYYY.-", "greenhouse": self.blocks[0],
            "crop_scouted": "Avocado", "date_of_capture": "2026-03-04", "time_of_capture": "09:00:00",
            "trap_scouting_entry": [{"trap": other.name, "pest": BACTO, "count": 3, "location": "Outdoor"}],
        }).insert(ignore_permissions=True, ignore_links=True, ignore_mandatory=True)
        figs, _ = T.trap_figures("Avocado", [self.blocks[0]], "2026-03-02", "2026-03-08")
        mine = [f for f in figs[self.blocks[0]] if f["observation"] == BACTO]
        self.assertEqual(len(mine), 1)
        alone, spread = 3 / self.areas[self.blocks[0]], 4 / sum(self.areas.values())
        self.assertEqual(mine[0]["trap"], other.name if alone > spread else self.trap.name)
        self.assertAlmostEqual(mine[0]["per_ha"], round(max(alone, spread), 2), places=2)


class TestTheWeekCarriesBothSources(unittest.TestCase):
    """digest.week_figures / week_report read figures through sourced_figures."""

    def setUp(self):
        from upande_scp.serverscripts.common import crop_catalog
        from upande_scp.serverscripts.scouting import cumulative_per_ha as C

        self.C = C
        blocks = [b for b in crop_catalog.greenhouses_for_crop("Avocado")
                  if frappe.db.get_value("Warehouse", b, "custom_area_ha")]
        if not blocks:
            self.skipTest("no avocado block with an area")
        self.block = blocks[0]

    def fig(self, obs, per_ha, source, thr):
        return {"block": self.block, "farm": "", "kind": "pest", "observation": obs, "per_ha": per_ha,
                "cumulative": per_ha, "area_ha": 1.0, "threshold_per_ha": thr, "source": source}

    def patched(self):
        tree = lambda crop, blocks, s, e, *a, **k: {self.block: [self.fig(BACTO, 4.4, "tree", 0)]}
        # Trap readings only in the week of 7 Dec: the week before has tree sightings alone.
        trap = lambda crop, blocks, s, e: (
            ({self.block: [self.fig(BACTO, 1.12, "trap", 1.0)]}, 2) if str(s) >= "2026-12-07" else ({}, 0))
        return mock.patch.object(self.C, "round_figures", side_effect=tree), \
            mock.patch.object(T, "trap_figures", side_effect=trap)

    def test_week_figures_has_the_three_lines_and_judges_the_trap_one(self):
        from upande_scp.serverscripts.notify import digest

        a, b = self.patched()
        with a, b:
            got = {f["observation"]: f for f in digest.week_figures("Avocado", "2026-12-09") if f["block"] == self.block}
        self.assertEqual(set(got), {f"{BACTO} · traps", f"{BACTO} · trees", f"{BACTO} · total"})
        self.assertEqual(got[f"{BACTO} · traps"]["status"], "above")
        self.assertNotEqual(got[f"{BACTO} · total"]["status"], "above")

    def test_week_report_carries_the_sources_and_this_weeks_off_target_count(self):
        from upande_scp.serverscripts.notify import digest

        a, b = self.patched()
        with a, b:
            rep = digest.week_report("Avocado", "2026-12-09", weeks=2)
        self.assertEqual(rep["off_target"], 2)
        cur = {f["observation"] for f in rep["weeks"][-1]["figures"] if f["block"] == self.block}
        self.assertIn(f"{BACTO} · traps", cur)
        labels = {f["observation"] for w in rep["weeks"] for f in w["figures"] if f["block"] == self.block}
        self.assertNotIn(BACTO, labels)   # never the bare name beside the sourced ones
