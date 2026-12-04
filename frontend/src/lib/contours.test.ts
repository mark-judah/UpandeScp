import { describe, expect, it } from "vitest";
import { bandKey, bandOf, contourGrid, fillNearest, joinSegments, mergeRings, pad, upsample, type Ring } from "./contours";

const ringArea = (r: Ring) => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return Math.abs(s / 2);
};
const polysArea = (polys: Ring[][] | undefined) =>
  (polys ?? []).reduce((a, p) => a + ringArea(p[0]) - p.slice(1).reduce((h, r) => h + ringArea(r), 0), 0);
const totalArea = (bands: Map<string, Ring[][]>) => [...bands.values()].reduce((a, p) => a + polysArea(p), 0);

/** values = f(x, y) on a cols x rows grid */
const grid = (cols: number, rows: number, f: (x: number, y: number) => number) => {
  const v = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) v[r * cols + c] = f(c, r);
  return v;
};

describe("bandOf", () => {
  it("counts the thresholds at or below the value", () => {
    expect(bandOf(-1, [0, 1])).toBe(0);
    expect(bandOf(0, [0, 1])).toBe(1);
    expect(bandOf(0.5, [0, 1])).toBe(1);
    expect(bandOf(7, [0, 1])).toBe(2);
  });
});

describe("contourGrid, one channel", () => {
  it("a uniform field is one merged rectangle per row and covers the grid", () => {
    const v = grid(5, 4, () => 0.3);
    const { bands, lines } = contourGrid({ cols: 5, rows: 4, channels: [v], thresholds: [0.2, 0.5] });
    expect([...bands.keys()]).toEqual([bandKey(1, 0)]);
    expect(bands.get(bandKey(1, 0))!.length).toBe(3); // one per quad row
    expect(totalArea(bands)).toBeCloseTo(4 * 3, 6);
    expect(lines.every((l) => l.length === 0)).toBe(true);
  });

  it("a linear ramp splits at the threshold with a straight, interpolated line", () => {
    // value = x / 4 over x in 0..4: the 0.5 line is x = 2
    const v = grid(5, 3, (x) => x / 4);
    const { bands, lines } = contourGrid({ cols: 5, rows: 3, channels: [v], thresholds: [0.5] });
    expect(polysArea(bands.get(bandKey(0, 0)))).toBeCloseTo(2 * 2, 6);
    expect(polysArea(bands.get(bandKey(1, 0)))).toBeCloseTo(2 * 2, 6);
    const xs = lines[0].filter((_, i) => i % 2 === 0);
    expect(xs.length).toBeGreaterThan(0);
    for (const x of xs) expect(x).toBeCloseTo(2, 6);
    // sub-cell position: threshold 0.3 sits at x = 1.2, between samples
    const l2 = contourGrid({ cols: 5, rows: 3, channels: [v], thresholds: [0.3] }).lines[0];
    for (let i = 0; i < l2.length; i += 2) expect(l2[i]).toBeCloseTo(1.2, 6);
  });

  it("bands tile the grid without overlap (areas add up) on a bumpy field", () => {
    const f = (x: number, y: number) => Math.sin(x * 0.7) * Math.cos(y * 0.5) + 0.3 * Math.sin(x * y * 0.1);
    const v = grid(20, 15, f);
    const { bands } = contourGrid({ cols: 20, rows: 15, channels: [v], thresholds: [-0.5, 0, 0.25, 0.5, 0.8] });
    expect(totalArea(bands)).toBeCloseTo(19 * 14, 4);
    expect(bands.size).toBeGreaterThan(3);
  });

  it("clips to a polygon, with a hole, and clips lines too", () => {
    const v = grid(11, 11, (x) => x / 10);
    const outer: Ring = [[2.3, 2.3], [8.7, 2.3], [8.7, 8.7], [2.3, 8.7]];
    const hole: Ring = [[4, 4], [6, 4], [6, 6], [4, 6]];
    const { bands, lines } = contourGrid({ cols: 11, rows: 11, channels: [v], thresholds: [0.55], clip: [{ outer, holes: [hole] }] });
    expect(totalArea(bands)).toBeCloseTo(6.4 * 6.4 - 4, 5);
    // the x = 5.5 line runs from y 2.3 to 8.7 minus the hole's 2
    let len = 0;
    const l = lines[0];
    for (let i = 0; i < l.length; i += 4) {
      expect(l[i]).toBeCloseTo(5.5, 6);
      expect(l[i + 1]).toBeGreaterThanOrEqual(2.3 - 1e-9);
      expect(l[i + 3]).toBeLessThanOrEqual(8.7 + 1e-9);
      len += Math.abs(l[i + 3] - l[i + 1]);
    }
    expect(len).toBeCloseTo(6.4 - 2, 5);
  });

  it("an irregular (concave) clip polygon is followed exactly", () => {
    const v = grid(12, 12, () => 1);
    const L: Ring = [[1.2, 1.2], [9.6, 1.2], [9.6, 4.4], [4.4, 4.4], [4.4, 10.3], [1.2, 10.3]];
    const { bands } = contourGrid({ cols: 12, rows: 12, channels: [v], thresholds: [0.5], clip: [{ outer: L, holes: [] }] });
    expect(totalArea(bands)).toBeCloseTo(8.4 * 3.2 + 3.2 * 5.9, 5);
  });
});

describe("contourGrid, several channels", () => {
  it("splits the top band by the dominant channel along f_a = f_b, low bands are shared", () => {
    // a rises to the east, b to the west: they cross at x = 5
    const a = grid(11, 4, (x) => x / 10);
    const b = grid(11, 4, (x) => (10 - x) / 10);
    const { bands } = contourGrid({ cols: 11, rows: 4, channels: [a, b], thresholds: [0.55], dominantFrom: 1 });
    // the max is >= 0.5 everywhere; below 0.55 only around x in (4.5, 5.5): shared band 0
    expect(polysArea(bands.get(bandKey(0, -1)))).toBeCloseTo(1 * 3, 5);
    expect(polysArea(bands.get(bandKey(1, 0)))).toBeCloseTo(4.5 * 3, 5); // a on top, east
    expect(polysArea(bands.get(bandKey(1, 1)))).toBeCloseTo(4.5 * 3, 5); // b on top, west
    expect(totalArea(bands)).toBeCloseTo(10 * 3, 5);
  });
  it("a channel that is never on top gets nothing", () => {
    const a = grid(6, 6, () => 1);
    const b = grid(6, 6, () => 0.2);
    const { bands } = contourGrid({ cols: 6, rows: 6, channels: [a, b], thresholds: [0.5] });
    expect([...bands.keys()]).toEqual([bandKey(1, 0)]);
  });
});

describe("grid helpers", () => {
  it("fillNearest spreads values into NaN", () => {
    const v = new Float32Array([NaN, NaN, 3, NaN, NaN, NaN]);
    expect([...fillNearest(v, 3, 2)]).toEqual([3, 3, 3, 3, 3, 3]);
    expect(fillNearest(new Float32Array([NaN, NaN]), 2, 1).every(Number.isNaN)).toBe(true);
  });
  it("pad copies the edge samples", () => {
    const p = pad(new Float32Array([1, 2, 3, 4]), 2, 2);
    expect([...p]).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 3, 3, 4, 4, 3, 3, 4, 4]);
  });
  it("upsample passes through the originals and is linear on a ramp away from the edges", () => {
    const v = grid(6, 5, (x, y) => x + 2 * y);
    const u = upsample(v, 6, 5, 3);
    expect(u.cols).toBe(16);
    expect(u.rows).toBe(13);
    for (let r = 0; r < u.rows; r++)
      for (let c = 0; c < u.cols; c++) {
        const want = c / 3 + (2 * r) / 3;
        const onSample = c % 3 === 0 && r % 3 === 0;
        const interior = c >= 3 && c <= 12 && r >= 3 && r <= 9;
        if (onSample || interior) expect(u.values[r * u.cols + c]).toBeCloseTo(want, 4);
      }
  });
  it("joinSegments chains end-to-end segments into one line", () => {
    const lines = joinSegments([1, 0, 2, 0, 0, 0, 1, 0, 2, 0, 3, 1]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual([[0, 0], [1, 0], [2, 0], [3, 1]]);
  });
});

describe("perf", () => {
  it("contours a Lokitela-size grid (40k samples, two-fold upsampled) quickly", () => {
    const v = grid(200, 200, (x, y) => Math.max(0, Math.sin(x * 0.11) * Math.cos(y * 0.07) + 0.2 * Math.sin(x * y * 0.003)));
    const t0 = performance.now();
    const u = upsample(v, 200, 200, 2);
    const clip = [{ outer: [[10, 10], [380, 30], [390, 390], [20, 370]] as Ring, holes: [] }];
    const out = contourGrid({ cols: u.cols, rows: u.rows, channels: [u.values], thresholds: [0.05, 0.2, 0.35, 0.5, 1], clip });
    const ms = performance.now() - t0;
    console.log(`contours ${u.cols}x${u.rows}: ${ms.toFixed(0)} ms, ${[...out.bands.values()].reduce((a, b) => a + b.length, 0)} polygons`);
    expect(ms).toBeLessThan(3000);
  });
  it("contours 21 observations at once without a per-channel blow-up", () => {
    const chans = Array.from({ length: 21 }, (_, k) =>
      grid(150, 150, (x, y) => Math.max(0, 0.6 * Math.sin(x * 0.05 * (1 + k * 0.1) + k) * Math.cos(y * 0.06 + k * 0.7))),
    );
    const t0 = performance.now();
    const out = contourGrid({ cols: 150, rows: 150, channels: chans, thresholds: [0.05, 0.2, 0.35, 0.5, 1, 2], dominantFrom: 2 });
    const ms = performance.now() - t0;
    console.log(`21 channels 150x150: ${ms.toFixed(0)} ms, ${[...out.bands.values()].reduce((a, b) => a + b.length, 0)} polygons`);
    expect(ms).toBeLessThan(3000);
    expect(totalArea(out.bands)).toBeCloseTo(149 * 149, 0);
  });
});

describe("mergeRings", () => {
  const sq = (x: number, y: number, w = 1, h = 1): Ring => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  it("joins pieces that share edges into one polygon, in either winding", () => {
    const m = mergeRings([[sq(0, 0)], [sq(1, 0).reverse()], [sq(0, 1)], [sq(1, 1)]]);
    expect(m).toHaveLength(1);
    expect(m[0]).toHaveLength(1);
    expect(m[0][0]).toHaveLength(4); // collinear points dropped
    expect(polysArea(m)).toBeCloseTo(4, 9);
  });
  it("a ring of pieces keeps its hole; apart pieces stay apart", () => {
    const pieces: Ring[][] = [];
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) if (!(x === 1 && y === 1)) pieces.push([sq(x, y)]);
    pieces.push([sq(10, 10)]);
    const m = mergeRings(pieces);
    expect(m).toHaveLength(2);
    const big = m.find((p) => p.length === 2)!;
    expect(polysArea([big])).toBeCloseTo(8, 9);
  });
  it("contour bands merge back to the same area", () => {
    const f = (x: number, y: number) => Math.sin(x * 0.7) * Math.cos(y * 0.5);
    const v = grid(20, 15, f);
    const { bands } = contourGrid({ cols: 20, rows: 15, channels: [v], thresholds: [-0.5, 0, 0.5] });
    let n0 = 0, n1 = 0, area = 0;
    for (const list of bands.values()) {
      const m = mergeRings(list);
      n0 += list.length;
      n1 += m.length;
      area += polysArea(m);
    }
    expect(area).toBeCloseTo(19 * 14, 4);
    expect(n1).toBeLessThan(n0 / 10);
  });
});
