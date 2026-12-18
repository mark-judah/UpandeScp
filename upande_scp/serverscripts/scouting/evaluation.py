"""Scout evaluation: a manager re-scouts what a scout covered, the server compares the two.

An evaluator (role ``SCP Scouting Evaluator``) logs into the same Scout app and scouts as
usual. Their Scouting Entries are tagged ``is_evaluation = 1`` on insert (``tag_entry``) and
never count anywhere else (``common/evaluation_scope``). At the end of the day they press
**Finish evaluation** (``finish_evaluation``): every evaluator entry of the day is paired
with the scout who most recently scouted that spot, the observations are compared and a
score per scout is stored on a ``Scouting Evaluation`` document. Finishing again re-scores.

PAIRING (``pair_entry``). For each evaluator entry the scout entry at the same spot is the
LATEST non-evaluation entry of another scout, in the same greenhouse / block, recorded before
the evaluator's entry and within ``evaluation_window_days`` (settings, default 7). Levels, best
first, the latest entry winning within a level:

* Bed   same bed (roses) or same row (avocado; when both name a tree it must be the same tree).
        GPS fairness: an entry of the same greenhouse whose fix lies within
        ``evaluator_accuracy + scout_accuracy + slack`` of the evaluator's fix is a neighbouring
        bed that counts as the same bed (slack = ``zone_source.tolerance_m()``). distance_m is
        then the distance between the two fixes.
* Zone  same zone (roses); same row but another tree (avocado).
* Greenhouse  anything else in the same greenhouse / block.

An evaluator is never paired with their own entries (same owner or same employee). An
evaluator entry nobody scouted in the window is counted in ``unpaired_entries`` and gives no rows.

SCORING (``compare``), per (pest | disease, stage) of a pair. Stage is compared only when every
stage recorded on both sides is filled in; otherwise the subject is compared as a whole. A disease
has no count, so it counts 1 when present. A pest row with count 0 is not a find.

* both found it:  agreement = 1 - |e - s| / max(e, s, 1)
                  score = location_weight * (0.5 + 0.5 * agreement)
                  outcome "Agree" (counts equal) or "Count differs"
* evaluator found it, scout did not:  "Missed by scout", score 0
* scout found it, evaluator did not:  "Not found by evaluator", score 0, but only when the pair
  matched at Bed level (the evaluator stood where the scout stood). Several evaluator entries on
  one scout entry share one such row. At zone / greenhouse level the scout's other beds are not
  the evaluator's to confirm.
* both found nothing: no row.
* location_weight: Bed 1.0, Zone 0.7, Greenhouse 0.4.

Scout accuracy = mean score of that scout's rows x 100 (100 when pairs exist but neither side
found anything: they agreed it was clean). Overall accuracy = mean score of all rows x 100.
``time_gap_minutes`` (evaluator entry minus scout entry) is always shown; beyond
``evaluation_stale_hours`` (settings, default 48) ``stale`` is set. It is information only.
"""

from __future__ import annotations

import json
import math
from collections import defaultdict
from datetime import datetime, time, timedelta

import frappe
from frappe.utils import cint, flt, get_datetime, getdate, now_datetime, nowdate

from upande_scp.serverscripts.common import crop_scope
from upande_scp.serverscripts.common.evaluation_scope import EVALUATOR_ROLE, is_evaluator
from upande_scp.serverscripts.scouting import zone_source

DOCTYPE = "Scouting Evaluation"
SETTINGS = "Scouting and Crop Protection Settings"

WEIGHTS = {"Bed": 1.0, "Zone": 0.7, "Greenhouse": 0.4}
DEFAULT_WINDOW_DAYS = 7
DEFAULT_STALE_HOURS = 48
GM_ROLE = "SCP General Manager"
SCOUT_ROLE = "SCP Scout"

#: A cell is highlighted when |scout - evaluator| exceeds max(HIGHLIGHT_MIN, HIGHLIGHT_SHARE x larger).
HIGHLIGHT_MIN = 2
HIGHLIGHT_SHARE = 0.5


# ── settings ────────────────────────────────────────────────────────────────


def _int_setting(field, default):
	raw = zone_source._stored(field)
	if raw in (None, ""):
		return default
	try:
		value = int(float(raw))
	except (TypeError, ValueError):
		return default
	# An Int field saved blank on the settings form is stored as 0, so 0 means "not set" here:
	# a zero-day window would pair nothing and score every evaluation 0.
	return value if value > 0 else default


def window_days():
	return _int_setting("evaluation_window_days", DEFAULT_WINDOW_DAYS)


def stale_hours():
	return _int_setting("evaluation_stale_hours", DEFAULT_STALE_HOURS)


# ── tagging (doc_events on Scouting Entry) ──────────────────────────────────


def tag_entry(doc, method=None):
	"""before_insert: an entry owned by an evaluator is an evaluation entry. The server decides;
	a client-sent ``is_evaluation`` is overwritten either way."""
	user = doc.owner if doc.get("owner") and doc.owner != "Administrator" else frappe.session.user
	doc.is_evaluation = 1 if is_evaluator(user) else 0


def ensure_open_evaluation(doc, method=None):
	"""after_insert: file an evaluator's entry under their Open evaluation for the day and crop
	(created on the first). Never fails the capture."""
	if not doc.get("is_evaluation"):
		return
	try:
		user = doc.owner or frappe.session.user
		name = _get_or_create(user, str(doc.date_of_capture)[:10], doc.crop_scouted, doc.scouts_name)
		doc.db_set("scouting_evaluation", name, update_modified=False)
	except Exception:
		frappe.log_error(frappe.get_traceback(), "scout evaluation: open evaluation")


def _get_or_create(user, day, crop, employee=None):
	filters = {"evaluator_user": user, "date": day, "crop": crop or ["is", "not set"]}
	name = frappe.db.get_value(DOCTYPE, filters, "name")
	if name:
		return name
	doc = frappe.get_doc({
		"doctype": DOCTYPE,
		"evaluator_user": user,
		"evaluator": employee or _employee_of(user),
		"date": day,
		"crop": crop or None,
		"status": "Open",
	})
	doc.insert(ignore_permissions=True)
	return doc.name


# ── small helpers ───────────────────────────────────────────────────────────


def _employee_of(user):
	return frappe.db.get_value("Employee", {"user_id": user, "status": "Active"}, "name") or frappe.db.get_value(
		"Employee", {"user_id": user}, "name"
	)


def _ts(day, clock):
	"""``datetime`` of a capture (date + time-of-day as MariaDB returns it)."""
	d = getdate(day)
	if isinstance(clock, timedelta):
		return datetime.combine(d, time.min) + clock
	if isinstance(clock, time):
		return datetime.combine(d, clock)
	if clock:
		t = get_datetime(f"{d} {clock}")
		return t
	return datetime.combine(d, time.min)


def _num(value):
	try:
		v = float(value)
	except (TypeError, ValueError):
		return None
	return v


def _coords(entry):
	lat, lon = _num(entry.get("latitude")), _num(entry.get("longitude"))
	if not lat or not lon:
		return None
	return lat, lon


def haversine_m(lat1, lon1, lat2, lon2):
	r = 6371008.8
	p1, p2 = math.radians(lat1), math.radians(lat2)
	dp, dl = p2 - p1, math.radians(lon2 - lon1)
	a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
	return 2 * r * math.asin(math.sqrt(a))


def _unit(e):
	return (e.get("greenhouse") or e.get("block") or "").strip()


def _cell_of(e):
	"""The map cell an entry sits in: zone, else bed (roses); row (avocado)."""
	return (e.get("zone") or e.get("bed") or e.get("row") or "").strip()


# ── pairing ─────────────────────────────────────────────────────────────────


def _bed_of(e):
	return (e.get("bed") or e.get("row") or "").strip()


def _trees_compatible(a, b):
	return not a or not b or a == b


def pair_entry(ev, candidates, slack=None):
	"""``(candidate, level, distance_m)`` for evaluator entry ``ev``, or ``None``.

	``candidates``: scouts' entry dicts (name, scouts_name, owner, greenhouse/block, bed, zone,
	row, tree, ts, latitude, longitude, acc). Window filtering is the caller's; "recorded before"
	and "not the evaluator's own" are enforced here."""
	if slack is None:
		slack = zone_source.tolerance_m()
	unit = _unit(ev)
	pool = [
		c for c in candidates
		if _unit(c) == unit
		and c["ts"] < ev["ts"]
		and c["name"] != ev["name"]
		and c.get("owner") != ev.get("owner")
		and (not c.get("scouts_name") or c.get("scouts_name") != ev.get("scouts_name"))
	]
	if not pool:
		return None
	pool.sort(key=lambda c: c["ts"], reverse=True)
	ev_bed, ev_tree = _bed_of(ev), (ev.get("tree") or "").strip()
	ev_fix = _coords(ev)

	def distance(c):
		fix = _coords(c)
		if ev_fix and fix:
			return haversine_m(ev_fix[0], ev_fix[1], fix[0], fix[1])
		return None

	# Bed: same bed / row
	if ev_bed:
		for c in pool:
			if _bed_of(c) == ev_bed and _trees_compatible(ev_tree, (c.get("tree") or "").strip()):
				return c, "Bed", distance(c)
	# Bed by GPS: a neighbouring bed within both fixes' accuracy
	if ev_fix:
		for c in pool:
			d = distance(c)
			if d is not None and d <= flt(ev.get("acc")) + flt(c.get("acc")) + slack:
				return c, "Bed", d
	# Zone: same zone (roses), same row another tree (avocado)
	ev_zone = (ev.get("zone") or "").strip()
	for c in pool:
		if ev_zone and (c.get("zone") or "").strip() == ev_zone:
			return c, "Zone", distance(c)
		if ev_bed and ev.get("row") and _bed_of(c) == ev_bed:
			return c, "Zone", distance(c)
	return pool[0], "Greenhouse", distance(pool[0])


# ── scoring ─────────────────────────────────────────────────────────────────


def agreement(e, s):
	return 1 - abs(e - s) / max(e, s, 1)


def compare(e_obs, s_obs, level, not_found_against=None):
	"""Rows for one pair.

	``e_obs`` / ``s_obs``: ``{(kind, subject): {stage: count}}`` of the evaluator entry and the
	scout entry. ``not_found_against``: the merged observations of every evaluator entry paired
	to this scout entry; pass it for ONE of them to get the "Not found by evaluator" rows (and
	``None`` for the others, so those are not repeated)."""
	weight = WEIGHTS[level]
	rows = []
	union = not_found_against if not_found_against is not None else {}
	for key in sorted(set(e_obs) | set(s_obs) | set(union)):
		es, ss, us = e_obs.get(key, {}), s_obs.get(key, {}), union.get(key, {})
		stages = set(es) | set(ss) | set(us)
		staged = bool(stages) and all(st != "" for st in stages)
		if staged:
			per = [(st, es.get(st, 0), ss.get(st, 0), us.get(st, 0)) for st in sorted(stages)]
		else:
			per = [("", sum(es.values()), sum(ss.values()), sum(us.values()))]
		for stage, e, s, u in per:
			outcome, score = None, 0.0
			if e > 0 and s > 0:
				outcome = "Agree" if e == s else "Count differs"
				score = weight * (0.5 + 0.5 * agreement(e, s))
			elif e > 0:
				outcome = "Missed by scout"
			elif s > 0 and not_found_against is not None and u == 0 and level == "Bed":
				outcome = "Not found by evaluator"
			if outcome:
				rows.append({
					"subject_type": key[0], "subject": key[1], "stage": stage,
					"scout_count": s, "evaluator_count": e, "outcome": outcome, "score": round(score, 4),
				})
	return rows


def _mean(values):
	values = list(values)
	return sum(values) / len(values) if values else 0.0


# ── data loading ────────────────────────────────────────────────────────────


_ENTRY_FIELDS = (
	"se.name, se.scouts_name, se.owner, se.crop_scouted, se.greenhouse, se.block, se.bed, se.zone, "
	"se.`row`, se.tree, se.date_of_capture, se.time_of_capture, se.latitude, se.longitude, "
	"COALESCE(NULLIF(se.gps_accuracy, 0), NULLIF(CAST(m.gps_accuracy AS DECIMAL(12, 4)), 0)) AS acc"
)


def _entries(where, params):
	rows = frappe.db.sql(
		f"""SELECT {_ENTRY_FIELDS}
		    FROM `tabScouting Entry` se
		    LEFT JOIN `tabScouting Entry Metadata` m ON m.scouting_entry = se.name
		    WHERE se.docstatus < 2 AND {where}""",
		params, as_dict=True,
	)
	for r in rows:
		r["ts"] = _ts(r.date_of_capture, r.time_of_capture)
	return rows


def _observations(names):
	"""``{entry: {(kind, subject): {stage: count}}}`` for pests and diseases."""
	out = defaultdict(lambda: defaultdict(lambda: defaultdict(float)))
	if not names:
		return out
	names = list(names)
	for parent, pest, stage, count in frappe.db.sql(
		"SELECT parent, pest, IFNULL(stage, ''), `count` FROM `tabPests Scouting Entry` "
		"WHERE parent IN %s AND IFNULL(pest, '') != ''", (tuple(names),),
	):
		n = 1.0 if count is None else float(count)
		if n > 0:
			out[parent][("Pest", pest)][(stage or "").strip()] += n
	for parent, disease, stage in frappe.db.sql(
		"SELECT parent, disease, IFNULL(stage, '') FROM `tabDiseases Scouting Entry` "
		"WHERE parent IN %s AND IFNULL(disease, '') != ''", (tuple(names),),
	):
		out[parent][("Disease", disease)][(stage or "").strip()] = 1.0
	return out


def _plain(obs):
	return {k: dict(v) for k, v in (obs or {}).items()}


def _merge(list_of_obs):
	merged = defaultdict(lambda: defaultdict(float))
	for obs in list_of_obs:
		for key, stages in obs.items():
			for st, n in stages.items():
				merged[key][st] = max(merged[key][st], n)
	return {k: dict(v) for k, v in merged.items()}


def _names_of(employees):
	employees = [e for e in set(employees) if e]
	if not employees:
		return {}
	return dict(frappe.db.sql("SELECT e.name, COALESCE(NULLIF(e.employee_name, ''), NULLIF(CONCAT_WS(' ', e.first_name, e.last_name), ''), "
		"(SELECT u.full_name FROM `tabUser` u WHERE u.name = e.user_id)) FROM `tabEmployee` e WHERE e.name IN %s", (tuple(employees),)))


# ── finish ──────────────────────────────────────────────────────────────────


@frappe.whitelist()
def finish_evaluation(date=None, crop=None):
	"""Pair, score and store the evaluator's day; idempotent (re-scores).

	Returns ``{name, date, crop, status: "Finished", entries, overall_accuracy,
	scouts: [{scout, scout_name, accuracy, items_compared, avg_time_gap_minutes}]}``.
	"""
	user = frappe.session.user
	if not is_evaluator(user):
		frappe.throw("Only a scouting evaluator can finish an evaluation.", frappe.PermissionError)
	day = str(getdate(date) if date else getdate(nowdate()))
	filters = {"owner": user, "is_evaluation": 1, "date_of_capture": day, "docstatus": ["<", 2]}
	if crop:
		filters["crop_scouted"] = crop
	mine = frappe.get_all("Scouting Entry", filters=filters, fields=["name", "crop_scouted"], limit_page_length=0)
	if not mine:
		frappe.throw("Nothing recorded today to evaluate." if not date else f"Nothing recorded on {day} to evaluate.")
	if not crop:
		counts = defaultdict(int)
		for r in mine:
			counts[r.crop_scouted or ""] += 1
		crop = max(counts, key=lambda c: (counts[c], c)) or None
	crop_of = lambda r: (r.crop_scouted or "") == (crop or "")  # noqa: E731
	names = [r.name for r in mine if crop_of(r)]
	evaluation = _score(user, day, crop, names)
	return _finish_payload(evaluation)


def _score(user, day, crop, names):
	slack = zone_source.tolerance_m()
	stale_min = stale_hours() * 60
	win = window_days()

	evs = _entries("se.name IN %(names)s", {"names": tuple(names)})
	employee = next((e.scouts_name for e in evs if e.scouts_name), None) or _employee_of(user)
	units = sorted({_unit(e) for e in evs if _unit(e)})
	cands = []
	if units:
		start = getdate(day) - timedelta(days=win)
		cands = _entries(
			"se.is_evaluation = 0 AND se.date_of_capture BETWEEN %(a)s AND %(b)s "
			"AND (se.greenhouse IN %(u)s OR se.block IN %(u)s) AND se.owner != %(me)s",
			{"a": start, "b": day, "u": tuple(units), "me": user},
		)
	pairs = []  # (ev, scout entry, level, distance)
	unpaired = 0
	for ev in sorted(evs, key=lambda e: e["ts"]):
		found = pair_entry(ev, cands, slack)
		if not found:
			unpaired += 1
			continue
		pairs.append((ev, found[0], found[1], found[2]))

	obs = _observations({p[0].name for p in pairs} | {p[1].name for p in pairs})
	by_scout_entry = defaultdict(list)
	for p in pairs:
		by_scout_entry[p[1].name].append(p)
	merged_eval = {sn: _merge(_plain(obs[p[0].name]) for p in plist) for sn, plist in by_scout_entry.items()}

	match_rows, per_scout = [], defaultdict(lambda: {"pairs": [], "rows": []})
	first_of = {sn: sorted(plist, key=lambda p: p[0]["ts"], reverse=True)[0][0].name for sn, plist in by_scout_entry.items()}
	for ev, sc, level, dist in pairs:
		gap = round((ev["ts"] - sc["ts"]).total_seconds() / 60.0, 1)
		nf = merged_eval[sc.name] if first_of[sc.name] == ev.name else None
		rows = compare(_plain(obs[ev.name]), _plain(obs[sc.name]), level, nf)
		scout = sc.scouts_name
		per_scout[scout]["pairs"].append((level, gap))
		for r in rows:
			r.update({
				"scout": scout, "scout_entry": sc.name, "evaluator_entry": ev.name,
				"greenhouse_or_block": _unit(ev), "bed_or_row": _bed_of(ev), "zone": ev.get("zone") or "",
				"match_level": level, "distance_m": None if dist is None else round(dist, 1),
				"evaluator_gps_accuracy": flt(ev.get("acc")), "scout_gps_accuracy": flt(sc.get("acc")),
				"time_gap_minutes": gap, "stale": 1 if gap > stale_min else 0,
			})
			match_rows.append(r)
			per_scout[scout]["rows"].append(r)

	name = _get_or_create(user, day, crop, employee)
	doc = frappe.get_doc(DOCTYPE, name)
	doc.set("scouts", [])
	doc.set("matches", [])
	for r in match_rows:
		doc.append("matches", r)
	scouts_rows = []
	for scout, d in sorted(per_scout.items(), key=lambda kv: str(kv[0])):
		rows = d["rows"]
		accuracy = round(_mean(r["score"] for r in rows) * 100, 1) if rows else 100.0
		gaps = [r["time_gap_minutes"] for r in rows] or [g for _l, g in d["pairs"]]
		scouts_rows.append({
			"scout": scout,
			"entries_compared": len({r["evaluator_entry"] for r in rows}) if rows else len(d["pairs"]),
			"items_compared": len(rows),
			"accuracy": accuracy,
			"avg_time_gap_minutes": round(_mean(gaps), 1),
			"bed_matches": sum(1 for lv, _g in d["pairs"] if lv == "Bed"),
			"zone_matches": sum(1 for lv, _g in d["pairs"] if lv == "Zone"),
		})
	for r in scouts_rows:
		doc.append("scouts", r)
	doc.evaluator = doc.evaluator or employee
	doc.entries = len(evs)
	doc.unpaired_entries = unpaired
	doc.overall_accuracy = (
		round(_mean(r["score"] for r in match_rows) * 100, 1) if match_rows else (100.0 if pairs else 0.0)
	)
	doc.status = "Finished"
	doc.finished_at = now_datetime()
	doc.flags.ignore_permissions = True
	doc.save()
	frappe.db.sql("UPDATE `tabScouting Entry` SET scouting_evaluation = %s WHERE name IN %s", (doc.name, tuple(names)))
	return doc


def _finish_payload(doc):
	names = _names_of([r.scout for r in doc.scouts])
	return {
		"name": doc.name, "date": str(doc.date), "crop": doc.crop, "status": doc.status,
		"entries": cint(doc.entries), "overall_accuracy": flt(doc.overall_accuracy),
		"unpaired_entries": cint(doc.unpaired_entries),
		"scouts": [
			{
				"scout": r.scout, "scout_name": names.get(r.scout) or r.scout, "accuracy": flt(r.accuracy),
				"items_compared": cint(r.items_compared), "avg_time_gap_minutes": flt(r.avg_time_gap_minutes),
			}
			for r in doc.scouts
		],
	}


# ── status ──────────────────────────────────────────────────────────────────


@frappe.whitelist()
def my_evaluation_status():
	"""``{is_evaluator, open: null | {name, date, crop, entries}}``: the evaluator's newest
	unfinished evaluation (its entries counted live), for the "You are now an evaluator" notice
	and the Finish button."""
	user = frappe.session.user
	if not is_evaluator(user):
		return {"is_evaluator": False, "open": None}
	row = frappe.get_all(
		DOCTYPE, filters={"evaluator_user": user, "status": "Open"},
		fields=["name", "date", "crop"], order_by="date desc, creation desc", limit_page_length=1,
	)
	if not row:
		return {"is_evaluator": True, "open": None}
	r = row[0]
	entries = _open_entries(user, r.date, r.crop)
	return {"is_evaluator": True, "open": {"name": r.name, "date": str(r.date), "crop": r.crop, "entries": entries}}


def _open_entries(user, day, crop):
	"""Entries an evaluator has synced so far for an evaluation that is still open. ``entries`` on the
	document is only written at Finish, so an open evaluation would otherwise read 0."""
	return frappe.db.count("Scouting Entry", {
		"owner": user, "is_evaluation": 1, "date_of_capture": day, "docstatus": ["<", 2],
		**({"crop_scouted": crop} if crop else {}),
	})


def _entries_of(r):
	if r.status == "Open":
		return _open_entries(r.evaluator_user, r.date, r.crop)
	return cint(r.entries)


# ── visibility ──────────────────────────────────────────────────────────────


class _Viewer:
	"""Who is asking and what that lets them see. A manager (SCP General Manager, System Manager,
	SCP CEO) sees every evaluation of the crops in their crop scope; an evaluator their own;
	a scout the evaluations that compared them (their own rows only)."""

	def __init__(self, user):
		roles = set(frappe.get_roles(user))
		self.user = user
		self.manager = crop_scope.is_unrestricted(user) or GM_ROLE in roles
		self.evaluator = EVALUATOR_ROLE in roles
		self.scout = SCOUT_ROLE in roles
		self.employee = _employee_of(user)
		self.crops = crop_scope.allowed_crops(user)  # None = every crop
		if not (self.manager or self.evaluator or self.scout):
			frappe.throw("Not permitted to see scouting evaluations.", frappe.PermissionError)

	def crop_ok(self, crop):
		return self.crops is None or (crop or "") in self.crops

	def can_see(self, row, scout_ids):
		"""``row``: header with evaluator_user/crop/status."""
		if self.manager:
			return self.crop_ok(row.get("crop"))
		if self.evaluator and row.get("evaluator_user") == self.user:
			return True
		return bool(self.scout and self.employee and self.employee in scout_ids and row.get("status") == "Finished")

	def own_only(self, row):
		"""A scout who is neither manager nor the evaluator sees only their own rows."""
		return not self.manager and row.get("evaluator_user") != self.user


def _scouts_of(parents):
	out = defaultdict(set)
	if parents:
		for parent, scout in frappe.db.sql(
			"SELECT parent, scout FROM `tabScouting Evaluation Scout` WHERE parent IN %s", (tuple(parents),)
		):
			out[parent].add(scout)
	return out


def _visible(viewer, filters, scout=None):
	fields = ["name", "date", "crop", "evaluator", "evaluator_user", "status", "entries", "overall_accuracy",
		"unpaired_entries", "finished_at"]
	rows = frappe.get_all(DOCTYPE, filters=filters, fields=fields, order_by="date desc, creation desc", limit_page_length=0)
	scouts = _scouts_of([r.name for r in rows])
	out = []
	for r in rows:
		if scout and scout not in scouts[r.name]:
			continue
		if viewer.can_see(r, scouts[r.name]):
			out.append(r)
	return out, scouts


def _date_filters(crop, from_date, to_date, evaluator=None):
	filters = {}
	if crop:
		filters["crop"] = crop
	if from_date and to_date:
		filters["date"] = ["between", [str(getdate(from_date)), str(getdate(to_date))]]
	elif from_date:
		filters["date"] = [">=", str(getdate(from_date))]
	elif to_date:
		filters["date"] = ["<=", str(getdate(to_date))]
	if evaluator:
		filters["evaluator"] = evaluator
	return filters


@frappe.whitelist()
def list_evaluations(crop=None, from_date=None, to_date=None, scout=None, evaluator=None):
	"""``[{name, date, crop, evaluator, evaluator_name, status, entries, overall_accuracy,
	scouts: [{scout, scout_name, accuracy}]}]``, newest first, within the caller's visibility."""
	viewer = _Viewer(frappe.session.user)
	if crop:
		crop_scope.assert_crop(crop)
	rows, _scouts = _visible(viewer, _date_filters(crop, from_date, to_date, evaluator), scout)
	srows = defaultdict(list)
	if rows:
		for s in frappe.get_all(
			"Scouting Evaluation Scout", filters={"parent": ["in", [r.name for r in rows]]},
			fields=["parent", "scout", "accuracy"], order_by="idx", limit_page_length=0,
		):
			srows[s.parent].append(s)
	names = _names_of([r.evaluator for r in rows] + [s.scout for ss in srows.values() for s in ss])
	out = []
	for r in rows:
		mine = viewer.own_only(r)
		out.append({
			"name": r.name, "date": str(r.date), "crop": r.crop, "evaluator": r.evaluator,
			"evaluator_name": names.get(r.evaluator) or r.evaluator, "status": r.status,
			"entries": _entries_of(r), "overall_accuracy": flt(r.overall_accuracy),
			"scouts": [
				{"scout": s.scout, "scout_name": names.get(s.scout) or s.scout, "accuracy": flt(s.accuracy)}
				for s in srows[r.name] if not mine or s.scout == viewer.employee
			],
		})
	return out


# ── one evaluation ──────────────────────────────────────────────────────────


@frappe.whitelist()
def get_evaluation(name, subject=None):
	"""One evaluation in full.

	``{name, date, crop, evaluator, evaluator_name, status, entries, unpaired_entries,
	overall_accuracy, finished_at, scouts, matches, cells, subjects}``

	* ``scouts``: the Scouting Evaluation Scout rows + ``scout_name``.
	* ``matches``: the Scouting Evaluation Match rows + ``scout_name`` + ``subject_name``.
	* ``subjects``: the pest / disease names present in the matches (for the picker).
	* ``cells``: for the 3D comparison, ONE per cell the evaluator visited (zone, else bed, for
	  roses; row for avocado):
	  ``{greenhouse, cell, kind ("Zone" | "Bed" | "Row"), x, y, scout_value, evaluator_value,
	  difference (evaluator - scout), highlight}``. ``x`` / ``y`` are WGS84 **longitude /
	  latitude** of the cell's centre, the coordinate frame ``components/Map3D.tsx`` (MapLibre)
	  and its layers take: the centroid of the Zone's geometry (a Bed: the mean of its zones'),
	  else the mean of the GPS fixes recorded in the cell, else ``null``. Values are the sum of
	  counts of ``subject`` (all subjects when omitted; a disease counts 1); the scout value is
	  taken from the scout entries paired to the evaluator's entries in that cell. ``highlight``
	  when |difference| > max(2, 50 % of the larger value).
	"""
	viewer = _Viewer(frappe.session.user)
	if not frappe.db.exists(DOCTYPE, name):
		frappe.throw(f"Scouting evaluation {name} does not exist.", frappe.DoesNotExistError)
	doc = frappe.get_doc(DOCTYPE, name)
	scout_ids = {r.scout for r in doc.scouts}
	header = {"evaluator_user": doc.evaluator_user, "crop": doc.crop, "status": doc.status}
	if not viewer.can_see(header, scout_ids):
		frappe.throw("Not permitted to see this scouting evaluation.", frappe.PermissionError)
	mine = viewer.own_only(header)
	keep = lambda scout: not mine or scout == viewer.employee  # noqa: E731
	names = _names_of([doc.evaluator] + [r.scout for r in doc.scouts] + [r.scout for r in doc.matches])
	scouts = [
		{**_row(r), "scout_name": names.get(r.scout) or r.scout} for r in doc.scouts if keep(r.scout)
	]
	matches = [
		{**_row(r), "scout_name": names.get(r.scout) or r.scout, "subject_name": r.subject}
		for r in doc.matches if keep(r.scout)
	]
	return {
		"name": doc.name, "date": str(doc.date), "crop": doc.crop, "evaluator": doc.evaluator,
		"evaluator_name": names.get(doc.evaluator) or doc.evaluator, "status": doc.status,
		"entries": _entries_of(doc), "unpaired_entries": cint(doc.unpaired_entries),
		"overall_accuracy": flt(doc.overall_accuracy),
		"finished_at": str(doc.finished_at) if doc.finished_at else None,
		"scouts": scouts, "matches": matches,
		"cells": _cells(doc, [m for m in matches], subject),
		"subjects": sorted({m["subject"] for m in matches if m["subject"]}),
	}


def _row(r):
	d = r.as_dict()
	return {k: v for k, v in d.items() if k not in ("parent", "parenttype", "parentfield", "doctype", "owner",
		"creation", "modified", "modified_by", "docstatus", "idx")}


def _geometry_points(geojson):
	pts = []

	def walk(node):
		if isinstance(node, list):
			if len(node) >= 2 and all(isinstance(v, (int, float)) for v in node[:2]):
				pts.append((float(node[0]), float(node[1])))
			else:
				for n in node:
					walk(n)
		elif isinstance(node, dict):
			for key in ("geometry", "coordinates", "features"):
				if key in node:
					walk(node[key])

	try:
		walk(json.loads(geojson) if isinstance(geojson, str) else geojson)
	except (TypeError, ValueError):
		return []
	return pts


def _centre(points):
	if not points:
		return None
	return (sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points))


def _cells(doc, matches, subject):
	if doc.status != "Finished":
		return []
	entries = _entries("se.scouting_evaluation = %(n)s", {"n": doc.name})
	cells, of_entry = {}, {}
	for e in entries:
		cell = _cell_of(e)
		if not cell:
			continue
		kind = "Zone" if e.get("zone") else ("Bed" if e.get("bed") else "Row")
		c = cells.setdefault((_unit(e), cell), {
			"greenhouse": _unit(e), "cell": cell, "kind": kind, "pts": [],
			"scout_value": 0.0, "evaluator_value": 0.0, "_e": set(), "_s": set(),
		})
		fix = _coords(e)
		if fix:
			c["pts"].append((fix[1], fix[0]))  # (lng, lat)
		of_entry[e.name] = c
	for m in matches:
		if subject and m["subject"] != subject:
			continue
		c = of_entry.get(m["evaluator_entry"])
		if not c:
			continue
		ek = (m["evaluator_entry"], m["subject"], m["stage"])
		if ek not in c["_e"]:
			c["_e"].add(ek)
			c["evaluator_value"] += flt(m["evaluator_count"])
		sk = (m["scout_entry"], m["subject"], m["stage"])
		if sk not in c["_s"]:
			c["_s"].add(sk)
			c["scout_value"] += flt(m["scout_count"])
	out = []
	for (_u, _cell), c in sorted(cells.items()):
		centre = _cell_centre(c)
		s, e = c["scout_value"], c["evaluator_value"]
		diff = e - s
		out.append({
			"greenhouse": c["greenhouse"], "cell": c["cell"], "kind": c["kind"],
			"x": None if not centre else round(centre[0], 7), "y": None if not centre else round(centre[1], 7),
			"scout_value": s, "evaluator_value": e, "difference": diff,
			"highlight": abs(diff) > max(HIGHLIGHT_MIN, HIGHLIGHT_SHARE * max(s, e)),
		})
	return out


def _cell_centre(c):
	pts = []
	try:
		if c["kind"] == "Zone":
			pts = _geometry_points(frappe.db.get_value("Zone", c["cell"], "geojson"))
		elif c["kind"] == "Bed":
			zones = frappe.get_all("Zone", filters={"bed": c["cell"], "geojson": ["is", "set"]}, pluck="geojson",
				limit_page_length=0)
			centres = [_centre(_geometry_points(z)) for z in zones]
			pts = [c for c in centres if c]
	except Exception:
		pts = []
	return _centre(pts) or _centre(c["pts"])


# ── scout accuracy KPI ──────────────────────────────────────────────────────


@frappe.whitelist()
def scout_accuracy(crop=None, from_date=None, to_date=None):
	"""``[{scout, scout_name, evaluations, items_compared, accuracy}]``: each scout's accuracy over
	the Finished evaluations the caller may see, weighted by items compared (a scout who was only
	ever compared on clean beds counts each such evaluation once)."""
	viewer = _Viewer(frappe.session.user)
	if crop:
		crop_scope.assert_crop(crop)
	filters = _date_filters(crop, from_date, to_date)
	filters["status"] = "Finished"
	rows, _s = _visible(viewer, filters)
	if not rows:
		return []
	acc = defaultdict(lambda: {"evals": set(), "items": 0, "weighted": 0.0, "weight": 0})
	header_of = {r.name: r for r in rows}
	for s in frappe.get_all(
		"Scouting Evaluation Scout", filters={"parent": ["in", [r.name for r in rows]]},
		fields=["parent", "scout", "items_compared", "accuracy"], limit_page_length=0,
	):
		if not s.scout:
			continue
		header = header_of[s.parent]
		if viewer.own_only(header) and s.scout != viewer.employee:
			continue
		a = acc[s.scout]
		w = max(cint(s.items_compared), 1)
		a["evals"].add(s.parent)
		a["items"] += cint(s.items_compared)
		a["weighted"] += flt(s.accuracy) * w
		a["weight"] += w
	names = _names_of(list(acc))
	return sorted(
		[
			{
				"scout": scout, "scout_name": names.get(scout) or scout, "evaluations": len(a["evals"]),
				"items_compared": a["items"], "accuracy": round(a["weighted"] / a["weight"], 1),
			}
			for scout, a in acc.items()
		],
		key=lambda r: (-r["accuracy"], r["scout_name"] or ""),
	)
