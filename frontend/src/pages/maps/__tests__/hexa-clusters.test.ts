import { describe, expect, it } from "vitest";
import {
  CLUSTER_TURN,
  blockClusters,
  clusterCentre,
  clusterFan,
  clusterOf,
  clusterOutlines,
  clusterRing,
  offsetToAxial,
} from "../hexa-clusters";

/** offset (row, col) of an axial (q, r): the inverse of offsetToAxial */
const toOffset = (q: number, r: number): [number, number] => [r, q + (r - (r & 1)) / 2];
const NEIGHBOURS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]];

describe("hexa clusters (aperture 7)", () => {
  it("offset ↔ axial round-trips, odd rows included", () => {
    for (let row = -5; row <= 5; row++)
      for (let col = -5; col <= 5; col++) {
        const [q, r] = offsetToAxial(row, col);
        expect(toOffset(q, r)).toEqual([row, col]);
      }
  });

  it("a cluster centre and its six neighbours make one cluster", () => {
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [-2, 3], [4, -1]] as [number, number][]) {
      const q = 2 * i - j, r = i + 3 * j;
      expect(clusterOf(...toOffset(q, r))).toEqual([i, j]);
      for (const [dq, dr] of NEIGHBOURS) expect(clusterOf(...toOffset(q + dq, r + dr))).toEqual([i, j]);
    }
  });

  it("tiles the Hexas exactly seven to a cluster", () => {
    const count = new Map<string, number>();
    for (let row = -40; row < 40; row++)
      for (let col = -40; col < 40; col++) {
        const k = clusterOf(row, col).join(",");
        count.set(k, (count.get(k) ?? 0) + 1);
      }
    const centre = clusterOf(0, 0);
    // clusters well inside the sampled window are complete
    for (const [k, n] of count) {
      const [i, j] = k.split(",").map(Number);
      const [x, y] = clusterCentre(i, j, 1);
      const [x0, y0] = clusterCentre(centre[0], centre[1], 1);
      if (Math.hypot(x - x0, y - y0) < 40) expect(n).toBe(7);
    }
  });

  it("the hexagon has circumradius √7·side and centre spacing √21·side", () => {
    const side = 5;
    const [cx, cy] = clusterCentre(1, 2, side);
    for (const [x, y] of clusterRing(1, 2, side)) expect(Math.hypot(x - cx, y - cy)).toBeCloseTo(Math.sqrt(7) * side, 9);
    const [ax, ay] = clusterCentre(1, 0, side);
    const [ox, oy] = clusterCentre(0, 0, side);
    expect(Math.hypot(ax - ox, ay - oy)).toBeCloseTo(Math.sqrt(21) * side, 9);
  });

  it("neighbouring clusters share an edge (the grid closes up)", () => {
    const a = clusterRing(0, 0, 5), b = clusterRing(1, 0, 5);
    const shared = a.filter(([x, y]) => b.some(([u, v]) => Math.hypot(x - u, y - v) < 1e-9));
    expect(shared).toHaveLength(2);
  });

  it("is turned ≈ −19.1° against the Hexas, like H3", () => {
    expect((CLUSTER_TURN * 180) / Math.PI).toBeCloseTo(-19.107, 2);
  });

  it("fans a hexagon into six triangles around its centre", () => {
    const fan = clusterFan(clusterRing(0, 0, 5));
    expect(fan).toHaveLength(6);
    for (const t of fan) {
      expect(t[0][0]).toBeCloseTo(0, 9);
      expect(t[0][1]).toBeCloseTo(0, 9);
    }
  });

  it("lists a block's clusters and outlines each shared edge once", () => {
    const rows = [0, 0, 1, 1, 2, 2], cols = [0, 1, 0, 1, 0, 1];
    const cells = { n: 6, row: rows, col: cols };
    const clusters = blockClusters(cells);
    expect(clusters.size).toBeGreaterThan(0);
    const enc = { h: [], e: [], x: [], side: 5, aff: [1, 0, 0, 0, 1, 0] as [number, number, number, number, number, number] };
    const fc = clusterOutlines([{ name: "B", enc, cells, byNo: new Map() }]);
    // 6 edges per cluster, minus one per shared edge
    let shared = 0;
    const list = [...clusters.values()];
    for (let a = 0; a < list.length; a++)
      for (let b = a + 1; b < list.length; b++) {
        const [x0, y0] = clusterCentre(list[a][0], list[a][1], 1);
        const [x1, y1] = clusterCentre(list[b][0], list[b][1], 1);
        if (Math.abs(Math.hypot(x1 - x0, y1 - y0) - Math.sqrt(21)) < 1e-9) shared++;
      }
    expect(fc.features).toHaveLength(6 * list.length - shared);
  });
});
