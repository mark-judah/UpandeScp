/**
 * The pest field as filled contours: GeoJSON for the Application Floor Plan map.
 *
 * Block by block: a block's own cells (lib/idw, interpolated from its own samples only) are
 * extended past its outline by their nearest value, rounded off (Catmull-Rom, 2x), cut into bands by
 * lib/contours and clipped to the block's polygon, so a band never spans two blocks. The part of a
 * block with no sample within reach, or a block with none at all, is returned as "unscouted" (drawn
 * hatched).
 *
 * Levels come from the field's cuts (mid = medium from, high = high from), seven bands:
 *   none < mid/4 <= low < mid <= medium < (mid+high)/2 <= medium+ < high <= high < 2·high <= high+ < 4·high <= high++
 * so the legend's None / Medium / High colours are bands of the map (band 0, 3 and 4).
 * With several observations, bands from medium up take the colour of the observation that is worst
 * there (lighter for medium, deeper for high); none and low stay green.
 */
import { contourGrid, fillNearest, joinSegments, mergeRings, upsample, type ClipPoly, type Ring } from "./contours";
import type { Cuts, Field, Grid, Poly } from "./idw";

export interface HeatContourInput {
  grid: Grid;
  polys: Poly[];
  cuts: Cuts;
  field: Field;
  /** several observations: their own fields (the map contours their max) */
  channels?: Field[];
  /** where a block counts as scouted: within this of one of its own samples (m) */
  radiusM?: number;
}
export interface HeatContours {
  bands: GeoJSON.FeatureCollection<GeoJSON.MultiPolygon, { c: string; band: number }>;
  lines: GeoJSON.FeatureCollection<GeoJSON.MultiLineString, { level: number }>;
  unscouted: GeoJSON.FeatureCollection<GeoJSON.MultiPolygon>;
}

/** Contour levels for the cuts: ascending thresholds (7 bands). */
export function contourLevels(c: Cuts): number[] {
  const { mid, high } = c;
  if (!Number.isFinite(mid) || !Number.isFinite(high)) return [0.05];
  return [mid / 4, mid, (mid + high) / 2, high, high * 2, high * 4];
}
/** Bands from here up are coloured by their dominant observation. */
export const DOMINANT_FROM = 2;

function rgb(h: string): [number, number, number] {
  const s = h.replace("#", "");
  const f = s.length === 3 ? s.replace(/./g, "$&$&") : s.slice(0, 6);
  const n = parseInt(f, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** a mixed toward b by t, as #rrggbb */
export function mix(a: string, b: string, t: number): string {
  const x = rgb(a), y = rgb(b);
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

/** Colour of each band of one observation: none/low green, medium amber, high red. */
export function bandColors(colors: [string, string, string]): string[] {
  const [g, a, r] = colors;
  return [g, mix(g, a, 0.45), mix(a, "#ffffff", 0.3), a, r, mix(r, "#000000", 0.2), mix(r, "#000000", 0.4)];
}
/** Colour of band `b` of an observation drawn in `obs` (several selected). */
export function obsBandColor(obs: string, b: number, none: [string, string]): string {
  if (b < DOMINANT_FROM) return none[b] ?? none[0];
  return [mix(obs, "#ffffff", 0.5), mix(obs, "#ffffff", 0.25), obs, mix(obs, "#000000", 0.14), mix(obs, "#000000", 0.26)][b - DOMINANT_FROM] ?? obs;
}

/** How strongly each band is painted: prevalence drives it. The highest band sits at 60%, each
 *  lower band fades from there, so a light infestation reads pale and only the worst spots
 *  carry full weight. (The colours alone at 92% were too saturated to read the map under them.) */
export const BAND_OPACITY_MAX = 0.6;
export const BAND_OPACITY_MIN = 0.15;
export const BAND_COUNT = 7;
export function bandOpacity(band: number): number {
  const b = Math.min(Math.max(band, 0), BAND_COUNT - 1);
  return BAND_OPACITY_MIN + ((BAND_OPACITY_MAX - BAND_OPACITY_MIN) * b) / (BAND_COUNT - 1);
}
/** The same ramp as a MapLibre expression on the band feature's ``band`` property. */
export const BAND_OPACITY_EXPR = [
  "interpolate", ["linear"], ["get", "band"],
  0, BAND_OPACITY_MIN,
  BAND_COUNT - 1, BAND_OPACITY_MAX,
] as const;

/** The colours as plain data (they cross to the worker): one observation's bands, and for
 *  several, each observation's own colour (channel order). */
export interface BandPalette {
  single: string[];
  obs?: string[];
}
export function paletteColorOf(p: BandPalette): (band: number, ch: number) => string {
  return (band, ch) => (ch < 0 || !p.obs ? p.single[band] : obsBandColor(p.obs[ch] ?? p.single[4], band, [p.single[0], p.single[1]]));
}

const UP = 2;
const PAD = 2;

export function heatContours(
  h: HeatContourInput,
  /** colour of band `band` where channel `ch` is worst (-1 = not split / one observation) */
  colorOf: (band: number, ch: number) => string,
): HeatContours {
  const { grid, field } = h;
  // Each level drawn 1% below itself: means of counts sit exactly on 0.5, 1, 2 over whole
  // plateaus, with estimates a hair under them at the plateau's edge (0.9993 next to 1), and a level
  // between the two would trace the grid cells in steps. A value at a level belongs to the band
  // above it (as classOf).
  const thresholds = contourLevels(h.cuts).map((t) => t * 0.99);
  const fields = h.channels?.length ? h.channels : [field];
  const R = h.radiusM ?? 120;
  const dx = (grid.east - grid.west) / grid.cols, dy = (grid.north - grid.south) / grid.rows;
  const byColor = new Map<string, { band: number; polys: GeoJSON.Position[][][] }>();
  const lineBy: GeoJSON.Position[][][] = thresholds.map(() => []);
  const unscouted: GeoJSON.Position[][][] = [];
  const ringOf = (r: GeoJSON.Position[]) => (r.length && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1]) ? [...r, r[0]] : r);
  // MapLibre tells outer rings from holes by their winding: outer counter-clockwise, holes clockwise
  // (RFC 7946). Clipped pieces come in either direction, so each is turned the right way.
  const wound = (rings: GeoJSON.Position[][]) =>
    rings.map((r, k) => {
      let a = 0;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
      // a > 0: clockwise in lng/lat
      return (k === 0) === a > 0 ? [...r].reverse() : r;
    });

  // each block's cell window
  const nT = grid.tags.length;
  const box = Array.from({ length: nT }, () => [Infinity, Infinity, -Infinity, -Infinity]);
  for (let r = 0; r < grid.rows; r++)
    for (let c = 0; c < grid.cols; c++) {
      const o = grid.owner[r * grid.cols + c];
      if (o < 0) continue;
      const b = box[o];
      if (c < b[0]) b[0] = c;
      if (r < b[1]) b[1] = r;
      if (c > b[2]) b[2] = c;
      if (r > b[3]) b[3] = r;
    }

  for (let t = 0; t < nT; t++) {
    const tag = grid.tags[t];
    const polys = h.polys.filter((p) => p.tag === tag);
    const b = box[t];
    if (!polys.length || !Number.isFinite(b[0])) continue;
    const c0 = b[0] - PAD, r0 = b[1] - PAD;
    const wc = b[2] - b[0] + 1 + 2 * PAD, wr = b[3] - b[1] + 1 + 2 * PAD;
    const n = wc * wr;
    /** this block's [value, dist] at a window sample from field f, or null where the cell is not
     *  the block's (overlapping outlines: the cell's other block, but this one's own estimate) */
    const own = (f: Field, wcI: number, wrI: number): [number, number] | null => {
      const c = c0 + wcI, r = r0 + wrI;
      if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) return null;
      const i = r * grid.cols + c;
      if (grid.owner[i] === t) return [f.value[i], f.dist[i]];
      if (!grid.also.get(i)?.includes(t)) return null;
      const hit = f.also?.get(i)?.find((x) => x[0] === t);
      return hit ? [hit[1], hit[2]] : [NaN, Infinity];
    };
    // window sample -> lng/lat (sample u, v of the upsampled window)
    const toLngLat = (u: number, v: number): GeoJSON.Position => [
      grid.west + (c0 + u / UP + 0.5) * dx,
      grid.north - (r0 + v / UP + 0.5) * dy,
    ];
    const toSample = (lng: number, lat: number): [number, number] => [
      ((lng - grid.west) / dx - 0.5 - c0) * UP,
      ((grid.north - lat) / dy - 0.5 - r0) * UP,
    ];
    const clip: ClipPoly[] = polys.map((p) => ({
      outer: p.outer.map(([x, y]) => toSample(x, y)),
      holes: p.holes.map((hr) => hr.map(([x, y]) => toSample(x, y))),
    }));
    const blockRings = () => polys.map((p) => wound([p.outer, ...p.holes].map((r) => ringOf(r as GeoJSON.Position[]))));

    // coverage: distance to the block's nearest own sample (any observation), smooth, so the
    // edge of the hatched part is a clean curve at R
    const cov = new Float32Array(n).fill(NaN);
    let any = false, gaps = false;
    for (let y = 0; y < wr; y++)
      for (let x = 0; x < wc; x++) {
        let d = NaN;
        for (const f of fields) {
          const o = own(f, x, y);
          if (!o) break;
          d = Number.isNaN(d) ? o[1] : Math.min(d, o[1]);
        }
        if (Number.isNaN(d)) continue;
        const ok = d < R;
        cov[y * wc + x] = Math.min(d, 2 * R);
        if (ok) any = true;
        else gaps = true;
      }
    if (!any) {
      unscouted.push(...blockRings());
      continue;
    }
    const toRings = (rings: Ring[]) => wound(rings.map((r) => ringOf(r.map(([u, v]) => toLngLat(u, v)))));
    if (gaps) {
      const u = upsample(fillNearest(cov, wc, wr), wc, wr, UP);
      const out = contourGrid({ cols: u.cols, rows: u.rows, channels: [u.values], thresholds: [R], clip, dominantFrom: 2 });
      for (const poly of mergeRings(out.bands.get("1:-1") ?? [])) unscouted.push(toRings(poly));
    }

    const chans = fields.map((f) => {
      const w = new Float32Array(n).fill(NaN);
      for (let y = 0; y < wr; y++)
        for (let x = 0; x < wc; x++) {
          const o = own(f, x, y);
          if (o) w[y * wc + x] = o[0];
        }
      // an observation with no value here sits at "nothing" rather than spreading another block's
      let has = false;
      for (let i = 0; i < n; i++) if (!Number.isNaN(w[i])) { has = true; break; }
      const filled = has ? fillNearest(w, wc, wr) : new Float32Array(n).fill(-1);
      return upsample(filled, wc, wr, UP);
    });
    const { cols, rows } = chans[0];
    const out = contourGrid({
      cols, rows, channels: chans.map((c) => c.values), thresholds, clip,
      dominantFrom: fields.length > 1 ? DOMINANT_FROM : thresholds.length + 1,
    });
    for (const [key, list] of out.bands) {
      const [band, ch] = key.split(":").map(Number);
      const c = colorOf(band, ch);
      let e = byColor.get(c);
      if (!e) byColor.set(c, (e = { band, polys: [] }));
      for (const poly of mergeRings(list)) e.polys.push(toRings(poly));
    }
    out.lines.forEach((segs, lv) => {
      for (const line of joinSegments(segs)) lineBy[lv].push(line.map(([u, v]) => toLngLat(u, v)) as never);
    });
  }

  return {
    bands: {
      type: "FeatureCollection",
      // low bands first: higher bands draw over them
      features: [...byColor.entries()]
        .sort((a, b) => a[1].band - b[1].band)
        .map(([c, e]) => ({ type: "Feature", properties: { c, band: e.band }, geometry: { type: "MultiPolygon", coordinates: e.polys } })),
    },
    lines: {
      type: "FeatureCollection",
      features: lineBy
        .map((ls, level) => ({ type: "Feature" as const, properties: { level }, geometry: { type: "MultiLineString" as const, coordinates: ls as unknown as GeoJSON.Position[][] } }))
        .filter((f) => f.geometry.coordinates.length),
    },
    unscouted: {
      type: "FeatureCollection",
      features: unscouted.length ? [{ type: "Feature", properties: {}, geometry: { type: "MultiPolygon", coordinates: unscouted } }] : [],
    },
  };
}

export const EMPTY_CONTOURS: HeatContours = {
  bands: { type: "FeatureCollection", features: [] },
  lines: { type: "FeatureCollection", features: [] },
  unscouted: { type: "FeatureCollection", features: [] },
};
