"""Hourly / daily / weekly / monthly summaries built from the event log.

Each level reads the log for its own window ("since the last send of this level for
this crop x type"), so a higher level is complete even when a lower one is off, and
events that already went out instantly are listed again, marked ``already_sent``.

Clocks: hourly is the Frappe ``hourly`` hook (``run_hourly``); daily/weekly/monthly are
driven by the 15-minute report dispatcher (``reports.schedule.dispatch`` calls
``run_slots``). Both claim a slot per crop x type x level, and commit the claim before
sending, with the dispatcher's own locking (``schedule.stamp_claim``). A send that
fails is logged and its slot is not retried, so a failure never double-sends.

One email per person per crop per level slot: every type due at that moment becomes a
section of the same email, rendered by ``notify.email.render_summary``.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta

import frappe

from upande_scp.serverscripts.notify import events, levels

#: A figure at or above this share of its threshold (but under it) is "near".
from upande_scp.serverscripts.notify.email import NEAR_FRACTION  # one "near" cut-off for every summary
FIGURE_TYPES = ("per_ha_alert", "threshold_alert")
FIGURE_LEVELS = ("weekly", "monthly")
#: Crops that logged an event inside this window are walked for defaults-only crops.
CROP_LOOKBACK_DAYS = 62
#: Rounds (ISO weeks) shown in the weekly trend, this one included.
TREND_WEEKS = 6
#: Shown in the report header when the farm's company has no logo.
FALLBACK_LOGO = "/assets/upande_scp/images/upande_logo.png"


# ── pure ────────────────────────────────────────────────────────────────────


def figure_status(per_ha, threshold) -> str:
    """above / near / below / none for one block's weekly per-ha figure."""
    if per_ha is None or not threshold:
        return "none"
    if per_ha >= threshold:
        return "above"
    return "near" if per_ha >= NEAR_FRACTION * threshold else "below"


def event_item(ev: dict) -> dict:
    """An event row as the section item ``render_summary`` takes."""
    return {
        "title": ev.get("title") or "",
        "place": ev.get("place") or "",
        "farm": ev.get("farm") or "",
        "occurred_at": ev.get("occurred_at"),
        "already_sent": bool(ev.get("instant_sent")),
        "ref_doctype": ev.get("ref_doctype") or "",
        "ref_name": ev.get("ref_name") or "",
        "payload": ev.get("payload") or {},
    }


def recipients_of(evs: list[dict]) -> list[str]:
    """Everyone any event in ``evs`` was meant for."""
    return sorted({r for e in evs for r in (e.get("recipients") or []) if r})


def partition_by_recipient(sections_events: dict) -> dict:
    """``{type: [event]}`` -> ``{email: {type: [event]}}`` (an event goes to its own recipients)."""
    out: dict = defaultdict(lambda: defaultdict(list))
    for ntype, evs in sections_events.items():
        for e in evs:
            for r in e.get("recipients") or []:
                out[r][ntype].append(e)
    return out


# ── data ────────────────────────────────────────────────────────────────────


def enabled_emails(addresses) -> set[str]:
    """The addresses still belonging to an enabled user, or to no user at all (an
    external address). A user disabled since the event is dropped."""
    addresses = sorted(set(addresses))
    if not addresses:
        return set()
    off = set(frappe.get_all("User", filters={"email": ["in", addresses], "enabled": 0}, pluck="email", limit_page_length=0))
    off |= set(frappe.get_all("User", filters={"name": ["in", addresses], "enabled": 0}, pluck="name", limit_page_length=0))
    return {a for a in addresses if a not in off}


def week_figures(crop: str, week_day) -> list[dict]:
    """Each scouted block's per-ha figure for the ISO week holding ``week_day`` against its
    threshold, for a block-grown crop. [] for any other crop or on any failure."""
    try:
        from upande_scp.serverscripts.common import crop_catalog, cumulative_rules as R
        from upande_scp.serverscripts.scouting import cumulative_per_ha as C

        if not C.is_block_crop(crop):
            return []
        from upande_scp.serverscripts.scouting import trap_per_ha

        start, end = R.round_bounds(week_day, C.round_days(crop))
        blocks = crop_catalog.greenhouses_for_crop(crop)
        figs, _ = trap_per_ha.sourced_figures(crop, blocks, start, end)
        out = []
        for block in blocks:
            for f in figs.get(block, []):
                out.append({
                    "block": block, "farm": f.get("farm") or "", "observation": f["observation"],
                    "per_ha": f["per_ha"], "threshold_per_ha": f["threshold_per_ha"],
                    "status": figure_status(f["per_ha"], f["threshold_per_ha"]),
                })
        return out
    except Exception:
        frappe.log_error(frappe.get_traceback(), f"notification summary figures: {crop}")
        return []


def week_report(crop: str, week_day, farms=None, weeks: int = TREND_WEEKS) -> dict | None:
    """The weekly scouting model ``notify.email`` draws: the crop's blocks grouped by
    their parent warehouse (areas from Warehouse.custom_area_ha), and the last ``weeks``
    rounds of per-ha figures, oldest first. ``farms`` limits it to those farms' blocks.
    None for a crop that is not block-grown, or on any failure."""
    try:
        from upande_scp.serverscripts.common import crop_catalog, cumulative_rules as R
        from upande_scp.serverscripts.notify import email as render_email
        from upande_scp.serverscripts.scouting import cumulative_per_ha as C

        if not C.is_block_crop(crop):
            return None
        days = C.round_days(crop)
        info = C.block_info(crop_catalog.greenhouses_for_crop(crop))
        farms = set(farms or [])
        blocks = sorted(b for b, v in info.items() if not farms or v["farm"] in farms)
        if not blocks:
            return None
        parents = dict(frappe.get_all("Warehouse", filters={"name": ["in", blocks]},
                                      fields=["name", "parent_warehouse"], as_list=True, limit_page_length=0))
        grouped: dict = defaultdict(list)
        for b in blocks:
            grouped[parents.get(b) or ""].append({"name": b, "area_ha": info[b]["area_ha"]})
        groups = [{"label": render_email.readable_label(p) or "Blocks", "blocks": bl}
                  for p, bl in sorted(grouped.items(), key=lambda kv: kv[0].lower())]

        from upande_scp.serverscripts.scouting import trap_per_ha

        rounds = [R.round_bounds(R.as_date(week_day) - timedelta(days=days * i), days)
                  for i in range(weeks - 1, -1, -1)]
        # Tree sightings and trap catches, labelled by source alike in every week.
        sourced = trap_per_ha.sourced_rounds(crop, blocks, rounds)
        off_target = sourced[-1][1] if sourced else 0
        history = []
        for (start, end), (figs, _) in zip(rounds, sourced):
            history.append({
                "label": f"Wk {start.isocalendar()[1]}" if days == 7 else f"{start:%-d %b}",
                "start": start, "end": end,
                "figures": [{"block": b, "observation": f["observation"], "per_ha": f["per_ha"],
                             "threshold_per_ha": f["threshold_per_ha"]} for b, fl in figs.items() for f in fl],
                "scouted": sorted(C._scouted_blocks(blocks, start, end)),
            })
        # A warehouse with no area that was never scouted in these weeks is not a block
        # (a store, a cold room, a section header): leave it out of every table and count.
        seen = {b for h in history for b in h["scouted"]}
        for g in groups:
            g["blocks"] = [b for b in g["blocks"] if b["area_ha"] or b["name"] in seen]
        groups = [g for g in groups if g["blocks"]]
        farm_names = sorted({info[b]["farm"] for b in blocks if info[b]["farm"]})
        company = frappe.db.get_value("Farm", farm_names[0], "company") if farm_names else None
        logo = frappe.db.get_value("Company", company, "company_logo") if company else None
        cur = history[-1]
        return {
            "week": cur["start"].isocalendar()[1], "year": cur["start"].isocalendar()[0],
            "start": cur["start"], "end": cur["end"],
            "farm": farm_names[0] if len(farm_names) == 1 else "",
            "logo": frappe.utils.get_url(logo or FALLBACK_LOGO),
            "groups": groups, "weeks": history,
            "off_target": off_target,   # the current (last) week's
        }
    except Exception:
        frappe.log_error(frappe.get_traceback(), f"notification summary report: {crop}")
        return None


def _render(**kw):
    from upande_scp.serverscripts.notify import email as render_email

    return render_email.render_summary(**kw)


def _send(addr, crop, level, start, end, sections, farms, company_of_events) -> bool:
    from upande_scp.serverscripts.reports.report_sender import report_sender, sender_for_farms

    subject, html = _render(crop=crop, level=level, window_start=start, window_end=end,
                            sections=sections, recipient=addr)
    from upande_scp.serverscripts.notify.photos import inline_images_for

    frappe.sendmail(
        recipients=[addr], subject=subject, message=html,
        inline_images=inline_images_for(html, width=360) or None,
        sender=sender_for_farms(farms) if farms else report_sender(company_of_events),
    )
    return True


# ── the send ────────────────────────────────────────────────────────────────


def _claim(key, level, row, now):
    """Claim a slot. The previous stamp (None on a first send) or False."""
    from upande_scp.serverscripts.reports.schedule import stamp_claim

    return stamp_claim(levels.LAST_SENT_FIELD, key, now, lambda last: levels.due(row, level, last, now))


def _last_stamps() -> dict:
    return levels.parse_last_sent(frappe.db.get_single_value(levels.SETTINGS, levels.LAST_SENT_FIELD))


def active_crops(now) -> list[str]:
    """Crops with saved rows plus crops with recent events (a defaults-only crop has no row)."""
    seen = set(levels.configured_crops())
    since = now.replace(tzinfo=None) - timedelta(days=CROP_LOOKBACK_DAYS)
    seen |= set(frappe.db.sql_list(
        f"SELECT DISTINCT crop FROM `tab{events.DOCTYPE}` WHERE occurred_at >= %s", (since,)
    ))
    return sorted(c for c in seen if c)


def send_level(level: str, now: datetime | None = None, crops=None) -> list[str]:
    """Send every crop x type summary of ``level`` that is due at ``now`` (aware, EAT).
    Returns the claimed slot keys."""
    now = (now or datetime.now(levels.EAT)).astimezone(levels.EAT)
    naive_now = now.replace(tzinfo=None)
    stamps = _last_stamps()
    done = []
    for crop in (crops if crops is not None else active_crops(naive_now)):
        rows = {r["notification_type"]: r for r in levels.rows_for(crop)}
        claimed = {}      # type -> (start, end)
        for ntype, row in rows.items():
            key = levels.slot_key(crop, ntype, level)
            if not levels.due(row, level, stamps.get(key), now):
                continue
            prev = _claim(key, level, row, now)
            if prev is False:
                continue
            start, end = levels.window(level, prev, now)
            claimed[ntype] = (start.replace(tzinfo=None), end.replace(tzinfo=None))
            done.append(key)
        if not claimed:
            continue
        try:
            _send_crop(crop, level, claimed, now)
        except Exception:
            frappe.log_error(frappe.get_traceback(), f"notification summary: {crop} / {level}")
    return done


def farm_recipients(farms) -> dict:
    """``{email: {farm}}``: the people who hear about each farm's blocks (the same
    rule as the per-ha alerts: the farm company's spray-plan creators, managers and
    the farm's own manager role)."""
    from upande_scp.serverscripts.scouting import cumulative_per_ha as C

    out: dict = defaultdict(set)
    for farm in sorted(f for f in farms if f):
        for addr in C.recipients_for_farm(farm):
            out[addr].add(farm)
    return out


def _send_crop(crop, level, claimed: dict, now) -> int:
    """Send the crop's due summary. The weekly / monthly per-ha report goes out on its
    day to each scouted farm's people even when nothing crossed a threshold that week:
    the figures against their thresholds are the report, alerts are only part of it."""
    by_type = {t: events.events_between(crop, t, s, e) for t, (s, e) in claimed.items()}
    by_type = {t: evs for t, evs in by_type.items() if evs}
    start = min(s for s, _ in claimed.values())
    end = max(e for _, e in claimed.values())
    week_day = (end - timedelta(days=1)).date()
    figure_types = [t for t in levels.TYPES if t in FIGURE_TYPES and t in claimed] if level in FIGURE_LEVELS else []
    figures = week_figures(crop, week_day) if figure_types else []
    if not by_type and not figures:
        return 0
    people = partition_by_recipient(by_type)
    by_farm = farm_recipients({f["farm"] for f in figures}) if figures else {}
    ok = enabled_emails(set(people) | set(by_farm))
    reports: dict = {}
    sent = 0
    for addr in sorted(set(people) | set(by_farm)):
        if addr not in ok:
            continue
        mine_evs = people.get(addr) or {}
        sections, farms, company = [], set(), None
        used_figures = False
        mine = {e["farm"] for evs in mine_evs.values() for e in evs if e.get("farm")} | set(by_farm.get(addr) or ())
        for ntype in levels.TYPES:
            evs = mine_evs.get(ntype) or []
            carries_figures = bool(figures) and not used_figures and ntype in FIGURE_TYPES and (
                evs or (addr in by_farm and ntype == figure_types[0]))
            if not evs and not carries_figures:
                continue
            sec = {"type": ntype, "label": levels.TYPES[ntype], "events": [event_item(e) for e in evs], "figures": []}
            farms |= {e["farm"] for e in evs if e.get("farm")}
            company = company or next((e["company"] for e in evs if e.get("company")), None)
            if carries_figures:
                sec["figures"], used_figures = figures, True
                farms |= set(by_farm.get(addr) or ())
                key = frozenset(mine)
                if key not in reports:
                    reports[key] = week_report(crop, week_day, mine)
                if reports[key]:
                    sec["report"] = reports[key]
            sections.append(sec)
        if not sections:
            continue
        if company is None and farms:
            company = frappe.db.get_value("Farm", sorted(farms)[0], "company")
        try:
            _send(addr, crop, level, start, end, sections, farms, company)
            sent += 1
        except Exception:
            frappe.log_error(frappe.get_traceback(), f"notification summary email: {addr} / {crop} / {level}")
    frappe.db.commit()
    return sent


# ── scheduler entries ───────────────────────────────────────────────────────


def run_hourly(now: datetime | None = None) -> list[str]:
    """Frappe ``hourly`` hook."""
    return send_level("hourly", now)


def run_slots(now: datetime | None = None) -> list[str]:
    """Called by the 15-minute dispatcher: daily, weekly and monthly summaries that are due."""
    out = []
    for level in ("daily", "weekly", "monthly"):
        out += send_level(level, now)
    return out


def purge_weekly() -> int:
    """Frappe ``weekly`` hook: drop events past retention."""
    return events.purge_old()
