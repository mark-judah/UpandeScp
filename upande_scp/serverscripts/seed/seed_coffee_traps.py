"""Seed traps and weekly trap readings on a Hexa/Triad coffee farm (demo data for the Traps page).

    bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_coffee_traps.run
    bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_coffee_traps.purge

`run` puts one trap on every block of the farm that has Triads (cycling Berry Borer funnel,
Fruit fly McPhail and Berry Moth delta traps), fixed at the centre of a triad near the block's
middle (Trap.geojson, source Manual). Each trap is then read once a week for `weeks` weeks by the
block's seed scout (the "Hexa3D Seed Scout <n>" Employees of seed_hexa_walks): one Scouting Entry
per block per week, on the trap's triad, holding the trap row. Counts are low with a few hot
blocks. The seed traps are tagged by their trap number ("<block> - ST<n>"), so `purge` removes
exactly them and their readings. Entries are written without doc events (no alert jobs) and the
scouting caches are invalidated afterwards.
"""

import json
import random
from datetime import date, timedelta

import frappe

from upande_scp.serverscripts.seed.seed_hexa_walks import (
	CROP,
	M_LAT,
	_block_map,
	_employees,
	_invalidate,
	_write,
)

TAG = " - ST"  # seed trap numbers: "<block label> - ST<n>"
# (target pest, trap type, typical weekly catch, hot-block catch)
TRAPS = (
	("Berry Borer", "General", 6, 40),
	("Fruit fly (Ceratitis)", "McPhail", 1, 8),
	("Berry Moth", "Delta", 2, 14),
)


def _farm_blocks(farm):
	return frappe.db.sql(
		"""select distinct t.block, w.warehouse_name from `tabTriad` t
		join `tabWarehouse` w on w.name = t.block where t.farm = %s order by w.warehouse_name""",
		farm,
	)


def _trap_spot(bm, rng):
	"""Index of a triad near the block's middle (the trap hangs there)."""
	ox, oy = bm["origin"]
	order = sorted(range(len(bm["cents"])), key=lambda i: (bm["cents"][i][0] - ox) ** 2 + (bm["cents"][i][1] - oy) ** 2)
	near = order[: max(1, len(order) // 5)]
	return rng.choice(near)


def _seed_traps(farm, blocks, rng):
	made = []
	for bi, (block, label) in enumerate(blocks):
		bm = _block_map(block)
		if not bm:
			continue
		pest, ttype, base, hot = TRAPS[bi % len(TRAPS)]
		i = _trap_spot(bm, rng)
		x, y = bm["cents"][i]
		lng, lat = x / bm["kx"], y / M_LAT
		number = f"{label}{TAG}1"
		name = f"{farm} - {number}"
		geo = {
			"type": "FeatureCollection",
			"features": [
				{
					"type": "Feature",
					"properties": {"trap": name, "source": "Manual"},
					"geometry": {"type": "Point", "coordinates": [round(lng, 7), round(lat, 7)]},
				}
			],
		}
		if not frappe.db.exists("Trap", name):
			doc = frappe.get_doc(
				{
					"doctype": "Trap",
					"farm": farm,
					"greenhouse": block,
					"trap_number": number,
					"type": ttype,
					"target_pest": pest if frappe.db.exists("Pest", pest) else None,
					"location": "Outdoor",
					"location_source": "Manual",
					"geojson": json.dumps(geo),
				}
			)
			doc.flags.ignore_permissions = True
			doc.insert()
		tname, hexa = bm["nodes"][i]
		made.append({"trap": name, "block": block, "triad": tname, "row": hexa, "lat": lat, "lng": lng,
					 "pest": pest, "base": base, "hot": hot})
	return made


def run(farm="Endebess", weeks=8, seed=21, hot_share=0.2):
	"""One seed trap per Triad block of ``farm`` and ``weeks`` weekly readings ending this week."""
	rng = random.Random(int(seed))
	blocks = _farm_blocks(farm)
	if not blocks:
		frappe.throw(f"No block of {farm} has Hexa/Triad units.")
	traps = _seed_traps(farm, blocks, rng)
	company = frappe.db.get_value("Warehouse", blocks[0][0], "company") or frappe.db.get_value("Farm", farm, "company")
	emps = _employees(8, company)
	hot_blocks = {t["block"] for t in traps if rng.random() < float(hot_share)}
	today = date.today()
	monday = today - timedelta(days=today.weekday())
	docs = []
	for w in range(int(weeks)):
		week_start = monday - timedelta(weeks=int(weeks) - 1 - w)
		for ti, t in enumerate(traps):
			day = week_start + timedelta(days=ti % 5)  # traps are read across the working week
			if day > today:
				continue
			# a slow build-up through the weeks on hot blocks, noise everywhere
			hot = t["block"] in hot_blocks
			mean = t["base"] + (t["hot"] - t["base"]) * ((w + 1) / int(weeks)) if hot else t["base"]
			count = max(0, int(round(rng.gauss(mean, max(1.0, mean * 0.35)))))
			sec = 7 * 3600 + rng.randint(0, 4 * 3600)
			doc = frappe.get_doc(
				{
					"doctype": "Scouting Entry",
					"naming_series": "SCE-.YYYY.-",
					"scouts_name": emps[ti % len(emps)],
					"crop_scouted": CROP,
					"block": t["block"],
					"row": t["row"],
					"triad": t["triad"],
					"date_of_capture": day,
					"time_of_capture": f"{sec // 3600:02d}:{sec % 3600 // 60:02d}:{sec % 60:02d}",
					"latitude": f"{t['lat']:.7f}",
					"longitude": f"{t['lng']:.7f}",
				}
			)
			doc.append("trap_scouting_entry", {"trap": t["trap"], "pest": t["pest"], "location": "Outdoor", "count": count})
			_write(doc)
			docs.append(doc)
	frappe.db.commit()
	if docs:
		_invalidate(docs[:1])
	return {"traps": len(traps), "readings": len(docs), "hot_blocks": sorted(hot_blocks)}


def purge(farm="Endebess"):
	"""Delete the seed traps of ``farm`` and the Scouting Entries holding their readings."""
	traps = frappe.get_all("Trap", filters={"farm": farm, "trap_number": ("like", f"%{TAG}%")}, pluck="name")
	if not traps:
		return {"traps": 0, "entries": 0}
	parents = frappe.db.sql_list(
		"""select distinct parent from `tabTrap Scouting Entry`
		where parenttype = 'Scouting Entry' and trap in %(t)s""",
		{"t": tuple(traps)},
	)
	sample = frappe.get_doc("Scouting Entry", parents[0]) if parents else None
	for i in range(0, len(parents), 500):
		chunk = parents[i : i + 500]
		for child in frappe.get_meta("Scouting Entry").get_table_fields():
			frappe.db.delete(child.options, {"parent": ("in", chunk), "parenttype": "Scouting Entry"})
		frappe.db.delete("Scouting Entry", {"name": ("in", chunk)})
	frappe.db.delete("Trap", {"name": ("in", traps)})
	frappe.db.commit()
	if sample:
		_invalidate([sample])
	return {"traps": len(traps), "entries": len(parents)}
