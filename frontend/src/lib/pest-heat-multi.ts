/** The Application Floor Plan field for SEVERAL pests/diseases at once.
 *
 *  One shared grid; each selected observation gets its own IDW field on it,
 *  interpolated block by block (same default bands, so values compare directly).
 *  The map contours the WORST of them (the max) and colours each band region by
 *  the observation that is worst there (lib/contours: the boundary between two
 *  observations is where their fields cross, as smooth as a band edge). A place
 *  where everything selected is at zero is the plain "none" green.
 *
 *  The block ranking uses that same worst-of field (mean over the block's
 *  filled cells), so the list order matches what the map shows. Summing would
 *  add pest counts to disease severities, which are different units. */
import type { ScoutingEntry } from "./scouting-types";
import type { TrapLocations } from "./scouting-api";
import {
  buildGrid, DEFAULT_CUTS, idwField, makeFrame, polysFromGeojson, polysNear, samplesToGrid,
  summarizeByOwner, type Field,
} from "./idw";
import { buildHeatPoints, FIELD_RADIUS_M, type FieldResult, type ObsKind } from "./pest-heat";

export type Obs = { kind: ObsKind; name: string };
export const obsKeyOf = (o: Obs) => `${o.kind}|${o.name}`;

export type OkField = Extract<FieldResult, { kind: "ok" }>;
export type MultiField =
  | (OkField & {
      /** the selected observations, in channel order */
      obs: Obs[];
      /** per observation (same order): its own field (NaN where it has no sample) */
      channels: Field[];
      /** block tag -> key of the observation that is the worst on most of its filled area */
      dominant: Map<string, string>;
      /** key -> cells it dominates (for the legend) */
      share: Map<string, number>;
    })
  | { kind: "no-samples" }
  | { kind: "no-blocks" };

export function computeMultiField(
  entries: ScoutingEntry[],
  selected: Obs[],
  blocks: { features: Array<{ geometry: any; properties?: any }> },
  fixedTraps: TrapLocations,
  tagOf: (props: any) => string,
  /** As computeField's: lay the grid out from the whole window so week slices share it. */
  gridEntries?: ScoutingEntry[],
): MultiField {
  const per = selected.map((o) => ({ o, pts: buildHeatPoints(entries, o, fixedTraps) }));
  const all = per.flatMap((p) => p.pts);
  const gall = gridEntries ? selected.flatMap((o) => buildHeatPoints(gridEntries, o, fixedTraps)) : all;
  if (!gall.length) return { kind: "no-samples" };
  const lat0 = gall.reduce((s, p) => s + p.lat, 0) / gall.length;
  const lng0 = gall.reduce((s, p) => s + p.lng, 0) / gall.length;
  const frame = makeFrame(lng0, lat0);
  const polys = polysNear(polysFromGeojson(blocks, tagOf), gall, FIELD_RADIUS_M, frame);
  const grid = buildGrid(polys, frame, 10, 40_000);
  if (!grid) return { kind: "no-blocks" };

  const n = grid.cols * grid.rows;
  const value = new Float32Array(n).fill(NaN);
  const dist = new Float32Array(n).fill(Infinity);
  const who = new Int16Array(n).fill(-1);
  const channels = per.map(({ pts }, k) => {
    if (!pts.length) return { value: new Float32Array(n).fill(NaN), dist: new Float32Array(n).fill(Infinity) } as Field;
    const f = idwField(grid, samplesToGrid(grid, pts, true), { k: 8, power: 2, radiusM: FIELD_RADIUS_M });
    for (let i = 0; i < n; i++) {
      if (f.dist[i] < dist[i]) dist[i] = f.dist[i];
      const v = f.value[i];
      if (Number.isNaN(v)) continue;
      if (Number.isNaN(value[i]) || v > value[i]) {
        value[i] = v;
        if (v > 0) who[i] = k;
      }
    }
    return f;
  });
  const field: Field = { value, dist };
  const cuts = DEFAULT_CUTS;

  const share = new Map<string, number>();
  const byBlock = new Map<number, Map<number, number>>();
  for (let i = 0; i < n; i++) {
    const k = who[i];
    if (grid.owner[i] < 0 || k < 0) continue;
    const key = obsKeyOf(per[k].o);
    share.set(key, (share.get(key) || 0) + 1);
    const m = byBlock.get(grid.owner[i]) ?? new Map<number, number>();
    m.set(k, (m.get(k) || 0) + 1);
    byBlock.set(grid.owner[i], m);
  }

  const dominant = new Map<string, string>();
  grid.tags.forEach((tag, ownerIdx) => {
    const m = byBlock.get(ownerIdx);
    if (!m) return;
    let bk = -1, bc = -1;
    for (const [k, cnt] of m)
      if (cnt > bc || (cnt === bc && obsKeyOf(per[k].o) < obsKeyOf(per[bk].o))) { bk = k; bc = cnt; }
    dominant.set(tag, obsKeyOf(per[bk].o));
  });

  return {
    kind: "ok", grid, polys, cuts, field, blocks: summarizeByOwner(grid, field, cuts), samples: all.length,
    traps: all.filter((p) => p.trap).length, hits: all.filter((p) => p.v > 0).length,
    obs: per.map((p) => p.o), channels, dominant, share,
  };
}

/** Block ranking: the worst-of mean, then the red share. */
export function rankBlocks<T extends { tag: string; mean: number; redShare: number; coverage: number }>(blocks: T[]): T[] {
  return blocks.filter((b) => b.tag && b.coverage > 0).sort((x, y) => y.mean - x.mean || y.redShare - x.redShare);
}
