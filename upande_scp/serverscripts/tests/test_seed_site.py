"""The generic new-site seed: structure, idempotence, placeholder geometry.

Runs against the site's database inside a transaction that is rolled back, so it
leaves nothing behind. The seed is never invoked automatically; these tests are
the only place it runs on its own.
"""

import json
import os
import unittest

import frappe

from upande_scp.serverscripts.setup import seed_site

COMPANY = "Zz Seed Test Co"
FARM = "Zz Seed Farm"
GH = "Zz GH 01"


class TestSeedSitePure(unittest.TestCase):
    def test_no_client_names_in_the_seed(self):
        src = open(seed_site.__file__).read().lower()
        for banned in ("altura", "kaitet", "mona", "karen"):
            self.assertNotIn(banned, src)

    def test_never_wired_to_run_automatically(self):
        root = os.path.join(os.path.dirname(seed_site.__file__), "..", "..")
        hooks = open(os.path.join(root, "hooks.py")).read()
        self.assertNotIn("seed_site", hooks)

    def test_default_abbr(self):
        self.assertEqual(seed_site._default_abbr("Acme Farms"), "AF")
        self.assertEqual(seed_site._default_abbr("Solo"), "S")

    def test_placeholder_geometry_is_open_ocean_and_columns_differ(self):
        a = json.loads(seed_site._zone_geojson(1, 1))["features"][0]["geometry"]["coordinates"]
        b = json.loads(seed_site._zone_geojson(1, 2))["features"][0]["geometry"]["coordinates"]
        self.assertNotEqual(a, b)
        for lon, lat in a:
            self.assertAlmostEqual(lon, -150.0, delta=0.1)
            self.assertAlmostEqual(lat, -5.0, delta=0.1)


class TestSeedSiteRun(unittest.TestCase):
    def tearDown(self):
        frappe.db.rollback()

    def _count_zones(self):
        return frappe.db.count("Zone", {"greenhouse": ["like", f"{GH}%"]})

    def test_seeds_structure_then_is_idempotent(self):
        first = seed_site.run(COMPANY, FARM, GH, beds=2, zones=3, commit=False)
        self.assertEqual(len(first["beds"]), 2)
        self.assertEqual(first["zones"], 6)
        self.assertEqual(self._count_zones(), 6)
        self.assertTrue(first["created"])

        second = seed_site.run(COMPANY, FARM, GH, beds=2, zones=3, commit=False)
        self.assertEqual(second["created"], [], "a re-run must create nothing")
        self.assertEqual(self._count_zones(), 6)
        self.assertEqual(second["beds"], first["beds"])

    def test_placeholder_geometry_on_and_off(self):
        seed_site.run(COMPANY, FARM, GH, beds=1, zones=2, commit=False)
        geo = frappe.get_all("Zone", filters={"greenhouse": ["like", f"{GH}%"]}, pluck="geojson")
        self.assertEqual(len(geo), 2)
        self.assertTrue(all(g for g in geo))
        frappe.db.rollback()

        seed_site.run(COMPANY, FARM, GH, beds=1, zones=2, placeholder_geometry=False, commit=False)
        geo = frappe.get_all("Zone", filters={"greenhouse": ["like", f"{GH}%"]}, pluck="geojson")
        self.assertEqual(len(geo), 2)
        self.assertFalse(any(geo))
