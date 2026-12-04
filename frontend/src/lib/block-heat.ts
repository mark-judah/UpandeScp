/**
 * The block viewlets' heat thumbnails: a small heat map of one block's recent pest and disease
 * pressure, drawn the way the Application Floor Plan's own map draws it (the inverse-distance
 * smear of lib/idw across the block, the pest's own colour, opacity by level — lib/pest-tone,
 * DEFAULT_CUTS), so the planner reads the same picture on the card as on the map.
 *
 * Pure: the server's compact block heat in, pixels and outline out. The canvas is the
 * component's. No WebGL, a grid of ~1500 cells per block.
 */
import {
  buildGrid, DEFAULT_CUTS, idwField, makeFrame, polysFromGeojson, renderRgba, samplesToGrid,
  type Poly,
} from "@/lib/idw";
import { FIELD_ALPHAS, heatStyleOf, type HeatStyle } from "@/lib/pest-tone";
import { featureTag } from "@/lib/block-groups";

export interface HeatObs {
  kind: "pest" | "disease";
  name: string;
  count: number;
}
/** One block as the server sends it (open_field.get_block_heat). */
export interface BlockHeat {
  visits: number;
  /** most seen first */
  obs: HeatObs[];
  /** [lng, lat, visits] per scouted place */
  locs: Array<[number, number, number]>;
  /** [place index, observation index, count] */
  hits: Array<[number, number, number]>;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Index of the observation a card shows: the plan's target when the block has one that was
 *  seen, else the planner's own pick, else the most seen. -1 when nothing was seen. */
export function activeObs(heat: BlockHeat | undefined, targets: string[] = [], chosen?: string | null): number {
  if (!heat?.obs.length) return -1;
  for (const t of targets) {
    const i = heat.obs.findIndex((o) => same(o.name, t));
    if (i >= 0) return i;
  }
  if (chosen) {
    const i = heat.obs.findIndex((o) => same(o.name, chosen));
    if (i >= 0) return i;
  }
  return 0;
}

/** True when the shown observation is the plan's target (the card says so). */
export const followsTarget = (heat: BlockHeat | undefined, targets: string[] = []) =>
  !!heat && targets.some((t) => heat.obs.some((o) => same(o.name, t)));

/** Per scouted place: finds of the observation per visit. Clean places are real zeros. */
export function samplesFor(heat: BlockHeat, obs: number): Array<{ lng: number; lat: number; v: number }> {
  const found = new Map<number, number>();
  for (const [loc, o, n] of heat.hits) if (o === obs) found.set(loc, (found.get(loc) || 0) + n);
  return heat.locs.map(([lng, lat, visits], i) => ({ lng, lat, v: (found.get(i) || 0) / Math.max(visits, 1) }));
}

export type HeatLevel = "none" | "low" | "medium" | "high";

/** The worst level reached anywhere on the block, by the same cuts as the map. */
export function levelOfBlock(heat: BlockHeat | undefined, obs: number): HeatLevel {
  if (!heat || obs < 0) return "none";
  const peak = Math.max(0, ...samplesFor(heat, obs).map((s) => s.v));
  return peak <= 0 ? "none" : peak >= DEFAULT_CUTS.high ? "high" : peak >= DEFAULT_CUTS.mid ? "medium" : "low";
}

export interface Thumbnail {
  cols: number;
  rows: number;
  rgba: Uint8ClampedArray;
  /** width / height of the block's box */
  aspect: number;
  /** rings of the block outline, x and y in 0..1 of the box (y down) */
  outline: Array<Array<[number, number]>>;
}

/** The box of every ring, as a Poly each, so a block with no mapped polygon still gets a frame. */
function polysOfBlock(block: string, features: Array<{ geometry: any; properties?: any }>, heat: BlockHeat): Poly[] {
  const mine = features.filter((f) => f.geometry && featureTag(f) === block);
  const polys = polysFromGeojson({ features: mine }, () => block);
  if (polys.length) return polys;
  // No outline mapped: a rectangle around the scouted places.
  if (!heat.locs.length) return [];
  const xs = heat.locs.map((l) => l[0]), ys = heat.locs.map((l) => l[1]);
  const pad = 0.0001;
  const [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
  return polysFromGeojson(
    { features: [{ geometry: { type: "Polygon", coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] } }] },
    () => block,
  );
}

const CELLS = 1500;

/** The heat of one observation across one block, or null when the block has no usable shape. */
export function buildThumbnail(
  block: string,
  features: Array<{ geometry: any; properties?: any }>,
  heat: BlockHeat | undefined,
  obs: number,
  hex: string,
  explicitStyle?: string | null,
): Thumbnail | null {
  if (!heat) return null;
  const polys = polysOfBlock(block, features, heat);
  if (!polys.length) return null;
  const lat0 = (Math.min(...polys.map((p) => p.minY)) + Math.max(...polys.map((p) => p.maxY))) / 2;
  const lng0 = Math.min(...polys.map((p) => p.minX));
  const frame = makeFrame(lng0, lat0);
  const w = (Math.max(...polys.map((p) => p.maxX)) - lng0) * frame.mx;
  const h = (Math.max(...polys.map((p) => p.maxY)) - Math.min(...polys.map((p) => p.minY))) * frame.my;
  if (!(w > 0 && h > 0)) return null;
  const grid = buildGrid(polys, frame, Math.max(1, Math.sqrt((w * h) / CELLS)), CELLS * 1.3);
  if (!grid) return null;

  const style: HeatStyle = heatStyleOf(explicitStyle, false);
  const reach = Math.max(grid.cellM * 2.5, Math.min(120, Math.sqrt(w * h) / 3));
  const samples = obs >= 0 ? samplesToGrid(grid, samplesFor(heat, obs)) : [];
  // Smear: the inverse-distance field. Solid: each scouted place is a patch of its own.
  const radius = style === "Solid" ? Math.max(grid.cellM * 2, 12) : reach;
  const field = idwField(grid, samples, { k: 8, power: 2, radiusM: radius });
  const rgba = renderRgba(grid, field, DEFAULT_CUTS, [hex, hex, hex], radius, FIELD_ALPHAS);

  const spanX = grid.east - grid.west, spanY = grid.north - grid.south;
  const outline = polys.map((p) => p.outer.map(([x, y]): [number, number] => [(x - grid.west) / spanX, (grid.north - y) / spanY]));
  return { cols: grid.cols, rows: grid.rows, rgba, aspect: (grid.cols * grid.cellM) / (grid.rows * grid.cellM), outline };
}

/** The card's lines: the top `n` observations with their counts. */
export const topObs = (heat: BlockHeat | undefined, n = 3): HeatObs[] => (heat?.obs ?? []).slice(0, n);
