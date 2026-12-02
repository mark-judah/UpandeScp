/**
 * The block's Hexa / Triad lattice as a wire mesh, in the block's local metre frame, ready to be
 * draped over the height surface (BlockTerrain lifts each vertex to the surface under it).
 *
 * Two line sets: the Hexa outlines (the outer edge of each hexagon, stronger) and the Triad edges
 * (the spokes from a hexa's centre, plus the ring of a clipped edge piece, faint). Edges are cut
 * into pieces no longer than the height field's grid step so the wire bends with the hills and
 * valleys instead of cutting across them; a shared edge is drawn once.
 *
 * A block with a lattice uses its own (the same one the hexa maps draw); a block without one
 * (avocado tree blocks) gets a regular triad grid of the same shape, clipped to its outline.
 */
import { latticeCells, latticeToLngLat, slotCorner, type LatticeBlock } from "@/lib/field-geo";
import { inPolys, toLocal, type LocalFrame, type LocalPoly, type XY } from "./block-field";

/** Segment endpoints, x1 y1 x2 y2 per segment (local metres). */
export interface WireSegments {
  /** the strong set: Hexa outlines, or (tree grid) the row lines */
  hexa: Float32Array;
  /** the faint set: Triad edges, or (tree grid) the lines across rows */
  triad: Float32Array;
  /** what the wire is: the Hexa/Triad lattice (default) or the orchard's tree grid */
  kind?: "hexa" | "trees";
}

export interface HexaCell {
  c: XY;
  /** the six corners, corner a at 30 + 60a degrees (slot t spans corners t-1 and t mod 6) */
  corners: XY[];
  /** bit t-1 set = slot t is a full triangle */
  full: number;
}
export interface HexaSet {
  cells: HexaCell[];
  /** clipped edge pieces: rings (open) */
  clipped: XY[][];
}

const FALLBACK_SIDE = 5;
const MAX_FALLBACK_CELLS = 9000;

/** The block's own lattice in the local frame; null when it has none to draw. Pure. */
export function latticeHexas(enc: LatticeBlock | null | undefined, frame: LocalFrame): HexaSet | null {
  if (!enc || !enc.aff || !enc.h?.length) return null;
  const cells = latticeCells(enc);
  const side = enc.side ?? 5;
  const loc = (x: number, y: number): XY => {
    const [lng, lat] = latticeToLngLat(enc, x, y);
    return toLocal(frame, lng, lat);
  };
  const out: HexaCell[] = [];
  for (let i = 0; i < cells.n; i++) {
    const cx = cells.x[i], cy = cells.y[i];
    out.push({
      c: loc(cx, cy),
      corners: [0, 1, 2, 3, 4, 5].map((a) => {
        const [dx, dy] = slotCorner(side, a + 1, 1);
        return loc(cx + dx, cy + dy);
      }),
      full: cells.full[i],
    });
  }
  const clipped: XY[][] = [];
  for (const [i, , ring] of enc.e ?? []) {
    const pts: XY[] = [];
    for (let j = 0; j + 1 < ring.length; j += 2) pts.push(loc(cells.x[i] + ring[j] / 100, cells.y[i] + ring[j + 1] / 100));
    if (pts.length > 1) clipped.push(pts);
  }
  return { cells: out, clipped };
}

/** A regular hexa/triad grid over the block's outline, for blocks with no lattice. Pure. */
export function gridHexas(polys: LocalPoly[], side = FALLBACK_SIDE): HexaSet {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polys)
    for (const [x, y] of p[0] || []) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  const cells: HexaCell[] = [];
  if (!(maxX > minX && maxY > minY)) return { cells, clipped: [] };
  // keep the cell count bounded: a huge block gets a coarser grid
  const area = (maxX - minX) * (maxY - minY);
  const s = Math.max(side, Math.sqrt(area / MAX_FALLBACK_CELLS / 2.6));
  const w = Math.sqrt(3) * s, dy = 1.5 * s;
  for (let r = 0; minY + r * dy <= maxY + s; r++)
    for (let c = 0; minX + c * w <= maxX + w; c++) {
      const cx = minX + c * w + ((r & 1) * w) / 2, cy = minY + r * dy;
      const corners: XY[] = [0, 1, 2, 3, 4, 5].map((a) => {
        const [ox, oy] = slotCorner(s, a + 1, 1);
        return [cx + ox, cy + oy];
      });
      if (!inPolys(cx, cy, polys) && !corners.some(([x, y]) => inPolys(x, y, polys))) continue;
      cells.push({ c: [cx, cy], corners, full: 63 });
    }
  return { cells, clipped: [] };
}

/**
 * The wire: Hexa outlines and Triad edges, each edge once, cut into pieces of at most `maxPiece`
 * metres. `keep` (midpoint test) drops the pieces outside the block, which the clipped grid fallback
 * needs. Pure.
 */
export function wireFromHexas(set: HexaSet, maxPiece: number, keep?: (x: number, y: number) => boolean): WireSegments {
  const hexa: number[] = [];
  const triad: number[] = [];
  const seen = new Set<string>();
  const key = (a: XY, b: XY) => {
    const ka = `${Math.round(a[0] * 20)},${Math.round(a[1] * 20)}`;
    const kb = `${Math.round(b[0] * 20)},${Math.round(b[1] * 20)}`;
    return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
  };
  const edge = (into: number[], a: XY, b: XY) => {
    const k = key(a, b);
    if (seen.has(k)) return;
    seen.add(k);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / Math.max(0.5, maxPiece)));
    for (let i = 0; i < n; i++) {
      const x0 = a[0] + ((b[0] - a[0]) * i) / n, y0 = a[1] + ((b[1] - a[1]) * i) / n;
      const x1 = a[0] + ((b[0] - a[0]) * (i + 1)) / n, y1 = a[1] + ((b[1] - a[1]) * (i + 1)) / n;
      if (keep && !keep((x0 + x1) / 2, (y0 + y1) / 2)) continue;
      into.push(x0, y0, x1, y1);
    }
  };
  const slot = (mask: number, t: number) => (mask >> (t - 1)) & 1;
  for (const cell of set.cells) {
    for (let a = 0; a < 6; a++) {
      // spoke a borders slots a+1 (corner a is its first) and a (its second)
      if (slot(cell.full, a + 1) || slot(cell.full, ((a + 5) % 6) + 1)) edge(triad, cell.c, cell.corners[a]);
      // the outer edge of slot a+1
      if (slot(cell.full, a + 1)) edge(hexa, cell.corners[a], cell.corners[(a + 1) % 6]);
    }
  }
  for (const ring of set.clipped)
    for (let i = 0; i < ring.length; i++) edge(triad, ring[i], ring[(i + 1) % ring.length]);
  return { hexa: new Float32Array(hexa), triad: new Float32Array(triad) };
}

/** The wire for a block: its lattice if it has one, else the regular grid. `source` says which. */
export function blockWire(
  enc: LatticeBlock | null | undefined,
  frame: LocalFrame,
  polys: LocalPoly[],
  step: number,
): { wire: WireSegments; source: "lattice" | "grid" } {
  const piece = Math.max(1.5, step * 0.9);
  const own = latticeHexas(enc, frame);
  if (own && own.cells.length) return { wire: wireFromHexas(own, piece), source: "lattice" };
  return { wire: wireFromHexas(gridHexas(polys), piece, (x, y) => inPolys(x, y, polys)), source: "grid" };
}
