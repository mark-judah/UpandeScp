"""Seed SCP Greenhouse Layouts on a live site over its API, then lay out beds and zones.

Runs from any machine with an API key. Without --write nothing is written: each
greenhouse's live outline is read and laid out here with the pure module, so the
fit can be checked before the site has this code. --write needs the site to have
it (SCP Greenhouse Layout + geo.greenhouse_layout_api).

    python seed_greenhouse_layouts.py --url https://alturablooms.upande.com \
        --keys ~/stive/secrets/altura_frappe_api_keys.csv --spec altura_layouts.json [--write]

The spec is a list of layouts, field names as on SCP Greenhouse Layout:

    [{"greenhouse": "GH-1 - KFL", "entrance": "SW", "a_side": "Left",
      "bed_width": 1.0, "bed_gap": 0.6, "centre_path_width": 1.5, "side_margin": 0.8,
      "entrance_space": 3, "end_space": 3, "zones_per_side": 10, "use_partitions": 1,
      "partitions": [{"partition_name": "Section 1", "beds": 40}, ...]}]

With --write it also adds "Has Zones" to a greenhouse's farm when missing (core
refuses zones on a farm without it) and asks before doing so.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import importlib.util

API = "upande_scp.serverscripts.geo.greenhouse_layout_api"
DT = "SCP%20Greenhouse%20Layout"


class Site:
	def __init__(self, url, key, secret):
		self.url = url.rstrip("/")
		self.auth = f"token {key}:{secret}"

	def call(self, method, path, body=None, query=None):
		url = f"{self.url}{path}"
		if query:
			url += "?" + urllib.parse.urlencode(query)
		data = json.dumps(body).encode() if body is not None else None
		req = urllib.request.Request(url, data=data, method=method, headers={
			"Authorization": self.auth, "Content-Type": "application/json", "Accept": "application/json"})
		try:
			with urllib.request.urlopen(req, timeout=120) as r:
				return json.loads(r.read() or b"{}")
		except urllib.error.HTTPError as e:
			payload = e.read().decode(errors="replace")
			try:
				msgs = json.loads(json.loads(payload).get("_server_messages", "[]"))
				text = "; ".join(json.loads(m).get("message", "") for m in msgs) or payload[:300]
			except Exception:
				text = payload[:300]
			raise SystemExit(f"{method} {path}: HTTP {e.code}: {text}")

	def exists(self, name):
		r = self.call("GET", f"/api/resource/{DT}", query={
			"filters": json.dumps([["name", "=", name]]), "fields": '["name"]'})
		return bool(r.get("data"))


def keys(path):
	with open(os.path.expanduser(path)) as f:
		row = list(csv.DictReader(f))[0]
	return row["api_key"], row["api_secret"]


def ensure_has_zones(site, greenhouse, write):
	gh = site.call("GET", f"/api/resource/Warehouse/{urllib.parse.quote(greenhouse)}")["data"]
	farm = gh.get("custom_farm")
	f = site.call("GET", f"/api/resource/Farm/{urllib.parse.quote(farm)}")["data"]
	types = [r["farm_type"] for r in f.get("farm_type", [])]
	if "Has Zones" in types:
		return
	print(f"  farm {farm} lacks 'Has Zones' (has {types})")
	if not write:
		return
	if input(f"  add 'Has Zones' to farm {farm}? [y/N] ").strip().lower() != "y":
		raise SystemExit("stopped: zones need 'Has Zones' on the farm")
	rows = [{"farm_type": t} for t in types] + [{"farm_type": "Has Zones"}]
	site.call("PUT", f"/api/resource/Farm/{urllib.parse.quote(farm)}", {"farm_type": rows})
	print("  added")


def _pure():
	"""geo/greenhouse_layout.py loaded by path: it is pure, so no Frappe is needed here."""
	here = os.path.dirname(os.path.abspath(__file__))
	path = os.path.join(here, "..", "serverscripts", "geo", "greenhouse_layout.py")
	spec = importlib.util.spec_from_file_location("greenhouse_layout", path)
	mod = importlib.util.module_from_spec(spec)
	sys.modules["greenhouse_layout"] = mod
	spec.loader.exec_module(mod)
	return mod


def local_preview(site, lay):
	"""Lay the greenhouse out here, from its live outline, without writing anything."""
	GL = _pure()
	gh = site.call("GET", "/api/resource/Warehouse", query={
		"filters": json.dumps([["name", "=", lay["greenhouse"]]]), "fields": '["custom_location"]'})["data"]
	raw = gh[0].get("custom_location") if gh else None
	if not raw:
		print("  no outline on the site yet")
		return
	pg = lay.get("partition_gap")
	layout = GL.Layout(
		entrance=lay.get("entrance", ""), a_side=lay.get("a_side", "Left"),
		path_along=lay.get("path_along", "Long side"), side_margin=float(lay.get("side_margin") or 0),
		centre_path_width=float(lay.get("centre_path_width") or 0), bed_length=float(lay.get("bed_length") or 0),
		bed_width=float(lay.get("bed_width") or 0), bed_gap=float(lay.get("bed_gap") or 0),
		entrance_space=float(lay.get("entrance_space") or 0), end_space=float(lay.get("end_space") or 0),
		partition_gap=float(pg) if pg not in (None, "") and float(pg) > 0 else None,
		zones_per_side=int(lay.get("zones_per_side") or 0), use_partitions=bool(lay.get("use_partitions", 1)),
		partitions=[GL.Partition(p["partition_name"], int(p["beds"]), p.get("variety")) for p in lay.get("partitions", [])],
	)
	try:
		r = GL.plan(json.loads(raw), layout)
	except GL.LayoutError as e:
		print(f"  DOES NOT FIT: {e}")
		return
	zones = sum(len(b.zones) for b in r.beds)
	print(f"  {len(r.beds)} bed sides, {zones} zones; greenhouse {r.length} x {r.width} m; beds use "
		  f"{r.used} m, {r.spare} m spare; bed side {r.beds[0].length} m; "
		  f"{r.beds[0].label} .. {r.beds[-1].label}")


def main():
	ap = argparse.ArgumentParser()
	ap.add_argument("--url", required=True)
	ap.add_argument("--keys", required=True, help="CSV with api_key,api_secret")
	ap.add_argument("--spec", required=True)
	ap.add_argument("--write", action="store_true", help="save layouts and generate beds/zones")
	a = ap.parse_args()
	site = Site(a.url, *keys(a.keys))
	spec = json.load(open(a.spec))
	for lay in spec:
		gh = lay["greenhouse"]
		print(f"== {gh}")
		ensure_has_zones(site, gh, a.write)
		body = {k: v for k, v in lay.items()}
		if a.write:
			if site.exists(gh):
				site.call("PUT", f"/api/resource/{DT}/{urllib.parse.quote(gh)}", body)
			else:
				site.call("POST", f"/api/resource/{DT}", body)
			p = site.call("GET", f"/api/method/{API}.preview_layout", query={"greenhouse": gh})["message"]
			print(f"  {p['bed_sides']} bed sides, {p['zones']} zones; uses {p['used']} of {p['length']} m "
				  f"({p['spare']} m spare); {p['first']} .. {p['last']}")
			g = site.call("POST", f"/api/method/{API}.generate_layout", {"greenhouse": gh})["message"]
			print("  queued in the background" if g.get("queued") else f"  {g.get('note')}")
		else:
			local_preview(site, lay)
	return 0


if __name__ == "__main__":
	sys.exit(main())
