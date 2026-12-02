/**
 * The orchard's tree grid as a wire: every tree is a vertex, joined to its neighbour along the
 * row and to the nearest tree in each adjacent row, so the lattice is the real planting pattern
 * (rows x in-row spacing, say 8 m x 5 m) rather than a Hexa/Triad overlay avocado does not have.
 *
 * Rows come from the tree names (`<row prefix><number>`, the contract of get_orchard_tree_rows):
 * trees sharing a prefix are one row, in number order. A gap in a row (an obstacle, a missing tree)
 * is not bridged. Across rows, a tree is joined to the tree on each side whose perpendicular offset is
 * about the row gap and whose offset along the row is smallest (the straight-across neighbour, or
 * the half-step one in a staggered planting). Each edge once. Pure: the caller drapes the result.
 */
import type { XY } from "./block-field";
import type { WireSegments } from "./block-wire";

export interface TreePoint {
  name: string;
  x: number;
  y: number;
}

export interface TreeEdges {
  /** index pairs, a < b: neighbours in the same row */
  along: Array<[number, number]>;
  /** index pairs, a < b: neighbours in adjacent rows */
  across: Array<[number, number]>;
  /** median in-row spacing, m (0 when no row has two trees) */
  rowStep: number;
  /** median row gap, m (0 when there is no second row) */
  rowGap: number;
}

const NAME = /^(.*?)(\d+)$/;
/** a hole in a row longer than this many in-row steps is left open */
const GAP_STEPS = 2.5;
/** the row gap may differ from the median by this factor either way */
const GAP_BAND: [number, number] = [0.5, 1.5];
const SAMPLE = 300;

const median = (a: number[]): number => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

/** Group trees into rows by name; each row's members sorted by their number. */
export function rowsOf(trees: TreePoint[]): number[][] {
  const groups = new Map<string, Array<{ i: number; n: number }>>();
  trees.forEach((t, i) => {
    const m = NAME.exec(t.name);
    const key = m ? m[1] : t.name;
    const n = m ? Number(m[2]) : 0;
    const g = groups.get(key);
    if (g) g.push({ i, n });
    else groups.set(key, [{ i, n }]);
  });
  return [...groups.values()].map((g) => g.sort((a, b) => a.n - b.n).map((m) => m.i));
}

/** The tree grid's edges. Empty when the names do not form rows (most "rows" a single tree). */
export function treeGridEdges(trees: TreePoint[]): TreeEdges {
  const out: TreeEdges = { along: [], across: [], rowStep: 0, rowGap: 0 };
  if (trees.length < 2) return out;
  const rows = rowsOf(trees);
  // names that do not form rows: nothing trustworthy to connect
  if (rows.length * 2 > trees.length) return out;

  const dist = (a: number, b: number) => Math.hypot(trees[a].x - trees[b].x, trees[a].y - trees[b].y);
  const steps: number[] = [];
  for (const r of rows) for (let k = 0; k + 1 < r.length; k++) steps.push(dist(r[k], r[k + 1]));
  const rowStep = median(steps);
  if (!(rowStep > 0)) return out;
  out.rowStep = rowStep;

  const rowOf = new Int32Array(trees.length);
  const dir: XY[] = new Array(trees.length);
  rows.forEach((r, ri) => {
    r.forEach((i, k) => {
      rowOf[i] = ri;
      const a = r[Math.max(0, k - 1)], b = r[Math.min(r.length - 1, k + 1)];
      const dx = trees[b].x - trees[a].x, dy = trees[b].y - trees[a].y;
      const l = Math.hypot(dx, dy);
      dir[i] = l > 1e-9 ? [dx / l, dy / l] : [0, 0];
    });
    for (let k = 0; k + 1 < r.length; k++) {
      const a = r[k], b = r[k + 1];
      if (dist(a, b) <= rowStep * GAP_STEPS) out.along.push(a < b ? [a, b] : [b, a]);
    }
  });

  // spatial hash over all trees; cell = a bit over the neighbour search radius
  const cell = Math.max(rowStep, 1) * 6;
  const grid = new Map<string, number[]>();
  const keyOf = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  trees.forEach((t, i) => {
    const k = keyOf(t.x, t.y);
    const g = grid.get(k);
    if (g) g.push(i);
    else grid.set(k, [i]);
  });
  const near = (i: number, r: number, f: (j: number) => void) => {
    const cx = Math.floor(trees[i].x / cell), cy = Math.floor(trees[i].y / cell);
    const span = Math.ceil(r / cell);
    for (let a = -span; a <= span; a++)
      for (let b = -span; b <= span; b++) for (const j of grid.get(`${cx + a},${cy + b}`) ?? []) f(j);
  };

  // the row gap: the median nearest-other-row distance over a sample
  const stride = Math.max(1, Math.floor(trees.length / SAMPLE));
  const gaps: number[] = [];
  for (let i = 0; i < trees.length; i += stride) {
    let best = Infinity;
    near(i, cell, (j) => {
      if (rowOf[j] !== rowOf[i]) best = Math.min(best, dist(i, j));
    });
    if (Number.isFinite(best)) gaps.push(best);
  }
  const rowGap = median(gaps);
  if (!(rowGap > 0)) return out;
  out.rowGap = rowGap;

  const seen = new Set<number>();
  const N = trees.length;
  for (let i = 0; i < N; i++) {
    const u = dir[i];
    if (!u[0] && !u[1]) continue;
    const v: XY = [-u[1], u[0]];
    // per side, the trees about equally close along the row (one straight across; two in a stagger)
    const found: Array<Array<{ j: number; a: number }>> = [[], []]; // side -, +
    near(i, rowGap * GAP_BAND[1] * 1.6, (j) => {
      if (rowOf[j] === rowOf[i]) return;
      const dx = trees[j].x - trees[i].x, dy = trees[j].y - trees[i].y;
      const p = dx * v[0] + dy * v[1];
      const ap = Math.abs(p);
      if (ap < rowGap * GAP_BAND[0] || ap > rowGap * GAP_BAND[1]) return;
      const a = Math.abs(dx * u[0] + dy * u[1]);
      if (a > rowStep * 0.75) return;
      const side = p < 0 ? 0 : 1;
      found[side].push({ j, a });
    });
    const picked = found.flatMap((list) => {
      if (!list.length) return [];
      const min = Math.min(...list.map((c) => c.a));
      return list.filter((c) => c.a <= min + rowStep * 0.1);
    });
    for (const b of picked) {
      const lo = Math.min(i, b.j), hi = Math.max(i, b.j);
      const key = lo * N + hi;
      if (seen.has(key)) continue;
      seen.add(key);
      out.across.push([lo, hi]);
    }
  }
  return out;
}

/**
 * The wire from the edges: row edges in the strong set (`hexa` slot), cross-row edges in the faint
 * one (`triad` slot), each cut into pieces of at most `maxPiece` m so the wire bends with the
 * surface. A block with very many edges gets longer pieces so the vertex count stays bounded.
 */
export function wireFromTrees(trees: TreePoint[], edges: TreeEdges, maxPiece: number, maxSegments = 90_000): WireSegments {
  const total = edges.along.length + edges.across.length;
  let piece = Math.max(0.5, maxPiece);
  const len = (e: [number, number]) => Math.hypot(trees[e[0]].x - trees[e[1]].x, trees[e[0]].y - trees[e[1]].y);
  const estimate = (p: number) => {
    let n = 0;
    for (const set of [edges.along, edges.across]) for (const e of set) n += Math.max(1, Math.ceil(len(e) / p));
    return n;
  };
  if (total && estimate(piece) > maxSegments) piece *= Math.ceil(estimate(piece) / maxSegments);
  const build = (set: Array<[number, number]>): Float32Array => {
    const out: number[] = [];
    for (const [a, b] of set) {
      const A = trees[a], B = trees[b];
      const n = Math.max(1, Math.ceil(len([a, b]) / piece));
      for (let k = 0; k < n; k++) {
        out.push(
          A.x + ((B.x - A.x) * k) / n, A.y + ((B.y - A.y) * k) / n,
          A.x + ((B.x - A.x) * (k + 1)) / n, A.y + ((B.y - A.y) * (k + 1)) / n,
        );
      }
    }
    return new Float32Array(out);
  };
  return { hexa: build(edges.along), triad: build(edges.across), kind: "trees" };
}
