# Hexa 3D Scout Paths Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On hexa blocks the scouting map's 3D view shows ground relief, pressure columns, a pin on each column and per-scout strings with a moving pulse.

**Architecture:** The server samples public Terrarium tiles once per hexa centre and serves relative heights from a disk cache keyed by the grid version. The client draws relief by giving the existing instanced `FieldLatticeLayer` a per-instance height, columns as MapLibre `fill-extrusion` (base = ground), and pins + strings + pulse in one new three.js custom layer. Pure helpers build walks and pressure from the entries the map already loads.

**Tech Stack:** Frappe (Python 3, Pillow, requests), React + TypeScript, MapLibre GL custom layers, three.js, vitest.

**Spec:** `docs/superpowers/specs/2026-11-27-hexa-3d-scout-paths-design.md`

## Global Constraints

- App `/home/ubuntu/stive/code/frappe15/apps/upande_scp`, site `kaitet.local`; work on top of the uncommitted `feat/kaitet-hexa-backport` tree (commit that first, Task 0). Commits without a Co-Authored-By trailer; no push.
- Elevation source `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, zoom 15, height m = `(R*256 + G + B/256) - 32768`, bilinear at each hexa centre (mean of its Triads' centroids).
- Heights relative to the farm's lowest hexa; default vertical exaggeration 3×, user choices 1× / 3× / 5×.
- Column height = `min(COLUMN_MAX_M, COLUMN_UNIT_M * sqrt(count))`, `COLUMN_UNIT_M = 2`, `COLUMN_MAX_M = 12` (metres, before exaggeration is applied to the ground only).
- Walk = one scout, one `date_of_capture`, one block, ordered by `captureStamp` (`lib/capture-time.ts`); break when consecutive entries are > `WALK_GAP_MIN = 30` minutes apart; consecutive repeats of a hexa collapsed.
- One pin per hexa, neutral ink colour `#2A2A26`; strings in the scout colour the tree map already assigns; pulse off under `prefersReducedMotion()` (`lib/trap-pulse.ts`).
- Columns coloured with the pest colour rules in `lib/triad-colors.ts`; unscouted hexas never extruded or lowered.
- Strings use all entries in range; columns use the pest/disease filter; a walked hexa with no matching finding gets a ground-level pin.
- Fetching tiles only in background jobs; a block whose tiles fail is drawn flat and listed as "Ground height unavailable".
- Field-map budget: usable < 10 s, no main-thread task > 300 ms from the new layers. Poppins; FilterSelect pills; no native selects; no vertical accent strips.
- Seeded data is removable in one call.

## Review Focus

1. Entries with no triad ("To be mapped") or on a block whose lattice is not loaded → skipped by walks and pressure, no throw. (Task 3 test)
2. Two scouts through the same hexa → one pin, two strings in their own colours; tooltip lists both visits. (Task 3 and Task 5 tests)
3. Unpadded times (`9:05` vs `10:00`) and a scout on two days → correct order, separate walks. (Task 3 test)
4. Some tiles unreachable → those blocks flagged unavailable, others still get heights; map draws flagged blocks flat. (Task 1 and Task 6 tests)
5. Pest filter that matches nothing → no columns, pins at ground, strings unchanged. (Task 3 test)

---

### Task 0: Commit the hexa backport in progress

- [ ] Run `git status`; confirm the 76 files are the hexa/triad backport (field geo, lattice, hexa grid, triad colours). Run `cd frontend && npx vitest run src/lib src/pages/maps` and `bench --site kaitet.local run-tests --module upande_scp.serverscripts.tests.test_hexa_grid`; both PASS.
- [ ] Commit on `feat/kaitet-hexa-backport`: "Backport hexa/triad field maps to kaitet". If a suite fails, stop and report (do not build on a red base).

### Task 1: Ground heights on the server

**Files:** Create `upande_scp/serverscripts/geo/terrain.py`; Modify `upande_scp/serverscripts/geo/regenerate_hexa_grid.py` (enqueue heights after a block is applied); Test `upande_scp/serverscripts/tests/test_terrain.py`.

**Interfaces — Produces:**
- `terrarium_m(r: int, g: int, b: int) -> float`
- `tile_xy(lng: float, lat: float, z: int) -> tuple[float, float]` (fractional tile coords)
- `sample_m(lng, lat, fetch: Callable[[int,int,int], PIL.Image.Image | None], z=15) -> float | None` (bilinear; None when a needed tile is missing)
- `hexa_centres(block: str) -> dict[int, tuple[float, float]]` (hexa number → lng/lat, from Triad `geojson`, name pattern `<block> - Hexa <n> - Triad <t>`)
- `compute_farm_heights(farm: str, fetch=default_fetch) -> dict` → `{"version", "base_m", "blocks": {block: {hexa_no: rel_m}}, "unavailable": [block]}`; tile cache per run (each tile fetched once); missing hexas in an available block take the block median.
- `@frappe.whitelist() get_hexa_heights(farm: str) -> dict` (reads the cache file `private/scp_geo_cache/heights-<farm-slug>-<version>.json`; when absent returns `{"version", "pending": True, "blocks": {}, "unavailable": []}` and enqueues `build_heights`)
- `build_heights(farm: str) -> None` (background job, queue "long"; writes the file)
- `@frappe.whitelist(methods=["POST"]) run_heights(farm: str) -> dict` (System Manager; enqueues, returns job id)
- Version = `field_geo._version(farm)`.

- [ ] Step 1: tests with a synthetic fetch (PIL images built in the test): `terrarium_m(128,0,0) == 0.0`, `terrarium_m(135, 8, 128) == 1800.5`; a tile of constant 1800 m → every hexa `rel_m == 0` and `base_m == 1800`; a tile with a west→east ramp → east hexa higher than west; fetch returning None for one block's tile → that block in `unavailable`, others present; `get_hexa_heights` with no cache → `pending: True` and `frappe.enqueue` called once (patched); tile fetched once for many hexas (count calls).
- [ ] Step 2: run `bench --site kaitet.local run-tests --module upande_scp.serverscripts.tests.test_terrain` → FAIL.
- [ ] Step 3: implement; `default_fetch` uses `requests.get(url, timeout=20)` and returns None on any error/non-200. `regenerate_hexa_grid.apply` enqueues `build_heights(farm)` once after any block is applied.
- [ ] Step 4: tests PASS; existing `test_regenerate_hexa_grid` PASS.
- [ ] Step 5: commit.

### Task 2: Seed Endebess walks on kaitet.local

**Files:** Create `upande_scp/serverscripts/seed/seed_hexa_walks.py`; Test `upande_scp/serverscripts/tests/test_seed_hexa_walks.py`.

**Interfaces — Produces:** `run(farm="Endebess", scouts=3, days=5, per_walk=40, seed=7) -> dict` (counts) and `purge(farm="Endebess") -> int`.

- [ ] Step 1: test on a small fixture block (reuse the fixture style of `test_regenerate_hexa_grid`): `run` creates entries whose `triad` belongs to the block, `row` is that triad's Hexa, `latitude/longitude` inside the triad, `scouts_name` one of the seed employees, times ascending within a walk with at least one gap > 30 min per scout per day, and ≥ 1 pest row from the Coffee catalogue; `purge` removes all of them and the seed employees and returns the count.
- [ ] Step 2: FAIL. Step 3: implement. Seed employees are named `Hexa3D Seed Scout <n>` (tag for purge); a walk is a random walk over neighbouring hexas (one step = an adjacent hexa) so strings look like real routes; ~30 % of entries carry a finding.
- [ ] Step 4: PASS. Then run it for real: `bench --site kaitet.local execute upande_scp.serverscripts.seed.seed_hexa_walks.run` and record the counts.
- [ ] Step 5: commit.

### Task 3: Walks and pressure (pure client model)

**Files:** Create `frontend/src/lib/scout-walks.ts`; Test `frontend/src/lib/__tests__/scout-walks.test.ts`.

**Interfaces — Produces:**
- `hexaKeyOf(triad: string): { block: string; hexa: number; key: string } | null` (key = `${block}|${hexa}`)
- `buildWalks(entries: WalkEntry[], gapMin = WALK_GAP_MIN): Walk[]` where `WalkEntry = { scouts_name?: string; triad?: string | null; date_of_capture?: string; time_of_capture?: string; greenhouse?: string; block?: string }` and `Walk = { scout: string; block: string; day: string; keys: string[] }`
- `hexaPressure(entries: PressureEntry[], matches: (e) => number): Map<string, number>` (count per hexa key; `matches` returns the filtered finding count for one entry)
- `pinVisits(entries): Map<string, { scout: string; stamp: string }[]>`
- `columnHeightM(count: number): number` per Global Constraints
- constants `WALK_GAP_MIN = 30`, `COLUMN_UNIT_M = 2`, `COLUMN_MAX_M = 12`

- [ ] Step 1: tests: no triad / unparseable triad skipped; `9:05` sorts before `10:00`; 10:00→10:20→11:00 gives two walks; same scout two days → two walks; A→A→B→A gives keys `[A,B,A]`; two scouts in one hexa → two walks, `pinVisits` has both; filter matching nothing → empty pressure, walks unchanged; `columnHeightM(0)==0`, `(1)==2`, `(100)==12`.
- [ ] Step 2: FAIL. Step 3: implement (reuse `captureStamp`). Step 4: PASS. Step 5: commit.

### Task 4: Relief in the lattice layer

**Files:** Modify `frontend/src/pages/maps/FieldLatticeLayer.ts`, `frontend/src/lib/field-geo.ts` (export a helper); Test `frontend/src/pages/maps/__tests__/lattice-relief.test.ts`.

**Interfaces — Produces:**
- `instanceHeights(held: HeldLattice, byHexa: Record<number, number> | undefined): Float32Array` (one value per full-triangle instance, in instance order; 0 when unknown)
- `FieldLatticeLayer.setRelief(heights: Map<HeldLattice, Float32Array> | null, exaggeration: number): void` — null = flat (today). When set, the layer uses `renderingMode = "3d"`, adds a per-instance `a_h` attribute and a `u_ex` uniform, and lifts vertices by `a_h * u_ex` metres converted with MapLibre's metres-per-mercator-unit at the block's latitude.
- Edge pieces: the clip source's layer switches to `fill-extrusion` with `fill-extrusion-base = h*ex` and `height = base + 0.2` while relief is on (property `h` written on each clip feature).

- [ ] Step 1: tests: `instanceHeights` order matches the instance indices of `held.inst` on a 2-cell fixture; unknown hexa → 0; `setRelief(null)` leaves the program/state as before (flat); with a fake GL (pattern of `lattice-compile.test.ts`) the relief program compiles and `u_ex` is set to the given exaggeration.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: PASS plus existing `src/pages/maps` tests. Step 5: commit.

### Task 5: Pins, strings and pulse layer

**Files:** Create `frontend/src/pages/maps/ScoutPinsLayer.ts`, `frontend/src/pages/maps/pins-geometry.ts`; Test `frontend/src/pages/maps/__tests__/pins-geometry.test.ts`.

**Interfaces — Produces:**
- `PinDatum = { key: string; lngLat: [number, number]; topM: number }`, `StringDatum = { color: string; keys: string[] }`
- `stringPolyline(s: StringDatum, pins: Map<string, PinDatum>): [number, number, number][]` (mercator x, y, z per pin head; skips keys with no pin)
- `pulseOffset(tSec: number, lengthM: number, speedMps = 6): number` (looping distance along the string)
- `pickPin(screen: [number, number], projected: { key: string; xy: [number, number] }[], radiusPx = 10): string | null`
- `class ScoutPinsLayer implements maplibregl.CustomLayerInterface` with `id = "scout-pins"`, `setData(pins: PinDatum[], strings: StringDatum[]): void`, `setReducedMotion(on: boolean): void`, `projectedPins(): { key: string; xy: [number, number] }[]`. Pole = thin cylinder from ground+column to +3 m, head = small sphere, ink `#2A2A26`; strings = lines through heads; pulse = a brighter segment moved by `pulseOffset` in the fragment shader via a `u_t` uniform; repaint only while the layer is visible and motion is on.

- [ ] Step 1: tests: polyline skips missing pins and keeps order; `pulseOffset` wraps at `lengthM`; `pickPin` returns the nearest within radius and null beyond; reduced motion → `setReducedMotion(true)` stops scheduling repaints (spy on `map.triggerRepaint`).
- [ ] Step 2: FAIL. Step 3: implement. Step 4: PASS. Step 5: commit.

### Task 6: Wire into the scouting map

**Files:** Modify `frontend/src/pages/avocado/AvocadoTreeMap.tsx`, `frontend/src/lib/field-geo.ts` (add `fetchHexaHeights(farm)` → the Task 1 payload); Test `frontend/src/pages/avocado/__tests__/AvocadoTreeMap.hexa3d.test.tsx`.

- [ ] Step 1: tests (mock `fetchHexaHeights`, field index, entries): the 2D/3D switch shows when the farm has Hexas and no trees; switching to 3D calls `setRelief` with exaggeration 3 and adds columns (`fill-extrusion` layer `hexa-columns`) only for hexas with filtered findings; the exaggeration pill offers 1× / 3× / 5×; an `unavailable` block shows the "Ground height unavailable" note; a `pending` payload shows the map flat and retries later; 2D view unchanged (no relief, no pins layer).
- [ ] Step 2: FAIL. Step 3: implement: in 3D, build walks/pressure from `data.entries` (Task 3), pins at `ground*ex + columnHeightM(count)`, columns as `fill-extrusion` hexagons from the hexa centres; hover on the map uses `pickPin` and shows scout visits + count by pest; legend adds "Column height: findings (√ scale)" and "Ground ×N".
- [ ] Step 4: PASS; `npx vitest run` full suite green; `npm run build`.
- [ ] Step 5: commit.

### Task 7: Verify on kaitet.local

- [ ] `bench --site kaitet.local execute upande_scp.serverscripts.geo.terrain.build_heights --kwargs "{'farm': 'Endebess'}"`; check the cache file and that `unavailable` is empty.
- [ ] `bench --site kaitet.local clear-cache`; headless Chromium on `#/coffee/scouting-map` (scratchpad `pw/perf_prof.js` pattern): 3D screenshot showing relief, columns, pins, strings; record load time and longest task during a 5 s orbit; no task > 300 ms from the new layers.
- [ ] Report numbers, screenshots, and how to purge the seed (`seed_hexa_walks.purge`).
