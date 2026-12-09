"""Greenhouse layout geometry: beds and zones from an outline and measurements."""

import math
import unittest

from upande_scp.serverscripts.geo import greenhouse_layout as GL

# A 100 m (north-south) x 40 m (east-west) greenhouse near the equator.
LAT0, LON0 = 0.0, 37.0
DY = 100 / (math.radians(1) * GL.R_EARTH)
DX = 40 / (math.radians(1) * GL.R_EARTH)
OUTLINE = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {}, "geometry": {
	"type": "Polygon",
	"coordinates": [[[LON0, LAT0], [LON0 + DX, LAT0], [LON0 + DX, LAT0 + DY], [LON0, LAT0 + DY], [LON0, LAT0]]],
}}]}


def metres(p):
	"""[lon, lat] -> (x east, y north) metres from the outline's south-west corner."""
	k = math.radians(1) * GL.R_EARTH
	return ((p[0] - LON0) * k * math.cos(math.radians(LAT0 + DY / 2)), (p[1] - LAT0) * k)


def layout(**kw):
	base = dict(entrance="S", a_side="Left", side_margin=1, centre_path_width=2, bed_width=1,
				bed_gap=0.5, entrance_space=2, end_space=2, zones_per_side=4,
				partitions=[GL.Partition("Section 1", 3, "Rose A"), GL.Partition("Section 2", 2)])
	base.update(kw)
	return GL.Layout(**base)


class TestGreenhouseLayout(unittest.TestCase):
	def test_frame_reads_the_outline(self):
		r = GL.plan(OUTLINE, layout())
		self.assertAlmostEqual(r.length, 100, delta=0.05)
		self.assertAlmostEqual(r.width, 40, delta=0.05)

	def test_each_partition_numbers_its_beds_from_one_with_a_and_b(self):
		r = GL.plan(OUTLINE, layout())
		self.assertEqual(
			[b.label for b in r.beds],
			["Section 1 · 1A", "Section 1 · 1B", "Section 1 · 2A", "Section 1 · 2B",
			 "Section 1 · 3A", "Section 1 · 3B", "Section 2 · 1A", "Section 2 · 1B",
			 "Section 2 · 2A", "Section 2 · 2B"],
		)
		self.assertEqual([b.number for b in r.beds], list(range(1, 11)))
		self.assertEqual(r.beds[0].variety, "Rose A")
		self.assertIsNone(r.beds[-1].variety)

	def test_beds_step_in_from_the_entrance_with_gaps(self):
		r = GL.plan(OUTLINE, layout(partition_gap=3))
		ys = [metres(b.line[0])[1] for b in r.beds if b.side == "A"]
		# entrance 2 m + half a bed; beds 1 m wide with 0.5 m gaps; 3 m between sections.
		for got, want in zip(ys, [2.5, 4.0, 5.5, 9.5, 11.0]):
			self.assertAlmostEqual(got, want, delta=0.01)
		self.assertAlmostEqual(r.used, 2 + 3 + 1 + 3 + 2 + 0.5 + 2, delta=0.01)
		self.assertAlmostEqual(r.spare, 100 - r.used, delta=0.01)

	def test_a_is_left_walking_in_and_sides_run_from_the_path_to_the_margin(self):
		bed_a, bed_b = GL.plan(OUTLINE, layout()).beds[:2]
		# Walking north from the south entrance, left is west (smaller x).
		ax0, _ = metres(bed_a.line[0]); ax1, _ = metres(bed_a.line[1])
		bx0, _ = metres(bed_b.line[0]); bx1, _ = metres(bed_b.line[1])
		self.assertAlmostEqual(ax0, 19, delta=0.02)  # path edge: centre 20 - 1
		self.assertAlmostEqual(ax1, 1, delta=0.02)  # side margin
		self.assertAlmostEqual(bx0, 21, delta=0.02)
		self.assertAlmostEqual(bx1, 39, delta=0.02)
		self.assertAlmostEqual(bed_a.length, 18, delta=0.01)

	def test_a_on_the_right_and_entrance_on_the_other_end(self):
		bed_a = GL.plan(OUTLINE, layout(a_side="Right", entrance="N")).beds[0]
		x, y = metres(bed_a.line[1])
		# Walking south from the north end, right is west.
		self.assertAlmostEqual(x, 1, delta=0.02)
		self.assertAlmostEqual(y, 97.5, delta=0.02)

	def test_zones_split_each_side_from_the_path_outwards(self):
		bed = GL.plan(OUTLINE, layout()).beds[0]
		self.assertEqual(len(bed.zones), 4)
		self.assertEqual(bed.zones[0][0], bed.line[0])
		self.assertEqual(bed.zones[-1][1], bed.line[1])
		for a, b in bed.zones:
			self.assertAlmostEqual(math.dist(metres(a), metres(b)), 4.5, delta=0.01)
		gj = GL.zone_geojson(bed, 2)
		f = gj["features"][0]
		self.assertEqual(f["properties"], {"fid": 2, "line_id": 1, "zone_id": 2})
		self.assertEqual(f["geometry"]["coordinates"], bed.zones[1])

	def test_a_declared_bed_length_is_kept_when_it_fits(self):
		self.assertEqual(GL.plan(OUTLINE, layout(bed_length=15)).beds[0].length, 15)
		with self.assertRaises(GL.LayoutError):
			GL.plan(OUTLINE, layout(bed_length=19))

	def test_no_centre_path_makes_one_piece_beds_without_sides(self):
		r = GL.plan(OUTLINE, layout(centre_path_width=0))
		self.assertEqual([b.label for b in r.beds[:2]], ["Section 1 · 1", "Section 1 · 2"])
		self.assertAlmostEqual(r.beds[0].length, 38, delta=0.01)

	def test_without_partitions_beds_are_numbered_through(self):
		r = GL.plan(OUTLINE, layout(use_partitions=False))
		self.assertEqual([b.label for b in r.beds][-2:], ["5A", "5B"])
		self.assertEqual({b.partition for b in r.beds}, {""})

	def test_too_many_beds_says_by_how_much(self):
		with self.assertRaises(GL.LayoutError) as e:
			GL.plan(OUTLINE, layout(partitions=[GL.Partition("S1", 70)]))
		self.assertIn("too many", str(e.exception))

	def test_bad_outlines_and_missing_entrance_are_refused(self):
		tri = {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [0, 1], [0, 0]]]}
		with self.assertRaises(GL.LayoutError):
			GL.plan(tri, layout())
		with self.assertRaises(GL.LayoutError):
			GL.plan(OUTLINE, layout(entrance=""))
		with self.assertRaises(GL.LayoutError):
			GL.plan(OUTLINE, layout(partitions=[]))

	def test_preview_carries_labels(self):
		p = GL.preview(GL.plan(OUTLINE, layout()))
		self.assertEqual(len(p["features"]), 10)
		self.assertEqual(p["features"][0]["properties"]["label"], "Section 1 · 1A")


if __name__ == "__main__":
	unittest.main()
