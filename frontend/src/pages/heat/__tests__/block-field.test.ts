import { describe, expect, it } from "vitest";
import type { ScoutingEntry } from "@/lib/scouting-types";
import {
  blockPressures,
  boundaryEdges,
  contours,
  entriesByBlock,
  entryValue,
  frameFor,
  heightField,
  inPolys,
  kernelAt,
  localPolys,
  nearestOnOutline,
  niceMax,
  northInFrame,
  pointValues,
  rampColor,
  rankPressures,
  splitRanked,
  sideProfile,
  toLocal,
  type LocalPoly,
  type Sample,
} from "../block-field";

const entry = (o: Partial<ScoutingEntry>): ScoutingEntry =>
  ({ name: Math.random().toString(36), block: "A", latitude: 1, longitude: 35, pests_scouting_entry: [], diseases_scouting_entry: [], trap_scouting_entry: [], ...o }) as unknown as ScoutingEntry;

const MITE = { kind: "pest" as const, name: "Mite" };

describe("entryValue / pointValues", () => {
  it("counts the picked pest, everything when none is picked, and incidence as 0/100", () => {
    const e = entry({
      pests_scouting_entry: [{ pest: "Mite", count: 3 }, { pest: "Thrips", count: 2 }],
      diseases_scouting_entry: [{ disease: "Rust" }],
    } as never);
    expect(entryValue(e, MITE, "count")).toBe(3);
    expect(entryValue(e, null, "count")).toBe(6);
    expect(entryValue(e, { kind: "disease", name: "Rust" }, "incidence")).toBe(100);
    expect(entryValue(e, { kind: "disease", name: "Mildew" }, "incidence")).toBe(0);
  });

  it("averages visits at one spot and drops unplaced visits", () => {
    const pts = pointValues(
      [
        entry({ pests_scouting_entry: [{ pest: "Mite", count: 4 }] as never }),
        entry({}),
        entry({ latitude: 0, longitude: 0, pests_scouting_entry: [{ pest: "Mite", count: 9 }] as never }),
      ],
      MITE,
      "count",
    );
    expect(pts).toHaveLength(1);
    expect(pts[0].v).toBe(2);
    expect(pts[0].visits).toBe(2);
  });
});

describe("blockPressures", () => {
  it("ranks blocks by the mean of their spots", () => {
    const es = [
      entry({ block: "A", latitude: 1, pests_scouting_entry: [{ pest: "Mite", count: 6 }] as never }),
      entry({ block: "A", latitude: 1.001 }),
      entry({ block: "B", latitude: 1.002, pests_scouting_entry: [{ pest: "Mite", count: 1 }] as never }),
      entry({ block: "", latitude: 1.003, pests_scouting_entry: [{ pest: "Mite", count: 50 }] as never }),
    ];
    const p = blockPressures(entriesByBlock(es), MITE, "count");
    expect(p.get("A")).toMatchObject({ mean: 3, peak: 6, points: 2 });
    expect(rankPressures(p).map((b) => b.block)).toEqual(["A", "B"]);
  });
});

// a 100 m × 40 m rectangle around (35, 1), turned 30°
function rect(): [number, number][][] {
  const f = { lng0: 35, lat0: 1, mx: 111320 * Math.cos(Math.PI / 180), my: 111320 };
  const a = Math.PI / 6;
  const corners: [number, number][] = [[-50, -20], [50, -20], [50, 20], [-50, 20], [-50, -20]];
  return [corners.map(([x, y]) => {
    const X = x * Math.cos(a) - y * Math.sin(a), Y = x * Math.sin(a) + y * Math.cos(a);
    return [f.lng0 + X / f.mx, f.lat0 + Y / f.my] as [number, number];
  })];
}

describe("frame", () => {
  it("turns the block so its long side runs along x", () => {
    const polys = [rect()];
    const f = frameFor(polys);
    expect(f.theta).toBeCloseTo(Math.PI / 6, 2);
    const local = localPolys(f, polys)[0][0];
    const xs = local.map((p) => p[0]), ys = local.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(100, 0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(40, 0);
    const [nx, ny] = northInFrame(f);
    expect(Math.hypot(nx, ny)).toBeCloseTo(1, 6);
    // a point due north of the centre lands on the north vector
    const p = toLocal(f, f.lng0, f.lat0 + 10 / f.my);
    expect(p[0] / 10).toBeCloseTo(nx, 4);
    expect(p[1] / 10).toBeCloseTo(ny, 4);
  });
});

const SQUARE: LocalPoly[] = [[[[0, 0], [40, 0], [40, 40], [0, 40], [0, 0]]]];
const L_SHAPE: LocalPoly[] = [[[[0, 0], [60, 0], [60, 20], [20, 20], [20, 60], [0, 60], [0, 0]]]];

describe("heightField", () => {
  it("is clipped to the outline, with edge points pulled onto it", () => {
    const f = heightField(L_SHAPE, [{ x: 10, y: 10, v: 4 }], 40)!;
    for (let i = 0; i < f.kind.length; i++) {
      if (!f.kind[i]) continue;
      const x = f.px[i], y = f.py[i];
      // inside, or on the outline (within float error)
      const q = nearestOnOutline(x, y, L_SHAPE);
      const onOrIn = inPolys(x, y, L_SHAPE) || Math.hypot(q[0] - x, q[1] - y) < 0.01;
      expect(onOrIn).toBe(true);
    }
    // nothing in the notch of the L
    for (let t = 0; t < f.index.length; t += 3) {
      const cx = (f.px[f.index[t]] + f.px[f.index[t + 1]] + f.px[f.index[t + 2]]) / 3;
      const cy = (f.py[f.index[t]] + f.py[f.index[t + 1]] + f.py[f.index[t + 2]]) / 3;
      expect(cx > 21 && cy > 21).toBe(false);
    }
  });

  it("peaks where the reading is high, falls away where it is zero, never overshoots", () => {
    const samples: Sample[] = [
      { x: 5, y: 5, v: 0 }, { x: 35, y: 5, v: 0 }, { x: 5, y: 35, v: 0 }, { x: 35, y: 35, v: 8 }, { x: 20, y: 20, v: 0 },
    ];
    const f = heightField(SQUARE, samples, 41)!;
    expect(f.peak).toBeLessThanOrEqual(8);
    const near = (x: number, y: number) => {
      let best = -1, bd = Infinity;
      for (let i = 0; i < f.kind.length; i++) {
        if (!f.kind[i]) continue;
        const d = (f.px[i] - x) ** 2 + (f.py[i] - y) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
      return f.value[best];
    };
    expect(near(35, 35)).toBeGreaterThan(near(5, 5) + 3);
    expect(near(5, 5)).toBeLessThan(1);
  });

  it("the rim is a closed loop of single-use edges", () => {
    const f = heightField(SQUARE, [{ x: 20, y: 20, v: 1 }], 21)!;
    const edges = boundaryEdges(f.index);
    expect(edges.length).toBeGreaterThan(20);
    const deg = new Map<number, number>();
    for (const [a, b] of edges) {
      deg.set(a, (deg.get(a) || 0) + 1);
      deg.set(b, (deg.get(b) || 0) + 1);
    }
    for (const d of deg.values()) expect(d).toBe(2);
  });
});

describe("kernelAt", () => {
  it("reads a sample exactly at its spot and has no confidence far away", () => {
    const s: Sample[] = [{ x: 0, y: 0, v: 5 }, { x: 100, y: 0, v: 1 }];
    expect(kernelAt(s, 4, 0, 0).v).toBeCloseTo(5, 3);
    expect(kernelAt(s, 4, 0, 0).conf).toBeGreaterThan(0.6);
    expect(kernelAt(s, 4, 50, 500).conf).toBeLessThan(0.01);
  });
});

describe("contours", () => {
  it("rings a single peak at each level, tighter as it climbs", () => {
    const f = heightField(SQUARE, [{ x: 20, y: 20, v: 10 }, { x: 2, y: 2, v: 0 }, { x: 38, y: 2, v: 0 }, { x: 2, y: 38, v: 0 }, { x: 38, y: 38, v: 0 }], 41)!;
    const [lo, hi] = contours(f, [2, 6]);
    expect(lo.segs.length).toBeGreaterThan(0);
    expect(hi.segs.length).toBeGreaterThan(0);
    const radius = (segs: number[]) => {
      let s = 0;
      for (let i = 0; i < segs.length; i += 2) s += Math.hypot(segs[i] - 20, segs[i + 1] - 20);
      return s / (segs.length / 2);
    };
    expect(radius(hi.segs)).toBeLessThan(radius(lo.segs));
  });
});

describe("sideProfile", () => {
  it("shows the high end of the block as the high end of the profile", () => {
    const rectL: LocalPoly[] = [[[[0, 0], [100, 0], [100, 20], [0, 20], [0, 0]]]];
    const f = heightField(rectL, [{ x: 5, y: 10, v: 0 }, { x: 50, y: 10, v: 2 }, { x: 95, y: 10, v: 9 }], 60)!;
    const p = sideProfile(f, 10);
    expect(p.length).toBeCloseTo(100, 0);
    expect(p.max[9]).toBeGreaterThan(p.max[0]);
    expect(p.max[9]).toBeGreaterThanOrEqual(p.mean[9]);
    expect(p.at[0]).toBeCloseTo(5, 0);
  });
});

describe("scale and colour", () => {
  it("rounds the scale up and runs calm to red", () => {
    expect(niceMax(0.37)).toBe(0.4);
    expect(niceMax(7)).toBe(8);
    expect(niceMax(5.36)).toBe(6);
    expect(niceMax(0)).toBe(1);
    const lo = rampColor(0), hi = rampColor(0.85);
    expect(lo.g).toBeGreaterThan(lo.r * 0.95); // sage
    expect(hi.r).toBeGreaterThan(hi.g * 3); // red
  });
});

describe("unscouted ground", () => {
  it("lies flat far from every scouted spot, while the estimate there stays the nearest readings'", () => {
    const rectL: LocalPoly[] = [[[[0, 0], [200, 0], [200, 20], [0, 20], [0, 0]]]];
    const f = heightField(rectL, [{ x: 5, y: 10, v: 6 }, { x: 12, y: 10, v: 6 }], 80)!;
    let far = -1;
    for (let i = 0; i < f.kind.length; i++) if (f.kind[i] === 1 && f.px[i] > 180) far = i;
    expect(f.value[far]).toBeGreaterThan(5);
    expect(f.shown[far]).toBeLessThan(0.1);
    const p = sideProfile(f, 10);
    expect(p.max[0]).toBeGreaterThan(4);
    expect(p.max[9]).toBeLessThan(0.1);
  });
});


describe("several observations and thin blocks", () => {
  it("sums the selected pests and diseases per visit", () => {
    const e: any = {
      pests_scouting_entry: [{ pest: "Mite", count: 3 }, { pest: "Thrips", count: 2 }],
      diseases_scouting_entry: [{ disease: "Rust" }],
    };
    expect(entryValue(e, [{ kind: "pest", name: "Mite" }, { kind: "disease", name: "Rust" }], "count")).toBe(4);
    expect(entryValue(e, [{ kind: "pest", name: "Mite" }, { kind: "pest", name: "Thrips" }], "count")).toBe(5);
    expect(entryValue(e, [], "count")).toBe(0);
  });

  it("splits blocks with fewer than three spots off the ranking", () => {
    const mk = (block: string, mean: number, points: number) => ({ block, mean, peak: mean, points, visits: points });
    const m = new Map([["one", mk("one", 9, 1)], ["many", mk("many", 2, 5)], ["few", mk("few", 4, 2)]]);
    const { ranked, thin } = splitRanked(m);
    expect(ranked.map((b) => b.block)).toEqual(["many"]);
    expect(thin.map((b) => b.block)).toEqual(["one", "few"]);
  });
});
