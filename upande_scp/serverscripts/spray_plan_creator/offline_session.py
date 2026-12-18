"""Syncing a spray session that was carried out offline.

A supervisor with no signal scans the chemicals, makes the mix, sprays, and finishes. The
handset holds a **token**: the ordered log of what happened and when. This module replays
that log into the documents it should have created at the time — a Manufacture and a
Material Issue posted at the moments they actually happened, so the cost lands in the
month the spray did.

## Why the times cannot simply be trusted, and why that turns out not to matter

The moments come from a handset, whose clock may be wrong. Rather than trusting it,
refusing it, or asking the operator to promise it is right, the postings are **clamped to
a floor derived from data**:

    anchor  = the transfer Stock Entry's posting moment  (raws provably in the CSU)
    mix_at  = max(token.mix_at,   anchor)
    end_at  = max(token.ended_at, mix_at + 1s)

A wrong clock can then only push a posting *later*, never behind the moment its inputs
arrived. Proven in `test_offline_token_mechanics.py`: the ledger refuses a consumption
dated before the transfer that delivered it, so the floor is real and not merely polite.

The device's measured clock skew is recorded on the token anyway, so a suspect timestamp
is auditable rather than invisible.

## Why one call and not four

`register_csu_scan` → `manufacture_tank_mix` → `start_spray_session` → `end_spray_session`
is a state machine: each step refuses unless the previous one happened. Queued separately
they can interleave across sessions and half-fail, leaving a plan in a state nobody chose.
Replayed here in one transaction, a session either lands whole or not at all.

## Why it pre-flights instead of letting the ledger object

The ledger *will* stop an impossible session — with `NegativeStockError` naming a warehouse
the supervisor has never heard of, halfway through a transaction. The guard below reaches
the same conclusions first, in words about chemicals and dates, before anything is
written.

**Valuation is never waived.** `allow_zero_valuation_rate` would make any of this post, at
zero cost, defeating the reason for dating it correctly. A mix with no value is refused and
reported, exactly as `3_issue_manufactured_console_v2.py` skips rather than "issuing at a
zero value".
"""
from __future__ import annotations

import json
from datetime import datetime, timezone as _tz

import frappe
from frappe.utils import add_to_date, flt, get_datetime, now_datetime

from upande_scp.serverscripts.common.timezone import erp_timezone, offset_minutes, to_site_naive
from upande_scp.serverscripts.spray_plan_creator import spray_session as SS
from upande_scp.serverscripts.spray_plan_creator.refusals import log_refusals, record_refusal
from upande_scp.serverscripts.spray_plan_creator import transfer_batches as TB

TOKEN = "Spray Session Token"
AFP_TYPE = "Application Floor Plan"
TRANSFER_PURPOSE = "Material Transfer for Manufacture"

#: A session older than this is recorded but not posted: it is surfaced for a human
#: instead. Backdating that far can land behind entries that already consumed the same
#: stock, and re-valuing those is not something a sync should decide on its own.
MAX_AGE_DAYS = 7

#: Gap between the manufacture and the issue when the recorded moments would otherwise
#: collide. Same-second posting is accepted by ERPNext — measured, not assumed — so this
#: is belt-and-braces for legibility rather than a correctness requirement.
ORDER_GAP_SECONDS = 1

SETTINGS = "Scouting and Crop Protection Settings"

#: Used when the setting has never been saved on a site.
DEFAULT_MIN_SPRAY_MINUTES = 0  # off: real offline sprays have lasted seconds

#: A phone clock further out than this is flagged on the token (never blocked).
SKEW_WARN_SECONDS = 2 * 60 * 60

STATUS_TOO_SHORT = "Held \u2014 too short"
STATUS_INCOMPLETE = "Held \u2014 incomplete"
STATUS_PARTIAL = "Partial"


# ────────────────────────────── the clock ────────────────────────────────────


@frappe.whitelist()
def server_clock() -> dict:
	"""The server's clock, for the handset to measure its own skew against.

	Cheap and read-only, called on login and before each sync. The client stores
	`device_now - server_now` and applies it to offline stamps, so a wrong phone clock is
	corrected rather than merely flagged. Returns UTC as well, because the wire format is
	UTC and the client should not have to reason about zones.
	"""
	# `server_now` is UTC. Every handset already in the field reads it as UTC
	# (`measureSkew` -> `asUtc`), so sending site-local time here made each phone
	# believe it ran a whole UTC offset slow and pushed every offline stamp that far
	# into the future (+3 h in Nairobi: 621 of 727 sessions on kaitet by Nov 2026).
	# `site_now` is the local reading, for display only.
	utc = datetime.now(_tz.utc).strftime("%Y-%m-%d %H:%M:%S")
	return {
		"server_now": utc,
		"utc_now": utc,
		"site_now": str(now_datetime()),
		"timezone": erp_timezone(),
	}


def _as_payload(payload):
	if isinstance(payload, str):
		payload = json.loads(payload or "{}")
	return payload or {}


def _moment(value):
	"""Read a client moment, as a naive datetime in the site's own timezone.

	The handset stamps with `Date.toISOString()`, which is UTC and carries a `Z`.
	`get_datetime` honours that and hands back an *aware* datetime, while
	everything on this side is naive site-local: `now_datetime()`, the anchor read
	out of a Stock Entry's posting date and time, a plan's cutoff. Comparing the
	two raises `TypeError: can't compare offset-naive and offset-aware datetimes`,
	which is what refused a manual push outright.

	Converting rather than just discarding the offset is the point of this
	function. The instant the phone recorded is real; on a site three hours ahead
	of UTC, dropping the tzinfo would date a tank mix three hours before it was
	mixed — and `resolve_moments` clamps forward, so that error would be silently
	absorbed into the anchor instead of being visible as a wrong time.

	Returns None rather than guessing when the value is missing or unparseable.
	"""
	return to_site_naive(value)


# ─────────────────────────────── the guard ───────────────────────────────────


def transfer_anchor(work_order: str):
	"""The latest submitted transfer into the CSU for this plan.

	The honest floor for everything downstream: on that moment the raw chemicals are
	provably in the CSU, so a manufacture posted then cannot fail on stock. Taken from
	`redate_chain_to_transfer_console.py`, which established the principle against real
	data.
	"""
	rows = frappe.db.sql(
		"""SELECT se.name, se.posting_date, se.posting_time
		   FROM `tabStock Entry` se
		   WHERE se.work_order = %s AND se.purpose = %s AND se.docstatus = 1
		   ORDER BY se.posting_date DESC, se.posting_time DESC
		   LIMIT 1""",
		(work_order, TRANSFER_PURPOSE),
		as_dict=True,
	)
	if not rows:
		return None, None
	row = rows[0]
	return row.name, get_datetime(f"{row.posting_date} {row.posting_time}")


#: How close a token's recorded skew must be to minus the site's UTC offset to be
#: recognised as the old `server_clock` zone error rather than a genuinely wrong phone.
ZONE_SKEW_TOLERANCE_SECONDS = 300


def zone_skew_correction(payload: dict) -> int:
	"""Seconds to take off a token's moments that carry the old zone error.

	Until `server_clock` sent UTC, a phone with a correct clock measured its skew as
	minus the site's UTC offset (-10,800 s in Nairobi) and added that offset to every
	stamp. Tokens recorded that way are still on phones, so they are recognised by their
	stored skew and put back. 0 when the token does not carry the error.
	"""
	try:
		skew = int(flt(payload.get("device_skew_seconds") or 0))
	except Exception:
		return 0
	minutes = offset_minutes(erp_timezone())
	if not minutes:
		return 0
	offset = minutes * 60
	return offset if abs(skew + offset) <= ZONE_SKEW_TOLERANCE_SECONDS else 0


def resolve_moments(payload: dict, anchor) -> dict:
	"""Clamp the token's moments so they cannot precede their own inputs.

	`max()` in both places: a wrong device clock can only ever push a posting later. This
	is what makes the design safe without the app having to be trusted. Nothing can have
	happened after the moment it reaches the server, so no moment is later than now.
	"""
	shift = zone_skew_correction(payload)
	now = now_datetime()

	def read(key):
		value = _moment(payload.get(key))
		if value is not None and shift:
			value = add_to_date(value, seconds=-shift)
		if value is not None and value > now:
			value = now
		return value

	mix = read("mix_at") or anchor or now
	started = read("started_at") or mix
	ended = read("ended_at") or started

	if anchor and mix < anchor:
		mix = anchor
	if started < mix:
		started = mix
	floor = add_to_date(mix, seconds=ORDER_GAP_SECONDS)
	if ended < floor:
		ended = floor
	return {"mix_at": mix, "started_at": started, "ended_at": ended}


def min_spray_minutes() -> int:
	"""The shortest believable spray, from the settings. 0 switches the check off."""
	# Read the row itself: `get_single_value` answers 0 for a field never saved, which
	# would read as "check switched off" on a site that has not opened the settings yet.
	try:
		rows = frappe.db.sql(
			"SELECT value FROM `tabSingles` WHERE doctype=%s AND field='min_spray_minutes'",
			(SETTINGS,),
		)
		value = rows[0][0] if rows else None
	except Exception:
		value = None
	if value is None or value == "":
		return DEFAULT_MIN_SPRAY_MINUTES
	return int(flt(value))


#: The plan's lifecycle, in order; a step the plan has already passed needs no moment.
_STATE_RANK = {"Chemical Issued": 0, "Tank Mix Manufactured": 1,
	"Spraying In Progress": 2, "Completed": 3}


def assess_session(payload: dict, server_state: str | None = None) -> dict:
	"""What the token actually says, judged on the moments the user really tapped.

	Works on the RAW payload, never on `resolve_moments`, which fills in absent moments
	(start = mix, end = start + 1s) so the postings can be ordered. Those synthetic
	moments once made a scan-only token look like a completed spray.

	`server_state` is the plan's state now. A step the plan has already passed (done
	online, or on another phone) is not missing from the token: a session whose mix was
	confirmed online and whose end was journalled offline carries no `mix_at` worth
	replaying, and holding it as "incomplete" stranded the end on the phone for good.

	Returns `{"steps": [...], "hold": None | (status, reason), "skew_warning": str | None}`
	where `steps` is the longest honest prefix of mix, start, end.
	"""
	shift = zone_skew_correction(payload)
	reached = _STATE_RANK.get(server_state or "", -1)

	def raw(key):
		value = _moment(payload.get(key))
		return add_to_date(value, seconds=-shift) if value is not None and shift else value

	mix = raw("mix_at")
	started = raw("started_at")
	ended = raw("ended_at")
	mix_known = bool(mix) or reached >= 1
	start_known = bool(started) or reached >= 2

	out = {"steps": [], "hold": None, "skew_warning": None}
	skew = int(flt(payload.get("device_skew_seconds")))
	if abs(skew) > SKEW_WARN_SECONDS:
		out["skew_warning"] = (
			f"The phone's clock was {abs(skew) / 3600:.1f} hours "
			f"{'ahead of' if skew > 0 else 'behind'} the server when this was recorded; "
			"times were corrected by that amount."
		)

	if not (mix or started or ended):
		return out  # nothing was performed: nothing to replay

	if not mix_known:
		out["hold"] = (STATUS_INCOMPLETE,
			"The session has a start or end but no tank-mix time, so it cannot be put in order.")
		return out
	out["steps"].append("mix")
	if ended and not start_known:
		out["hold"] = (STATUS_INCOMPLETE,
			"The session has an end time but no start time; the spray was never started.")
		return out
	if started or start_known:
		if started and mix and started < mix:
			out["hold"] = (STATUS_INCOMPLETE,
				"The spray is recorded as starting before the tank mix was made.")
			return out
		out["steps"].append("start")
	if ended:
		if started and ended < started:
			out["hold"] = (STATUS_INCOMPLETE,
				"The spray is recorded as finishing before it started.")
			return out
		minimum = min_spray_minutes()
		minutes = (ended - started).total_seconds() / 60 if started else None
		if minimum and minutes is not None and minutes < minimum:
			out["hold"] = (STATUS_TOO_SHORT,
				f"The recorded spray lasted {minutes:.1f} minutes, below the minimum of "
				f"{minimum}. It was not completed automatically; a person needs to review it.")
			return out
		out["steps"].append("end")
	return out


@frappe.whitelist()
def preflight(payload) -> dict:
	"""Everything that would stop this token, decided before anything is written.

	Read-only and whitelisted so the handset can warn a supervisor while they still have
	signal, rather than discovering it at sync.
	"""
	payload = _as_payload(payload)
	work_order = payload.get("work_order")
	problems: list[str] = []
	notes: list[str] = []

	if not work_order or not frappe.db.exists("Work Order", work_order):
		return {"ok": False, "problems": ["that spray plan does not exist"], "notes": []}

	wo = frappe.get_doc("Work Order", work_order)
	if wo.custom_type != AFP_TYPE:
		problems.append(f"{work_order} is not an Application Floor Plan")

	token = payload.get("token")
	existing = frappe.db.get_value(
		TOKEN, token, ["name", "status"], as_dict=True
	) if token else None
	if existing and existing.status == "Synced":
		return {
			"ok": True, "already_synced": True, "problems": [],
			"notes": ["this session has already been applied"],
		}

	anchor_se, anchor = transfer_anchor(work_order)
	if not anchor_se:
		problems.append(
			"no submitted chemical transfer for this plan, so there is nothing to date "
			"the mix from"
		)

	# The scanned set has to be the plan's set. A token describing different chemicals is
	# describing a different plan.
	required = {r.item_code for r in (wo.required_items or []) if r.item_code}
	scanned = {
		s.get("item_code") for s in (payload.get("scans") or []) if s.get("item_code")
	}
	missing = sorted(required - scanned)
	extra = sorted(scanned - required)
	# Scans only feed the manufacture. Once the plan is past it (the mix was confirmed
	# online, or on another phone) a token without them is a later step, not a different
	# plan, and refusing it stranded an offline end on the phone.
	if (wo.workflow_state or "") != "Chemical Issued" and not scanned:
		missing = []
	if missing:
		problems.append(f"not scanned: {', '.join(missing)}")
	if extra:
		problems.append(f"scanned but not on the plan: {', '.join(extra)}")

	moments = resolve_moments(payload, anchor)

	# Every raw has to be in the CSU as of the anchor, or the manufacture cannot consume
	# it. Checked here so the message names the chemical rather than a warehouse.
	#
	# A batch-tracked chemical is checked the way the manufacture will consume it: by
	# batch, at the mix moment the replay posts at, against the lowest balance from then
	# on (`transfer_batches`). A plain item total would pass here and then fail at sync.
	#
	# Only while the manufacture is still to come. Once it has happened (a session replayed
	# in parts: mix first, start/end later) the raws are consumed by design and re-checking
	# them would refuse the later steps.
	if anchor and wo.wip_warehouse and (wo.workflow_state or "") == "Chemical Issued":
		transferred = SS._transferred_into_csu(work_order, wo.wip_warehouse)
		lots = TB.transferred_lots(work_order, wo.wip_warehouse)
		for row in (wo.required_items or []):
			if not row.item_code:
				continue
			if TB.is_batch_item(row.item_code):
				need = flt(transferred.get(row.item_code)) or flt(row.required_qty)
				plan = TB.resolve_item(
					work_order, wo.wip_warehouse, row.item_code, need, moments["mix_at"],
					lots=[l for l in lots if l["item_code"] == row.item_code],
				)
				if plan["short"] > TB.EPS:
					problems.append(
						f"{row.item_code}: {need:g} needed from the CSU's batches on "
						f"{moments['mix_at']:%Y-%m-%d %H:%M} but only "
						f"{flt(plan['available_total']):g} can be taken without a later "
						"entry going negative"
						+ (f". {TB.negative_total_note(row.item_code, plan['blocked_by_total'])}"
						   if plan.get("blocked_by_total") else "")
					)
				else:
					notes.extend(TB.notes_for(row.item_code, plan))
				continue
			have = _qty_as_of(row.item_code, wo.wip_warehouse, anchor)
			if have + 0.0001 < flt(row.required_qty):
				problems.append(
					f"{row.item_code}: {flt(row.required_qty):g} needed in the CSU on "
					f"{anchor:%Y-%m-%d %H:%M} but only {have:g} was there"
				)

	reported = _moment(payload.get("ended_at"))
	if reported and moments["ended_at"] > reported:
		notes.append(
			"the recorded times were adjusted forward so nothing is dated before the "
			"chemicals reached the CSU"
		)

	age_days = (now_datetime() - moments["mix_at"]).days
	if age_days > MAX_AGE_DAYS:
		problems.append(
			f"this session is {age_days} days old (limit {MAX_AGE_DAYS}); it needs a "
			"person to look at it rather than being posted automatically"
		)

	# Costing. A tank mix with no value would post at zero and quietly lose the spray's
	# cost, so it is refused here rather than waived at the ledger.
	fg = wo.production_item
	if fg and not _has_valuation(fg, wo.custom_greenhouse or wo.fg_warehouse):
		notes.append(
			f"{fg} has no valuation yet; if the manufacture cannot value it the sync will "
			"stop rather than post at zero cost"
		)

	state = wo.workflow_state or ""
	if state not in ("Chemical Issued", SS.STATE_TANK_MIX_MANUFACTURED,
	                 SS.STATE_SPRAYING_IN_PROGRESS, SS.STATE_COMPLETED):
		problems.append(f"a plan in {state or 'no state'} cannot take a spray session")

	return {
		"ok": not problems,
		"problems": problems,
		"notes": notes,
		"anchor": str(anchor) if anchor else None,
		"anchor_stock_entry": anchor_se,
		"resolved": {k: str(v) for k, v in moments.items()},
		"state": state,
		"already_synced": False,
	}


def _qty_as_of(item_code: str, warehouse: str, moment) -> float:
	"""Balance of an item in a warehouse at a past moment, from the ledger."""
	rows = frappe.db.sql(
		"""SELECT COALESCE(SUM(actual_qty), 0) q FROM `tabStock Ledger Entry`
		   WHERE item_code = %s AND warehouse = %s AND is_cancelled = 0
		     AND posting_datetime <= %s""",
		(item_code, warehouse, moment),
		as_dict=True,
	)
	return flt(rows[0]["q"]) if rows else 0.0


def _has_valuation(item_code: str, warehouse: str | None) -> bool:
	rate = frappe.db.get_value("Item", item_code, "valuation_rate")
	if flt(rate) > 0:
		return True
	if not warehouse:
		return False
	return flt(
		frappe.db.get_value(
			"Bin", {"item_code": item_code, "warehouse": warehouse}, "valuation_rate"
		)
	) > 0


# ─────────────────────────────── the sync ────────────────────────────────────


@frappe.whitelist()
@log_refusals("sync_spray_session", work_order_arg="payload")
def sync_spray_session(payload) -> dict:
	"""Apply one offline session: scans, manufacture, start, end — atomically.

	Idempotent on the token: a re-sync returns what the first one created rather than
	creating it again. The handset's own id cannot carry that guarantee, because it lives
	in the handset's storage and does not survive a reinstall.
	"""
	payload = _as_payload(payload)
	token = (payload.get("token") or "").strip()
	work_order = payload.get("work_order")
	if not token:
		frappe.throw("A session needs a token.")
	if not work_order:
		frappe.throw("A session needs a spray plan.")

	existing = frappe.db.get_value(TOKEN, token, "status")
	if existing == "Synced":
		return _result(token, already=True)

	# A session that began offline travels as one unit, once it is finished. The phone
	# holds it until then; a half-finished one arriving anyway (an older build, a retry
	# racing the last tap) is not applied in parts, or the plan would move under a
	# supervisor who is still out in the greenhouse with no signal.
	if (payload.get("channel") == "offline") and not _moment(payload.get("ended_at")):
		return {"token": token, "work_order": work_order, "status": "Pending",
			"already_synced": False, "refusal": None,
			"note": "This session began offline; it is applied once the spray is finished."}

	plan_state = frappe.db.get_value("Work Order", work_order, "workflow_state") or ""
	verdict = assess_session(payload, plan_state)
	if not verdict["steps"] and not verdict["hold"]:
		# A scan alone. Scans are registered by their own endpoint; this token performed
		# no step, so nothing is replayed and nothing is completed.
		return {"token": token, "work_order": work_order, "status": "Pending",
			"already_synced": False, "refusal": None,
			"note": "No step was performed on this session, so nothing was applied."}

	# Past the day's cutoff the site no longer takes the session, unless a manager
	# allowed this token. Idempotency above is untouched: a Synced token returned already.
	from upande_scp.serverscripts.spray_plan_creator import lateness

	lateness.assert_session_in_time(work_order, token)

	_assert_replay_allowed(token, work_order)

	check = preflight(payload)
	doc = _upsert_token(token, payload, check)
	if verdict["hold"]:
		status, reason = verdict["hold"]
		frappe.db.set_value(TOKEN, token, {
			"status": status,
			"refusal": reason,
			"crew_warnings": verdict["skew_warning"],
		}, update_modified=True)
		frappe.db.commit()
		record_refusal("sync_spray_session", work_order, f"{status}: {reason} (token {token})")
		out = _result(token)
		out["held"] = True
		return out
	if not check["ok"]:
		frappe.db.set_value(TOKEN, token, {
			"status": "Refused",
			"refusal": "\n".join(check["problems"]),
		}, update_modified=True)
		frappe.db.commit()
		frappe.throw(
			"This session cannot be applied:\n- " + "\n- ".join(check["problems"])
		)

	moments = resolve_moments(payload, get_datetime(check["anchor"]) if check["anchor"] else None)
	wo_state = frappe.db.get_value("Work Order", work_order, "workflow_state") or ""
	produced: dict = {}

	# The recorder was checked for this plan above; the steps below are the
	# session's own, so their per-step gates defer to that (scoped to this plan).
	frappe.flags.scp_replay_work_order = work_order
	try:
		# 1. the scans, each at the moment it was taken. They do not build anything —
		#    manufacture is a separate explicit step, which is where the mix moment lands.
		if wo_state == "Chemical Issued" and "mix" in verdict["steps"]:
			_replay_scans(payload, work_order)
			made = SS._manufacture_tank_mix(
				work_order, posting_moment=moments["mix_at"]
			)
			produced["manufacture"] = (made or {}).get("manufacture_se")
			produced["sal"] = (made or {}).get("sal")

		# 2. start, at the recorded moment
		state = frappe.db.get_value("Work Order", work_order, "workflow_state")
		if state == SS.STATE_TANK_MIX_MANUFACTURED and "start" in verdict["steps"]:
			# `enforce_cutoff=False`: the spray already happened. The cutoff governs whether
			# work may START late, not whether a completed spray may be written down —
			# enforcing it here would silently discard the only record of real work. The
			# session is flagged `past_cutoff` on the token instead, so it is visible and
			# reportable rather than lost.
			#
			# The crew leave check follows the same reasoning: it never refuses here. A
			# crew member who was on leave is recorded on the plan (comment) and on the
			# token, so it is visible rather than a reason to lose the session.
			team = payload.get("team")
			if isinstance(team, list) and team:
				team_res = SS._update_work_order_team(work_order, team, enforce_leave=False)
				produced["crew_warnings"] = list((team_res or {}).get("crew_warnings") or [])
			started = SS._start_spray_session(
				work_order,
				started_at=moments["started_at"],
				enforce_cutoff=False,
				employee=payload.get("employee") or _supervisor_of(work_order),
			)
			produced["crew_warnings"] = list(dict.fromkeys(
				list(produced.get("crew_warnings") or [])
				+ list((started or {}).get("crew_warnings") or [])
			))

		# 3. end — submits the logsheet and fires the Material Issue at the spray's own
		#    moment, which is the entry that decides the costing month.
		state = frappe.db.get_value("Work Order", work_order, "workflow_state")
		if state == SS.STATE_SPRAYING_IN_PROGRESS and "end" in verdict["steps"]:
			closed = SS._end_spray_session(work_order, ended_at=moments["ended_at"])
			# Taken from the return value, not searched for afterwards: the Material Issue
			# deliberately leaves its `work_order` link unset (so it causes no Work Order
			# side effects), which means there is nothing to find it by.
			produced["issue"] = (closed or {}).get("material_issue")
			produced["sal"] = (closed or {}).get("sal_submitted") or produced.get("sal")
	except Exception as e:
		frappe.flags.scp_replay_work_order = None
		frappe.db.rollback()
		frappe.db.set_value(TOKEN, token, {
			"status": "Refused",
			"refusal": str(e)[:1000],
		}, update_modified=True)
		frappe.db.commit()
		raise

	frappe.flags.scp_replay_work_order = None
	if verdict["skew_warning"]:
		produced["skew_warning"] = verdict["skew_warning"]
	# Complete when the token's end was applied, or when the plan is finished anyway (its
	# end went through online after earlier steps were replayed): a token left "Partial"
	# under a Completed plan reads as a spray the office never closed.
	finished = frappe.db.get_value("Work Order", work_order, "workflow_state") == SS.STATE_COMPLETED
	_stamp_result(token, work_order, produced, complete=("end" in verdict["steps"]) or finished)
	frappe.db.commit()
	return _result(token)


def _assert_replay_allowed(token: str, work_order: str) -> None:
	"""Whoever recorded the session must be allowed to confirm its tank mix.

	The replay posts the Manufacture with an elevated submit, so this is what stands in front of it,
	checked before any stock work. The syncing user passes if they may manufacture the
	plan themselves; otherwise the token's owner — the user who first pushed this
	session, i.e. the supervisor's handset — is checked the same way, so a queued sync
	re-pushed later from another login still goes through. Nothing in the payload is
	trusted for this: an employee id there could name anyone.
	"""
	stored = frappe.db.get_value(TOKEN, token, ["work_order", "owner"], as_dict=True)
	_refuse_retarget(token, stored, work_order)
	if not frappe.db.exists("Work Order", work_order):
		return  # preflight refuses it with a proper message
	wo = frappe.get_doc("Work Order", work_order)
	if SS.can_manufacture(wo, frappe.session.user):
		return
	# The recorder's authority is for the plan the session was recorded against, and
	# nothing else: a token is bound to its Work Order (see `_refuse_retarget`).
	if stored and stored.work_order == work_order and stored.owner and SS.can_manufacture(
		wo, stored.owner
	):
		return
	SS.assert_can_manufacture(wo, frappe.session.user)


def _refuse_retarget(token: str, stored, work_order: str) -> None:
	"""A session token belongs to the plan it was first pushed for. Re-sending it with a
	different plan would borrow its recorder's authority for that plan."""
	if stored and stored.get("work_order") and stored.get("work_order") != work_order:
		frappe.throw(
			f"Session {token} was recorded for {stored.get('work_order')}, not {work_order}; "
			"it cannot be applied to another plan.",
			frappe.PermissionError,
		)


def _replay_scans(payload: dict, work_order: str) -> None:
	"""Register each scan at the moment it was actually taken.

	Scans build nothing on their own — they are the audit trail, and each carries its own
	time so a synced session shows when the supervisor was at the CSU rather than when the
	handset found signal. The label codes go through the same verification as an online
	scan, so an offline session cannot launder a label from another plan.
	"""
	# Who actually took the chemical, not who is syncing. Falls back to the session user
	# when the token does not say — but for a replayed session that is the wrong person, and
	# may be a different person entirely from the one who stood at the CSU.
	employee = payload.get("employee") or _supervisor_of(work_order)

	# The CSU is mandatory on the scan row, and the server already knows it — it is the
	# plan's own `wip_warehouse`, where the tank mix is made. Defaulted here rather than
	# required from the handset: asking the client to echo back something the server holds
	# is only an opportunity for the two to disagree.
	csu = frappe.db.get_value("Work Order", work_order, "wip_warehouse")

	for scan in (payload.get("scans") or []):
		item_code = scan.get("item_code")
		if not item_code:
			continue
		SS.register_csu_scan(
			work_order=work_order,
			item_code=item_code,
			qr_payload=scan.get("code"),
			csu_warehouse=scan.get("csu_warehouse") or csu,
			# Normalised here as well as in `register_csu_scan`: the raw ISO string
			# went straight into the column and MariaDB refused it (1292).
			scanned_at=_moment(scan.get("scanned_at")),
			employee=employee,
		)


def _supervisor_of(work_order: str) -> str | None:
	"""The plan's own supervisor, as a fallback for whom to credit a replayed scan.

	Reuses the resolution the Material Issue already relies on, which reads the spray team
	rather than the session — so a sync run by an office user still attributes the work to
	the field.
	"""
	try:
		from upande_scp.serverscripts.spray_plan_creator.auto_material_issue import (
			resolve_supervisor_employee,
		)

		return resolve_supervisor_employee(frappe.get_doc("Work Order", work_order))
	except Exception:
		return None


@frappe.whitelist()
def allow_after_cutoff(tokens) -> dict:
	"""Let sessions through that arrived after their cut-off. General Manager only.

	``tokens``: a list of token strings, or of ``{"token", "work_order"}`` dicts. A token
	the server has not seen is created (it needs its ``work_order``) so the phone's next
	send is accepted.
	"""
	roles = set(frappe.get_roles(frappe.session.user))
	if not roles & {"SCP General Manager", "System Manager"}:
		frappe.throw("Only a General Manager can allow a spray after the cut-off.", frappe.PermissionError)
	if isinstance(tokens, str):
		tokens = frappe.parse_json(tokens)
	if isinstance(tokens, (str, dict)):
		tokens = [tokens]
	allowed: list[str] = []
	for item in tokens or []:
		name = (item.get("token") if isinstance(item, dict) else item) or ""
		name = str(name).strip()
		if not name:
			continue
		if frappe.db.exists(TOKEN, name):
			frappe.db.set_value(TOKEN, name, "allow_after_cutoff", 1, update_modified=True)
		else:
			wo = item.get("work_order") if isinstance(item, dict) else None
			if not wo or not frappe.db.exists("Work Order", wo):
				frappe.throw(f"Token {name} is not on the server yet; give its spray plan (work_order) too.")
			doc = frappe.new_doc(TOKEN)
			doc.token = name
			doc.work_order = wo
			doc.allow_after_cutoff = 1
			doc.status = "Pending"
			doc.insert(ignore_permissions=True)
		allowed.append(name)
	return {"allowed": allowed}


def _upsert_token(token: str, payload: dict, check: dict):
	"""Record the token before doing anything with it.

	Written first on purpose: a session that fails to apply still happened in the field,
	and the reason it was refused is worth more than a clean table.
	"""
	work_order = payload.get("work_order")
	wo = frappe.db.get_value(
		"Work Order", work_order, ["custom_greenhouse"], as_dict=True
	) or {}
	greenhouse = wo.get("custom_greenhouse")
	farm = frappe.db.get_value("Warehouse", greenhouse, "custom_farm") if greenhouse else None
	resolved = check.get("resolved") or {}

	if frappe.db.exists(TOKEN, token):
		doc = frappe.get_doc(TOKEN, token)
		_refuse_retarget(token, {"work_order": doc.work_order}, work_order)
	else:
		doc = frappe.new_doc(TOKEN)
		doc.token = token

	doc.work_order = work_order
	doc.greenhouse = greenhouse
	doc.farm = farm
	# Only what the user actually did. `resolved` fills absent moments to order the
	# postings; writing those here would make a mix-only token read as a finished spray.
	doc.mix_at = resolved.get("mix_at") if _moment(payload.get("mix_at")) else None
	doc.started_at = resolved.get("started_at") if _moment(payload.get("started_at")) else None
	doc.ended_at = resolved.get("ended_at") if _moment(payload.get("ended_at")) else None
	doc.device_skew_seconds = int(flt(payload.get("device_skew_seconds")))
	doc.past_cutoff = 1 if _started_past_cutoff(work_order, resolved.get("started_at")) else 0
	doc.status = "Pending"
	doc.scans = []
	for scan in (payload.get("scans") or []):
		doc.append("scans", {
			"item_code": scan.get("item_code"),
			"code": scan.get("code"),
			"scanned_at": _moment(scan.get("scanned_at")),
			"qty": flt(scan.get("qty")),
		})
	doc.flags.ignore_permissions = True
	doc.flags.ignore_links = True
	doc.save(ignore_permissions=True)
	frappe.db.commit()
	return doc


def _started_past_cutoff(work_order: str, started_at) -> bool:
	"""Whether the spray began after its daily cutoff.

	**Recorded, not refused.** The session happened; losing the record would be worse than
	flagging it, and a flag can be reported on while a refusal only teaches supervisors to
	stop syncing. Flip `postponement.assert_within_cutoff` in here to enforce instead.
	"""
	if not started_at:
		return False
	try:
		from upande_scp.serverscripts.spray_plan_creator import postponement

		status = postponement.cutoff_status(work_order)
		deadline = status.get("deadline")
		return bool(deadline and get_datetime(started_at) > get_datetime(deadline))
	except Exception:
		return False


def _stamp_result(token: str, work_order: str, produced: dict, complete: bool = True) -> None:
	"""Record what the replay created.

	Each document comes from the endpoint that made it. Only the Manufacture is looked up,
	because it carries a `work_order` link; the Material Issue does not — it is built without
	one on purpose, so that issuing has no Work Order side effects — and searching for it by
	warehouse and date would be guessing.
	"""
	manu = produced.get("manufacture") or SS._find_submitted_manufacture_se(work_order)
	sal = produced.get("sal") or frappe.db.get_value(
		"Work Order", work_order, "custom_spray_application_logsheet"
	)
	issue = produced.get("issue")
	frappe.db.set_value(TOKEN, token, {
		"status": "Synced" if complete else STATUS_PARTIAL,
		"manufacture_stock_entry": manu,
		"logsheet": sal,
		"issue_stock_entry": issue,
		"synced_at": now_datetime() if complete else None,
		"synced_by": frappe.session.user,
		"refusal": None,
		"crew_warnings": "\n".join(
			list(produced.get("crew_warnings") or [])
			+ ([produced["skew_warning"]] if produced.get("skew_warning") else [])
		) or None,
	}, update_modified=True)


def _result(token: str, already: bool = False) -> dict:
	row = frappe.db.get_value(
		TOKEN, token,
		["token", "work_order", "status", "mix_at", "started_at", "ended_at",
		 "manufacture_stock_entry", "issue_stock_entry", "logsheet", "past_cutoff",
		 "device_skew_seconds", "refusal", "crew_warnings"],
		as_dict=True,
	) or {}
	row["already_synced"] = already
	for key in ("mix_at", "started_at", "ended_at"):
		if row.get(key):
			row[key] = str(row[key])
	_decorate_for_confirmation(row, token)
	return row


def _full_name(user):
	if not user:
		return None
	return frappe.db.get_value("User", user, "full_name") or user


def _decorate_for_confirmation(row: dict, token: str) -> None:
	"""What the handset's "your sync landed" modal shows, for one session.

	Adds the greenhouse, the plan's supervisor and whoever actually scanned, and
	withholds the Stock Entry ids from a caller who may not read them (said so in
	`ids_hidden`, so the phone can tell "no access" from "none created").
	"""
	wo = row.get("work_order")
	if wo:
		row["greenhouse"] = frappe.db.get_value("Work Order", wo, "custom_greenhouse")
		sup = _supervisor_of(wo)
		row["supervisor"] = (
			frappe.db.get_value("Employee", sup, "employee_name") if sup else None
		) or sup
	owner = frappe.db.get_value(TOKEN, token, "owner")
	row["scanner"] = _full_name(owner)
	hidden = False
	for key in ("manufacture_stock_entry", "issue_stock_entry"):
		name = row.get(key)
		if not name:
			continue
		try:
			ok = frappe.has_permission("Stock Entry", "read", doc=name)
		except Exception:
			ok = False
		if not ok:
			row[key] = None
			hidden = True
	row["ids_hidden"] = hidden


@frappe.whitelist()
def list_tokens(status: str | None = None, limit: int = 100) -> list[dict]:
	filters = {"status": status} if status else {}
	return frappe.get_all(
		TOKEN,
		filters=filters,
		fields=[
			"name", "token", "work_order", "greenhouse", "farm", "status",
			"mix_at", "started_at", "ended_at", "past_cutoff",
			"device_skew_seconds", "manufacture_stock_entry", "issue_stock_entry",
			"synced_at", "synced_by", "refusal",
		],
		order_by="creation desc",
		limit_page_length=int(limit or 100),
	)
