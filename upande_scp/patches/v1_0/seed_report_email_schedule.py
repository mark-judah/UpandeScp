"""Seed the report email schedule from the old per-report settings.

The spray records and avocado scout emails had an on/off and a weekday; every other
report email ran on a fixed cron. Store each report's resolved schedule (those two
carry their saved on/off and day, the rest the old cron's day and time in EAT), so
the dispatcher sends exactly when the crons did. Leaves an existing schedule alone.

A report whose slot today has already passed is stamped "sent now": the dispatcher
honours a slot for two hours after its time, so a deploy shortly after an old cron
already sent would otherwise send that email a second time. Slots still to come today
are left to fire.
"""
import json

import frappe

from upande_scp.serverscripts.reports import schedule as S


def execute():
	if (frappe.db.get_single_value(S.SETTINGS, S.SCHEDULE_FIELD) or "").strip():
		return
	from datetime import datetime

	sched = S.read_schedule()
	frappe.db.set_single_value(S.SETTINGS, S.SCHEDULE_FIELD, json.dumps(sched))
	now = datetime.now(S.EAT)
	stamps = {k: v.isoformat() for k, v in S.read_last_sent().items()}
	for key, cfg in sched.items():
		slot = datetime.combine(now.date(), S.parse_time(cfg.get("time")), tzinfo=S.EAT)
		if key not in stamps and S.is_send_date(cfg, now.date()) and slot <= now:
			stamps[key] = now.isoformat()
	frappe.db.set_single_value(S.SETTINGS, S.LAST_SENT_FIELD, json.dumps(stamps))
