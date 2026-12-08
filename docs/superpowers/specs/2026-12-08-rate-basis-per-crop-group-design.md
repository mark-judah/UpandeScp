# Rate basis: a default per crop group, a choice per chemical on the plan

Date: 2026-12-08. Status: draft for approval.

## Why

A chemical can carry a rate per area (per hectare) and a rate per water (per 1000 L).
Today the code chooses between them on its own: a block plan takes the area rate, a
greenhouse plan the water rate (`spray_rates.pick_row` / `pickRow`, `prefer_area` from
`warehouse_type == "Block"`). The user does not want that hard-coded. Farms differ
(Karen Roses has greenhouses and blocks), so the choice belongs to the crop group, and the
planner must be able to change it for one chemical on one plan.

## Goals

1. Each SCP Crop Group says whether its chemicals are dosed by **Area** or by **Water** by default.
2. On every plan, each chemical row has a basis dropdown, starting on that default.
3. The crop is not chosen: it comes from the cycles (what is planted on the block or
   greenhouse), as today (`crop_catalog.crop_for_greenhouse`, `planting.crops_for_stations`).
   The crop picks the crop group.
4. The basis the planner used is stored on the plan line, so the approval check and the
   spray ticket judge the rate the planner actually used.

## Non-goals

- No conversion between area and water (no L/ha spray volume). Decided: option A.
- No change to how rates are entered on the Spray Product (crop rows, basis, unit).
- No change to which crop a block or greenhouse grows.

## Anti-goals

- A plan line whose quantity was worked out on one basis but checked on another.
- A rate with no range check because its basis has no rate row.

## Decisions (the user's)

- Default lives on the crop group, not on the whole SCP settings.
- Per chemical, per plan: a dropdown chooses the basis.
- **Option A:** the dropdown offers only the bases the chemical has a rate for. A chemical
  with one basis shows it locked. So a chosen basis always has a range to check against.

## Design

**Crop group default.** New field on `SCP Crop Group`: `rate_basis` (Select: Area / Water,
default Area). Edited in Settings → Crop groups (`CropGroupsTab.tsx`). Stored values use the
existing basis names (`Hectarage` / `Water`); the UI says "Area" / "Water".

**Resolving the default for a plan.** crop (from cycles) → its enabled crop group →
`rate_basis`. A crop in no group, or a group with no value, falls back to today's rule
(block → Area, greenhouse → Water), so kaitet.local (no crop groups) behaves as now.

**Row picking.** `pick_row(rows, basis)` replaces `pick_row(rows, prefer_area)`: take the most
specific row of the wanted basis; if the chemical has no row of that basis, take its first
row (its only basis). Same rule in `spray-rates.ts`. Rows stay ordered crop → no-crop →
the legacy per-1000 L default.

**Plan line.** New custom field on `Work Order Item`: `custom_rate_basis` (Select:
Hectarage / Water), set in `serverscripts/common/custom_fields.py`. Drafts save it per
chemical; the batch create (`create_draft_plans_batch`) and the greenhouse draft path both
carry it. Old lines with no value read as today's rule.

**Plan form.** In `ChemicalTable.tsx` the "Area · Kg per Hectare" label becomes the dropdown,
listing the bases the chemical has rows for. Changing it re-picks the row (limits, unit),
keeps the typed rate, recomputes the quantity, and re-runs the range check. Both the
block planner (Application Floor Plan) and the greenhouse plan use the same form.

**Water volume.** Required when any line's chosen basis is Water (`needs_water` reads the
lines' bases instead of re-picking).

**Approval and ticket.** `approval_review` and `spray_ticket` read each line's
`custom_rate_basis` and pass it to `pick_row` / `rate_status`, falling back to the crop
group default for old lines.

**Tank mixes.** Chemicals that come in from a tank mix start on the crop group default,
like any added chemical.

## Left to the builder

- Exact dropdown styling and wording.
- Whether `rate_basis` resolution is cached per request.
- Tests: rule (server and client in step), form switch, draft save, approval and ticket
  using the stored basis, fallback for crops without a group and for old lines.

## Approaches considered

1. **Field on SCP Crop Group + basis stored per plan line (chosen).** Matches "per crop group"
   and "per item in the plan"; approval and ticket stay consistent.
2. A row in the Settings per-crop override table (`SCP Crop Setting Override`): per crop, not
   per crop group, and a free-text value. Rejected: the user asked for crop group.
3. Basis chosen per chemical on the Spray Product (not per plan): rejected, the user wants
   the choice in the plan.
