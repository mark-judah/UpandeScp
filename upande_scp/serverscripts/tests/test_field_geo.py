"""Field geometry: the per-block index and the lattice encoding of Hexa → Triad blocks.

The exact-match tests take real Endebess blocks (kaitet.local) and check that the triangles the
browser rebuilds from the lattice payload are the ones `hexa_grid.cut` makes from the block
outline (and the stored Triads), with the same hexa numbers and slots. They also write the shared
fixture the TypeScript decoder is checked against (frontend/src/lib/__tests__/fixtures/).

Run: bench --site kaitet.local run-tests --app upande_scp \
        --module upande_scp.serverscripts.tests.test_field_geo
"""

import json
import math
import os
import random
import unittest
import unittest.mock

import frappe

from upande_scp.serverscripts.geo import field_geo as G
from upande_scp.serverscripts.geo import field_lattice as L

# J2: small and ragged (most hexas on an edge); Geisha 3: small, one clipped corner per edge hexa.
FIXTURE_BLOCKS = ["J2 - KL", "Geisha 3 - KL"]
TOL_M = 0.02  # the stored polygons are rounded to 1e-7 degrees (~1.1 cm)
FIXTURE = os.path.join(
	os.path.dirname(frappe.get_app_path("upande_scp")), "frontend", "src", "lib", "__tests__", "fixtures", "field-lattice.json"
)


def _m(a, b):
	"""Metres between two lng/lat points (local equirectangular)."""
	return math.hypot((a[0] - b[0]) * 111320 * math.cos(math.radians(a[1])), (a[1] - b[1]) * 110574)


def _cut_pieces(block):
	"""{(hexa_no, t): open ring lng/lat} straight from hexa_grid.cut on the Warehouse outline,
	exactly as regenerate_hexa_grid._plan_from_outline cuts it."""
	from pyproj import Transformer
	from shapely.geometry import Polygon

	import shapely
	from shapely.ops import unary_union

	from upande_scp.serverscripts.geo.hexa_grid import cut
	from upande_scp.serverscripts.geo.regenerate_hexa_grid import _project, _warehouse_polygons
	from upande_scp.serverscripts.mobile.geo_utils import get_dynamic_utm_epsg

	rings = _warehouse_polygons(block)
	epsg = get_dynamic_utm_epsg(rings[0][0][1], rings[0][0][0])
	fwd = Transformer.from_crs("EPSG:4326", epsg, always_xy=True)
	inv = Transformer.from_crs(epsg, "EPSG:4326", always_xy=True)
	outline = unary_union(shapely.make_valid(_project([Polygon(r) for r in rings], fwd))).buffer(0.05).buffer(-0.05)
	out = {}
	for p in cut(outline, 5.0):
		xs, ys = zip(*list(p.polygon_utm.exterior.coords)[:-1])
		lng, lat = inv.transform(xs, ys)
		out[(p.hexa_no, p.t)] = list(zip(lng, lat))
	return out


def _block_rows(block):
	return frappe.db.sql("select name, block, `row`, triad, geojson from `tabTriad` where block=%s", block, as_dict=True)


def _have(block):
	return frappe.db.exists("Warehouse", block) and frappe.db.count("Triad", {"block": block})


class TestIndex(unittest.TestCase):
	def setUp(self):
		row = frappe.db.sql("select block, farm from `tabTriad` where block is not null limit 1", as_dict=True)
		if not row:
			self.skipTest("no Triads on this site")
		self.block, self.farm = row[0].block, row[0].farm or ""

	def test_index_counts_triads_and_hexas_per_block(self):
		idx = G.get_field_index(farm=self.farm)
		n, h = idx["counts"][self.block]
		self.assertEqual(n, frappe.db.count("Triad", {"block": self.block}))
		self.assertEqual(h, len(set(frappe.get_all("Triad", filters={"block": self.block}, pluck="row"))))
		self.assertEqual(idx["triads"], sum(c[0] for c in idx["counts"].values()))

	def test_version_depends_on_format_tag(self):
		before = G._version(self.farm)
		with unittest.mock.patch.object(G, "FORMAT_TAG", "next"):
			self.assertNotEqual(G._version(self.farm), before)


class TestLatticeEndpoint(unittest.TestCase):
	def setUp(self):
		if not _have(FIXTURE_BLOCKS[0]):
			self.skipTest("needs the Endebess blocks (kaitet.local)")
		self.farm = frappe.db.get_value("Warehouse", FIXTURE_BLOCKS[0], "custom_farm") or ""

	def test_blocks_are_cached_per_version_and_stale_is_refused(self):
		v = G.get_field_index(farm=self.farm)["version"]
		r = L.get_field_lattice(json.dumps([FIXTURE_BLOCKS[0], "No Such Block"]), v, self.farm)
		self.assertEqual(r["blocks"]["No Such Block"], {"h": [], "e": [], "x": []})
		with unittest.mock.patch.object(L.frappe.db, "sql", side_effect=AssertionError("no db")):
			again = L.get_field_lattice([FIXTURE_BLOCKS[0]], v, self.farm)
		self.assertEqual(again["blocks"][FIXTURE_BLOCKS[0]], r["blocks"][FIXTURE_BLOCKS[0]])
		stale = L.get_field_lattice([FIXTURE_BLOCKS[1]], "not-a-version", self.farm)
		self.assertTrue(stale["stale"])


class TestExactMatch(unittest.TestCase):
	"""The browser's triangles == hexa_grid.cut's == the stored Triads, same hexa_no and slot."""

	def setUp(self):
		if not all(_have(b) for b in FIXTURE_BLOCKS):
			self.skipTest("needs the Endebess blocks (kaitet.local)")

	def test_lattice_matches_cut_and_stored_triads(self):
		fixture = {"tolerance_m": TOL_M, "blocks": {}}
		for block in FIXTURE_BLOCKS:
			rows = _block_rows(block)
			enc = L.encode_block(block, rows)
			self.assertTrue(enc["exact"], f"{block}: the lattice frame should be cut()'s own")
			self.assertEqual(enc["x"], [], f"{block}: every triad sits on the lattice")
			self.assertLess(enc["aff_resid_m"], 0.001)
			dec = L.decode_block(enc)
			cut = _cut_pieces(block)
			stored = {(int(r.row.rsplit(" - Hexa ", 1)[1]), r.triad): L._ring(r.geojson)[:-1] for r in rows}
			# Same triangles, same hexa numbers and slots, on all three.
			self.assertEqual(set(dec), set(cut), block)
			self.assertEqual(set(dec), set(stored), block)
			self.assertTrue(any(len(v) != 3 for v in cut.values()), f"{block} has clipped pieces")
			worst = 0.0
			for key, ring in cut.items():
				got = dec[key]
				self.assertEqual(len(got), len(ring), (block, key))
				for a, b in zip(got, ring):
					worst = max(worst, _m(a, b))
				for a, b in zip(got, stored[key]):
					worst = max(worst, _m(a, b))
			self.assertLess(worst, TOL_M, f"{block}: worst vertex {worst:.4f} m")

			# Scouting maps a GPS point to the same triad the lattice pick finds.
			from upande_scp.serverscripts.mobile.geo_utils import triad_in_block

			rnd = random.Random(7)
			points = []
			for (h, t), ring in rnd.sample(sorted(cut.items()), 40):
				cx = sum(p[0] for p in ring) / len(ring)
				cy = sum(p[1] for p in ring) / len(ring)
				name, _hexa = triad_in_block(cy, cx, 5, block)
				self.assertEqual(name, f"{block} - Hexa {h} - Triad {t}")
				points.append([cx, cy, name])
			enc.pop("aff_resid_m", None)
			enc.pop("fit_resid_m", None)
			fixture["blocks"][block] = {
				"enc": enc,
				"cut": {f"{h}:{t}": [[round(x, 9), round(y, 9)] for x, y in ring] for (h, t), ring in sorted(cut.items())},
				"points": points,
			}
		os.makedirs(os.path.dirname(FIXTURE), exist_ok=True)
		with open(FIXTURE, "w") as f:
			json.dump(fixture, f, separators=(",", ":"))
