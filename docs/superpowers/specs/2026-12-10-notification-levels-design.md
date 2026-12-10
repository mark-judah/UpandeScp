# Notification levels per crop: Instant, Hourly, Daily, Weekly, Monthly

Date: 2026-12-10 · Status: approved by the user 2026-12-10 (building)

## Why

SCP sends email "all the time". Live Kaitet, 8–10 Dec 2026: about 68 "Sprayed: <GH>",
29 "Condensation risk", 6 "pest photographed", 3 "Safe to re-enter", plus
photo and per-ha alerts, each one email per event, from seven separate senders
on their own clocks (5 min, 10 min, hourly, on save). Recipients cannot choose how often.
The live mailbox sits close to the free-Gmail cap, so every extra email counts.

The user wants:

- each crop to have its own notification settings;
- for each notification type, the levels a manager ticks: **Instant**, **Hourly**,
  **Daily** (time), **Weekly** (weekday + time), **Monthly** (day of month + time);
- each level to roll up the one below it: hourly holds the instants of that hour,
  daily holds the day, weekly the week, monthly the month;
- channels grouped as **Email / Text / WhatsApp**;
- the photo email that goes out the moment a scout records something to stop.

## Goals

- One settings grid per crop: rows = notification types, columns = levels, plus a
  channel choice per row.
- Every event that today sends an instant email is recorded once in an event log,
  whether or not anything is sent at that moment.
- Hourly/Daily/Weekly/Monthly emails are built from the log for their period, so
  a higher level is complete even when lower levels are off.
- Nothing is sent twice, and a missed tick or a restart still sends late within a grace window.
- Defaults after deploy keep today's behaviour for the two notices that must stay
  instant, and stop the rest from going out one by one (see Defaults).

## Non-goals

- Sending SMS or WhatsApp. No provider is connected. The channel columns exist and
  are shown as "not connected yet"; only Email sends.
- Per-person preferences. Settings are per crop and apply to everyone who already
  receives that notification today (recipient rules are unchanged).
- Moving the existing scheduled **reports** (daily scouting, weekly trap, coverage,
  block weekly, spray records, scout weekly, FCM) into this. They already have their own
  schedule in `reports/schedule.py` and stay there.
- The HR emails (work anniversary, leave approval). They are not SCP's.

## Anti-goals

- A digest that loses events because a lower level was switched off.
- More email than today on any day under the default settings.
- A daily/weekly/monthly send at Indian time. Kaitet's site time zone is
  Asia/Kolkata; the farms run on Africa/Nairobi (EAT).

## Approaches considered

1. **Event log; each level reads the log for its period** (picked). Senders
   write one row per event; Instant sends straight away if ticked; each summary
   level queries the log for its own window. Complete at every level and
   independent of which levels are ticked, and it gives an audit trail of what was notified.
2. **Each level built from the level below's summaries.** Hourly built from the
   instants, daily from the hourlies… Breaks when a lower level is off, and
   double-handles content. Rejected.
3. **Frappe Notification / Email Digest.** Notification sends one email per
   event and cannot aggregate. Email Digest is per company with fixed accounting
   content. Neither aggregates per crop. Rejected.

Picked: 1, with settings per crop for everyone (user, 2026-12-10).

## Notification types (the rows)

The seven instant senders that exist today, each becoming one type:

| Key | Today | Where | Crop from |
|---|---|---|---|
| `sprayed` | "Sprayed: <GH>", at spray end | `spray_plan_creator/reentry.py` `notify_sprayed` | houses of the Work Order |
| `reentry_cleared` | "Safe to re-enter", cron 10 min | `reentry.py` `notify_cleared` | same |
| `condensation` | "Condensation risk", hourly | `common/condensation.py` `hourly` | the house/block |
| `pest_photo` | "<pest> photographed", cron 5 min, with photos | `scouting/pest_mail.py` `notify_observation_photos` | the Scouting Entry |
| `unidentified_photo` | "Unidentified pest photo", on upload | `mobile/pest_image.py` ~243 | the Scouting Entry |
| `per_ha_alert` | cumulative per-ha over threshold, on entry save | `scouting/cumulative_per_ha.py` `send_alert` | the block |
| `lab_confirmation` | verification request | `pest_mail.py` `send_verification_request` | the Scouting Entry |

The existing 17:00 **alert digest** (`scouting/alert_digest.py`) is already a daily
roll-up of threshold alerts. It becomes the `threshold_alert` type with Daily 17:00
ticked by default. Events are recorded where an alert is raised or escalated
(`thresholds_check._notify`, which already decides who would be told). The digest sender
then moves onto the shared summary machinery with the same recipients and content, so its
fixed 17:00 (`DIGEST_HOUR`, not a setting today) becomes editable like the rest. This
is the last task in the plan (call).

## Levels (the columns)

| Level | Setting | Clock |
|---|---|---|
| Instant | on/off | when the event happens |
| Hourly | on/off | Frappe `hourly` scheduler; window = since the last hourly send, claimed under the same lock as the dispatcher |
| Daily | on/off + time | 15-min dispatcher, EAT; window = since the last daily send |
| Weekly | on/off + weekday + time | same; window = since the last weekly send |
| Monthly | on/off + day of month (1–28, or "last") + time | same; window = since the last monthly send |

Windows run "since the last send of this level for this crop × type" (stored), with the
first send looking back one period. A level changed mid-period therefore neither drops
nor repeats events.

"Monthly consolidates weekly…": each summary shows the counts and the list of events
for its window, grouped by farm → house/block. Daily lists every event; weekly and
monthly lead with totals per farm and type and list the events below, capped (call:
first 200 rows, then "and N more, see SCP").

## Channels

Per crop × type row: Email ☑, Text ☐, WhatsApp ☐. Text and WhatsApp are shown
disabled with "not connected yet". The log records the channel set, so connecting a
provider later only adds a sender.

**Crop** (call): settings are per individual crop (Roses, Avocado, Coffee…), not per
sidebar crop group; a group's settings page shows one grid per crop in it. An event
belongs to one crop. A Work Order spraying houses of two crops records one event per crop.

**Already sent** (user, 2026-12-10): summaries include events that already went out
instantly, marked "already sent", so every daily/weekly/monthly email is the complete
record of its window.

**Thresholds are weekly** (user, 2026-12-10): every threshold is a weekly figure (for
avocado, the cumulative count over the block's area, per ha, for the ISO week). So
`per_ha_alert` and `threshold_alert` default to **Weekly** (Monday 07:00, the week just
finished), and their weekly summary shows each block's figure for the week against its
threshold (above / near / below), not just a list of crossings.

**Email layout** (user, 2026-12-10): follow the sample "Weekly Scouting Digest" at
`/mnt/data/code/frappe16-mutara/apps/upande_production/Trash/index.html`: eyebrow +
title + sub line, uppercase section headings with a hairline, cards with key/value rows,
status pills (above `#c2412d` on `#fbe4de`, near `#b7791f` on `#fdf0d6`, below `#2f7d55`
on `#dff1e6`, none grey), tabular figures. Email clients ignore CSS variables, media
queries and `<select>`: inline the colours, use tables for layout, drop the dark mode and the pickers.

## Data model

**`SCP Notification Event`** (new doctype, not submittable, read-only in desk):
`crop`, `farm`, `company`, `notification_type`, `occurred_at` (EAT, Datetime),
`title` (one line), `place` (house/block label), `ref_doctype`, `ref_name`,
`payload` (JSON: whatever the summary needs, e.g. products, re-entry time, count, per-ha),
`recipients` (JSON list resolved at event time, so summaries go to the people the
instant would have reached), `instant_sent` (check). Index on
(`crop`, `notification_type`, `occurred_at`). Photos are not copied; the summary
links to the Scouting Entry.

**Settings**: a child table `notification_levels` on "Scouting and Crop Protection
Settings", one row per crop × type: `crop`, `notification_type`, `instant`,
`hourly`, `daily`, `daily_time`, `weekly`, `weekly_day`, `weekly_time`, `monthly`,
`monthly_day`, `monthly_time`, `email`, `text`, `whatsapp`. Plus a hidden JSON
`notification_last_sent` keyed `crop|type|level`, used the same way as
`report_email_last_sent`.

A crop with no row uses the defaults below (no rows need seeding).

**Recipients** (call): the summary goes to the list stored on the event (the people the
instant would have reached), minus users disabled since. Nobody is added later.

## Flow

1. **Record.** Each of the seven senders calls one helper,
   `notify.record(type, crop, farm, ..., recipients, payload, send_instant=callable)`.
   The helper writes the event row and, if Instant is ticked for that crop × type,
   calls the existing send function (unchanged content), then sets `instant_sent`.
   Senders keep their own idempotency flags (`custom_reentry_notified`, photo
   `notice`, the per-ha week marker), so an event is recorded once.
2. **Hourly.** A new `hourly` hook entry sends, per crop × type with Hourly ticked,
   one email per recipient for the events in the previous hour. No events, no email.
3. **Daily/Weekly/Monthly.** Registered with the 15-min dispatcher in
   `reports/schedule.py`: reuse its `is_due`, GRACE (2 h) and lock, claim and commit
   before sending, keyed by `crop|type|level`.
4. **One email per person.** When several types are due for the same person at the
   same level and time, they go in one email with a section per type (call: group per
   crop; a person on two crops gets two emails).

**Failures** (call, matching the reports dispatcher): a summary slot is claimed and
committed before sending; a send that fails is logged and that slot is not retried, so a
failure never causes a double send. An instant send that fails leaves `instant_sent`
at 0 and logs the error; the event still appears in the summaries.

## Defaults (what happens on deploy)

| Type | Instant | Hourly | Daily | Weekly | Monthly |
|---|---|---|---|---|---|
| reentry_cleared | ☑ | | | | |
| lab_confirmation | ☑ | | | | |
| sprayed | | | ☑ 18:00 | | |
| condensation | | ☑ | | | |
| pest_photo | | | ☑ 17:00 | | |
| unidentified_photo | | | ☑ 17:00 | | |
| per_ha_alert | | | | ☑ Mon 07:00 | |
| threshold_alert | | | | ☑ Mon 07:00 | |

Email only. The user said the instant photo email is not needed, so `pest_photo`
instant is off.

## UI

A "Notifications" tab in the SCP app's settings for each crop (`#/<crop>/settings`,
manager roles only): a grid of types × levels with checkboxes, time/day pickers
next to the ticked boxes, and channel pills on the right. Uses the existing
FilterSelect pill and form controls; no coloured side strips. Saved through one
whitelisted endpoint that validates times, weekdays and days of month.

## Retention

Events older than 400 days are deleted by a weekly job (call: keeps a full year for
monthly comparisons). The log is a record of notices, not the spray record: Work
Orders, Scouting Entries and re-entry times stay where they are and are not deleted.

## Testing

- Pure: windows for each level (`since last send`, first-send lookback), due checks
  reuse `is_due` tests, default resolution when a crop has no row.
- Bench tests: record() writes one row and sends instant only when ticked; hourly
  sends one email per person and none when empty; a daily claimed slot isn't resent on a second run;
  a switched-off lower level doesn't remove events from a higher one.
- Each of the seven senders: a test that it records the event with crop, farm and
  recipients.

## Left to the builder

- Exact summary email layout (follow the existing report email style in
  `reports/`).
- Where the crop of each event is resolved (helper per ref doctype is fine).
- Whether the alert-digest move is its own task (recommended: last).
