"""Ground heights for hexas, sampled from Terrarium elevation tiles.

Tiles are only ever fetched in the `build_heights` background job. The desk reads
the cached JSON via `get_hexa_heights`; when the cache is absent (or stale after a
geometry change, since the version is part of the file name) it answers
`pending` and enqueues a build.
"""

import json
import math
import os
import re
import statistics
from collections.abc import Callable

import frappe

from upande_scp.serverscripts.geo.field_geo import _version

TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ZOOM = 15
TILE_PX = 256
_NAME_RE = re.compile(r"^(?P<b>.*) - Hexa (?P<h>\d+) - Triad (?P<t>\d+)$")


def terrarium_m(r: int, g: int, b: int) -> float:
	return (r * 256 + g + b / 256) - 32768


def tile_xy(lng: float, lat: float, z: int) -> tuple[float, float]:
	n = 2**z
	x = (lng + 180.0) / 360.0 * n
	lat_r = math.radians(lat)
	y = (1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n
	return x, y


def default_fetch(z: int, x: int, y: int):
	import io

	import requests
	from PIL import Image

	try:
		resp = requests.get(TILE_URL.format(z=z, x=x, y=y), timeout=20)
		if resp.status_code != 200:
			return None
		return Image.open(io.BytesIO(resp.content)).convert("RGB")
	except Exception:
		return None


def sample_m(lng, lat, fetch: Callable, z: int = ZOOM):
	"""Bilinear elevation in metres at lng/lat; None when a needed tile is missing."""
	fx, fy = tile_xy(lng, lat, z)
	# pixel-centre coordinates in the global pixel grid
	gx = fx * TILE_PX - 0.5
	gy = fy * TILE_PX - 0.5
	x0, y0 = math.floor(gx), math.floor(gy)
	tx, ty = gx - x0, gy - y0
	limit = 2**z * TILE_PX
	images = {}

	def px(gxi, gyi):
		gxi = min(max(gxi, 0), limit - 1)
		gyi = min(max(gyi, 0), limit - 1)
		key = (gxi // TILE_PX, gyi // TILE_PX)
		if key not in images:
			images[key] = fetch(z, key[0], key[1])
		img = images[key]
		if img is None:
			return None
		return terrarium_m(*img.getpixel((gxi % TILE_PX, gyi % TILE_PX))[:3])

	v00, v10 = px(x0, y0), px(x0 + 1, y0)
	v01, v11 = px(x0, y0 + 1), px(x0 + 1, y0 + 1)
	if None in (v00, v10, v01, v11):
		return None
	top = v00 * (1 - tx) + v10 * tx
	bottom = v01 * (1 - tx) + v11 * tx
	return top * (1 - ty) + bottom * ty


def _centroid(geojson):
	try:
		geo = json.loads(geojson) if isinstance(geojson, str) else geojson
		geom = geo.get("geometry") if geo.get("type") == "Feature" else geo
		ring = geom["coordinates"][0]
		pts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
		return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)
	except Exception:
		return None


def hexa_centres(block: str) -> dict[int, tuple[float, float]]:
	"""Hexa number -> (lng, lat), the mean of its Triads' centroids."""
	acc: dict[int, list] = {}
	rows = frappe.get_all("Triad", filters={"block": block}, fields=["name", "geojson"], limit_page_length=0)
	for r in rows:
		m = _NAME_RE.match(r["name"])
		if not m or not r.get("geojson"):
			continue
		c = _centroid(r["geojson"])
		if c:
			acc.setdefault(int(m.group("h")), []).append(c)
	return {h: (sum(p[0] for p in v) / len(v), sum(p[1] for p in v) / len(v)) for h, v in acc.items()}


def _farm_blocks(farm):
	return [r[0] for r in frappe.db.sql("select distinct block from `tabTriad` where farm = %s order by block", (farm,))]


def compute_farm_heights(farm: str, fetch: Callable = default_fetch) -> dict:
	tiles: dict = {}

	def cached(z, x, y):
		if (z, x, y) not in tiles:
			tiles[(z, x, y)] = fetch(z, x, y)
		return tiles[(z, x, y)]

	absolute: dict[str, dict[int, float]] = {}
	unavailable = []
	for block in _farm_blocks(farm):
		centres = hexa_centres(block)
		heights = {}
		for h, (lng, lat) in centres.items():
			v = sample_m(lng, lat, cached)
			if v is not None:
				heights[h] = v
		if not heights:
			unavailable.append(block)
			continue
		median = statistics.median(heights.values())
		for h in centres:
			heights.setdefault(h, median)
		absolute[block] = heights
	every = [v for b in absolute.values() for v in b.values()]
	base = min(every) if every else 0.0
	blocks = {b: {h: round(v - base, 2) for h, v in hs.items()} for b, hs in absolute.items()}
	return {"version": _version(farm), "base_m": round(base, 2), "blocks": blocks, "unavailable": unavailable}


def _cache_path(farm: str, version: str) -> str:
	return os.path.join(_cache_dir(), f"heights-{_slug(farm)}-{version}.json")


def _slug(farm: str) -> str:
	return re.sub(r"[^a-z0-9]+", "-", str(farm).lower()).strip("-") or "farm"


def _cache_dir() -> str:
	return frappe.get_site_path("private", "scp_geo_cache")


def _check_farm(farm: str, write: bool = False) -> None:
	if not farm or not frappe.db.exists("Farm", farm):
		frappe.throw(f"Farm {farm} does not exist", frappe.DoesNotExistError)
	if not write:
		frappe.has_permission("Farm", doc=farm, throw=True)


def _write_cache(path: str, payload: dict) -> None:
	os.makedirs(os.path.dirname(path), exist_ok=True)
	tmp = path + ".tmp"
	with open(tmp, "w") as f:
		json.dump(payload, f)
	os.replace(tmp, path)


@frappe.whitelist()
def get_hexa_heights(farm: str) -> dict:
	_check_farm(farm)
	version = _version(farm)
	path = _cache_path(farm, version)
	if os.path.exists(path):
		with open(path) as f:
			return json.load(f)
	frappe.enqueue(
		"upande_scp.serverscripts.geo.terrain.build_heights",
		queue="long", timeout=3600, farm=farm,
		job_id=f"scp_heights_{farm}_{version}", deduplicate=True,
	)
	return {"version": version, "pending": True, "blocks": {}, "unavailable": []}


def build_heights(farm: str) -> None:
	_check_farm(farm, write=True)
	payload = compute_farm_heights(farm)
	path = _cache_path(farm, payload["version"])
	_write_cache(path, payload)
	prefix = f"heights-{_slug(farm)}-"
	for name in os.listdir(os.path.dirname(path)):
		full = os.path.join(os.path.dirname(path), name)
		# the version is hex, so another farm sharing this prefix cannot match
		if name.startswith(prefix) and name.endswith(".json") and re.fullmatch(r"[0-9a-f]+", name[len(prefix):-5] or "x") and full != path:
			os.remove(full)


@frappe.whitelist(methods=["POST"])
def run_heights(farm: str) -> dict:
	frappe.only_for("System Manager")
	_check_farm(farm)
	job = frappe.enqueue(
		"upande_scp.serverscripts.geo.terrain.build_heights", queue="long", timeout=3600, farm=farm,
	)
	return {"job_id": getattr(job, "id", None)}
