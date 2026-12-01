import { hexaKeyOf } from "@/lib/scout-walks";
/** The two plain numbers on the hexa map's top chip. Internal cell keys never reach the UI. */
export interface ScopeStats {
  /** scouted share of the mapped area in scope, 0-100 (null when nothing is mapped) */
  areaPct: number | null;
  /** distinct places a record was taken in range */
  stations: number;
}

/**
 * Area visited = triads covered (within the inspected radius of a station, ``covered``) ÷ all triads
 * in scope; stations = distinct station triads in scope. ``scope`` is the block picked, else every
 * block of the farm shown; ``counts`` is the lattice index (block -> [cells, groups]). Without
 * ``covered`` only the station triads count as covered.
 */
export function scopeStats(
  entries: { triad?: string | null; block?: string | null }[],
  counts: Record<string, [number, number]>,
  scope: ReadonlySet<string>,
  covered?: Iterable<string>,
): ScopeStats {
  const seen = new Set<string>();
  for (const e of entries) if (e.triad && scope.has(e.block || "")) seen.add(e.triad);
  let area = seen.size;
  if (covered) {
    area = 0;
    for (const k of covered) if (scope.has(blockOf(k))) area++;
  }
  let total = 0;
  for (const b of scope) total += counts[b]?.[0] ?? 0;
  return { areaPct: total > 0 ? Math.min(100, (area / total) * 100) : null, stations: seen.size };
}

/** A triad name's block ("<block> - Hexa <n> - Triad <t>"). */
function blockOf(triad: string): string {
  const k = hexaKeyOf(triad);
  return k ? k.block : "";
}

/** "Area visited" text: one decimal under 10%, whole numbers above, "<1%" when only a sliver. */
export function formatPct(p: number): string {
  if (p > 0 && p < 1) return "<1%";
  return `${p < 10 ? p.toFixed(1).replace(/\.0$/, "") : Math.round(p)}%`;
}
