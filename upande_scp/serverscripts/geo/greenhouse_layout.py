"""Lay a greenhouse's beds and zones out from its outline and a few measurements.

Pure: no Frappe imports, so the geometry is tested on its own
(tests/test_greenhouse_layout_pure.py). ``greenhouse_layout_api`` reads an
``SCP Greenhouse Layout`` and writes the result as core ``Bed`` and ``Zone`` rows.

The model, walking in from the entrance::

          entrance wall
    ┌──────────────────────────┐  ← entrance_space
    │ ████████  ║  ████████     │  bed 1:  A side | path | B side
    │ ████████  ║  ████████     │  bed 2       (bed_gap between beds)
    │ ────────────────────────  │  ← partition_gap (a cross path)
    │ ████████  ║  ████████     │  partition 2, bed 1 again
    │          ...              │
    └──────────────────────────┘  ← end_space
     ↑side_margin  ↑centre_path_width

- The centre path runs from the entrance to the far wall, along the greenhouse.
- A bed runs across the greenhouse; the centre path cuts it into an A side and a
  B side. A is on the left or the right as you walk in (``a_side``). With no
  centre path a bed is one piece, with no side.
- Each side runs from the path towards the wall: ``bed_length`` long, or to
  ``side_margin`` short of the wall when ``bed_length`` is 0.
- Partitions (sections) follow each other from the entrance, and each numbers
  its beds from 1 again. Without partitions the beds are numbered through.
- Every side is one core ``Bed`` row, numbered through the greenhouse
  (``number``: 1A, 1B, 2A, ... = 1, 2, 3, ...), because the core Bed is named by
  a whole number. ``label`` is what people call it ("Section 2 · 1A").
- Each side is cut into ``zones_per_side`` equal zones, zone 1 at the path; a
  zone is the 2-point line along the side's middle, as SCP maps already read.

Coordinates are [lon, lat]. The work is done in metres on a local flat frame
around the greenhouse (plenty accurate over a few hundred metres).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

R_EARTH = 6371008.8
COMPASS = {"N": 0, "NE": 45, "E": 90, "SE": 135, "S": 180, "SW": 225, "W": 270, "NW": 315}
FIT_TOLERANCE_M = 0.05


class LayoutError(ValueError):
	"""The declared layout does not fit, or cannot be laid out, in this outline."""


@dataclass
class Partition:
	name: str
	beds: int
	variety: str | None = None


@dataclass
class Layout:
	entrance: str  # compass side the entrance is on: N, NE, ..., NW
	a_side: str = "Left"  # A is on this hand walking in from the entrance
	path_along: str = "Long side"  # the centre path runs along the long or the short side
	side_margin: float = 0.0
	centre_path_width: float = 0.0
	bed_length: float = 0.0  # each side; 0 = up to side_margin from the wall
	bed_width: float = 1.0
	bed_gap: float = 0.0
	entrance_space: float = 0.0
	end_space: float = 0.0
	partition_gap: float | None = None  # None = bed_gap
	zones_per_side: int = 10
	use_partitions: bool = True
	partitions: list[Partition] = field(default_factory=list)


@dataclass
class BedSide:
	number: int  # through the greenhouse: the core Bed's `bed`
	partition: str
	partition_bed: int  # 1.. within the partition
	side: str  # "A", "B" or "" (no centre path)
	label: str
	variety: str | None
	length: float
	width: float
	line: list  # [[lon, lat], [lon, lat]] from the path end outwards
	zones: list = field(default_factory=list)  # [[[lon, lat], [lon, lat]], ...]


@dataclass
class Result:
	beds: list[BedSide]
	length: float  # greenhouse, along the path (m)
	width: float  # greenhouse, across (m)
	used: float  # along the path, entrance wall to the last bed + end_space
	spare: float  # left over at the far end (m)


# ── local metric frame ─────────────────────────────────────────────────────


class _Frame:
	def __init__(self, ring):
		self.lon0 = sum(p[0] for p in ring) / len(ring)
		self.lat0 = sum(p[1] for p in ring) / len(ring)
		self.kx = math.radians(1) * R_EARTH * math.cos(math.radians(self.lat0))
		self.ky = math.radians(1) * R_EARTH

	def to_xy(self, p):
		return ((p[0] - self.lon0) * self.kx, (p[1] - self.lat0) * self.ky)

	def to_lonlat(self, x, y):
		return [round(self.lon0 + x / self.kx, 9), round(self.lat0 + y / self.ky, 9)]


def _ring(outline) -> list:
	"""The outer ring of a Polygon from a FeatureCollection, Feature or geometry."""
	g = outline
	if isinstance(g, dict) and g.get("type") == "FeatureCollection":
		feats = g.get("features") or []
		if not feats:
			raise LayoutError("The greenhouse outline is empty.")
		g = feats[0]
	if isinstance(g, dict) and g.get("type") == "Feature":
		g = g.get("geometry") or {}
	if not isinstance(g, dict) or g.get("type") != "Polygon":
		raise LayoutError("The greenhouse outline must be a polygon.")
	ring = [list(p[:2]) for p in g["coordinates"][0]]
	if len(ring) > 1 and ring[0] == ring[-1]:
		ring = ring[:-1]
	if len(ring) != 4:
		raise LayoutError(
			f"The greenhouse outline has {len(ring)} corners; only a four-sided "
			"greenhouse can be laid out from measurements."
		)
	return ring


def _axes(ring, layout: Layout, frame: _Frame):
	"""Origin (middle of the entrance wall), unit vectors u (in from the entrance)
	and a (towards the A side), and the greenhouse's length along u and width."""
	pts = [frame.to_xy(p) for p in ring]
	edges = [(pts[i], pts[(i + 1) % 4]) for i in range(4)]
	lens = [math.dist(a, b) for a, b in edges]
	long_first = (lens[0] + lens[2]) >= (lens[1] + lens[3])
	# The ends are the walls the path runs between: the short ones when the
	# path runs along the long side.
	if (layout.path_along or "Long side") == "Long side":
		ends = (1, 3) if long_first else (0, 2)
	else:
		ends = (0, 2) if long_first else (1, 3)
	cx = sum(p[0] for p in pts) / 4
	cy = sum(p[1] for p in pts) / 4
	want = COMPASS.get((layout.entrance or "").upper())
	if want is None:
		raise LayoutError("Say which side the entrance is on (N, NE, E, SE, S, SW, W or NW).")

	def bearing_off(i):
		a, b = edges[i]
		mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
		brg = math.degrees(math.atan2(mx - cx, my - cy)) % 360
		d = abs(brg - want) % 360
		return min(d, 360 - d)

	entrance = min(ends, key=bearing_off)
	a, b = edges[entrance]
	ox, oy = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
	ux, uy = cx - ox, cy - oy
	length = 2 * math.hypot(ux, uy)
	ux, uy = ux / (length / 2), uy / (length / 2)
	width = math.dist(a, b)
	# Left of the walking direction is u turned a quarter anticlockwise.
	lx, ly = -uy, ux
	ax, ay = (lx, ly) if (layout.a_side or "Left") == "Left" else (-lx, -ly)
	return (ox, oy), (ux, uy), (ax, ay), length, width


# ── the layout ─────────────────────────────────────────────────────────────


def _partitions(layout: Layout) -> list[Partition]:
	parts = [p for p in layout.partitions if int(p.beds or 0) > 0]
	if not parts:
		raise LayoutError("Declare how many beds the greenhouse has.")
	if not layout.use_partitions:
		total = sum(int(p.beds) for p in parts)
		return [Partition("", total, parts[0].variety if len(parts) == 1 else None)]
	return parts


def plan(outline, layout: Layout) -> Result:
	"""Every bed side of the greenhouse with its zones, or a LayoutError saying what
	does not fit."""
	if layout.bed_width <= 0:
		raise LayoutError("The bed width must be more than 0 m.")
	if int(layout.zones_per_side or 0) < 1:
		raise LayoutError("Each bed side needs at least one zone.")
	ring = _ring(outline)
	frame = _Frame(ring)
	(ox, oy), (ux, uy), (ax, ay), length, width = _axes(ring, layout, frame)

	split = layout.centre_path_width > 0
	half_path = layout.centre_path_width / 2 if split else 0.0
	reach = (width / 2 - half_path - layout.side_margin) if split else (width - 2 * layout.side_margin)
	side_len = layout.bed_length or reach
	if side_len <= 0:
		raise LayoutError("The beds have no room across the greenhouse; check the margins and the path.")
	if side_len - reach > FIT_TOLERANCE_M:
		raise LayoutError(
			f"A bed side of {side_len:g} m does not fit: there are {reach:.2f} m from "
			"the path to the side margin."
		)

	pgap = layout.bed_gap if layout.partition_gap is None else layout.partition_gap
	parts = _partitions(layout)
	cursor = layout.entrance_space
	beds: list[BedSide] = []
	number = 0
	for pi, part in enumerate(parts):
		if pi:
			cursor += pgap
		for k in range(1, int(part.beds) + 1):
			if k > 1:
				cursor += layout.bed_gap
			s = cursor + layout.bed_width / 2
			cursor += layout.bed_width
			sides = (("A", 1), ("B", -1)) if split else (("", 1),)
			for side, sign in sides:
				number += 1
				if split:
					t0 = sign * half_path
					t1 = sign * (half_path + side_len)
				else:
					# One piece: from the B wall's margin across to the A side.
					t0 = -width / 2 + layout.side_margin
					t1 = t0 + side_len
				p0 = (ox + ux * s + ax * t0, oy + uy * s + ay * t0)
				p1 = (ox + ux * s + ax * t1, oy + uy * s + ay * t1)
				n = int(layout.zones_per_side)
				pts = [
					frame.to_lonlat(p0[0] + (p1[0] - p0[0]) * i / n, p0[1] + (p1[1] - p0[1]) * i / n)
					for i in range(n + 1)
				]
				name = part.name if layout.use_partitions else ""
				label = f"{k}{side}"
				beds.append(BedSide(
					number=number,
					partition=name,
					partition_bed=k,
					side=side,
					label=f"{name} · {label}" if name else label,
					variety=part.variety,
					length=round(side_len, 3),
					width=layout.bed_width,
					line=[pts[0], pts[-1]],
					zones=[[pts[i], pts[i + 1]] for i in range(n)],
				))

	used = cursor + layout.end_space
	if used - length > FIT_TOLERANCE_M:
		raise LayoutError(
			f"The beds need {used:.2f} m along the path but the greenhouse is "
			f"{length:.2f} m long: {used - length:.2f} m too many. Check the bed "
			"count, bed width and the gaps."
		)
	return Result(beds=beds, length=round(length, 3), width=round(width, 3),
				  used=round(used, 3), spare=round(max(length - used, 0.0), 3))


def zone_geojson(bed: BedSide, zone_index: int) -> dict:
	"""One zone as SCP's maps read it: a FeatureCollection with one LineString
	carrying ``line_id`` (the bed's number) and ``zone_id``."""
	a, b = bed.zones[zone_index - 1]
	return {
		"type": "FeatureCollection",
		"features": [{
			"type": "Feature",
			"properties": {"fid": zone_index, "line_id": bed.number, "zone_id": zone_index},
			"geometry": {"type": "LineString", "coordinates": [a, b]},
		}],
	}


def preview(result: Result) -> dict:
	"""The layout as one FeatureCollection (bed-side lines with their labels), for a
	map preview before anything is written."""
	return {
		"type": "FeatureCollection",
		"features": [
			{
				"type": "Feature",
				"properties": {"bed": b.number, "label": b.label, "side": b.side,
							   "partition": b.partition, "zones": len(b.zones)},
				"geometry": {"type": "LineString", "coordinates": b.line},
			}
			for b in result.beds
		],
	}
