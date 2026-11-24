# Hexa → Triad and Farm Structure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the coffee "Band" unit with "Hexa" (6 triads per hexa) across core, SCP, the mapping tool and the Scout app, and add a Farm Structure mind-map page.

**Architecture:** `Bed` (upande_core) gains `unit_type = "Hexa"`; Triads hang only off Hexas, Trees only off Rows; a warehouse holds one unit kind. SCP's Field Unit Automation imports Hexa layouts from the mapping tool's export and switches on the farm's structure levels itself. A new cached endpoint walks the warehouse tree and a React page draws it two ways (type paths, real-node tree).

**Tech Stack:** Frappe v16 / Python (bench `run-tests`), React + TS + vitest (SCP frontend, mapping tool), React Native + jest (Scout app).

**Spec:** `docs/superpowers/specs/2026-11-24-hexa-triad-and-farm-structure-design.md`

## Global Constraints

- Site: `kaitet.local` only (`bench --site kaitet.local …`). Never the Kaitet MCP. Never restart MariaDB/supervisor/web; the user restarts.
- Commits: no `Co-Authored-By` trailer. Each repo commits separately (upande_core, upande_scp, Scout RN ×2). The mapping tool has no git — edit in place.
- Unit names: Hexa = `"{block} - Hexa {n}"` (core Bed autoname `{greenhouse} - {unit_type} {bed}`); Triad = `"{hexa} - Triad {t}"`.
- Triad number `t` ∈ 1..6. Order is the mapping tool's existing `tri` (k+1 for vertex angle 30°+60°·k: 1 = top-right, counter-clockwise). Edge hexas may hold fewer than 6.
- Unit kinds: `Bed` (Greenhouse → Zone), `Row` (Block → Orchard Tree), `Hexa` (Block → Triad). The word "Band" for a coffee unit disappears; threshold "bands" (Low/Moderate/High) are unrelated and stay.
- Crop → allowed kinds: Rose `{Bed}`, Avocado `{Row, Hexa}`, Coffee `{Row, Hexa}`.
- Structure page cache: 10 minutes, per farm, plus a Refresh button. No doc-event hooks.

## Review Focus

1. A block that already holds Rows receiving a Hexa import (and vice versa) → every unit refused with the "laid out as …" message, nothing half-created. Test in Task 1 and Task 2.
2. A triad feature with `child_id` 0, 7 or missing → counted as skipped with a reason, run continues. Test in Task 2.
3. A farm with no structure levels set (every kaitet farm) importing Hexas → import succeeds and the summary names the levels it switched on. Test in Task 2.
4. A warehouse with blank `warehouse_type`, or a farm whose farm warehouse is missing → structure endpoint returns "(no type)" nodes flagged / an empty tree, never a 500. Test in Task 4.
5. A rotated grid in the mapping tool → hexa numbers still run north→south then along the chosen direction, contiguous from 1, `child_id` = `tri`. Test in Task 6.

---

### Task 1: Core — Hexa unit type and its rules (upande_core)

**Files:**
- Modify: `apps/upande_core/upande_core/upande_core/doctype/bed/bed.json` (`unit_type` options `Bed\nRow\nHexa`)
- Modify: `apps/upande_core/upande_core/upande_core/doctype/bed/bed.py`, `.../orchard_tree/orchard_tree.py`, `.../triad/triad.py` (replace the uncommitted `ROW_LIKE_UNIT_TYPES` diff)
- Test: `apps/upande_core/upande_core/upande_core/doctype/triad/test_triad.py` (create)

**Interfaces:**
- Produces: `upande_core.upande_core.doctype.bed.bed.BLOCK_UNIT_TYPES = ("Row", "Hexa")`; `UNIT_LEVELS = {"Bed": ("Has Greenhouses", "Has Beds", "Has Zones"), "Row": ("Has Blocks", "Has Rows", "Has Orchard Trees"), "Hexa": ("Has Blocks", "Has Triads")}` (exported for Task 2).

- [ ] **Step 1: First commit the unrelated `it_workspace.py` hunk on its own** — `git -C apps/upande_core add upande_core/it_workspace.py && git commit -m "Save desktop icon with ignore_links (archived Workspace Sidebar link)"`.
- [ ] **Step 2: Write failing tests** in `test_triad.py` (`FrappeTestCase`, own `_Test Core Units Farm` with all levels, a Block and a Greenhouse warehouse, cleanup by name prefix):
  - `test_hexa_sits_on_a_block` — insert Bed `unit_type="Hexa"` on the block → name endswith `" - Hexa 1"`, `section` is None.
  - `test_hexa_refused_on_greenhouse` — `assertRaises(frappe.ValidationError)`.
  - `test_triad_on_hexa_numbers_1_to_6` — triads 1..6 insert; triad 0 and 7 raise `ValidationError`.
  - `test_triad_refused_on_row` and `test_tree_refused_on_hexa` — both raise.
  - `test_block_holds_one_kind` — Row 1 on block, then Hexa 1 on same block raises with message containing `"laid out as Row"`.
- [ ] **Step 3: Run** `bench --site kaitet.local run-tests --module upande_core.upande_core.doctype.triad.test_triad` → FAIL (Hexa not an option).
- [ ] **Step 4: Implement.** `bed.py`: Hexa validates `validate_structure_level(greenhouse, "Has Triads", "Block")`, Row keeps `"Has Rows"`, Bed keeps `"Has Beds"`/Greenhouse; `assign_section` clears for `BLOCK_UNIT_TYPES`; new `validate_one_kind()` — if another Bed on `self.greenhouse` has a different `unit_type`, throw `_("{0} is laid out as {1}. Delete those before adding {2}s.")`. `orchard_tree.py`: only `Row`. `triad.py`: only `Hexa`; `1 <= triad <= 6` else throw.
- [ ] **Step 5: Run tests** → PASS. Also run `bench --site kaitet.local migrate` → no errors; `select options from tabDocField where parent='Bed' and fieldname='unit_type'` shows `Bed\nRow\nHexa`.
- [ ] **Step 6: Commit** (upande_core): `Add Hexa field units: triads 1–6 on hexas, trees on rows, one kind per block`.

### Task 2: SCP — Field Unit Automation imports Hexas

**Files:**
- Modify: `upande_scp/serverscripts/geo/field_unit_types.py` (`UNIT_TYPES = ("Bed", "Row", "Hexa")`; remove a stale `Band` option from the Property Setter if present)
- Modify: `upande_scp/upande_scp/doctype/field_unit_automation/field_unit_automation.py` + `.json` (Select `Bed\nRow\nHexa`), `upande_scp/public/js/field_unit_automation.js` (`CHILD_OF = { Bed: 'Zones', Row: 'Trees', Hexa: 'Triads' }`)
- Modify: `upande_scp/serverscripts/tests/test_field_unit_automation.py`

**Interfaces:**
- Consumes: `UNIT_LEVELS`, `BLOCK_UNIT_TYPES` from Task 1.
- Produces: `_UNIT_SPEC["Hexa"] = {"child": "Triad", "parent": "row", "number": "triad", "mirror": None, "station": "block"}`; `child_doctype_for("Hexa") == "Triad"`; `ensure_farm_levels(warehouse: str, unit_type: str) -> list[str]` (levels added) in `field_unit_automation.py`.

- [ ] **Step 1: Update tests.** Rename every Band test to Hexa (`test_a_hexa_creates_units_and_triads`, `test_a_hexa_holds_triads_not_trees`, `test_hexa_is_an_allowed_unit_type_on_the_shared_bed_doctype`, …); delete `test_a_band_is_a_row_to_core_but_holds_its_own_child`. Add:
  - `test_triad_numbers_outside_1_to_6_are_skipped_with_a_reason` — features child_id 0, 3, 7 → only triad 3 exists; summary contains `"2 skipped"` and `"1–6"`.
  - `test_import_switches_on_the_farm_levels_it_needs` — farm with no levels, Hexa import → triads created; farm now lists `Has Blocks`, `Has Triads`; summary contains `"Has Triads"`.
  - `test_rows_then_hexas_on_one_block_are_refused` — Row import then Hexa import on the same block → 0 hexas; summary contains `"laid out as Row"`.
  - `test_band_is_gone` — `"Band" not in` Bed unit_type options and `child_doctype_for("Band") is None`.
  Make `_ensure_farm` accept `levels=_STRUCTURE_LEVELS` so the switch-on test can pass `()`.
- [ ] **Step 2: Run** `bench --site kaitet.local run-tests --module upande_scp.serverscripts.tests.test_field_unit_automation` → FAIL.
- [ ] **Step 3: Implement.** `run_automation` calls `ensure_farm_levels` once before inserting (append missing `Farm Type Item`s from `UNIT_LEVELS[unit_type]`, create missing `Farm Type` records, save farm with `ignore_permissions`); summary gains `"Switched on {levels} for farm {farm}."` when non-empty. Child creation skips Hexa children outside 1..6 with reason `"triad number must be 1–6"`. Refusals raised by core are caught per unit as today, but the summary surfaces the first distinct message (so "laid out as Row" shows).
- [ ] **Step 4: Run tests** → PASS. `bench --site kaitet.local migrate` then confirm Property Setter options `Bed\nRow\nHexa`.
- [ ] **Step 5: Commit** (upande_scp): `Import coffee layouts as Hexa → Triad and switch on the farm's structure levels`.

### Task 3: SCP — Crop rules, mobile bundle, migrate probe

**Files:**
- Modify: `upande_scp/upande_scp/doctype/crop_scouted/crop_scouted.py`
- Modify: `upande_scp/serverscripts/mobile/get_farm_data_bundle.py` (comments/docstring: `"Bed" | "Row" | "Hexa"`)
- Modify: `upande_scp/serverscripts/migrate/run_automations.py` (`"Band"` → `"Hexa"` at lines ~141, ~179)
- Test: `upande_scp/serverscripts/tests/test_crop_scouted_units.py` (create); existing `test_handset_bare_paths.py` Band references → Hexa

**Interfaces:**
- Produces: `crop_scouted.UNIT_TYPES_BY_CROP = {"Rose": ("Bed",), "Avocado": ("Row", "Hexa"), "Coffee": ("Row", "Hexa")}` (replaces `UNIT_TYPE_BY_CROP`).

- [ ] **Step 1: Write failing tests:** `test_coffee_accepts_hexa_or_row`, `test_avocado_accepts_hexa_or_row`, `test_rose_only_beds` (assert the dict); `test_warning_lists_farms_without_any_allowed_kind` — call `_warn_about_farms_without_units` on an in-memory Coffee doc tagged to a farm with only a Row unit → no msgprint (patch `frappe.msgprint`); tagged to a farm with none → one msgprint naming the farm.
- [ ] **Step 2: Run** the new module → FAIL.
- [ ] **Step 3: Implement** — SQL `IFNULL(b.unit_type,'Bed') IN %(kinds)s`; message names the kinds ("hexas or rows").
- [ ] **Step 4: Run** new module + `test_handset_bare_paths` + `grep -rn "Band" upande_scp/serverscripts upande_scp/upande_scp/doctype --include=*.py | grep -vi "threshold\|band_\|bands\b"` → tests PASS, grep shows no coffee-Band left.
- [ ] **Step 5: Commit**: `Let coffee and avocado use Hexa or Row layouts`.

### Task 4: SCP — Farm structure endpoint

**Files:**
- Create: `upande_scp/serverscripts/geo/farm_structure.py`
- Test: `upande_scp/serverscripts/tests/test_farm_structure.py`

**Interfaces:**
- Produces: whitelisted `get_farm_structure(farm: str, refresh: int = 0) -> dict`:
  ```
  {"farm": str, "root": Node | None, "paths": [{"types": [str], "stations": int}], "built_at": str}
  Node = {"name": str, "label": str, "type": str,            # "(no type)" when blank
          "children": [Node],
          "unit": None | {"kind": "Bed"|"Row"|"Hexa", "units": int, "children": int, "edge": int},
          "flags": [str]}                                     # "no type", "no layout", "mixed kinds"
  ```
  `edge` = hexas with < 6 triads (0 for Bed/Row). `paths.types` ends with the unit pair, e.g. `["Farm","Phase","Section","Block","Hexa","Triad"]`. Cache key `scp:farm_structure:{farm}`, 600 s; `refresh=1` bypasses.

- [ ] **Step 1: Write failing tests** (throwaway farm `_Test SCP Structure`, farm warehouse → `Phase` → `Section` → Block with a Hexa of 4 triads; farm warehouse → `Pivot` → Block with Row of 2 trees; a child warehouse with blank type):
  - `test_two_branches_give_two_paths` — `paths` types contain both `[...,"Phase","Section","Block","Hexa","Triad"]` and `[...,"Pivot","Block","Row","Tree"]`.
  - `test_hexa_block_counts_and_edge` — unit `{"kind":"Hexa","units":1,"children":4,"edge":1}`.
  - `test_blank_type_is_flagged` — node type `"(no type)"`, `"no type" in flags`.
  - `test_station_without_units_flagged_no_layout`.
  - `test_unknown_farm_returns_empty_root` — `root is None`, `paths == []`.
  - `test_cached_until_refresh` — second call returns same `built_at`; `refresh=1` changes it.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** — one `get_all("Warehouse", filters={"custom_farm": farm}, fields=[name, warehouse_name, parent_warehouse, warehouse_type])`, build tree in Python from the farm warehouse (`warehouse_type="Farm"`); one grouped SQL each for Bed (`greenhouse, unit_type, count`), Zone (`greenhouse`), Orchard Tree (`block`), Triad (`block`, and per-`row` count for edge). Paths = distinct ancestor-type chains of stations that hold units, plus the pair names (`Zone`/`Tree`/`Triad`), with station counts. Station = node whose type is Greenhouse or Block, or that holds units.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit**: `Add the farm structure endpoint (type paths and the live node tree)`.

### Task 5: SCP frontend — Farm Structure page

**Files:**
- Create: `frontend/src/lib/structure-api.ts`, `frontend/src/lib/structure-tree.ts` (pure helpers), `frontend/src/pages/FarmStructure.tsx`
- Modify: `frontend/src/lib/router.ts` (add `"structure"` to `View` and the views list), `frontend/src/App.tsx` (lazy route), `frontend/src/components/AppSidebar.tsx` (item "Farm structure", icon `Network` from lucide, next to Settings in every crop nav)
- Test: `frontend/src/lib/__tests__/structure-tree.test.ts`

**Interfaces:**
- Consumes: Task 4 response shape.
- Produces: `fetchFarmStructure(farm: string, refresh?: boolean): Promise<FarmStructure>`; `structure-tree.ts`: `layoutTree(root: Node, expanded: Set<string>): { nodes: {node: Node; x: number; y: number; depth: number}[]; links: {from: string; to: string}[] }` (left→right, depth columns, leaves stacked), `findPath(root: Node, query: string): string[]` (names root→first match, case-insensitive on label), `defaultExpanded(root: Node): Set<string>` (root + first two levels).

- [ ] **Step 1: Write failing tests:** layout of a 3-level fixture with one collapsed branch → collapsed node's children absent, no two nodes share `(x,y)`, every link endpoint is a laid-out node; `findPath` returns ancestor chain and `[]` for no match; `defaultExpanded` depth ≤ 2.
- [ ] **Step 2: Run** `cd frontend && yarn vitest run src/lib/__tests__/structure-tree.test.ts` → FAIL.
- [ ] **Step 3: Implement helpers, API, page.** Page: PlacePicker-style farm pill (farm only), PageToolbar with two TogglePill tabs **Paths | Tree**, Refresh pill, search input (expands `findPath` and scrolls to it). Paths = SVG row of type chips joined by arrows, station count under each path. Tree = SVG with `layoutTree`, click toggles expansion, station nodes show `"12 Hexas · 64 Triads (3 edge)"`, flag pills in the amber warning style (no left-border strips, per house style). Skeleton while loading, toast on error. Poppins tabular figures.
- [ ] **Step 4: Run** vitest → PASS; `yarn build` → succeeds.
- [ ] **Step 5: Check in the browser** at `#/coffee/structure` and `#/avocado/structure` on kaitet.local (deskproxy method) — both views render, expand/collapse works.
- [ ] **Step 6: Commit**: `Add the Farm Structure page: type paths and a collapsible mind map`.

### Task 6: Mapping tool — export Hexa numbering

**Files (no git; edit in place):**
- Modify: `~/stive/code/mapping-script/upande-mapping-scripts/webapp/web/lib/geometry/triad.ts` (`numberTriads`, labels), `web/lib/geometry/triad.test.ts`, `webapp/backend/main.py` (`_triads_to_frappe_ndjson` docstring: Unit Type "Hexa")

**Interfaces:**
- Produces: each triad feature `unit_id` = hexa number (1..N), `child_id` = `tri` (1..6); label `"Hexa {n} · Triad {tri}"`; hexagon features gain `hexa: n`, label `"Hexa {n}"`. `band` kept as an internal ordering field only.

- [ ] **Step 1: Update tests:** replace band-id tests with `numbers hexas north→south then west→east, contiguous from 1`, `south-north direction reverses hexa order`, `child_id equals tri and is 1..6`, `unit_id+child_id unique across the output`, `rotated grid (rotationDeg 30) still numbers hexas north first`, `hexagon features carry the same hexa number as their triads`.
- [ ] **Step 2: Run** `cd webapp/web && npx vitest run lib/geometry/triad.test.ts` → FAIL.
- [ ] **Step 3: Implement** — order bands as today, then within each band order hexes by their centre along `triadDirection` (rename option label to "hexa direction" in UI copy only); assign hexa 1..N; map `hex → hexa`; set ids.
- [ ] **Step 4: Run** → PASS. Export one Endebess block via the UI and confirm the ndjson lines carry `unit_id`/`child_id` with `child_id` ≤ 6.

### Task 7: Scout app — label Hexa (both RN repos)

**Files:** in each of `~/stive/code/reactnative/Upande-Scout/upande_scout_rn` (branch `kaitet-frappe16`) and `~/stive/code/reactnative/Upande-Scout-mutara/upande_scout_rn`:
- Modify: `src/services/fieldUnits.ts` (`UnitType = "Bed" | "Row" | "Hexa"`, labels `Hexa`/`Hexas`, parser accepts `"Hexa"`)
- Modify: `src/services/__tests__/fieldUnits.test.ts`

- [ ] **Step 1: Update tests:** `"Hexa" unit labels "Hexa 12"`, plural `"Hexas"`, unknown `"Band"` falls back to `"Bed"`.
- [ ] **Step 2: Run** `npx jest src/services/__tests__/fieldUnits.test.ts` → FAIL, implement, → PASS.
- [ ] **Step 3: Commit** in each repo: `Call coffee units Hexas`. No APK build.

### Task 8: Wrap-up

- [ ] Run Task 1–4 test modules together on kaitet.local → all PASS.
- [ ] Update memory `project_field_hierarchy_hexa_triad.md` with commit ranges and what's next (piece 2).
- [ ] Tell the user: migrate done locally; the user restarts web/workers; nothing pushed.
