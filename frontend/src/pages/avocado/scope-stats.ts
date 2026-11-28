/** The two plain numbers on the hexa map's top chip. Internal cell keys never reach the UI. */
export interface ScopeStats {
  /** scouted share of the mapped area in scope, 0-100 (null when nothing is mapped) */
  areaPct: number | null;
  /** distinct places a record was taken in range */
  stations: number;
}

/**
 * Visited lattice cells ÷ all cells in scope. ``scope`` is the block picked, else every block of
 * the farm shown; ``counts`` is the lattice index (block -> [cells, groups]).
 */
export function scopeStats(
  entries: { triad?: string | null; block?: string | null }[],
  counts: Record<string, [number, number]>,
  scope: ReadonlySet<string>,
): ScopeStats {
  const seen = new Set<string>();
  for (const e of entries) if (e.triad && scope.has(e.block || "")) seen.add(e.triad);
  let total = 0;
  for (const b of scope) total += counts[b]?.[0] ?? 0;
  return { areaPct: total > 0 ? Math.min(100, (seen.size / total) * 100) : null, stations: seen.size };
}

/** "Area visited" text: one decimal under 10%, whole numbers above, "<1%" when only a sliver. */
export function formatPct(p: number): string {
  if (p > 0 && p < 1) return "<1%";
  return `${p < 10 ? p.toFixed(1).replace(/\.0$/, "") : Math.round(p)}%`;
}
