# Generic weekly trap-scouting report, for any block-grown farm

2026-12-02 · design only, nothing built. Source: the live Server Script "Lokitela Scouting
Weekly Report" (Monday cron, one farm, every constant hardcoded). Goal: the same report
for any farm of a block-grown crop (avocado, coffee, ...) with zero code edits. Data
checked on `kaitet.local`. Live (kaitetv16) was not queried, so live-only facts are marked.

## 1. Findings

### What the script hardcodes, and what the site already knows

| Hardcoded in the script | Already on the site | Verdict |
|---|---|---|
| Farm, matched by the warehouse suffix ` - KL` and the trap prefix `Lokitela` | `Trap.farm` (Link Farm), `Warehouse.custom_farm`, `Warehouse.warehouse_type = Block` (78 Lokitela blocks) | **Derivable.** The farm is a parameter. |
| Block names parsed from trap and warehouse names | `Trap.greenhouse` is a real **Link Warehouse**. All 54 local Lokitela traps link to a `Block` warehouse | **Derivable.** Use the link and drop the parsing. |
| "Plantings" (70 / 65 / 54 ha) | `Section` warehouses `70HA_SECTION`, `65HA_SECTION`, `56HA_SECTION`, `23HA_SECTION` are the blocks' parents. Block areas add up to 69.97 / 63.95 / 56.52 / 22.83 ha | **Derivable.** Planting = the block's parent level. ha = sum of `custom_area_ha`. The planting **year** is not stored anywhere (see the gaps). |
| "Sections" (Kinyoro, Wesa, Dairy...) and block groups ("KN1,2 & W8") | Nothing. Each block's group stays inside one Section warehouse (checked: 0 groups span two), but groups cross name prefixes (B1 & W1, D1 & MI3), so they cannot be parsed | **Genuine new config.** The farm defines it once. |
| Group areas from the sheet | `Warehouse.custom_area_ha` on every block (78 of 78 set) | **Derivable** as the sum of block areas. 8 of the sheet's 39 groups disagree with that sum (A10 3.63 vs 5.45; D5 & 9 3.15 vs 3.81; MI7 & 8 4.27 vs 4.05; MU2 & MI6 4.94 vs 4.79; others under 0.15 ha). The farm must say which figure is right. |
| Pest list, labels, trap types | Pests exist with `scientific_name`. `Trap.type` holds the lure or trap type. Every reading row carries its own `pest` | **Derivable.** Pests = those with trap readings in the window, plus those with a trap threshold. Label = pest name, scientific name and the distinct `Trap.type` values of the traps that caught it. |
| Per-ha thresholds (fruit flies 1.0/ha) | `Pest Filter` (per crop): `cumulative_per_ha_threshold` plus Low/Moderate bands, read by `cumulative_per_ha.per_ha_bands`. Avocado has Ceratitis 3.0, Bactrocera 10.0, FCM 6.0 | **Partly.** These are **visual-scouting** thresholds (Pests Scouting Entry). Trap catches are a different measure, which is why the sheet's 1/ha differs. A trap threshold needs its own field. |
| Fruit-fly KPI tiles | — | Make generic: one tile per "headline" pest per planting. |
| Fake "23 ha · 2018 planting · No scouting recorded" tile | `23HA_SECTION`: 12 blocks, 22.83 ha, 6 traps (`Lokitela - 12 - R17T4` → `BLOCK BLK 12 - KL`), **with readings** locally | **A bug in the script.** Its name parser turns `Lokitela - 12 - ...` into "12" and `BLOCK BLK 12` into "Block 12", which match no group. The real link fixes it. |
| "Caterpillar damage, mosquito bugs and scales: not recorded on the system" | Locally, Pests Scouting Entry on Lokitela blocks has Mosquito Bugs (272 rows), Caterpillars (171) and Scale Insects (167), and Avocado Pest Filter thresholds exist for all three | **Computable, and false locally.** Replace it with a computed "configured pests with no record this week" list. |
| Recipients (7 addresses) and sender | `cumulative_per_ha.recipients_for_farm(farm)`: active Employees of the farm's company holding SCP Spray Plan Creator, SCP General Manager or SCP Farm Manager, or the farm's own `Farm Manager <farm>` role. Locally it resolves 4 people for Lokitela, from both the farm's domain and Upande. `report_sender(company)` picks the sender per company | **Derivable.** Add a small include table for extras (see 3.4). |
| Theme, logo | UFD tokens in `reports/progress_email_v2.py` (`INK`, `PAPER`, `GOLD`, `pill`, `_face_block`), shared by every SCP email. `Company.company_logo` (empty for Kaitet Ltd. locally) | **Derivable.** |
| Week, trend length, cron | `block_weekly_email.last_week_monday`, `cumulative_rules.round_bounds`, `reports/schedule.py` (single 15-minute dispatcher with a per-report cadence JSON on Scouting and Crop Protection Settings) | **Derivable.** Only the trend length is a new setting. |

### Existing code the report should reuse rather than copy

- `reports/block_weekly_email.py` already sends **one Monday email per farm of every block crop**. It shows visual-scouting pests and diseases per ha per block against `Pest Filter` thresholds, attaches the block workbook, uses the UFD theme and `recipients_for_farm`, has `preview_weekly_block_email` and `send_test_weekly_block_email`, and is wired into `schedule.REPORTS["block_weekly"]`. The Lokitela script is the same report for **trap catches**, plus grouping and a trend.
- `reports/block_weekly_report.py`: `_blocks_for_farm`, `_block_areas`, `availability(crop)`, which refuses farms with no Block warehouses, and the XLSX builder. The React page `pages/BlockWeeklyReport.tsx` already previews and test-sends the weekly block email.
- `scouting/cumulative_per_ha.py`: `block_info`, `per_ha_bands`, `round_figures` (visual pests per block per round), `farm_summary`, `recipients_for_farm`, `alerts_enabled`.
- `common/cumulative_rules.py` (pure, testable): `per_ha` (returns None without an area, never divides by zero) and `round_bounds`. `common/threshold_bands.py` for severity bands.
- `common/crop_scope.farms_for_crop(crop)` (Crop Scouted → Farm Filter; Avocado → Lokitela). `C.is_block_crop(crop)`.
- `reports/send_weekly_trap_report.py` is the old, all-farm, rose-centred trap email (navy theme, `TARGET_PESTS` hardcoded). It is not the base for this report. It is a candidate for retirement once this report ships.

### Data facts that change the query

- Scouting Entry has **both** `block` and `greenhouse`. Of the 7,869 local Lokitela entries, 7,867 are filed on `block`. The live script filters `se.greenhouse LIKE '% - KL'`, so it would silently drop readings filed on `block`. Locally, trap entries are filed both ways. **Live check needed.**
- One entry can hold readings from traps in **other blocks**. Locally, `SCE-2026-3458735` is filed on Muhammed 1 and holds a Mlima 1 trap. The trap's own block is the truth. The filed block only matters for the "filed under the wrong block" note.
- Zero-count rows exist (`count = 0`). A serviced trap with nothing in it is distinguishable from a trap nobody visited.

## 2. Proposed design

### 2.1 One view-model, three consumers

A new module, `serverscripts/reports/farm_weekly_report.py`:

```
collect(farm, monday, *, trend_weeks=None, crop=None) -> dict   # pure data, no HTML
render_email(data, test=False) -> str                         # Jinja template
csv_bytes(data) -> bytes                                      # the week's raw readings
send_farm(farm, monday, *, only_to=None, dry_run=False) -> dict
send_weekly_farm_reports(today=None) -> list                  # scheduler entry
@whitelist preview_farm_weekly(farm, week=None) -> {html, data, recipients, readiness}
@whitelist send_test_farm_weekly(farm, week=None) -> dict     # to the signed-in user only
@whitelist readiness(farm) -> {...}                           # the data checklist below
```

`collect()` is the single source of numbers for the email, the React preview and tests. Its pure aggregation (grouping, per-ha, averages, severity, coverage) goes in a frappe-free helper, `common/farm_report_rules.py`, so it runs under plain pytest, like `cumulative_rules.py`.

### 2.2 Where each item comes from

| Item | Source |
|---|---|
| Farm | Parameter. Scheduled: every farm of every block crop (`block_crops()` × `crop_scope.farms_for_crop`) that has Block warehouses **and** is enabled for this report (3.4). |
| Blocks | `Warehouse` where `custom_farm = farm`, `warehouse_type = Block`, `disabled = 0` (`W._blocks_for_farm`). |
| Planting (top level) | Each block's parent warehouse when it is below the Farm node (Section on kaitet, Phase on mutara; no type is hardcoded). Label: `"{planting_year} planting · {ha} ha"` when a year is set, otherwise the parent's name without the company suffix. ha = sum of block areas. No parent level means one planting, the farm. |
| Area label ("Kinyoro") and block group ("KN1,2 & W8") | New `custom_report_area` and `custom_block_group` on the block (3.1). Blocks with no group are their own group (label = block name). Group area = sum of member block areas, never typed. |
| Traps | `Trap` where `farm = farm`. Block = `Trap.greenhouse`. Traps with no block, or with a block outside the farm, are listed under data notes and left out of the per-ha figures. |
| Readings | `Trap Scouting Entry` joined to `Scouting Entry` on `parent`, `date_of_capture` in the window, `trap IN (farm traps)`. Filtered by **trap**, not by a warehouse name pattern. Block = the trap's block. |
| Misfiled | `COALESCE(NULLIF(se.block,''), se.greenhouse) != Trap.greenhouse` gives a data note listing the entry, the trap, the filed block and the trap's block. |
| Pests | Union of (a) pests with readings in the window or the trend window and (b) Avocado `Pest Filter` rows with a trap threshold set. Label = pest name, then `scientific_name` in muted text, then the distinct `Trap.type` values of the traps that recorded it. Order: threshold set first, then total catch. |
| Thresholds | `Pest Filter` for (crop, pest), using the new trap fields (3.2). None means "ungraded": the cell shows the figure with no colour, as the script does today. Severity reuses `threshold_bands` (High = over the line; Moderate = at least half of it and above 0, or the configured Moderate band). |
| Figure per group | `sum(counts of serviced traps in the group) / group area` when the unit is Per Hectare. Per Trap per Day (FTD) is `sum / (serviced traps × days)`. None when no trap in the group was serviced. Area-less groups fall back to per trap (2.5). |
| Area-label and planting averages | **Area-weighted** (total catch / total area of the serviced groups), not the script's mean-of-means. The script's version over-weights small groups. This changes the numbers slightly, so confirm it (see the gaps). |
| KPI tiles | One per planting × headline pest (new `trap_headline` check): worst group against the threshold, and how many groups are over it. With no headline pests: the two pests with the highest total catch that have a threshold. |
| Comments | Generated per planting × pest: above or below the threshold, n of m groups above, the worst group. This is the script's logic, kept. |
| Visual-scouting section | Reuse `C.round_figures(crop, blocks, monday, sunday)` and `C.farm_summary`. This also yields the computed "configured pests with no record this week" list that replaces the hardcoded "not captured" note. |
| Trend | `trend_weeks` ISO weeks back (setting, default 10). Planting × pest × week, plus "groups with a serviced trap" coverage per week. |
| Coverage | Three different facts, listed separately: **groups with no trap** (not monitored), **traps not serviced this week** (trap exists, no reading row), and **blocks with no area** (no per-ha figure possible). |
| Header, subject, footer | `"{farm} {crop} · Week {w} scouting results"` with dates from `monday`. Footer names the sources (Trap Scouting Entry, Block areas, Pest Filter thresholds). |
| Logo | `Company.company_logo` of `Farm.company`, then the Upande logo. Theme: the shared UFD tokens and helpers from `progress_email_v2`. |
| Recipients | `C.recipients_for_farm(farm)` plus the include rows in 3.4, deduplicated. Nothing hardcoded. |
| Sender | `report_sender(Farm.company)`. |
| CSV | Week's raw rows: date, entry, scout, trap, trap type, trap block, filed block, group, pest, count. |

### 2.3 Template

The template lives at `upande_scp/templates/emails/farm_weekly_report.html` and is rendered with `frappe.render_template(path, {"d": data, "t": tokens})`. A macros file holds `tile`, `pill`, `sev_cell` and `section_table`. UFD constraints apply: ink and paper, gold, Poppins with web-safe fallbacks, no emoji, no side strips, inline styles only (Gmail). This is the first Jinja email in SCP; the others build HTML strings in Python. The tokens stay in `progress_email_v2`, so both paths share one palette.

### 2.4 Scheduling and per-farm control

- Add `"farm_weekly"` to `schedule.REPORTS` (default Weekly, Monday 07:00 EAT, `today: True`) running `send_weekly_farm_reports`. The GM edits the cadence in the existing Weekly Emails settings card. No cron in hooks.
- **Per-farm schedule:** `schedule.py` stores last-sent per report key, so a per-farm override needs its own key. The dispatcher expands `farm_weekly` into `farm_weekly:<farm>` keys for farms that have an override row (3.4). Other farms follow the base row. Last-sent and the lock are per key, so one farm failing or re-sending never blocks another.
- **Dry run** = `preview_farm_weekly`. It is never sent, and it returns the HTML, the resolved recipients and the readiness checklist.

### 2.5 Degradation (no farm ever crashes the run; each failure is logged per farm)

| The farm lacks | Behaviour |
|---|---|
| Block warehouses | Skipped. `readiness` says "no Block warehouses" (the `availability()` rule). |
| Traps | Trap section replaced by one line, "No traps registered for {farm}". The visual section still sends. If the farm has neither traps nor visual entries that week, no email is sent. |
| A trap's block link | Listed under "Traps not linked to a block". Their readings appear in the CSV and in a farm-level total only. |
| Block areas | That group shows **catch per serviced trap** with a "no area" mark, never per ha. It is listed in coverage. |
| Plantings or parent level | One planting = the farm. No year means a name label. |
| Groups | One row per block. |
| Trap thresholds | Cells ungraded, no KPI severity, "no threshold set" noted once. |
| Recipients | Not sent, and an Error Log entry is written. The preview shows "0 recipients". |
| Crop alerts paused (`cumulative_alert_paused`) | Respected, as in `block_weekly_email`. |

### 2.6 React (Reports → the existing `BlockWeeklyReport.tsx`)

Add a "Weekly farm report" card next to the existing weekly-block-email preview. It has a PlacePicker (farm), a WeekPicker (default last ISO week), and the email rendered in a sandboxed `<iframe srcDoc>`. Below that: the resolved recipient **names and roles** (not raw addresses), "Send test to me", and the readiness checklist (blocks without area, traps without block, groups that span two plantings, pests seen with no threshold, missing planting years), each with a link to the record. Gate: SCP General Manager or System Manager (`_may_trigger`). Pills follow the filter-row standard.

### 2.7 Relation to the existing weekly block email

Both go out on Monday mornings to the same people. **Recommendation:** after one parallel cycle, the farm report **replaces** `block_weekly`, because it carries the visual section, and `block_weekly` is switched off in the schedule rather than deleted. Merging them cuts one email per farm per week. Decide before rollout (see the gaps).

## 3. Config and data model changes

All are custom fields or doctypes owned by `upande_scp` (fixtures with `module` set, so fresh sites get them), and readers guard with `has_column`.

### 3.1 Warehouse (Block level, entered once per farm)
- `custom_report_area` (Data): the area label, e.g. "Kinyoro".
- `custom_block_group` (Data): the group label, e.g. "KN1,2 & W8". Blocks with the same label on the same farm form one group. The report flags a group that spans two plantings.
- `custom_planting_year` (Int): set on the Section (planting) warehouse. A block inherits from its nearest ancestor and may override it (for replants). When `upande_production` Production Crop Cycles are kept for the farm (0 locally), `planting_date` takes precedence.

These are fields rather than a Block Group doctype or new Warehouse levels. Inserting warehouse levels would move blocks in the stock, cost-centre and picker tree. Labels on the block can be edited with Data Import "Update" from one sheet of about 78 rows.

### 3.2 Pest Filter (per crop)
- `trap_threshold` (Float, 0 = ungraded) and `trap_threshold_moderate` (Float, optional band).
- `trap_threshold_unit` (Select: Per Hectare per Week | Per Trap per Week | Per Trap per Day). The default, Per Hectare per Week, keeps today's maths.
- `trap_headline` (Check): show as a KPI tile.

These are kept apart from `cumulative_per_ha_threshold` because a trap catch and a visual count are different measures.

### 3.3 Scouting and Crop Protection Settings
- `farm_report_trend_weeks` (Int, default 10).
- The `report_email_schedule` JSON gains the `farm_weekly` row and optional `farm_weekly:<farm>` rows (2.4).

### 3.4 New child table "SCP Farm Report Subscription" on Scouting and Crop Protection Settings
Fields: `report` (Select: farm_weekly, ...), `farm` (Link Farm, blank = all), `enabled` (Check), `include_role` (Link Role), `include_user` (Link User), `own_schedule` (Check; when set, the dispatcher creates `farm_weekly:<farm>`).

The default needs no rows: every farm of a block crop gets the report, sent to `recipients_for_farm`. Rows only opt a farm out or add recipients. For example, Upande support staff who are not Employees of the farm's company can be added by a role such as `SCP IT`, or by user.

## 4. Migration from the live Server Script

1. **Build** the module, template, rules and tests on kaitet. Parity test: a fixture that copies the script's Lokitela groups. Expected per-group figures for one week are computed by the script's own formulas, with the mean-of-means toggle used only for this comparison.
2. **One-time data entry on the farm** (live, by the GM or Upande, in a reviewed Data Import):
   - `custom_report_area` and `custom_block_group` on the 66 grouped blocks, plus the 12 `23HA_SECTION` blocks (which the script never reported). A generator can write the import CSV once from the script's `PLANTINGS`, so nobody retypes it. The generator is a one-off, not app code.
   - Resolve the 8 group-area disagreements: correct `custom_area_ha` on the blocks, or accept the warehouse figures.
   - `custom_planting_year` on the four Section warehouses (2022 / 2023 / 2024, and 2018 for 23 ha, per the script).
   - Trap thresholds on the Avocado Pest Filter: Ceratitis and Bactrocera at 1.0 per ha per week (the sheet's figures), `trap_headline` on both, and FCM, Spodoptera and Duponchelia left ungraded or set if the agronomist has figures.
   - Check that every live Lokitela trap has `greenhouse` set. 148 traps on live, 140 positioned. The readiness panel lists any that are not.
   - Make sure the people in the script's list hold the recipient roles, or add them through 3.4.
3. **Deploy** and run `preview_farm_weekly("Lokitela")` for last week next to the Server Script's `DRY_RUN = True` output. The expected differences are the 23 ha planting now reported, block-filed entries now counted, area-weighted averages and computed areas. Explain each difference.
4. **Parallel week:** enable `farm_weekly` for Lokitela only (3.4), sending to the GM, while the Server Script still sends.
5. **Cut over:** disable the Server Script (keep it disabled for one cycle, then delete it), enable for all farms, and decide whether `block_weekly` is retired (2.7).
6. Later, after a second farm (Endebess or Saboti for coffee, mutara for avocado) gets its Block typing and labels, it starts receiving the report with no code change.

## 5. Gaps, risks, questions

**Data missing on the site**
- Planting years: not stored anywhere. Production Crop Cycle has 0 rows.
- Area labels and block groups: not stored anywhere.
- Trap thresholds: no field exists. The visual thresholds (Ceratitis 3.0, Bactrocera 10.0, FCM 6.0 per ha) differ from the sheet's 1.0, so they must not be reused silently.
- Company logo is empty for Kaitet Ltd.
- `Trap` has no crop. On a mixed farm (mutara: avocado plus vegetables) a trap's crop must come from its block's crop (`Warehouse.custom_crop` on mutara, which kaitet does not have). Until then the report runs per farm, with the crop taken from the farm's block crop.
- Local data is thin and partly synthetic: 54 traps and 39 trap rows locally, against 148 traps on live. Coffee pests (Antestia, Berry Moth) are recorded on Lokitela avocado blocks, which looks like seed data. Validate against live before trusting the parity check.

**Risks**
- **Live query mismatch.** The script reads `se.greenhouse` only. If live trap entries are filed on `block`, today's emails under-report. The new design is immune because it filters by trap, but its numbers will differ from the old emails.
- **Averaging change.** Area-weighted averages replace the mean of group means, so headline numbers move. Get sign-off, or keep the old mode behind a setting.
- **Unit semantics.** Fruit-fly trapping is usually judged per trap per day (FTD), not per ha. The unit select covers both; the agronomist must pick.
- **Overlapping emails.** Running this next to `block_weekly` doubles the Monday emails. Pick one (2.7).
- **Free-text group labels** can be mistyped. Readiness flags groups of one block that look like typos, and groups that span plantings.
- **Recipient widening.** The role roster may differ from the script's 7 addresses. Show it in the preview before cut-over.

**Questions for the user**
1. Which area is right for the 8 disagreeing groups: the warehouse figure or the sheet?
2. Trap threshold unit: per ha per week (the sheet) or FTD?
3. Should the farm report replace the weekly block email for avocado farms?
4. Is the 23 ha (2018) planting in scope now that its readings are visible?
5. Which Upande staff should get every farm's report: a role (3.4), or per farm?
