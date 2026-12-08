# Rate basis per crop group, chosen per chemical — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The basis a chemical is dosed by (per area or per water) comes from the crop group's default and can be switched per chemical on the plan; the choice is stored on the plan line and used by approval and the spray ticket.

**Architecture:** One server rule (`spray_rates.default_basis` + `pick_row(rows, basis)`) mirrored by one client rule (`spray-rates.ts`). The crop group carries `rate_basis`; `Work Order Item.custom_rate_basis` carries the line's choice. Old lines and crops without a group keep today's rule (block → Area, greenhouse → Water).

**Tech Stack:** Frappe 16 / Python (server), React + TypeScript + Vitest (frontend `frontend/`).

**Spec:** `docs/superpowers/specs/2026-12-08-rate-basis-per-crop-group-design.md`

## Global Constraints

- Basis values stored and passed everywhere: `"Hectarage"` (shown "Area") and `"Water"`. No new spellings.
- Option A: a chemical can only be put on a basis it has a rate row for; one basis → locked.
- `SCP Crop Group.rate_basis` is **optional, blank by default** (deviation from the spec's "default Area": a blank group must keep today's rule so Karen Roses' greenhouse groups do not flip to Area). Options: `"\nHectarage\nWater"`.
- `Work Order Item.custom_rate_basis`: Select `"\nHectarage\nWater"`; blank = today's rule.
- Bench: `/mnt/data/code/frappe16-mutara`, site `mutara.local`. Server tests: `bench --site mutara.local run-tests --module <module>`. Frontend: `cd frontend && npx vitest run <file>`; type check `npx tsc -b`.
- Agents share one working tree: edit only your task's files. **No commits, no pushes, no service restarts, no live sites.** The lead commits at the end.
- Schema changes: `bench --site mutara.local reload-doctype "SCP Crop Group"` and `bench --site mutara.local execute upande_scp.serverscripts.common.custom_fields.ensure_scp_custom_fields` (not a full migrate).

## Review Focus

1. A tank-mix chemical with **no rate rows at all** (rows `[]`): dropdown hidden, basis Water, quantity from the BOM per-1000 L rate exactly as today. (Task 4 test `withRateRows keeps a rowless chemical on Water`.)
2. A draft saved **before** this change (blank `custom_rate_basis`) reopened, approved and ticketed: same row as today. (Task 3 test `test_blank_line_basis_uses_rule`.)
3. Crop group set to Water, block chemical with **only** an Area row: lands on Area, dropdown locked. (Task 2 test `test_pick_row_falls_back_to_only_basis`; Task 5 test `locks the dropdown when one basis`.)
4. Greenhouse line switched to **Area**: quantity uses the greenhouse's area (ha), not water; water no longer required if every line is Area. (Task 5 test `greenhouse Area line uses the area`; Task 3 test `test_needs_water_from_line_bases`.)
5. Crop that belongs to **no** group / disabled group: rule fallback. (Task 2 test `test_default_basis_without_group`.)

---

## Wave 1 (parallel): Tasks 1, 2, 4. Wave 2 (parallel, after 2 and 4): Tasks 3, 5, 6.

### Task 1: Lifecycle shows "Waiting on biometric" — in progress separately (lifecycle.py only).

### Task 2: Server rule and schema

**Files:**
- Modify: `upande_scp/serverscripts/common/spray_rates.py`
- Modify: `upande_scp/upande_scp/doctype/scp_crop_group/scp_crop_group.json` (add `rate_basis` after `sort_order`, label "Dose chemicals by", description "Blank: blocks by area, greenhouses by water")
- Modify: `upande_scp/serverscripts/common/custom_fields.py` (`"Work Order Item"` list near line 425: add `custom_rate_basis`, Select `\nHectarage\nWater`, label "Rate basis", insert_after the last existing SCP field)
- Test: `upande_scp/serverscripts/tests/test_rate_basis.py` (new)

**Interfaces — Produces:**
- `place_kind_of(warehouse: str | None) -> str` → `"block"` if `Warehouse.warehouse_type == "Block"` else `"greenhouse"`.
- `default_basis(crop: str | None, place_kind: str) -> str` → the enabled `SCP Crop Group` containing `crop` with a non-blank `rate_basis` → that value; else `HECTARAGE` for `"block"`, `WATER` otherwise.
- `pick_row(rows: list[dict], basis: str | bool) -> dict | None` → `basis` True/False keeps meaning prefer_area (back-compat); a string picks the first row of that basis, else the first row.
- `available_bases(rows: list[dict]) -> list[str]` → distinct bases in row order, rows with both limits 0 excluded (as `rates_for` already does).
- `line_basis(stored: str | None, crop: str | None, place_kind: str) -> str` → `stored` if in `BASES` else `default_basis(crop, place_kind)`.
- `needs_water(item_codes, crop, prefer_area=False, line_bases: list[str] | None = None) -> bool` → when `line_bases` given: `True` iff any picked row (`pick_row(rates_for(code, crop), b)`) is Water or missing.
- `rate_status(item_code, crop, qty, area_m2=None, water_l=None, prefer_area=False, basis: str | None = None) -> str` → `basis` wins over `prefer_area` when given.
- `@frappe.whitelist() get_rate_basis_default(crop=None, place=None) -> dict` → `{"basis": str, "source": "crop_group" | "rule", "place_kind": str}`; `place` is the warehouse.

- [ ] **Step 1: Failing tests** in `test_rate_basis.py` (FrappeTestCase; create an `SCP Crop Group` "_RB Group" with crop "_Test Struct Crop" in `setUpClass`, delete in teardown):
  - `test_default_basis_without_group`: crop `None` → `default_basis(None, "block") == "Hectarage"`, `default_basis(None, "greenhouse") == "Water"`.
  - `test_default_basis_from_group`: group `rate_basis="Water"` → `default_basis("_Test Struct Crop", "block") == "Water"`; blank → rule; group disabled → rule.
  - `test_pick_row_by_basis`: rows `[{"basis":"Water",...},{"basis":"Hectarage",...}]` → `pick_row(rows, "Hectarage")["basis"] == "Hectarage"`, `pick_row(rows, "Water")["basis"] == "Water"`, `pick_row(rows, True)["basis"] == "Hectarage"`.
  - `test_pick_row_falls_back_to_only_basis`: only an Area row → `pick_row(rows, "Water")["basis"] == "Hectarage"`.
  - `test_available_bases`: `["Water","Hectarage"]` from the mixed rows; `[]` from `[]`.
  - `test_line_basis`: `line_basis("Water", None, "block") == "Water"`; `line_basis("", None, "block") == "Hectarage"`; `line_basis("junk", None, "greenhouse") == "Water"`.
  - `test_needs_water_from_line_bases`: with a Spray Product that has only an Area row, `needs_water([code], None, line_bases=["Hectarage"]) is False`.
- [ ] **Step 2:** Run `bench --site mutara.local run-tests --module upande_scp.serverscripts.tests.test_rate_basis` → FAIL (names missing).
- [ ] **Step 3:** Implement the interfaces above; reload the doctype and run `ensure_scp_custom_fields` (Global Constraints).
- [ ] **Step 4:** Re-run → PASS; also run `--module upande_scp.serverscripts.tests.test_spray_rates` → still PASS.

### Task 3: Plans store and use the line basis (server)

**Files:**
- Modify: `upande_scp/serverscripts/spray_plan_creator/drafts.py` (save ~line 355: `"custom_rate_basis": c.get("rate_basis") or None`; load ~line 850: `"rate_basis": r.get("custom_rate_basis")`; `_mix_needs_water` ~line 428: pass `line_bases` — each chemical's `rate_basis` or `line_basis(None, crop, kind)`; greenhouses no longer always need water when every line is Area)
- Modify: `upande_scp/serverscripts/spray_plan_creator/approval_review.py` (~lines 32–54: per row `basis = line_basis(r.get("custom_rate_basis"), crop, place_kind_of(wo.custom_greenhouse))`, pass to `pick_row` and `rate_status(..., basis=basis)`)
- Modify: `upande_scp/serverscripts/spray_plan_ops/spray_ticket.py` (`_products` ~line 214 and `water_required` ~line 295: same per-row basis)
- Test: `upande_scp/serverscripts/tests/test_rate_basis_plans.py` (new)

**Interfaces — Consumes:** Task 2's `line_basis`, `place_kind_of`, `pick_row(rows, basis)`, `rate_status(..., basis=)`, `needs_water(..., line_bases=)`.

- [ ] **Step 1: Failing tests:**
  - `test_draft_round_trips_rate_basis`: save a draft with a chemical `rate_basis="Water"` → its `Work Order Item.custom_rate_basis == "Water"` and the draft loader returns `"rate_basis": "Water"`.
  - `test_blank_line_basis_uses_rule`: a block WO line with blank `custom_rate_basis` and a product with both rows → approval row reports the Area row (as today).
  - `test_approval_uses_stored_basis`: same product, line `custom_rate_basis="Water"`, qty in the Water range but outside the Area range → `rate_status == "ok"`.
  - `test_all_area_greenhouse_needs_no_water`: greenhouse payload, every chemical `rate_basis="Hectarage"` with Area rows → `_mix_needs_water` is False.
  Read existing tests (`test_spray_rates.py`, any `test_*draft*`, `test_*approval*`) for fixtures and follow them.
- [ ] **Step 2:** Run the module → FAIL. **Step 3:** Implement. **Step 4:** Run it plus existing `test_spray_rates`, draft and approval test modules → PASS.

### Task 4: Client rule and payload (pure TS)

**Files:**
- Modify: `frontend/src/lib/spray-rates.ts` (`pickRow`, new `availableBases`, new `fetchRateBasisDefault`)
- Modify: `frontend/src/lib/open-field.ts` (`withRateRows`, new `switchBasis`, `BlockChemical` fields, payload ~line 355 adds `rate_basis: c.basis`)
- Modify: `frontend/src/lib/spray-plan-creator-api.ts` (`DraftPayloadChemical.rate_basis?: RateBasis`; draft-load chemical type gets `rate_basis?: RateBasis | null`)
- Test: `frontend/src/lib/spray-rates.test.ts`, `frontend/src/lib/open-field.test.ts` (extend existing, or create alongside)

**Interfaces — Produces:**
- `pickRow(rows: RateRow[] | undefined, basis: RateBasis | boolean): RateRow | null` — boolean keeps prefer-area meaning.
- `availableBases(rows: RateRow[] | undefined): RateBasis[]`.
- `fetchRateBasisDefault(crop: string | null | undefined, place: string): Promise<{ basis: RateBasis; source: "crop_group" | "rule"; place_kind: "block" | "greenhouse" }>` → calls `upande_scp.serverscripts.common.spray_rates.get_rate_basis_default`.
- `BlockChemical` gains `bases?: RateBasis[]` and `rate_rows?: RateRow[]`.
- `withRateRows(c: BlockChemical, rows: RateRow[] | undefined, basis: RateBasis = "Hectarage"): BlockChemical` — picks `pickRow(rows, basis)`; sets `bases` and `rate_rows`; Area row → middle of range (as today); Water row → BOM rate rescaled (as today); no rows → unchanged Water behaviour.
- `switchBasis(c: BlockChemical, basis: RateBasis): BlockChemical` — no-op unless `basis` is in `c.bases`; re-picks the row from `c.rate_rows`, updates `basis`, unit fields, `lower`, `upper`; keeps `rate`.

- [ ] **Step 1: Failing tests:** `pickRow` by string and by boolean; `availableBases` order and `[]`; `withRateRows keeps a rowless chemical on Water`; `withRateRows(c, rows, "Water")` on a both-basis product picks Water; `switchBasis` to an absent basis returns the same object values; `switchBasis` Area→Water keeps `rate` and swaps `lower`/`upper`/`per_base`; block payload chemicals carry `rate_basis`.
- [ ] **Step 2:** `npx vitest run src/lib/spray-rates.test.ts src/lib/open-field.test.ts` → FAIL. **Step 3:** Implement. **Step 4:** Re-run → PASS; `npx tsc -b` clean for these files (other tasks' in-flight errors may exist — report them, don't fix).

### Task 5: Plan form — dropdown, default, both plan pages

**Files:**
- Modify: `frontend/src/components/spray-plan/plan-form/useSprayPlanForm.ts` (~lines 280–320 and ~507–520: fetch rates for **both** place kinds; fetch the default once per `place`+`crop` with `fetchRateBasisDefault`; apply `withRateRows(c, rates[c.item_code], defaultBasis)`; add `setBasis(rowId: string, basis: RateBasis): void` to `PlanFormState` using `switchBasis`; greenhouse quantities use `chemicalQty(c, areaHa, water)` so an Area line works there; a reopened draft line with `rate_basis` starts on it)
- Modify: `frontend/src/components/spray-plan/plan-form/ChemicalTable.tsx` (~line 108–112: the basis label becomes a Select when `c.bases.length > 1`, `aria-label={\`Rate basis of ${name}\`}`, options "Area" / "Water"; one basis → the current static text; shown for greenhouse rows too)
- Modify: `frontend/src/pages/ApplicationPlan.tsx` (~line 1142 greenhouse payload: add `rate_basis: c.basis`)
- Test: extend `frontend/src/components/spray-plan/plan-form/__tests__/` (or the existing ChemicalTable / useSprayPlanForm tests — find them) and `frontend/src/pages/avocado/__tests__/AvocadoHeatMap.plan.test.tsx` if its mocks need the new fetch.

**Interfaces — Consumes:** Task 4's `fetchRateBasisDefault`, `withRateRows(c, rows, basis)`, `switchBasis`, `availableBases`, `chemicalQty`.

- [ ] **Step 1: Failing tests:** `starts each chemical on the crop group default` (mock default `"Water"`, product with both rows → label/select shows Water); `switching to Area recomputes the quantity` (10 ha, 1.3 Kg/ha → 13.00 Kg); `locks the dropdown when one basis` (no combobox, static text); `greenhouse Area line uses the area`; `payload carries rate_basis` for both pages.
- [ ] **Step 2:** Run those test files → FAIL. **Step 3:** Implement. **Step 4:** Run them plus `src/pages/avocado/__tests__/AvocadoHeatMap.plan.test.tsx` and the ApplicationPlan tests → PASS; `npx tsc -b` clean.

### Task 6: Crop group setting in Settings

**Files:**
- Modify: `upande_scp/serverscripts/common/crop_groups.py` (`load_groups` ~349 / `get_crop_groups` ~562 return `rate_basis`; `save_crop_group(group_name, crops=None, enabled=1, sort_order=None, name=None, rate_basis=None)` ~621 stores it, accepting only `"" | "Hectarage" | "Water"`)
- Modify: `frontend/src/lib/crop-groups.ts` (type `CropGroup.rate_basis?: "Hectarage" | "Water" | null`; save passes it)
- Modify: `frontend/src/components/settings/CropGroupsTab.tsx` (per group: a select "Dose chemicals by" with "Farm rule (blocks by area, greenhouses by water)" = blank, "Area", "Water")
- Test: `upande_scp/serverscripts/tests/test_crop_groups.py` (extend), CropGroupsTab test (find or create under `frontend/src/components/settings/__tests__/`)

**Interfaces — Consumes:** Task 2's `SCP Crop Group.rate_basis` field.

- [ ] **Step 1: Failing tests:** server `test_save_and_load_rate_basis` (save "Water" → `get_crop_groups()` returns it; "junk" → throws); client `shows and saves the dose basis` (select Area → save called with `rate_basis: "Hectarage"`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run plus existing crop-group tests → PASS.

### Final (lead): build `npm run build`, full `vitest run`, the server modules above on mutara.local and kaitet.local (after copying), browser check on mutara.local's Application Floor Plan (set "Phases" to Water, see Amisil start on Water and switch to Area), then commit.
