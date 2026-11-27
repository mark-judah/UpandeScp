"""Ground heights from Terrarium tiles (no network: fetch is injected).

Run: bench --site kaitet.local run-tests --module upande_scp.serverscripts.tests.test_terrain
"""

import json
import math
import unittest
from unittest.mock import patch

import frappe
from PIL import Image

from upande_scp.serverscripts.geo import terrain as T

Z = 15
LNG, LAT = 34.78, 1.05


def _encode(m):
	v = int(round((m + 32768) * 256))
	return v >> 16, (v >> 8) & 255, v & 255


def _tile(fn):
	img = Image.new("RGB", (256, 256))
	px = img.load()
	for x in range(256):
		for y in range(256):
			px[x, y] = _encode(fn(x, y))
	return img


def _poly(lng, lat, d=0.00001):
	ring = [[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]
	return json.dumps({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]}})


class TestTerrain(unittest.TestCase):
	def test_terrarium_decode(self):
		self.assertEqual(T.terrarium_m(128, 0, 0), 0.0)
		self.assertEqual(T.terrarium_m(135, 8, 128), 1800.5)

	def test_tile_xy(self):
		x, y = T.tile_xy(0.0, 0.0, 1)
		self.assertAlmostEqual(x, 1.0)
		self.assertAlmostEqual(y, 1.0)

	def test_sample_constant_and_missing(self):
		flat = _tile(lambda x, y: 1800)
		self.assertAlmostEqual(T.sample_m(LNG, LAT, lambda z, x, y: flat), 1800, places=1)
		self.assertIsNone(T.sample_m(LNG, LAT, lambda z, x, y: None))

	def test_sample_ramp_west_to_east(self):
		ramp = _tile(lambda x, y: 1000 + x)
		fetch = lambda z, x, y: ramp
		self.assertGreater(T.sample_m(LNG + 0.0002, LAT, fetch), T.sample_m(LNG - 0.0002, LAT, fetch))

	def test_hexa_centres_from_triads(self):
		rows = [
			{"name": "B1 - Hexa 1 - Triad 1", "geojson": _poly(34.0, 1.0)},
			{"name": "B1 - Hexa 1 - Triad 2", "geojson": _poly(34.0002, 1.0)},
			{"name": "B1 - Hexa 2 - Triad 1", "geojson": _poly(34.001, 1.0)},
			{"name": "B1 - Hexa 3 - Triad 1", "geojson": None},
		]
		with patch.object(T.frappe, "get_all", return_value=rows):
			c = T.hexa_centres("B1")
		self.assertEqual(set(c), {1, 2})
		self.assertAlmostEqual(c[1][0], 34.0001, places=5)
		self.assertAlmostEqual(c[2][1], 1.0, places=5)

	def _run(self, centres, fetch):
		with patch.object(T, "_farm_blocks", return_value=list(centres)), \
			patch.object(T, "hexa_centres", side_effect=lambda b: centres[b]), \
			patch.object(T, "_version", return_value="v1"):
			return T.compute_farm_heights("F", fetch=fetch)

	def test_constant_tile_zero_relative(self):
		flat = _tile(lambda x, y: 1800)
		out = self._run({"A": {1: (LNG, LAT), 2: (LNG + 0.0001, LAT)}}, lambda z, x, y: flat)
		self.assertAlmostEqual(out["base_m"], 1800, places=1)
		self.assertEqual(out["version"], "v1")
		self.assertEqual(out["unavailable"], [])
		for rel in out["blocks"]["A"].values():
			self.assertAlmostEqual(rel, 0, places=1)

	def test_ramp_east_higher(self):
		ramp = _tile(lambda x, y: 1000 + x)
		out = self._run({"A": {1: (LNG - 0.0002, LAT), 2: (LNG + 0.0002, LAT)}}, lambda z, x, y: ramp)
		self.assertGreater(out["blocks"]["A"][2], out["blocks"]["A"][1])
		self.assertAlmostEqual(min(out["blocks"]["A"].values()), 0, places=3)

	def test_missing_tile_marks_block_unavailable(self):
		flat = _tile(lambda x, y: 1800)
		far = (LNG + 5, LAT)
		fx, _ = T.tile_xy(far[0], far[1], Z)
		bad = int(fx)

		def fetch(z, x, y):
			return None if x == bad else flat

		out = self._run({"A": {1: (LNG, LAT)}, "B": {1: far}}, fetch)
		self.assertEqual(out["unavailable"], ["B"])
		self.assertIn("A", out["blocks"])
		self.assertNotIn("B", out["blocks"])

	def test_each_tile_fetched_once(self):
		flat = _tile(lambda x, y: 1800)
		calls = []

		def fetch(z, x, y):
			calls.append((z, x, y))
			return flat

		self._run({"A": {i: (LNG + i * 1e-5, LAT) for i in range(1, 30)}}, fetch)
		self.assertEqual(len(calls), len(set(calls)))

	def test_get_hexa_heights_pending_enqueues(self):
		with patch.object(T, "_version", return_value="nocache-test"), \
			patch.object(T, "_check_farm"), \
			patch.object(T.frappe, "enqueue") as enq:
			out = T.get_hexa_heights("_Test No Cache Farm")
		self.assertTrue(out["pending"])
		self.assertEqual(out["blocks"], {})
		self.assertEqual(out["unavailable"], [])
		self.assertEqual(enq.call_count, 1)

	def test_get_hexa_heights_reads_cache(self):
		payload = {"version": "cachetest", "base_m": 5, "blocks": {"A": {"1": 0.5}}, "unavailable": []}
		with patch.object(T, "_version", return_value="cachetest"), patch.object(T, "_check_farm"):
			path = T._cache_path("_Test Cache Farm", "cachetest")
			T._write_cache(path, payload)
			try:
				with patch.object(T.frappe, "enqueue") as enq:
					out = T.get_hexa_heights("_Test Cache Farm")
				self.assertEqual(out["blocks"], {"A": {"1": 0.5}})
				self.assertFalse(out.get("pending"))
				enq.assert_not_called()
			finally:
				import os
				os.remove(path)

	def test_unknown_farm_refused(self):
		with patch.object(T.frappe, "enqueue") as enq:
			with self.assertRaises(frappe.DoesNotExistError):
				T.get_hexa_heights("_No Such Farm")
			with self.assertRaises(frappe.DoesNotExistError):
				T.build_heights("_No Such Farm")
		enq.assert_not_called()

	def test_slug_is_filename_safe(self):
		path = T._cache_path("../Evil/Farm \\ x", "abc123")
		name = path.rsplit("/", 1)[1]
		self.assertRegex(name, r"^heights-[a-z0-9-]+-abc123\.json$")
		self.assertEqual(path.rsplit("/", 1)[0], T._cache_dir())

	def test_build_prunes_older_versions(self):
		import os
		old = T._cache_path("_Test Prune Farm", "aaaa")
		T._write_cache(old, {})
		new_payload = {"version": "bbbb", "base_m": 0, "blocks": {}, "unavailable": []}
		with patch.object(T, "_check_farm"), patch.object(T, "compute_farm_heights", return_value=new_payload):
			T.build_heights("_Test Prune Farm")
		new = T._cache_path("_Test Prune Farm", "bbbb")
		try:
			self.assertFalse(os.path.exists(old))
			self.assertTrue(os.path.exists(new))
		finally:
			if os.path.exists(new):
				os.remove(new)
