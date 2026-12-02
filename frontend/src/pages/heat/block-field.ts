/**
 * Block heat map: the pure maths behind the farm overview and the focused block terrain.
 *
 * No DOM, no three.js. Everything is in plain numbers so it can be unit tested:
 *
 *  - what one scouting visit says about a pest (`entryValue`), and the per-place samples a
 *    block's visits make (`pointValues`, one per ~1 m spot, mean over visits);
 *  - each block's pressure for the overview (`blockPressures`);
 *  - a local metre frame turned so the block's long side runs along x (`frameFor`), which is
 *    what lets the side views show the whole block as one profile;
 *  - the height field over the block (`heightField`): a Gaussian-kernel surface (smooth, no
 *    bull's-eyes, never above the highest reading), sampled on a grid clipped to the block
 *    polygon. Grid points just outside the outline are pulled onto it, so the surface's edge is
 *    the outline itself, not a staircase;
 *  - contour lines (`contours`, marching squares) and the profile along the block
 *    (`sideProfile`), the highest and the mean reading per stretch;
 *  - the colour ramp: calm sage for lows, through gold and orange, to red for highs.
 */
import type { ScoutingEntry } from "@/lib/scouting-types";
import { entryPoint } from "@/lib/unit-key";
import { mapIsDark } from "@/lib/map-theme";

export type ObsKind = "pest" | "disease";
export interface ObsRef {
  kind: ObsKind;
  name: string;
}
/** "count": finds per visit. "incidence": share of visits (in %) where it was found. */
export type HeatMode = "count" | "incidence";

export const sameObs = (a: ObsRef | null, b: ObsRef | null) =>
  a === b || (!!a && !!b && a.kind === b.kind && a.name === b.name);

/** What a map shows: one pest or disease, several summed, or null for everything together. */
export type ObsSel = ObsRef | ObsRef[] | null;

/** What one visit found of the selection (null = every pest and disease together). With several
 *  selected it is their sum for the visit. */
export function entryValue(e: ScoutingEntry, obs: ObsSel, mode: HeatMode): number {
  const list = obs == null ? null : Array.isArray(obs) ? obs : [obs];
  const pestNames = list ? new Set(list.filter((o) => o.kind === "pest").map((o) => o.name)) : null;
  const diseaseNames = list ? new Set(list.filter((o) => o.kind === "disease").map((o) => o.name)) : null;
  let n = 0;
  if (!pestNames || pestNames.size)
    for (const p of e.pests_scouting_entry || []) {
      if (!p.pest || (pestNames && !pestNames.has(p.pest))) continue;
      n += Number(p.count) > 0 ? Number(p.count) : 1;
    }
  if (!diseaseNames || diseaseNames.size)
    for (const d of e.diseases_scouting_entry || []) {
      if (!d.disease || (diseaseNames && !diseaseNames.has(d.disease))) continue;
      n += 1;
    }
  return mode === "incidence" ? (n > 0 ? 100 : 0) : n;
}

export interface PointValue {
  lng: number;
  lat: number;
  /** mean over the visits at this spot */
  v: number;
  visits: number;
}

/** One sample per ~1 m spot (5 decimals), the mean of its visits. Visits without a position
 *  are left out: they cannot be placed on the block. Zero where scouted and not found. */
export function pointValues(entries: ScoutingEntry[], obs: ObsSel, mode: HeatMode): PointValue[] {
  const m = new Map<string, { lng: number; lat: number; sum: number; n: number }>();
  for (const e of entries) {
    const p = entryPoint(e);
    if (!p) continue;
    const key = `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
    const v = entryValue(e, obs, mode);
    const a = m.get(key);
    if (a) {
      a.sum += v;
      a.n++;
    } else m.set(key, { lng: p[0], lat: p[1], sum: v, n: 1 });
  }
  return [...m.values()].map((a) => ({ lng: a.lng, lat: a.lat, v: a.sum / a.n, visits: a.n }));
}

export interface BlockPressure {
  block: string;
  /** mean over the block's scouted spots */
  mean: number;
  /** the highest spot */
  peak: number;
  points: number;
  visits: number;
}

/** Group visits by their block. */
export function entriesByBlock(entries: ScoutingEntry[]): Map<string, ScoutingEntry[]> {
  const m = new Map<string, ScoutingEntry[]>();
  for (const e of entries) {
    const b = e.block || "";
    if (!b) continue;
    const l = m.get(b);
    if (l) l.push(e);
    else m.set(b, [e]);
  }
  return m;
}

/** Each block's pressure for the overview: the mean of its spots, so a block scouted twice as
 *  often does not read twice as bad. */
export function blockPressures(
  byBlock: Map<string, ScoutingEntry[]>,
  obs: ObsSel,
  mode: HeatMode,
): Map<string, BlockPressure> {
  const out = new Map<string, BlockPressure>();
  for (const [block, list] of byBlock) {
    const pts = pointValues(list, obs, mode);
    if (!pts.length) continue;
    let sum = 0, peak = 0, visits = 0;
    for (const p of pts) {
      sum += p.v;
      if (p.v > peak) peak = p.v;
      visits += p.visits;
    }
    out.set(block, { block, mean: sum / pts.length, peak, points: pts.length, visits });
  }
  return out;
}

/** Blocks, highest first (ties by name). */
export function rankPressures(p: Map<string, BlockPressure>): BlockPressure[] {
  return [...p.values()].sort((a, b) => b.mean - a.mean || b.peak - a.peak || a.block.localeCompare(b.block));
}

/** Fewer scouted spots than this and a block's mean is a hint, not a reading. */
export const MIN_SPOTS = 3;
export const isThin = (p: { points: number }) => p.points < MIN_SPOTS;

/** Blocks split for the ranking: the ones with enough scouting, highest first, then the thin
 *  ones (also highest first) that are listed apart so a single spot cannot top the list. */
export function splitRanked(p: Map<string, BlockPressure>): { ranked: BlockPressure[]; thin: BlockPressure[] } {
  const all = rankPressures(p);
  return { ranked: all.filter((b) => !isThin(b)), thin: all.filter(isThin) };
}

// ---------------------------------------------------------------- geometry

export type LngLat = [number, number];
/** One polygon: outer ring then holes (GeoJSON order). */
export type PolyRings = LngLat[][];
export type XY = [number, number];
export type LocalPoly = XY[][];

const M_PER_DEG = 111_320;

export interface LocalFrame {
  lng0: number;
  lat0: number;
  mx: number;
  my: number;
  /** angle (rad) of the block's long axis from east, counter-clockwise */
  theta: number;
  cos: number;
  sin: number;
}

/** A GeoJSON Polygon / MultiPolygon as a list of polygons. */
export function polysOfGeometry(g: { type?: string; coordinates?: unknown } | null | undefined): PolyRings[] {
  if (!g) return [];
  if (g.type === "Polygon") return [g.coordinates as PolyRings];
  if (g.type === "MultiPolygon") return g.coordinates as PolyRings[];
  return [];
}

/** Centre the frame on the block (area centroid) and turn it so its long side runs along x:
 *  the principal axis of the outline's area moments, so how densely the outline was digitised
 *  does not tilt it. */
export function frameFor(polys: PolyRings[]): LocalFrame {
  // a provisional origin keeps the sums well-conditioned
  const first = polys[0]?.[0]?.[0] ?? [0, 0];
  const lat0p = first[1];
  const mx = M_PER_DEG * Math.cos((lat0p * Math.PI) / 180);
  const my = M_PER_DEG;
  let A = 0, Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0;
  for (const p of polys) {
    const ring = p[0] || [];
    let a = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const x0 = (ring[i][0] - first[0]) * mx, y0 = (ring[i][1] - first[1]) * my;
      const x1 = (ring[j][0] - first[0]) * mx, y1 = (ring[j][1] - first[1]) * my;
      const c = x0 * y1 - x1 * y0;
      a += c / 2;
      sx += ((x0 + x1) * c) / 6;
      sy += ((y0 + y1) * c) / 6;
      sxx += ((x0 * x0 + x0 * x1 + x1 * x1) * c) / 12;
      syy += ((y0 * y0 + y0 * y1 + y1 * y1) * c) / 12;
      sxy += ((x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c) / 24;
    }
    const sg = a < 0 ? -1 : 1; // either winding
    A += sg * a; Sx += sg * sx; Sy += sg * sy; Sxx += sg * sxx; Syy += sg * syy; Sxy += sg * sxy;
  }
  let cx = 0, cy = 0, cxx = 0, cyy = 0, cxy = 0;
  if (A > 0) {
    cx = Sx / A;
    cy = Sy / A;
    cxx = Sxx / A - cx * cx;
    cyy = Syy / A - cy * cy;
    cxy = Sxy / A - cx * cy;
  }
  const lng0 = first[0] + cx / mx;
  const lat0 = first[1] + cy / my;
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  return { lng0, lat0, mx, my, theta, cos: Math.cos(theta), sin: Math.sin(theta) };
}

/** lng/lat → metres in the turned frame (x along the long side). */
export function toLocal(f: LocalFrame, lng: number, lat: number): XY {
  const dx = (lng - f.lng0) * f.mx, dy = (lat - f.lat0) * f.my;
  return [dx * f.cos + dy * f.sin, -dx * f.sin + dy * f.cos];
}

/** North as a unit vector in the turned frame. */
export function northInFrame(f: LocalFrame): XY {
  return [f.sin, f.cos];
}

export function localPolys(f: LocalFrame, polys: PolyRings[]): LocalPoly[] {
  return polys.map((rings) => rings.map((r) => r.map((c) => toLocal(f, c[0], c[1]))));
}

function inRing(x: number, y: number, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function inPolys(x: number, y: number, polys: LocalPoly[]): boolean {
  for (const p of polys) {
    if (!p[0] || !inRing(x, y, p[0])) continue;
    let hole = false;
    for (let h = 1; h < p.length; h++) if (inRing(x, y, p[h])) hole = true;
    if (!hole) return true;
  }
  return false;
}

/** The closest point on any ring of the polygons. */
export function nearestOnOutline(x: number, y: number, polys: LocalPoly[]): XY {
  let best: XY = [x, y];
  let bd = Infinity;
  for (const p of polys)
    for (const r of p)
      for (let i = 0; i < r.length; i++) {
        const a = r[i], b = r[(i + 1) % r.length];
        const vx = b[0] - a[0], vy = b[1] - a[1];
        const L2 = vx * vx + vy * vy;
        let t = L2 > 0 ? ((x - a[0]) * vx + (y - a[1]) * vy) / L2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = a[0] + t * vx, qy = a[1] + t * vy;
        const d = (qx - x) * (qx - x) + (qy - y) * (qy - y);
        if (d < bd) {
          bd = d;
          best = [qx, qy];
        }
      }
  return best;
}

export function polysBounds(polys: LocalPoly[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polys)
    for (const [x, y] of p[0] || []) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  return { minX, minY, maxX, maxY };
}

// ---------------------------------------------------------------- surface

export interface Sample {
  x: number;
  y: number;
  v: number;
}

/** Kernel width: about the spacing between neighbouring samples, so the surface flows from one
 *  scouted spot to the next without a dimple at each. */
export function bandwidthFor(samples: Sample[], longSide: number): number {
  const lo = Math.max(3, longSide / 30), hi = Math.max(lo, longSide / 4);
  if (samples.length < 2) return Math.max(lo, longSide / 6);
  const nn: number[] = [];
  const S = samples.length > 400 ? samples.filter((_, i) => i % Math.ceil(samples.length / 400) === 0) : samples;
  for (const a of S) {
    let best = Infinity;
    for (const b of samples) {
      if (a === b) continue;
      const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
      if (d > 0 && d < best) best = d;
    }
    if (Number.isFinite(best)) nn.push(Math.sqrt(best));
  }
  if (!nn.length) return Math.max(lo, longSide / 6);
  nn.sort((a, b) => a - b);
  const med = nn[Math.floor(nn.length / 2)];
  return Math.min(hi, Math.max(lo, med * 1.6));
}

/** The estimate at (x, y): inverse distance, softened near each spot and tapered by a Gaussian
 *  of width `h`. A scouted spot keeps (nearly) its own reading, so a high count stays a peak
 *  instead of being averaged away by its clean neighbours; between spots the surface flows; and a
 *  whisper of plain inverse distance lets ground far from every spot take the nearest readings
 *  rather than zero. `conf` (0..1) says how much measured ground is near. */
export function kernelAt(samples: Sample[], h: number, x: number, y: number): { v: number; conf: number } {
  if (!samples.length) return { v: 0, conf: 0 };
  const inv2h2 = 1 / (2 * h * h);
  const soft = 0.04 * h * h;
  const cut = 16 * h * h;
  let num = 0, den = 0, g = 0;
  for (const s of samples) {
    const d2 = (s.x - x) ** 2 + (s.y - y) ** 2;
    const gw = d2 < cut ? Math.exp(-d2 * inv2h2) : 0;
    const w = (gw * h * h) / (d2 + soft) + (1e-6 * h * h) / (d2 + h * h);
    num += w * s.v;
    den += w;
    g += gw;
  }
  return { v: den > 0 ? num / den : 0, conf: 1 - Math.exp(-g) };
}

export interface HeightField {
  cols: number;
  rows: number;
  minX: number;
  minY: number;
  step: number;
  /** vertex positions (metres, turned frame); outline-snapped where the grid point was outside */
  px: Float32Array;
  py: Float32Array;
  value: Float32Array;
  conf: Float32Array;
  /** what is drawn: the estimate, eased down to the ground where no scouted spot is near, so
   *  unscouted ground lies flat instead of standing as a plateau of the block's average */
  shown: Float32Array;
  /** 1 = grid point inside the block, 2 = pulled onto the outline, 0 = unused */
  kind: Uint8Array;
  /** triangles (vertex indices) */
  index: Uint32Array;
  /** highest / mean estimate over the used vertices */
  peak: number;
  mean: number;
  bandwidth: number;
}

/** How much of an estimate stands up, from its confidence: none far from every scouted spot,
 *  all of it within about one kernel width of one. */
export function reach(conf: number): number {
  const t = Math.min(1, Math.max(0, (conf - 0.05) / 0.45));
  return t * t * (3 - 2 * t);
}

/** The grid step of a block's height field (metres), about `res` vertices along its long side. */
export function stepFor(polys: LocalPoly[], res = 96): number {
  const b = polysBounds(polys);
  return Math.max(b.maxX - b.minX, b.maxY - b.minY) / Math.max(8, res - 1);
}

/** The drawn height at (x, y): bilinear over the field's `shown` grid, using only the vertices
 *  that exist (the grid is clipped to the block), so it follows the surface and never invents
 *  a cliff at the outline. 0 where no vertex is near. */
export function sampleShown(f: HeightField, x: number, y: number): number {
  const gx = (x - f.minX) / f.step, gy = (y - f.minY) / f.step;
  const c0 = Math.floor(gx), r0 = Math.floor(gy);
  const fx = gx - c0, fy = gy - r0;
  let sum = 0, wsum = 0;
  for (let dr = 0; dr <= 1; dr++)
    for (let dc = 0; dc <= 1; dc++) {
      const c = c0 + dc, r = r0 + dr;
      if (c < 0 || r < 0 || c >= f.cols || r >= f.rows) continue;
      const i = r * f.cols + c;
      if (!f.kind[i]) continue;
      const w = (dc ? fx : 1 - fx) * (dr ? fy : 1 - fy);
      sum += w * f.shown[i];
      wsum += w;
    }
  return wsum > 1e-6 ? sum / wsum : 0;
}

/** out[i] = from[i] + (to[i] - from[i]) * k: the morph between two surfaces. */
export function lerpInto(out: Float32Array, from: ArrayLike<number>, to: ArrayLike<number>, k: number): Float32Array {
  for (let i = 0; i < out.length; i++) out[i] = from[i] + (to[i] - from[i]) * k;
  return out;
}

/** The surface of surfaces: a plateau of one value over every used vertex (the block as the
 *  overview stood it), the morph's starting point. */
export function plateauHeights(kind: ArrayLike<number>, h: number): Float32Array {
  const out = new Float32Array(kind.length);
  for (let i = 0; i < out.length; i++) if (kind[i]) out[i] = h;
  return out;
}

/** The surface over the block, about `res` vertices along its long side. */
export function heightField(polys: LocalPoly[], samples: Sample[], res = 96): HeightField | null {
  const b = polysBounds(polys);
  const w = b.maxX - b.minX, hgt = b.maxY - b.minY;
  if (!(w > 0 && hgt > 0)) return null;
  const long = Math.max(w, hgt);
  const step = stepFor(polys, res);
  const minX = b.minX - step, minY = b.minY - step;
  const cols = Math.ceil((w + 2 * step) / step) + 1;
  const rows = Math.ceil((hgt + 2 * step) / step) + 1;
  const N = cols * rows;
  const px = new Float32Array(N), py = new Float32Array(N);
  const inside = new Uint8Array(N);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const x = minX + c * step, y = minY + r * step;
      px[i] = x;
      py[i] = y;
      inside[i] = inPolys(x, y, polys) ? 1 : 0;
    }
  const kind = new Uint8Array(N);
  const tris: number[] = [];
  const centroidIn = (a: number, bb: number, c: number) =>
    inPolys((px[a] + px[bb] + px[c]) / 3, (py[a] + py[bb] + py[c]) / 3, polys);
  // Pull the outside corners of every edge cell onto the outline first.
  for (let r = 0; r < rows - 1; r++)
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, bq = a + 1, d = a + cols, e = d + 1;
      if (!(inside[a] | inside[bq] | inside[d] | inside[e])) continue;
      for (const v of [a, bq, d, e]) {
        if (inside[v]) kind[v] = 1;
        else if (!kind[v]) {
          const q = nearestOnOutline(px[v], py[v], polys);
          // a point far from the outline (beyond an acute corner) would fold the surface: drop it
          if (Math.hypot(q[0] - px[v], q[1] - py[v]) > 1.5 * step) {
            kind[v] = 3;
            continue;
          }
          px[v] = q[0];
          py[v] = q[1];
          kind[v] = 2;
        }
      }
    }
  for (let r = 0; r < rows - 1; r++)
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, bq = a + 1, d = a + cols, e = d + 1;
      if (!(inside[a] | inside[bq] | inside[d] | inside[e])) continue;
      for (const t of [[a, bq, e], [a, e, d]] as const) {
        if (kind[t[0]] === 3 || kind[t[1]] === 3 || kind[t[2]] === 3) continue;
        const any = inside[t[0]] | inside[t[1]] | inside[t[2]];
        if (any || centroidIn(t[0], t[1], t[2])) tris.push(t[0], t[1], t[2]);
      }
    }
  const bw = bandwidthFor(samples, long);
  for (let i = 0; i < N; i++) if (kind[i] === 3) kind[i] = 0;
  const value = new Float32Array(N), conf = new Float32Array(N), shown = new Float32Array(N);
  let peak = 0, sum = 0, n = 0;
  for (let i = 0; i < N; i++) {
    if (!kind[i]) continue;
    const k = kernelAt(samples, bw, px[i], py[i]);
    value[i] = k.v;
    conf[i] = k.conf;
    shown[i] = k.v * reach(k.conf);
    if (k.v > peak) peak = k.v;
    sum += k.v;
    n++;
  }
  return {
    cols, rows, minX, minY, step, px, py, value, conf, shown, kind,
    index: new Uint32Array(tris), peak, mean: n ? sum / n : 0, bandwidth: bw,
  };
}

/** Edges used by exactly one triangle: the rim of the surface, where the skirt hangs down to
 *  the plinth. Pairs of vertex indices. */
export function boundaryEdges(index: Uint32Array): Array<[number, number]> {
  const seen = new Map<string, [number, number, number]>();
  for (let t = 0; t < index.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = index[t + k], b = index[t + ((k + 1) % 3)];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const s = seen.get(key);
      if (s) s[2]++;
      else seen.set(key, [a, b, 1]);
    }
  const out: Array<[number, number]> = [];
  for (const [a, b, n] of seen.values()) if (n === 1) out.push([a, b]);
  return out;
}

/** Contour segments (marching squares) at each level, over cells whose four corners are inside
 *  the block. [x1, y1, x2, y2] per segment, grouped by level. */
export function contours(f: HeightField, levels: number[]): Array<{ level: number; segs: number[] }> {
  const out = levels.map((level) => ({ level, segs: [] as number[] }));
  const { cols, rows, px, py, kind } = f;
  const value = f.shown;
  const lerp = (i: number, j: number, L: number): XY => {
    const a = value[i], b = value[j];
    const t = b === a ? 0.5 : (L - a) / (b - a);
    return [px[i] + (px[j] - px[i]) * t, py[i] + (py[j] - py[i]) * t];
  };
  for (let r = 0; r < rows - 1; r++)
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, b = a + 1, d = a + cols + 1, e = a + cols; // a b / e d, counter-clockwise
      if (kind[a] !== 1 || kind[b] !== 1 || kind[d] !== 1 || kind[e] !== 1) continue;
      for (const o of out) {
        const L = o.level;
        const code = (value[a] >= L ? 1 : 0) | (value[b] >= L ? 2 : 0) | (value[d] >= L ? 4 : 0) | (value[e] >= L ? 8 : 0);
        if (code === 0 || code === 15) continue;
        // crossing points on each side: bottom a-b, right b-d, top d-e, left e-a
        const pts: XY[] = [];
        if ((code & 1) !== ((code >> 1) & 1)) pts.push(lerp(a, b, L));
        if (((code >> 1) & 1) !== ((code >> 2) & 1)) pts.push(lerp(b, d, L));
        if (((code >> 2) & 1) !== ((code >> 3) & 1)) pts.push(lerp(d, e, L));
        if (((code >> 3) & 1) !== (code & 1)) pts.push(lerp(e, a, L));
        for (let k = 0; k + 1 < pts.length; k += 2) o.segs.push(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
      }
    }
  return out;
}

export interface Profile {
  /** stretch centres along the long side (metres from the block's start) */
  at: number[];
  max: number[];
  mean: number[];
  length: number;
}

/** The block seen from the side: per stretch along the long axis, the highest and the mean
 *  estimate across its width. This is what the side views show as a silhouette. */
export function sideProfile(f: HeightField, bins = 48): Profile {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < f.kind.length; i++)
    if (f.kind[i]) {
      if (f.px[i] < lo) lo = f.px[i];
      if (f.px[i] > hi) hi = f.px[i];
    }
  const length = hi > lo ? hi - lo : 0;
  const n = Math.max(1, bins);
  const max = new Array(n).fill(0), sum = new Array(n).fill(0), cnt = new Array(n).fill(0);
  for (let i = 0; i < f.kind.length; i++) {
    if (!f.kind[i]) continue;
    const k = length > 0 ? Math.min(n - 1, Math.floor(((f.px[i] - lo) / length) * n)) : 0;
    if (f.shown[i] > max[k]) max[k] = f.shown[i];
    sum[k] += f.shown[i];
    cnt[k]++;
  }
  return {
    at: max.map((_, k) => ((k + 0.5) / n) * length),
    max,
    mean: sum.map((s, k) => (cnt[k] ? s / cnt[k] : 0)),
    length,
  };
}

/** Share (0..1) of the block's ground that lies near a scouted spot (the rest is estimated). */
export function coverage(f: HeightField): number {
  let n = 0, near = 0;
  for (let i = 0; i < f.kind.length; i++)
    if (f.kind[i]) {
      n++;
      if (f.conf[i] >= 0.5) near++;
    }
  return n ? near / n : 0;
}

// ---------------------------------------------------------------- scale + colour

/** A round top for the scale (1, 2, 2.5, 5 × 10ⁿ) at or above `v`. */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v - 1e-9) return m * p;
  return 10 * p;
}

/** Evenly spaced ticks from 0 to `max` (inclusive), `n` steps. */
export function ticks(max: number, n = 4): number[] {
  return Array.from({ length: n + 1 }, (_, i) => Math.round(((max * i) / n) * 1000) / 1000);
}

/** calm → high. Sage paper, wheat gold, orange, red, deep red. */
export const RAMP: Array<[number, [number, number, number]]> = [
  [0, [0xdf, 0xe8, 0xd3]],
  [0.3, [0xe8, 0xcf, 0x7d]],
  [0.58, [0xec, 0x8b, 0x3a]],
  [0.82, [0xd4, 0x26, 0x2b]],
  [1, [0x8c, 0x12, 0x19]],
];

/** The same ramp for the dark map: calm sinks into the charcoal, high burns brighter (so the hot
 *  end keeps its contrast on the dark ground instead of dying into it, as the light ramp's deep red would). */
export const RAMP_DARK: Array<[number, [number, number, number]]> = [
  [0, [0x3d, 0x52, 0x44]],
  [0.3, [0xc9, 0xa7, 0x3f]],
  [0.58, [0xf0, 0x92, 0x3f]],
  [0.82, [0xf2, 0x4f, 0x4c]],
  [1, [0xff, 0x7a, 0x6e]],
];
const activeRamp = () => (mapIsDark() ? RAMP_DARK : RAMP);

/** `hex` blended toward `paper` by `k` (0 = hex, 1 = paper). */
export function washHex(hex: string, paper: string, k: number): string {
  const c = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  const out = [0, 1, 2].map((i) => Math.round(c(hex, i) * (1 - k) + c(paper, i) * k));
  return `#${out.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Ramp colour at t (0..1), channels 0..1. */
export function rampColor(t: number): { r: number; g: number; b: number } {
  const x = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  const ramp = activeRamp();
  for (let i = 0; i < ramp.length - 1; i++) {
    const [t0, c0] = ramp[i];
    const [t1, c1] = ramp[i + 1];
    if (x <= t1) {
      const f = t1 === t0 ? 0 : (x - t0) / (t1 - t0);
      return {
        r: (c0[0] + (c1[0] - c0[0]) * f) / 255,
        g: (c0[1] + (c1[1] - c0[1]) * f) / 255,
        b: (c0[2] + (c1[2] - c0[2]) * f) / 255,
      };
    }
  }
  const c = ramp[ramp.length - 1][1];
  return { r: c[0] / 255, g: c[1] / 255, b: c[2] / 255 };
}

export function rampHex(t: number): string {
  const c = rampColor(t);
  const h = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

/** CSS gradient of the ramp, left (low) to right (high). */
export function rampGradient(): string {
  return `linear-gradient(90deg, ${activeRamp().map(([t]) => `${rampHex(t)} ${Math.round(t * 100)}%`).join(", ")})`;
}

/** Threshold bands as they apply to the surface's measure: Count bands to a count field,
 *  Percentage bands to an incidence field. */
export interface Bands {
  low?: number;
  moderate?: number;
  high?: number;
}

/** "3", "0.25", "12.5" */
export function fmtValue(v: number): string {
  if (!Number.isFinite(v)) return "-";
  const a = Math.abs(v);
  const d = a >= 100 ? 0 : a >= 10 ? 1 : 2;
  return String(Math.round(v * 10 ** d) / 10 ** d);
}

export function unitLabel(mode: HeatMode): string {
  return mode === "incidence" ? "% of visits" : "per visit";
}

/** The measure a surface uses: a threshold's own (Count → finds per visit, Percentage → share
 *  of visits); without one, diseases read as a share (a severity is not a count) and pests as a
 *  count. Everything together is a count. */
export function modeFor(obs: ObsRef | null, measure?: "Count" | "Percentage"): HeatMode {
  if (!obs) return "count";
  if (measure) return measure === "Percentage" ? "incidence" : "count";
  return obs.kind === "disease" ? "incidence" : "count";
}
