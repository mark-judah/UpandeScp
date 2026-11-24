# Hexa → Triad field units and the farm structure map

Date: 2026-11-24 · Status: draft for approval · Sites: kaitet.local (frappe15 bench), then mutara

## Why

Kaitet is bringing **coffee** (Endebess, 64 blocks on live, no coffee scouting yet) into
scouting. Coffee blocks are laid out with the internal mapping tool
(`~/stive/code/mapping-script/upande-mapping-scripts/webapp`) as a pointy-top hexagon
grid where every hexagon is split into **6 equilateral triangles — triads**. Scouts will
record findings per triad.

Every farm describes its land differently above the field unit — one farm's "Phase" is
another's "Estate", and one farm can run two styles side by side (mutara: avocado
Farm → Phase → Section → Block, vegetables Farm → Pivot → Block). The user wants:

* the **top** of the tree to be free — any names, any depth, per branch, no defined system;
* the **bottom** to be a fixed pair, the way genus and species are:

| Station | Pair | Rule |
|---|---|---|
| Greenhouse | **Bed → Zone** | unchanged |
| Block (orchard / open field) | **Hexa → Triad** | exactly 6 triads per hexa |
| Block (orchard / open field) | **Row → Tree** | unchanged |

* a **dynamic mind map** showing how a farm's nodes connect, the same way warehouses
  already form a parent-warehouse tree.

This document covers that structural piece. Scouting on triads (piece 2) and the
cached drill-down picker (piece 3) are follow-ups — see the end.

## What exists today

* **upande_core** owns `Bed` (`unit_type` Select `Bed|Row`, autoname
  `{greenhouse} - {unit_type} {bed}`), `Zone`, `Orchard Tree`, and `Triad` (`row` → Bed,
  `triad` Int, `block`, `farm`, `geojson`; autoname `{row} - Triad {triad}`; requires the
  farm's structure level "Has Triads").
* An **uncommitted** upande_core diff adds `ROW_LIKE_UNIT_TYPES = ("Row", "Band")` in
  `bed.py`, used by `bed.py`, `orchard_tree.py`, `triad.py`. It also carries an unrelated
  `it_workspace.py` fix.
* **upande_scp**: `serverscripts/geo/field_unit_types.py` appends `Band` to
  `Bed.unit_type` via a Property Setter on migrate; `Field Unit Automation`
  (`_UNIT_SPEC`: Bed→Zone, Row→Orchard Tree, Band→Triad) imports GeoJSON;
  `crop_scouted.UNIT_TYPE_BY_CROP` hard-wires Coffee→Band; `public/js/field_unit_automation.js`
  (`CHILD_OF`), `migrate/run_automations.py`, `mobile/get_farm_data_bundle.py`
  (`unit_type_by_warehouse`, read from the first unit in a warehouse) all know `Band`.
* **Mapping tool**: `web/lib/geometry/triad.ts` tags each triad with `hex` (row-major
  hexagon number) and `tri` (1–6), then `numberTriads` overwrites `unit_id` = band and
  `child_id` = triad number within the band; `backend/main.py::_triads_to_frappe_ndjson`
  exports `unit_id`/`child_id` for pasting into Field Unit Automation with Unit Type "Band".
* **No Band or Triad records exist anywhere** (kaitet.local, live kaitetv16). Nothing to migrate.
* The levels above the station are already **Warehouse Type** per node (kaitet: Farm,
  Section, Block, Greenhouse; mutara adds Phase, Pivot, Paddock, Pen), linked by
  `parent_warehouse`.

## Goals

1. **Band is replaced by Hexa** everywhere. A Hexa is a `Bed` with `unit_type = "Hexa"` on
   a Block and holds Triads numbered **1–6**. Names read `"<Block> - Hexa 14"` and
   `"<Block> - Hexa 14 - Triad 3"`.
2. **The imported layout decides a block's pair** (approach A, chosen). No new setting.
   A block holds exactly one kind of unit; mixing is refused with a clear message.
3. **The crop no longer forces the pair.** Coffee or avocado blocks may use Hexa or Row;
   roses stay on Bed.
4. **Mapping tool exports Hexa numbering**: `unit_id` = hexagon number, `child_id` = 1–6.
5. **Farm Structure page** in the SCP app: a mind map of the real tree and the paths it uses.

## Non-goals

* No configured hierarchy rules or allowed-parent table. Upper levels are free; nothing
  validates their names or order. (User: "what another farm calls a phase another might
  call an estate".)
* No new level field — Warehouse Type is the level.
* No hexa generator inside SCP — the mapping tool generates.
* Not in this piece: scouting on triads, the drill-down picker/caching, map load speed.

## Anti-goals

* Breaking rose beds/zones or avocado rows/trees, or their imports.
* Renumbering a triad after it has been scouted (old records would point at a different spot).
* A mind map that can drift from the data (it must be read live from warehouses/units).

## Design

### 1. Hexa as a unit type (upande_core + upande_scp)

* **upande_core** (it owns the doctypes):
  * `Bed.unit_type` options become `Bed|Row|Hexa` in the JSON.
  * Replace the uncommitted `ROW_LIKE_UNIT_TYPES` diff with explicit rules in `bed.py`:
    `BLOCK_UNIT_TYPES = ("Row", "Hexa")`. Both validate `Has Rows`-style placement on a Block
    (Hexa checks **"Has Triads"**, Row keeps "Has Rows"); `assign_section` clears section
    for both.
  * `orchard_tree.py`: trees only on `Row` (a Hexa never holds trees).
  * `triad.py`: triads only on `Hexa`; `triad` must be 1–6 (unique by name, so at most
    6 per hexa; edge hexas may have fewer).
  * **One kind per block**: `Bed.validate` refuses a unit whose `unit_type` differs from
    any existing unit on the same warehouse ("Block X is laid out as Rows; delete them
    before importing Hexas").
  * Keep the unrelated `it_workspace.py` fix as its own commit.
* **upande_scp**:
  * `geo/field_unit_types.py`: `UNIT_TYPES = ("Bed", "Row", "Hexa")`; on migrate also
    strip a stale `Band` option from the Property Setter if one exists (local only).
  * `Field Unit Automation`: `_UNIT_SPEC["Hexa"]` → child `Triad`, parent field `row`,
    number `triad`, station `block`; Select options `Bed|Row|Hexa`; reject a triad
    `child_id` outside 1–6 (counted as skipped with a reason, like other bad features).
  * `field_unit_automation.js` `CHILD_OF.Hexa = 'Triads'`; `run_automations.py` and
    `get_farm_data_bundle.py` read `Hexa` instead of `Band`.
  * `crop_scouted.py`: `UNIT_TYPE_BY_CROP` becomes allowed sets —
    Rose `{Bed}`, Avocado `{Row, Hexa}`, Coffee `{Row, Hexa}` — and the farm warning checks
    any of them.
  * Rename every remaining "band" (meaning coffee row) in code/comments/tests; the
    threshold "bands" (Low/Moderate/High) are unrelated and stay.

### 2. Mapping tool export

* In `numberTriads` / the triad export, keep the band ordering for **hexagon numbering**
  (bands north→south, hexes along the chosen direction → Hexa 1..N), and set
  `unit_id` = that hexa number, `child_id` = `tri` (1–6, the tool's existing order).
* `_triads_to_frappe_ndjson` docstring/instructions: Unit Type **"Hexa"**.
* Update `triad.test.ts` for the new ids. (Separate repo — no git there; edit in place.)

### 3. Farm Structure page (mind map)

* **Endpoint** `serverscripts/geo/farm_structure.py::get_farm_structure(farm)` —
  one call returns the farm's tree: every warehouse under the farm warehouse
  (`parent_warehouse` walk, one query) with `warehouse_type`, plus per station the unit
  kind and counts (beds/zones, rows/trees, hexas/triads, edge hexas) from grouped counts,
  plus flags: station with no layout, node with no type, block mixing kinds. Cached per
  farm (`frappe.cache`, 10 min) with a Refresh button.
* **Two views on one page** (`#/<crop>/structure`, under Settings for every crop):
  * **Paths** — the distinct type paths found in the data, e.g.
    `Farm → Phase → Section → Block → Hexa → Triad` and `Farm → Pivot → Block → Row → Tree`,
    drawn as a small left-to-right graph with node counts per level. This *is* the
    "hierarchy table" — derived, never configured.
  * **Tree** — the real nodes as a collapsible left-to-right mind map (SVG, no new
    library): click to expand/collapse; stations show their pair and counts; flagged
    nodes get a warning pill. Search box to jump to a node.
* Farm picker uses the existing PlacePicker/FilterSelect pill conventions.

### 4. Answers settled during review

* **No block collides.** Live units: roses Bed on Chepsito/Kapkolia/Kaptumbo/Karen/
  Simotwo/Torongo, avocado Row on Lokitela only. Endebess coffee blocks hold nothing, so
  "one kind per block" refuses nothing that exists. No replace-layout flow in this piece.
* **Structure levels.** No kaitet farm declares any Farm Type level (all NULL on
  kaitet.local), so today every import throws. The import adds the level its unit kind
  needs ("Has Blocks"+"Has Triads" for Hexa, "Has Rows"+"Has Orchard Trees" for Row,
  "Has Greenhouses"+"Has Beds"+"Has Zones" for Bed) to the block's Farm and names it in
  the run summary. Operators never toggle levels by hand.
* **Re-import** keeps today's behaviour: existing hexas/triads are skipped, never
  renumbered or reshaped. A changed layout means delete and re-import while unscouted;
  the "scouted, refuse" guard lands with piece 2, when triads can be scouted at all.
* **Edge hexas are partial.** The mapping tool clips the grid to the boundary and keeps
  offcuts, so an edge hexa may hold fewer than 6 triads, some partial. The rule is
  "triad numbers 1–6, at most 6 per hexa" — no "≠ 6" flag; the structure page shows the
  count of edge (partial) hexas instead.
* **Structure page** is in the React SCP app. Cache per farm with a short TTL (10 min) and
  a Refresh button — no doc-event hooks.
* **Paths view** builds each path from a node's own ancestor chain, so the same type at
  different depths simply yields distinct paths. A node with no Warehouse Type shows as
  "(no type)" and is flagged.
* **Scout app.** The shipped app (`src/services/fieldUnits.ts`, both RN repos) knows
  Bed/Row/Band and labels anything else as Bed — so Hexa blocks would read "Bed 12".
  Harmless until piece 2 (no coffee scouting yet); this piece renames Band→Hexa there
  (`Hexa`/`Hexas`) without an APK build. Bundle sends `Hexa`, no alias.
* **`ROW_LIKE_UNIT_TYPES`** is only imported by core's own bed/orchard_tree/triad — safe
  to replace.

## Decided with the user

* Approach A — the imported layout is the truth; one kind per block.
* Hexa replaces Band; 6 triads per hexa; hexas generated by the mapping tool, not SCP.
* Levels above the station are free per branch; no allowed-links table.
* Mind map of how nodes connect, like the parent-warehouse flow.

## My calls (correct if wrong)

* Hexa placement checks the "Has Triads" structure level; Row keeps "Has Rows".
* Triad numbering inside a hexa is the mapping tool's existing `tri` order (1 = top-right,
  then counter-clockwise), so no layout is re-cut.
* Structure page lives under Settings, reachable for every crop.
* Mixing kinds on one block is refused, not warned.
* The import switches on the Farm's structure levels it needs.
* Edge hexas may hold fewer than 6 triads.
* Re-import skips existing units; the scouted guard waits for piece 2.
* Scout app labels renamed Band→Hexa now, no APK build in this piece.

## Left to the builder

* Exact SVG layout of the mind map and how many levels open by default.
* Cache key/TTL details and invalidation hook placement.
* Test layout (unit tests for validation rules, import of a Hexa fixture, endpoint shape).

## Follow-ups (separate designs)

* **Piece 2 — scouting on triads**: Scouting Entry `triad` field, Scout RN app picker and
  GPS matching to the nearest triad, maps, reports, prevalence station = triad.
* **Piece 3 — cached drill-down picker** over the free tree, shared by web and mobile.
* **Later — map speed on 4 GB machines**: Leaflet tile preloading, lighter map payloads.
