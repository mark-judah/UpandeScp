# Greenhouse partitions & layout — design

Date: 2026-12-09 · Branch: `altura-layout` (from main `ebeed9e8`) · First user: Altura Blooms

## Problem

Some farms partition a greenhouse into **sections** (partitions). Each section numbers
its beds from 1 again, and a centre path cuts every bed into an **A side** and a
**B side**. A scout reports "Section 2, bed 1A". SCP today only knows one bed number
per greenhouse (`Bed.bed`, an Int, which also names the core Bed). The partition also
decides where a variety grows, which is why it will later tie to upande_production.

## Decision

An SCP doctype declares the layout per greenhouse, the declaration is turned into the
core `Bed` / `Zone` rows SCP already uses, and SCP's maps keep working unchanged.

- **SCP Greenhouse Layout** (one per greenhouse, named by it), child **SCP Bed Partition**.
- **Core Bed = one bed side.** `Bed.bed` stays a whole number through the greenhouse
  (Section 1 1A = 1, 1B = 2, 2A = 3, ...), so no core change and every existing link
  (Scouting Entry.bed, Zone.bed) works. What people call it lives on four SCP fields
  on Bed: `custom_partition`, `custom_partition_bed`, `custom_bed_side`, `custom_bed_label`
  ("Section 2 · 1A").
- **Zones** are generated along each side's middle, zone 1 at the path, as the 2-point
  LineString with `line_id` (= bed number) and `zone_id` that `getBedsAndZones` and the
  React maps already decode.
- **Opt-in per greenhouse**: only greenhouses with a layout are affected; `use_partitions`
  off = beds numbered through (1A, 1B, 2A ...) with no sections.
- **Not in production yet**: partitions are SCP rows; the production link (variety per
  partition, Production Unit "Section") comes later. `SCP Bed Partition.variety` already
  sets `Bed.variety`.

## What the client declares (the wizard's steps)

1. **Greenhouse + outline** — the warehouse's Location (a 4-sided polygon). For Altura
   it was copied from the Security module's Farm Map Feature.
2. **Orientation** — entrance side (compass: N…NW), which hand is **A** walking in,
   whether the centre path runs along the long or the short side.
3. **Measurements (m)** — bed width; bed length per side (0 = to the side margin);
   path between beds; centre path width (0 = no centre path, no sides); side margin
   (wall → bed end); space at the entrance; space at the far end; path between
   partitions (blank = path between beds).
4. **Beds** — partitions in order from the entrance, each with a bed count and an
   optional variety; zones per bed side.
5. **Preview** — counts, fit ("beds use 160.2 m of 168.5 m; 8.3 m spare"), the bed
   lines on the map. A layout that does not fit refuses to save and says by how much.
6. **Generate** — writes Beds and Zones; large greenhouses run in the background.

## Generation rules (`geo/greenhouse_layout.py`, pure; `geo/greenhouse_layout_api.py`)

- Local metric frame on the outline; origin = middle of the entrance wall; `u` in from
  the entrance; A = left/right of `u`.
- Along `u`: entrance_space, then per partition its beds (bed_width, bed_gap between),
  partition_gap between partitions, end_space; must be ≤ greenhouse length (5 cm slack).
- Across: each side runs from the centre path edge outwards for bed_length
  (or to side_margin).
- Re-generating updates in place by bed number. Beds/zones the layout no longer has are
  deleted only if nothing references them (Scouting Entry bed/zone, Scouting Entry
  Metadata zones, Sprayer GPS Log zone); referenced rows are kept and reported.
- Pre-checks: greenhouse has a farm, warehouse type Greenhouse, and the farm's Farm Type
  has **Has Beds** and **Has Zones** (core Bed/Zone validation requires them).

## Left for the workflows work

- React wizard (steps above) using `preview_layout` (returns GeoJSON) and `generate_layout`.
- Show `custom_bed_label` wherever a bed is shown (scout app bed picker, heatmaps,
  Application Floor Plan bed scope "Specific Bed(s)" → by partition/side).
- Scout app: pick partition → bed → side → zone, or tap the map.
- Production link: Production Unit type "Section" ↔ SCP Bed Partition; variety per partition.
- A site-level switch in Scouting and Crop Protection Settings to show the wizard.
