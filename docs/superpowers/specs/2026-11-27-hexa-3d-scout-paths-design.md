# Hexa farms in 3D: ground relief, pressure columns, pins and scout strings

Status: draft for approval, 2026-11-27. First site: kaitet (Endebess coffee, 46,262 Hexas / 262,499
Triads on kaitet.local); reaches mutara (avocado hexa blocks) through the kaitet→mutara merge.

## Why

On tree-row blocks the 3D scouting map already works well. On blocks laid out in Hexas → Triads the map is
flat: a grid of coloured triangles with no sense of the land, of where pressure piles up, or of how the scout
actually walked. The user wants the hexa view in 3D to show three things at once: the shape of the ground,
how much was found in each hexa, and the scout's route through the block.

## What the user decided

- **Height means both** (option c): the real ground shape, from a free public elevation source, *and* pest
  pressure, as an extrusion standing on that ground.
- **A pin on each extruded hexa**: a pole standing on top of the column.
- **Strings between the pins** in the order the scout walked, with a **pulse moving along them** in the
  direction of travel.
- **Ground heights worked out once on the server** (approach C), not looked up tile by tile in the browser.

## Goals

1. **Ground relief.** Every Hexa gets a ground height from public elevation tiles, computed on the server.
   In 3D the triad lattice is drawn at its hexa's ground height, so the block reads as a relief model.
   Heights are **relative to the lowest hexa on the farm** (so a farm at 1,800 m does not float 1.8 km up)
   and drawn with a **vertical exaggeration** (default 3×, adjustable in the view) because farm relief is a
   few tens of metres over a kilometre or more.
2. **Pressure columns.** A hexa with observations in the selected date range (and pest/disease filter, as
   today) is extruded upward from its ground height. Height grows with its observation count; colour is the
   pest colour the triad colouring already uses (`triad-colors.ts`), never a green/amber/red ramp. Unscouted
   hexas are **not** extruded and **never dip**: no observation is not evidence of absence.
3. **Pins.** Each extruded hexa carries a pin: a thin pole from the column top with a small head (details in
   the calls below; the string, not the pin, carries the scout's colour).
4. **Strings and pulse.** For each scout, each day: their entries in time order (`date_of_capture` +
   `time_of_capture`) become a sequence of hexas (consecutive repeats collapsed). A string joins pin heads in
   that order. A pulse travels along the string in the walking direction, looping. The path breaks on a long
   time gap (see the calls below), so two separate walks are never joined.
5. **Where.** The block scouting map (`AvocadoTreeMap`, used by every block-grown crop). The 2D/3D switch,
   today shown only when trees are mapped, also shows when the farm has Hexas. 2D is unchanged.
6. **Reading it.** Hovering a pin shows: scout, time, hexa, count by pest. The legend explains column height
   (count) and the exaggeration factor.

## Non-goals

- Capturing GPS altitude in the scout app.
- Changing the tree-row 3D view, the 2D view, or greenhouse maps.
- A MapLibre terrain basemap. With approach C the basemap stays flat; the relief lives in our layers.
- Playback/timeline controls (the pulse loops; date range is the existing picker).

## Anti-goals

- A map that hangs or blows memory. The whole-farm lattice (≈400k triads) is already near the limit; the
  relief must ride on the existing instanced lattice (a per-hexa height), not add geometry per triad.
  Columns, pins and strings exist only for **scouted** hexas in the range.
- Unscouted ground drawn as low, hollow or "clean".
- A string that joins two different scouts, or two walks hours apart, or crosses days.
- Hard-coded farm, crop or block names; a hard-coded centre.
- Motion for users who asked the OS for reduced motion (pulse off, strings still drawn).
- Vertical accent strips; non-Poppins type; native selects.

## Constraints

- **Elevation source:** the AWS Open Data "Terrarium" tiles,
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, free, no key. Height in metres
  = `(R × 256 + G + B / 256) − 32768`. Zoom 15 (≈4.8 m per pixel at the equator, finer than a 5 m-side
  hexa); bilinear sample at each Hexa centroid. A tile that cannot be fetched leaves those hexas at the farm's
  median height and the result marks the block as estimated; it never fails the map.
- **Computed once on the server**, when a block's grid is generated or regenerated, and on demand for blocks
  that already have grids (a one-off backfill for Endebess and the mutara blocks). Fetching tiles happens
  in a background job, never in a web request.
- Quantities shown keep today's rules (date range, pest filter, per-hexa counts summed from its triads).
- Performance budget as for the current field maps: usable in under 10 s, no main-thread task over 300 ms
  from the new layers.
- Tests: vitest for the client pieces, Frappe tests for the server pieces; full suites stay green.

## Approaches considered

- **A. MapLibre terrain + extrusions + a three.js layer for pins/strings.** Least custom code; ground
  looked up from tiles in the browser. Not chosen.
- **B. Everything in one three.js layer.** Most control, most code. Not chosen.
- **C. Ground heights computed on the server and stored per hexa (chosen).** Fastest to draw; heights are
  data like any other; the basemap stays flat and the relief is drawn by our own layers.

## Calls made in this design (the builder may revisit with reason)

- Heights are **relative to the farm's lowest hexa**, with a **3× default exaggeration** the user can change
  in the 3D view.
- Pressure column height uses the hexa's observation count on a square-root scale (so one hot spot does not
  flatten the rest), capped at a fixed maximum height in metres.
- Where the height is stored: on the server alongside the field geometry cache (keyed by the grid's data
  version) rather than as a new column on `Bed` (owned by upande_core), so no other app's schema changes.
- Pins, strings and pulse are drawn by one custom WebGL layer (three.js is already a dependency); columns
  and relief extend the existing `FieldLatticeLayer`.

- **A walk** (one string) = one scout, one day, one block, entries in time order; it **breaks** where two
  consecutive entries are more than **30 minutes** apart (named constant). The tree map's tracks today cut
  only on day/block; this adds the time cut. Strings never cross blocks.
- **One pin per hexa**, not per visit. The pin is neutral (ink colour); the **string carries the scout's
  colour**, so several scouts through one hexa stay readable. A walk that returns to a hexa revisits its pin.
  The pin's tooltip lists every visit in range (scout, time) and the count by pest.
- **Filter:** strings are built from **all** entries in the range (the route actually walked); columns use the
  pest/disease filter. A walked hexa with no matching finding gets a pin at ground level (no column), so the
  string still has somewhere to land.
- **Hexa centre** for sampling = mean of its Triads' centroids, from the stored Triad `geojson`.
- **Storage:** heights are served by their own endpoint and cache entry keyed by the grid's data version;
  the existing lattice payload and its version do not change, so no client re-downloads geometry because of
  this. The backfill fills that cache; it does not bump the geometry version.
- **Trees and hexas on one farm:** each block keeps its own 3D: tree blocks as today, hexa blocks with relief,
  columns and pins.
- **Network:** tiles were reachable from this server (HTTP 200, 2026-11-27). On a site without outbound access
  the job records which blocks it could not reach and the map draws them flat, labelled "ground height
  unavailable".

- **Test data:** kaitet.local has no scouting entries on Endebess hexas. Seed realistic walks there (user
  approved 2026-11-27): a few scouts, several days, entries a few metres to tens of metres apart along
  plausible routes through blocks, findings from the coffee pest/disease catalogue, times minutes apart with
  at least one >30 min break per day. Seeded entries are tagged so they can be removed in one step.

## Left to the builder

Component and file boundaries; the exact elevation storage format; the pin and pulse shapes and speed;  tooltip layout; test structure; how the kaitet
hexa backport in progress (`feat/kaitet-hexa-backport`, uncommitted) is folded in first.
