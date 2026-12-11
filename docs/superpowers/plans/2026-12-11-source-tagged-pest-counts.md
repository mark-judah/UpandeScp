# Source-tagged pest counts (trap vs tree) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Block-crop per-ha figures, alerts and the weekly email count trap catches and tree observations as separate, labelled sources, plus a combined total.

**Architecture:** A new `scouting/trap_per_ha.py` turns trap readings into per-ha figures (catch of the trap type's own pest ÷ the area the trap covers). `cumulative_per_ha.round_figures` stays the tree source. `notify/digest` merges both into the existing week-report model with source-suffixed observation labels (`· traps`, `· trees`, `· total`), so the email renderer's tiles, comments, tables and trend work unchanged. Trap alerts reuse the Cumulative Pest Alert path with a `source` in the dedupe key.

**Tech Stack:** Frappe v16 (Python 3.14), MariaDB, `bench run-tests`.

**Spec:** `docs/superpowers/specs/2026-12-11-source-tagged-pest-counts-design.md`

## Global Constraints

- Each source is judged against its own threshold; the combined total is shown, never alerted on (user decision 2026-12-11).
- No hard-coded pest or trap-type names in code: the trap-type → pest map is a settings table.
- A trap type with no map row counts every pest recorded on it (back-compat for other sites).
- Existing tree behaviour, labels and alert keys are unchanged when a site has no trap readings.
- Tree threshold = existing `cumulative_per_ha_threshold`; trap threshold = new `trap_per_ha_threshold` on Pest Filter.

## Review Focus

1. A trap that covers a block with no area: the trap figure uses the areas it has; all-zero area → per_ha None, never a divide-by-zero.
2. Two traps of the same type covering the same block: the block shows the worst trap figure, not a sum.
3. A reading of an off-target pest (Fruit fly on a Femtrack lure): not counted, reported as off-target in data notes.
4. A site with no trap readings and no map rows: email and alerts byte-identical in labels to today (no `· trees` suffix).
5. Trap entry filed with `greenhouse` = a Block warehouse and no `block`: still found and still triggers the trap alert recompute.

---

### Task 1: Schema — trap coverage, trap-type map, trap threshold, alert source

**Files:**
- Create: `upande_scp/upande_scp/doctype/trap_covered_block/{__init__.py,trap_covered_block.json,trap_covered_block.py}` (istable; field `block` Link Warehouse, reqd)
- Create: `upande_scp/upande_scp/doctype/scp_trap_type_pest/{__init__.py,scp_trap_type_pest.json,scp_trap_type_pest.py}` (istable; `trap_type` Data reqd, `pest` Link Pest reqd)
- Modify: `trap.json` — Table `covers_blocks` (Trap Covered Block), label "Also covers blocks"
- Modify: `scouting_and_crop_protection_settings.json` — Table `trap_type_pests` (SCP Trap Type Pest), label "Pest each trap type counts", in the per-ha section
- Modify: `pest_filter.json` — Float `trap_per_ha_threshold`, label "Trap threshold per ha", after `cumulative_per_ha_threshold`
- Modify: `cumulative_pest_alert.json` — Select `source` (`tree`\n`trap`, default `tree`)
- Modify: `common/cumulative_rules.py` — `alert_key(block, kind, observation, round_start, source="tree") -> str`; `source="tree"` returns exactly today's key.

- [ ] Step 1: test in `tests/test_cumulative_per_ha.py::TestAlertKey`: `alert_key(b,k,o,d) == alert_key(b,k,o,d,"tree")` and `!= alert_key(b,k,o,d,"trap")`.
- [ ] Step 2: run, expect FAIL (unexpected arg).
- [ ] Step 3: implement (append `|trap` to the hashed raw string only for non-tree); add the JSON doctypes/fields.
- [ ] Step 4: `bench --site kaitet.local migrate` then the test → PASS.
- [ ] Step 5: commit.

### Task 2: Trap figures (`scouting/trap_per_ha.py`)

**Interfaces — Produces:**
- `trap_pest_map() -> dict[str, set[str]]` — settings rows, `{trap_type: {pest}}`.
- `counts_for(trap_type: str, pest: str, pest_map: dict) -> bool` — pure; True when the type has no row or the pest is in its set.
- `coverage(traps: list[dict], areas: dict[str, float | None]) -> dict[str, dict]` — pure; `traps` rows `{name, greenhouse, covers: [block]}` → `{trap: {"blocks": [own block first, then covers, deduped], "area_ha": sum of known areas or None}}`.
- `trap_figures(crop: str, blocks: list[str], start, end) -> tuple[dict[str, list[dict]], int]` — `({block: [figure]}, off_target_readings)`. Figure keys match `round_figures` plus `"source": "trap"`, `"trap": name`, `"trap_blocks": [...]`; `threshold_per_ha` = Pest Filter `trap_per_ha_threshold` (0 when unset); per block keep the worst figure per observation (Review Focus 2).

Query: traps whose `greenhouse` is in `blocks` or whose `covers_blocks` intersect them; readings from `Trap Scouting Entry` joined to `Scouting Entry` by `date_of_capture` in the round, linked by `t.trap` (not by the entry's block/greenhouse — Review Focus 5).

- [ ] Step 1: tests `tests/test_trap_per_ha.py` — pure: `counts_for("Ceratitis", "FCM", {"Ceratitis": {"Fruit fly (Ceratitis)"}}) is False`; unmapped type → True; `coverage([{name:"T",greenhouse:"D6",covers:["D7","D8","D6"]}], {"D6":1.46,"D7":1.19,"D8":0.91})["T"] == {"blocks":["D6","D7","D8"],"area_ha":3.56}`; all-None areas → `area_ha` None. Site (rolled back): one trap in D6 covering D7, D8 with 4 Bactocera and 2 FCM on a Bactrocera-mapped trap → each of D6/D7/D8 gets Bactocera per_ha `1.12`, source `trap`; off_target == 2.
- [ ] Step 2: run → FAIL (module missing).
- [ ] Step 3: implement.
- [ ] Step 4: run → PASS.
- [ ] Step 5: commit.

### Task 3: Trap alerts

**Files:** `scouting/cumulative_per_ha.py`

- `evaluate_block(block, day=None)` also loops `trap_figures(crop, [block], start, end)[0][block]`, calling `send_alert(fig)` with the fig's `source`.
- `send_alert` / `_alerted` pass `fig.get("source", "tree")` to `alert_key` and store `source` on the alert; the event title gets ` (traps)` for trap figures.
- `on_scouting_entry`: when the entry has Trap Scouting Entry rows, enqueue `evaluate_block` for every block the recorded traps cover (own + covers), even when `greenhouse` is set; tree path unchanged.

- [ ] Step 1: tests in `test_cumulative_per_ha.py`: a trap figure over its trap threshold sends one alert with `source == "trap"`; a second evaluate the same round sends none; a tree figure for the same block/obs still alerts separately.
- [ ] Step 2–4: fail, implement, pass.
- [ ] Step 5: commit.

### Task 4: Weekly report and digest carry both sources

**Files:** `notify/digest.py`, `scouting/trap_per_ha.py`

- `trap_per_ha.tag_sources(tree: dict, trap: dict) -> dict[str, list[dict]]` — pure, per block: trap figures relabelled `"<obs> · traps"`; tree figures relabelled `"<obs> · trees"` only when that observation also has trap figures anywhere in `trap`; for each block × observation having both, add `"<obs> · total"` (per_ha = sum of the two per-ha values, threshold 0). Labels unchanged when `trap` is empty (Review Focus 4).
- `week_figures` and every week of `week_report` use `tag_sources(round_figures(...), trap_figures(...)[0])`; `week_report` adds `"off_target": int` for the current week.
- `notify/email.py::_quality`: when `report.get("off_target")`, add the note "N trap readings were of a pest the trap is not set for; they are not counted."

- [ ] Step 1: tests — `tests/test_trap_per_ha.py::TestTagSources` (three labels, total = sum, empty trap ⇒ identical input); `test_notify_email.py`: a report with `off_target=3` renders "3 trap readings".
- [ ] Step 2–4: fail, implement, pass; also rerun `test_notify_levels`, `test_notify_email`, `test_cumulative_per_ha`.
- [ ] Step 5: commit.

### Task 5: Live data steps (after deploy; scripts in scratchpad, run via System Console)

- Seed `trap_type_pests` for Kaitet: Bactrocera → Fruit fly (Bactocera); Ceratitis → Fruit fly (Ceratitis); Crytrack Lure → FCM; Femtrack Lure → Caterpillars, Loopers.
- Seed `covers_blocks` for the 42 "<group> - McPhail …" traps from their group label (e.g. "Dairy 6, 7 & 8" → DAIRY BLK 7, 8).
- Move Lokitela fruit fly 1.0: `trap_per_ha_threshold = 1.0`, `cumulative_per_ha_threshold = 0` (tree, per user decision).
- Verify: preview the week 50 report on live data; DAIRY BLK 8 Bactocera traps figure equals the group catch ÷ 3.56 ha.
