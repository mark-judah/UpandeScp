# Source-tagged pest counts (trap vs tree) — design

Date: 2026-12-11 · Status: proposed

## Why

The Lokitela weekly email reads only scouts' tree observations (`Pests Scouting Entry` on
entries whose `block` is set). Trap catches (`Trap Scouting Entry`, filed on entries whose
`greenhouse` holds the block) are ignored. The farm's own weekly workbook works from
McPhail / Delta / Fem-track trap catches per trap group. Week 50: the email showed fruit fly 0
on the 2022 and 2023 plantings, where the farm has both fruit flies over threshold.

The user wants every count to carry its source, figures per source, and a combined total.

## Goals

- Every per-ha figure is per **source**: `trap` (by trap type) or `tree` (visual observation;
  fruit damage kept apart from live insects).
- A trap's catch is spread over the **area its trap covers** (the trap group), not the one
  block it stands in.
- Alerts and the red "above threshold" judge **each source against its own threshold**
  (user decision 2026-12-11). The combined total is shown, never alerted on.
- The weekly email shows, per block group and observation: Traps, Trees, Total.

## Non-goals

- Changing what scouts record in the app (the app already sends trap readings).
- Seeding Scale / Fem-track thresholds (separate step, farm's units).

## Decisions

1. **Which pest a trap counts for** comes from the trap's type, configured per site
   (`McPhail`/`Bactrocera` → Fruit fly (Bactocera); `Ceratitis` → Fruit fly (Ceratitis);
   `Crytrack Lure` / `Delta` / `FCM` → FCM; `Femtrack Lure` → caterpillars/loopers). A reading
   of another pest on a trap is kept and shown in data notes as "off-target", not counted.
   The map lives in settings (no hard-coded names in code).
2. **Trap coverage**: a trap covers its own block plus any blocks listed on it (new child table
   "Covers blocks" on Trap). Blocks with no trap of a type inherit nothing (shown "no trap").
   Lokitela's groups are seeded from the farm's workbook groups ("D 6,7 & 8", "MI 11 & 12", …).
3. **Per-ha**: trap source = sum of catches of the trap's target pest in the ISO week ÷ the
   covered area (the farm's method). Tree source = today's per-block cumulative ÷ block area.
4. **Thresholds per source**: Pest Filter gets a per-source threshold (trap per ha, tree per ha);
   the existing `cumulative_per_ha_threshold` becomes the tree one, and the fruit fly 1/ha moves
   to the trap one for Lokitela.
5. Fruit damage records ("Damages" stage) are reported as their own line, not added to insects.

## Data gaps to close on live (not code)

- The 2024 planting (Airstrip, Dairy 5–9, Mima 9–15) has no McPhail traps in SCP; the farm reads
  one per group. They must be added (with positions) before its trap figures can exist.
- How often McPhail traps are read: SCP has one reading per trap this week; the farm's totals
  are ~8–10x higher on the 2022 planting. Confirm with Lokitela.

## Left to the builder

Query shape, caching, email layout of the three lines, tests.
