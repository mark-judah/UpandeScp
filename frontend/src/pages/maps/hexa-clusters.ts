/**
 * Hexa clusters — the level above the Hexa, H3-style (aperture 7).
 *
 * Six triads make a Hexa; one level up, the Hexa centres are regrouped on a coarser honeycomb whose
 * cell is a true regular hexagon √7 times the Hexa's size, turned by atan(√3 / 5) ≈ 19.1°. In the
 * block's axial coordinates (q, r) the cluster centres are the Hexas at i·(2, 1) + j·(−1, 3); every
 * Hexa belongs to the cluster centre nearest it. As in Uber's H3, a cluster's outline does not follow
 * whole Hexas (that is the price of a clean hexagon): a Hexa near an edge pokes across it.
 *
 * Geometry is in the block's lattice frame (metres, y north), the same frame `latticeCells` and
 * `slotCorner` use: a Hexa at offset (row, col) sits at x = w·(q + r/2), y = −1.5·s·r with
 * w = √3·s, q = col − (row − (row & 1)) / 2, r = row.
 */
import { type LatticeBlock, latticeToLngLat } from "@/lib/field-geo";

const SQRT3 = Math.sqrt(3);
/** Cluster lattice basis in axial Hexa steps (aperture 7). */
const A: [number, number] = [2, 1];
const B: [number, number] = [-1, 3];

/** Hexa axial → lattice metres. Pure. */
export function axialToXY(q: number, r: number, side: number): [number, number] {
  return [SQRT3 * side * (q + r / 2), -1.5 * side * r];
}

/** A Hexa's axial coordinates from its offset row / column. Pure. */
export function offsetToAxial(row: number, col: number): [number, number] {
  return [col - (row - (row & 1)) / 2, row];
}

/** The cluster (i, j) a Hexa belongs to: the cluster centre nearest it. Pure. */
export function clusterOf(row: number, col: number): [number, number] {
  const [q, r] = offsetToAxial(row, col);
  // (q, r) = i·A + j·B  →  i = (3q + r) / 7, j = (2r − q) / 7
  const fi = (3 * q + r) / 7;
  const fj = (2 * r - q) / 7;
  let best: [number, number] = [Math.round(fi), Math.round(fj)];
  let bestD = Infinity;
  for (const i of [Math.floor(fi), Math.ceil(fi)])
    for (const j of [Math.floor(fj), Math.ceil(fj)]) {
      const cq = i * A[0] + j * B[0];
      const cr = i * A[1] + j * B[1];
      const [x0, y0] = axialToXY(q, r, 1);
      const [x1, y1] = axialToXY(cq, cr, 1);
      const d = (x1 - x0) ** 2 + (y1 - y0) ** 2;
      if (d < bestD - 1e-12) {
        bestD = d;
        best = [i, j];
      }
    }
  return [best[0] + 0, best[1] + 0];
}

/** The cluster's centre (lattice metres). Pure. */
export function clusterCentre(i: number, j: number, side: number): [number, number] {
  return axialToXY(i * A[0] + j * B[0], i * A[1] + j * B[1], side);
}

/** The cluster's turn against the Hexa grid (radians): the direction of basis A. */
export const CLUSTER_TURN = Math.atan2(axialToXY(A[0], A[1], 1)[1], axialToXY(A[0], A[1], 1)[0]);

/** The cluster's hexagon: 6 corners (lattice metres), circumradius √7 · side, pointy-top turned
 *  by CLUSTER_TURN like the Hexas it groups. Pure. */
export function clusterRing(i: number, j: number, side: number): [number, number][] {
  const [cx, cy] = clusterCentre(i, j, side);
  const R = Math.sqrt(7) * side;
  const out: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 180) * (30 + 60 * k) + CLUSTER_TURN;
    out.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]);
  }
  return out;
}

/** Every cluster a block's Hexas fall in, by key "i,j". Pure. */
export function blockClusters(cells: { n: number; row: ArrayLike<number>; col: ArrayLike<number> }): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  for (let k = 0; k < cells.n; k++) {
    const c = clusterOf(cells.row[k], cells.col[k]);
    out.set(`${c[0]},${c[1]}`, c);
  }
  return out;
}

/* ---------- on the map (lng / lat) ---------- */

/** A block as the cluster maths needs it (a loaded `HeldLattice` is one). */
export interface ClusterBlock {
  name: string;
  enc: LatticeBlock;
  cells: { n: number; row: ArrayLike<number>; col: ArrayLike<number> };
  byNo: Map<number, number>;
}

/** The cluster a block's Hexa (by number) is in, or null when the block does not hold it. Pure. */
export function clusterOfHexa(held: ClusterBlock, no: number): [number, number] | null {
  const cell = held.byNo.get(no);
  return cell === undefined ? null : clusterOf(held.cells.row[cell], held.cells.col[cell]);
}

/** A cluster's hexagon in lng / lat (6 corners, open), or null for a block without a frame. Pure. */
export function clusterRingLngLat(held: ClusterBlock, i: number, j: number): [number, number][] | null {
  if (!held.enc.aff) return null;
  const side = held.enc.side ?? 5;
  return clusterRing(i, j, side).map(([x, y]) => latticeToLngLat(held.enc, x, y));
}

/** The six triangles (centre, corner k, corner k+1) that fill a cluster's hexagon. Pure. */
export function clusterFan(ring: [number, number][]): [number, number][][] {
  let cx = 0, cy = 0;
  for (const [x, y] of ring) {
    cx += x;
    cy += y;
  }
  const c: [number, number] = [cx / ring.length, cy / ring.length];
  return ring.map((p, k) => [c, p, ring[(k + 1) % ring.length]]);
}

/**
 * The cluster grid's outline for the given blocks, as GeoJSON line segments: every edge of every
 * cluster a block's Hexas fall in, each shared edge once (so a faint line never doubles its alpha).
 * Pure.
 */
export function clusterOutlines(blocks: Iterable<ClusterBlock>): {
  type: "FeatureCollection";
  features: { type: "Feature"; properties: Record<string, never>; geometry: { type: "LineString"; coordinates: [number, number][] } }[];
} {
  const features: ReturnType<typeof clusterOutlines>["features"] = [];
  for (const held of blocks) {
    if (!held.enc.aff) continue;
    const side = held.enc.side ?? 5;
    const seen = new Set<string>();
    for (const [i, j] of blockClusters(held.cells).values()) {
      const ring = clusterRing(i, j, side);
      for (let k = 0; k < 6; k++) {
        const a = ring[k], b = ring[(k + 1) % 6];
        // an edge shared by two clusters has the same midpoint in both: key it to the centimetre
        const key = `${Math.round((a[0] + b[0]) * 50)},${Math.round((a[1] + b[1]) * 50)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        features.push({
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: [latticeToLngLat(held.enc, a[0], a[1]), latticeToLngLat(held.enc, b[0], b[1])] },
        });
      }
    }
  }
  return { type: "FeatureCollection", features };
}
