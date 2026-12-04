/**
 * Filled contours (isobands) and contour lines over a regular grid of samples. Pure, no DOM.
 *
 * The grid holds values at integer positions (x = column, y = row; row 0 first). Each quad of four
 * neighbouring samples is cut into four triangles around its centre (the mean of the four), and the
 * value is linear inside each triangle ("marching triangles"): a band is then the triangle clipped
 * by two half-planes (value >= lo, value <= hi), a contour line is a straight segment, and there is
 * no saddle ambiguity. Quads wholly inside one band are emitted as rectangles and merged along the
 * row, so a calm field costs a handful of polygons.
 *
 * Several channels (one field per observation) are contoured on their maximum: the region where
 * channel k is the largest is, per triangle, the triangle clipped by (f_k - f_j >= 0) for every rival
 * j, which is linear too, so the boundary between two observations is as smooth as a band edge.
 * Bands from `dominantFrom` up are split by that dominant channel; lower bands are not (channel -1).
 *
 * Everything is clipped to `clip` polygons (rings in the same sample coordinates): quads crossed by
 * a polygon edge clip their pieces against the polygon; quads wholly inside are kept as they are;
 * quads wholly outside are skipped.
 *
 * Grid helpers: `fillNearest` (multi-source BFS, so values reach the polygon edge), `pad` (one ring
 * of samples around, so quads reach the outermost cell edges) and `upsample` (Catmull-Rom, to round
 * off the facets of a coarse grid).
 */

export type Pt = [number, number];
export type Ring = Pt[];
export interface ClipPoly {
  outer: Ring;
  holes: Ring[];
}
export interface ContourOpts {
  cols: number;
  rows: number;
  /** one or more fields, `cols * rows` each, no NaN (see fillNearest) */
  channels: ArrayLike<number>[];
  /** ascending; band i spans [thresholds[i-1], thresholds[i]) (open at both ends) */
  thresholds: number[];
  /** keep only what falls inside these (absent = the whole grid) */
  clip?: ClipPoly[];
  /** bands from this index up are split by their dominant channel (default 0) */
  dominantFrom?: number;
}
export interface Contours {
  /** `${band}:${channel}` -> polygons ([outer, ...holes]) */
  bands: Map<string, Ring[][]>;
  /** per threshold: segments as flat [x0, y0, x1, y1, ...] */
  lines: number[][];
}

export const bandKey = (band: number, channel: number) => `${band}:${channel}`;

/** Band index of a value. */
export function bandOf(v: number, thresholds: number[]): number {
  let b = 0;
  while (b < thresholds.length && v >= thresholds[b]) b++;
  return b;
}

/* ---------- clipping ---------- */

/** Vertices carry [x, y, ...attributes]; keep where `g(v) >= 0` (Sutherland–Hodgman, one plane). */
function clipAttr(poly: number[][], g: (v: number[]) => number): number[][] {
  const out: number[][] = [];
  const n = poly.length;
  if (!n) return out;
  let prev = poly[n - 1];
  let gp = g(prev);
  for (let i = 0; i < n; i++) {
    const cur = poly[i];
    const gc = g(cur);
    if (gc >= 0) {
      if (gp < 0) out.push(lerpV(prev, cur, gp / (gp - gc)));
      out.push(cur);
    } else if (gp >= 0) out.push(lerpV(prev, cur, gp / (gp - gc)));
    prev = cur;
    gp = gc;
  }
  return out;
}
function lerpV(a: number[], b: number[], t: number): number[] {
  const o = new Array<number>(a.length);
  for (let i = 0; i < a.length; i++) o[i] = a[i] + (b[i] - a[i]) * t;
  return o;
}
/** A ring clipped to the half-plane a·x + b·y + c >= 0. */
function clipRingPlane(r: Ring, a: number, b: number, c: number): Ring {
  return clipAttr(r as unknown as number[][], (v) => a * v[0] + b * v[1] + c) as unknown as Ring;
}
function clipRingBox(r: Ring, x0: number, y0: number, x1: number, y1: number): Ring {
  let o = clipRingPlane(r, 1, 0, -x0);
  if (o.length) o = clipRingPlane(o, -1, 0, x1);
  if (o.length) o = clipRingPlane(o, 0, 1, -y0);
  if (o.length) o = clipRingPlane(o, 0, -1, y1);
  return o;
}
function signedArea(r: Ring | number[][]): number {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return s / 2;
}
/** A ring clipped to a convex polygon. */
function clipRingConvex(r: Ring, convex: Ring): Ring {
  const ccw = signedArea(convex) > 0 ? 1 : -1;
  let o = r;
  for (let i = 0; i < convex.length && o.length; i++) {
    const p = convex[i], q = convex[(i + 1) % convex.length];
    // left of p->q (for a counter-clockwise ring) is inside
    const a = -(q[1] - p[1]) * ccw, b = (q[0] - p[0]) * ccw;
    o = clipRingPlane(o, a, b, -(a * p[0] + b * p[1]));
  }
  return o;
}
function inRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const area = (r: Ring) => Math.abs(signedArea(r));

/* ---------- contours ---------- */

export function contourGrid(o: ContourOpts): Contours {
  const { cols, rows, channels, thresholds } = o;
  const nch = channels.length;
  const dominantFrom = o.dominantFrom ?? 0;
  const bands = new Map<string, Ring[][]>();
  const lines: number[][] = thresholds.map(() => []);
  if (cols < 2 || rows < 2 || !nch) return { bands, lines };
  const push = (key: string, poly: Ring[]) => {
    const l = bands.get(key);
    if (l) l.push(poly);
    else bands.set(key, [poly]);
  };
  const qc = cols - 1, qr = rows - 1;
  // the level from which the top channel is told apart (dominantFrom 0: always)
  const tDom = dominantFrom <= 0 ? -Infinity : dominantFrom > thresholds.length ? Infinity : thresholds[dominantFrom - 1];

  // Quads a polygon edge passes through, and which polygons (by bbox) they need clipping against.
  const clip = o.clip;
  const edgeQuad = new Uint8Array(qc * qr);
  const polyBox = (clip ?? []).map((p) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of p.outer) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    return [x0, y0, x1, y1];
  });
  if (clip)
    for (const p of clip)
      for (const ring of [p.outer, ...p.holes])
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          // every quad the edge passes through (column strip by column strip, not its whole bbox:
          // a long diagonal edge would mark most of a block)
          let [x0, y0] = ring[j];
          let [x1, y1] = ring[i];
          if (x0 > x1) [x0, y0, x1, y1] = [x1, y1, x0, y0];
          const c0 = Math.max(0, Math.floor(x0)), c1 = Math.min(qc - 1, Math.floor(x1));
          for (let c = c0; c <= c1; c++) {
            const xa = Math.max(x0, c), xb = Math.min(x1, c + 1);
            const ya = x1 === x0 ? y0 : y0 + ((y1 - y0) * (xa - x0)) / (x1 - x0);
            const yb = x1 === x0 ? y1 : y0 + ((y1 - y0) * (xb - x0)) / (x1 - x0);
            const r0 = Math.max(0, Math.floor(Math.min(ya, yb))), r1 = Math.min(qr - 1, Math.floor(Math.max(ya, yb)));
            for (let r = r0; r <= r1; r++) edgeQuad[r * qc + c] = 1;
            // an edge lying exactly on a column line touches the quads on both sides
            if (xa === xb && c > 0) for (let r = r0; r <= r1; r++) edgeQuad[r * qc + c - 1] = 1;
          }
        }
  // Non-edge quads: inside or outside as a whole; decided by a scanline through the quad centres.
  const insideRow = (r: number): Uint8Array => {
    const flag = new Uint8Array(qc);
    if (!clip) return flag.fill(1);
    const y = r + 0.5;
    const xs: number[] = [];
    for (const p of clip)
      for (const ring of [p.outer, ...p.holes])
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i];
          const [xj, yj] = ring[j];
          if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
        }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil(xs[k] - 0.5)), c1 = Math.min(qc - 1, Math.floor(xs[k + 1] - 0.5));
      for (let c = c0; c <= c1; c++) flag[c] = 1;
    }
    return flag;
  };

  // Per edge quad: each overlapping polygon's rings clipped to the quad.
  const quadPolys = (c: number, r: number): Ring[][] => {
    const out: Ring[][] = [];
    if (!clip) return out;
    for (let k = 0; k < clip.length; k++) {
      const b = polyBox[k];
      if (b[2] < c || b[0] > c + 1 || b[3] < r || b[1] > r + 1) continue;
      const outer = clipRingBox(clip[k].outer, c, r, c + 1, r + 1);
      if (outer.length < 3 || area(outer) < 1e-9) continue;
      const holes = clip[k].holes.map((h) => clipRingBox(h, c, r, c + 1, r + 1)).filter((h) => h.length >= 3 && area(h) > 1e-9);
      out.push([outer, ...holes]);
    }
    return out;
  };
  const emitClipped = (key: string, piece: Ring, polys: Ring[][] | null) => {
    if (!polys) {
      push(key, [piece]);
      return;
    }
    for (const rings of polys) {
      const outer = clipRingConvex(rings[0], piece);
      if (outer.length < 3 || area(outer) < 1e-9) continue;
      const holes = rings.slice(1).map((h) => clipRingConvex(h, piece)).filter((h) => h.length >= 3 && area(h) > 1e-9);
      push(key, [outer, ...holes]);
    }
  };
  const emitSegment = (level: number, ax: number, ay: number, bx: number, by: number, polys: Ring[][] | null) => {
    if (!polys) {
      lines[level].push(ax, ay, bx, by);
      return;
    }
    // inside intervals of the segment (even-odd over each polygon's rings)
    for (const rings of polys) {
      const ts = [0, 1];
      const dx = bx - ax, dy = by - ay;
      for (const ring of rings)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const ex = ring[i][0] - ring[j][0], ey = ring[i][1] - ring[j][1];
          const den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const wx = ring[j][0] - ax, wy = ring[j][1] - ay;
          const t = (wx * ey - wy * ex) / den;
          const u = (wx * dy - wy * dx) / den;
          if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
        }
      ts.sort((a, b) => a - b);
      for (let k = 0; k + 1 < ts.length; k++) {
        const t0 = ts[k], t1 = ts[k + 1];
        if (t1 - t0 < 1e-9) continue;
        const mx = ax + dx * ((t0 + t1) / 2), my = ay + dy * ((t0 + t1) / 2);
        let inside = false;
        for (const ring of rings) if (inRing(mx, my, ring)) inside = !inside;
        if (inside) lines[level].push(ax + dx * t0, ay + dy * t0, ax + dx * t1, ay + dy * t1);
      }
    }
  };

  const vals = new Float64Array(5 * nch); // corners a b c d, then centre
  const isAct = new Uint8Array(nch);
  // per sample: the top channel, its value's band
  const sarg = new Int16Array(cols * rows);
  const sband = new Int8Array(cols * rows);
  for (let i = 0; i < cols * rows; i++) {
    let bk = 0, bv = channels[0][i];
    for (let k = 1; k < nch; k++) if (channels[k][i] > bv) { bv = channels[k][i]; bk = k; }
    sarg[i] = bk;
    sband[i] = bandOf(bv, thresholds);
  }
  const X = [0, 1, 1, 0, 0.5], Y = [0, 0, 1, 1, 0.5];
  const TRI = [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]];

  for (let r = 0; r < qr; r++) {
    const inside = insideRow(r);
    let run: { key: string; c0: number } | null = null;
    const flush = (cEnd: number) => {
      if (run) {
        // a vertex at every quad corner along the run, so its edges meet its neighbours' edge for
        // edge (mergeRings joins pieces by their shared edges)
        const ring: Ring = [];
        for (let x = run.c0; x <= cEnd; x++) ring.push([x, r]);
        for (let x = cEnd; x >= run.c0; x--) ring.push([x, r + 1]);
        push(run.key, [ring]);
      }
      run = null;
    };
    for (let c = 0; c < qc; c++) {
      const qi = r * qc + c;
      const edge = !!clip && edgeQuad[qi] === 1;
      if (!edge && !inside[c]) {
        flush(c);
        continue;
      }
      const idx = [r * cols + c, r * cols + c + 1, (r + 1) * cols + c + 1, (r + 1) * cols + c];
      // One band at the four corners, and (from dominantFrom up) one channel on top: the quad is
      // uniform (the centre is their mean, so it agrees). Below dominantFrom the channel does not
      // matter; the max is taken as linear there (the true max of several fields can dip a little
      // between the samples: too little to draw).
      const b0 = sband[idx[0]];
      let uniform = true;
      for (let p = 1; p < 4 && uniform; p++)
        if (sband[idx[p]] !== b0 || (b0 >= dominantFrom && sarg[idx[p]] !== sarg[idx[0]])) uniform = false;
      if (uniform && !edge) {
        const key = bandKey(b0, b0 >= dominantFrom ? sarg[idx[0]] : -1);
        if (run && (run as { key: string }).key !== key) flush(c);
        if (!run) run = { key, c0: c };
        continue;
      }
      flush(c);
      const polys = edge ? quadPolys(c, r) : null;
      if (edge && !polys!.length) continue;
      if (uniform) {
        emitClipped(bandKey(b0, b0 >= dominantFrom ? sarg[idx[0]] : -1), [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]], polys);
        continue;
      }
      for (let k = 0; k < nch; k++) {
        const ch = channels[k];
        let sum = 0;
        for (let p = 0; p < 4; p++) {
          const v = ch[idx[p]];
          vals[p * nch + k] = v;
          sum += v;
        }
        vals[4 * nch + k] = sum / 4;
      }
      for (const t of TRI) {
        // The channels that reach the split bands somewhere on this triangle compete; the rest are
        // folded into one "rest" field (their vertex max, -1), which never leaves the low bands.
        // One channel on top at all three corners is on top everywhere on the triangle (the fields
        // are linear on it): no rivals to clip against.
        const top = (p: number) => {
          let bk = 0, bv = vals[p * nch];
          for (let k = 1; k < nch; k++) if (vals[p * nch + k] > bv) { bv = vals[p * nch + k]; bk = k; }
          return bk;
        };
        const k0 = top(t[0]);
        const solo = top(t[1]) === k0 && top(t[2]) === k0;
        const act: number[] = [];
        isAct.fill(0);
        if (!solo)
          for (let k = 0; k < nch; k++) {
            let hi = -Infinity;
            for (const p of t) hi = Math.max(hi, vals[p * nch + k]);
            if (hi >= tDom) { act.push(k); isAct[k] = 1; }
          }
        const ids: number[] = solo ? [k0] : [...act];
        if (!solo && act.length < nch) ids.push(-1);
        const m = ids.length;
        const verts = t.map((p) => {
          const v = new Array<number>(2 + m);
          v[0] = c + X[p];
          v[1] = r + Y[p];
          for (let q = 0; q < m; q++) {
            const k = ids[q];
            if (k >= 0) v[2 + q] = vals[p * nch + k];
            else {
              let rest = -Infinity;
              for (let j = 0; j < nch; j++) if (!isAct[j]) rest = Math.max(rest, vals[p * nch + j]);
              v[2 + q] = rest;
            }
          }
          return v;
        });
        // which of them can be on top somewhere in this triangle
        const tops = [...new Set([0, 1, 2].map((vi) => {
          let bq = 0;
          for (let q = 1; q < m; q++) if (verts[vi][2 + q] > verts[vi][2 + bq]) bq = q;
          return bq;
        }))];
        const cand: number[] = [];
        for (let j = 0; j < m; j++) {
          let dominated = false;
          for (const k of tops) {
            if (k === j) continue;
            let ge = true, gt = false;
            for (const v of verts) {
              if (v[2 + k] < v[2 + j]) ge = false;
              if (v[2 + k] > v[2 + j]) gt = true;
            }
            if (ge && (gt || k < j)) { dominated = true; break; }
          }
          if (!dominated) cand.push(j);
        }
        for (const k of cand) {
          let reg = verts;
          for (const j of cand) {
            if (j === k || reg.length < 3) continue;
            // ties go to the lower index, so regions do not overlap
            reg = clipAttr(reg, (v) => v[2 + k] - v[2 + j] - (j < k ? 1e-12 : 0));
          }
          if (reg.length < 3) continue;
          let lo = Infinity, hi = -Infinity;
          for (const v of reg) {
            lo = Math.min(lo, v[2 + k]);
            hi = Math.max(hi, v[2 + k]);
          }
          const ch = ids[k];
          const bLo = bandOf(lo, thresholds), bHi = bandOf(hi, thresholds);
          for (let b = bLo; b <= bHi; b++) {
            let piece = reg;
            if (b > 0) { const L = thresholds[b - 1]; piece = clipAttr(piece, (v) => v[2 + k] - L); }
            if (b < thresholds.length && piece.length >= 3) { const H = thresholds[b]; piece = clipAttr(piece, (v) => H - v[2 + k]); }
            if (piece.length < 3) continue;
            const ring = piece.map((v) => [v[0], v[1]] as Pt);
            if (area(ring) < 1e-9) continue;
            emitClipped(bandKey(b, b >= dominantFrom ? ch : -1), ring, polys);
          }
          // contour lines of the top field inside this region
          for (let b = bLo; b < bHi; b++) {
            const L = thresholds[b];
            const pts: number[] = [];
            for (let i = 0; i < reg.length; i++) {
              const p = reg[i], q = reg[(i + 1) % reg.length];
              const gp = p[2 + k] - L, gq = q[2 + k] - L;
              if ((gp < 0) !== (gq < 0)) {
                const s = gp / (gp - gq);
                pts.push(p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s);
              }
            }
            if (pts.length >= 4) emitSegment(b, pts[0], pts[1], pts[2], pts[3], polys);
          }
        }
      }
    }
    flush(qc);
  }
  return { bands, lines };
}

/* ---------- grid helpers ---------- */

/** NaN samples take the value of the nearest filled one (4-neighbour BFS from every filled sample).
 *  All NaN stays all NaN. */
export function fillNearest(values: ArrayLike<number>, cols: number, rows: number): Float32Array {
  const n = cols * rows;
  const out = new Float32Array(n);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) {
    out[i] = values[i];
    if (!Number.isNaN(values[i])) queue[tail++] = i;
  }
  while (head < tail) {
    const i = queue[head++];
    const c = i % cols, r = (i - c) / cols;
    const nb = [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1];
    for (const j of nb)
      if (j >= 0 && Number.isNaN(out[j])) {
        out[j] = out[i];
        queue[tail++] = j;
      }
  }
  return out;
}

/** One ring of samples around the grid, copying the nearest edge sample. */
export function pad(values: ArrayLike<number>, cols: number, rows: number): Float32Array {
  const pc = cols + 2, pr = rows + 2;
  const out = new Float32Array(pc * pr);
  for (let r = 0; r < pr; r++) {
    const sr = Math.min(rows - 1, Math.max(0, r - 1));
    for (let c = 0; c < pc; c++) out[r * pc + c] = values[sr * cols + Math.min(cols - 1, Math.max(0, c - 1))];
  }
  return out;
}

/** Catmull-Rom upsampling by an integer factor: (cols-1)*k+1 by (rows-1)*k+1 samples, through the
 *  originals (sample i lands on i*k). Smooth, so contour lines lose the grid's facets. */
export function upsample(values: ArrayLike<number>, cols: number, rows: number, k: number): { values: Float32Array; cols: number; rows: number } {
  if (k <= 1) return { values: Float32Array.from(values as ArrayLike<number>), cols, rows };
  const uc = (cols - 1) * k + 1, ur = (rows - 1) * k + 1;
  const at = (c: number, r: number) => values[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, c))];
  const cr = (p0: number, p1: number, p2: number, p3: number, t: number) =>
    p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  // rows first (along x), then columns
  const tmp = new Float32Array(uc * rows);
  for (let r = 0; r < rows; r++)
    for (let x = 0; x < uc; x++) {
      const c = Math.min(cols - 2, Math.floor(x / k)), t = x / k - c;
      tmp[r * uc + x] = cr(at(c - 1, r), at(c, r), at(c + 1, r), at(c + 2, r), t);
    }
  const out = new Float32Array(uc * ur);
  const tv = (x: number, r: number) => tmp[Math.min(rows - 1, Math.max(0, r)) * uc + x];
  for (let y = 0; y < ur; y++) {
    const r = Math.min(rows - 2, Math.floor(y / k)), t = y / k - r;
    for (let x = 0; x < uc; x++) out[y * uc + x] = cr(tv(x, r - 1), tv(x, r), tv(x, r + 1), tv(x, r + 2), t);
  }
  return { values: out, cols: uc, rows: ur };
}

/** Join loose segments (flat x0,y0,x1,y1) end to end into polylines, so a line layer draws clean
 *  joins. Endpoints match to ~1e-6. */
export function joinSegments(segs: number[]): Pt[][] {
  const key = (x: number, y: number) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
  const n = segs.length / 4;
  const ends = new Map<string, number[]>();
  for (let i = 0; i < n; i++)
    for (const e of [0, 1]) {
      const k = key(segs[i * 4 + e * 2], segs[i * 4 + e * 2 + 1]);
      const l = ends.get(k);
      if (l) l.push(i);
      else ends.set(k, [i]);
    }
  const used = new Uint8Array(n);
  const out: Pt[][] = [];
  const walk = (line: Pt[], i: number, fromEnd: number) => {
    // extend from the free end of segment i
    let cur = i, end = fromEnd;
    for (;;) {
      const px = segs[cur * 4 + end * 2], py = segs[cur * 4 + end * 2 + 1];
      const next = (ends.get(key(px, py)) ?? []).find((j) => !used[j]);
      if (next === undefined) return;
      used[next] = 1;
      const startMatches = key(segs[next * 4], segs[next * 4 + 1]) === key(px, py);
      end = startMatches ? 1 : 0;
      line.push([segs[next * 4 + end * 2], segs[next * 4 + end * 2 + 1]]);
      cur = next;
    }
  };
  for (let i = 0; i < n; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const fwd: Pt[] = [[segs[i * 4], segs[i * 4 + 1]], [segs[i * 4 + 2], segs[i * 4 + 3]]];
    walk(fwd, i, 1);
    const back: Pt[] = [];
    walk(back, i, 0);
    out.push([...back.reverse(), ...fwd]);
  }
  return out;
}

/**
 * Union of pieces that tile a region (the bands of contourGrid): every edge two pieces share is
 * dropped and what is left is linked back into rings; holes go into the smallest outer ring that
 * holds them; points along straight edges are dropped. Vertices closer than ~1e-6 are one.
 * Turns tens of thousands of quad-sized pieces into a few polygons per band.
 */
export function mergeRings(polys: Ring[][]): Ring[][] {
  const K = 1e6;
  const key = (x: number, y: number) => `${Math.round(x * K)},${Math.round(y * K)}`;
  const pts = new Map<string, Pt>();
  const out = new Map<string, string[]>(); // from -> to (directed edges, all pieces counter-clockwise)
  const del = (a: string, b: string): boolean => {
    const l = out.get(b);
    if (!l) return false;
    const i = l.indexOf(a);
    if (i < 0) return false;
    l.splice(i, 1);
    return true;
  };
  for (const poly of polys)
    poly.forEach((ring, ri) => {
      const ks: string[] = [];
      for (const [x, y] of ring) {
        const k = key(x, y);
        if (ks.length && ks[ks.length - 1] === k) continue;
        if (!pts.has(k)) pts.set(k, [x, y]);
        ks.push(k);
      }
      if (ks.length > 1 && ks[0] === ks[ks.length - 1]) ks.pop();
      if (ks.length < 3) return;
      // outer rings counter-clockwise (y up: signed area > 0), holes clockwise
      let a = 0;
      for (let i = 0, j = ks.length - 1; i < ks.length; j = i++) {
        const p = pts.get(ks[j])!, q = pts.get(ks[i])!;
        a += (p[0] - q[0]) * (p[1] + q[1]);
      }
      if ((a < 0) === (ri === 0)) ks.reverse();
      for (let i = 0; i < ks.length; i++) {
        const from = ks[i], to = ks[(i + 1) % ks.length];
        if (del(from, to)) continue; // the opposite edge was there: a shared edge, gone
        const l = out.get(from);
        if (l) l.push(to);
        else out.set(from, [to]);
      }
    });
  // link the edges left into rings
  const rings: Ring[] = [];
  for (const [start, l0] of out) {
    while (l0.length) {
      const ring: string[] = [start];
      let cur = l0.pop()!;
      let guard = 0;
      while (cur !== start && guard++ < 1e7) {
        ring.push(cur);
        const l = out.get(cur);
        if (!l || !l.length) break;
        cur = l.pop()!;
      }
      if (ring.length < 3) continue;
      // drop points on straight lines
      const P = ring.map((k) => pts.get(k)!);
      const keep: Pt[] = [];
      for (let i = 0; i < P.length; i++) {
        const a = P[(i + P.length - 1) % P.length], b = P[i], c = P[(i + 1) % P.length];
        const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        if (Math.abs(cross) > 1e-9) keep.push(b);
      }
      if (keep.length >= 3) rings.push(keep);
    }
  }
  const sa = (r: Ring) => {
    let a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
    return a / 2;
  };
  const outers: Array<{ ring: Ring; area: number; box: number[]; holes: Ring[] }> = [];
  const holes: Ring[] = [];
  for (const r of rings) {
    const a = sa(r);
    if (Math.abs(a) < 1e-12) continue;
    if (a > 0) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of r) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      outers.push({ ring: r, area: a, box: [x0, y0, x1, y1], holes: [] });
    } else holes.push(r);
  }
  for (const h of holes) {
    // a point inside the hole near its first edge (vertices may touch the outer)
    const [x, y] = [(h[0][0] + h[1][0]) / 2, (h[0][1] + h[1][1]) / 2];
    let best: (typeof outers)[number] | null = null;
    for (const o of outers) {
      if (x < o.box[0] || x > o.box[2] || y < o.box[1] || y > o.box[3]) continue;
      if (!inRing(x, y, o.ring)) continue;
      if (!best || o.area < best.area) best = o;
    }
    best?.holes.push(h);
  }
  return outers.map((o) => [o.ring, ...o.holes]);
}
