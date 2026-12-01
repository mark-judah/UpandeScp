import { describe, expect, it } from "vitest";
import { latticeCells, slotCorner, type LatticeBlock } from "@/lib/field-geo";
import { apronWeight, gridIndices, hexOf, invert4, packAtlas, rasterizeBlocks, stateTexture } from "../BlockSurfaceLayer";

const area = (P: number[], T: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < T.length; i += 3) {
    const [a, b, c] = [T[i], T[i + 1], T[i + 2]];
    s += Math.abs((P[b * 2] - P[a * 2]) * (P[c * 2 + 1] - P[a * 2 + 1]) - (P[c * 2] - P[a * 2]) * (P[b * 2 + 1] - P[a * 2 + 1])) / 2;
  }
  return s;
};

describe("rasterizeBlocks (which block each spot is in)", () => {
  it("fills each outline with its id, exactly (no blended ids), holes left empty", () => {
    const square = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const ids = rasterizeBlocks(10, 6, [
      { id: 1, rings: [square(0, 0, 5, 6), square(1, 1, 3, 3)] }, // with a hole
      { id: 2, rings: [square(5, 0, 10, 6)] },
    ]);
    const at = (x: number, y: number) => ids[y * 10 + x];
    expect(at(0, 0)).toBe(1);
    expect(at(4, 5)).toBe(1);
    expect(at(1, 1)).toBe(0); // the hole
    expect(at(2, 2)).toBe(0);
    expect(at(5, 0)).toBe(2);
    expect(at(9, 5)).toBe(2);
    expect(new Set(ids)).toEqual(new Set([0, 1, 2]));
  });
  it("leaves everything outside the outlines empty", () => {
    const ids = rasterizeBlocks(8, 8, [{ id: 3, rings: [[[2, 2], [6, 2], [4, 6]]] }]);
    expect(ids[0]).toBe(0);
    expect(ids[4 * 8 + 4]).toBe(3);
  });
});

describe("packAtlas", () => {
  it("places rectangles without overlap inside the width", () => {
    const sizes = [{ w: 30, h: 5 }, { w: 60, h: 9 }, { w: 50, h: 7 }, { w: 20, h: 3 }];
    const { at, height } = packAtlas(sizes, 100);
    const boxes = sizes.map((s, i) => [at[i][0], at[i][1], at[i][0] + s.w, at[i][1] + s.h]);
    for (const b of boxes) {
      expect(b[2]).toBeLessThanOrEqual(100);
      expect(b[3]).toBeLessThanOrEqual(height);
    }
    for (let i = 0; i < boxes.length; i++)
      for (let k = i + 1; k < boxes.length; k++) {
        const [a, b] = [boxes[i], boxes[k]];
        expect(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]).toBe(true);
      }
  });
});

describe("apron", () => {
  it("keeps the full relief inside the farm's box and eases to the flat map across the margin", () => {
    const box = [0, 0, 10, 10];
    expect(apronWeight(5, 5, box, 4)).toBe(1);
    expect(apronWeight(10, 5, box, 4)).toBe(1);
    expect(apronWeight(12, 5, box, 4)).toBeCloseTo(0.5, 6);
    expect(apronWeight(14, 5, box, 4)).toBe(0);
    expect(apronWeight(40, 40, box, 4)).toBe(0);
  });
  it("grid indices cover every cell with two triangles", () => {
    const idx = gridIndices(3, 2);
    expect(Array.from(idx)).toEqual([0, 1, 3, 1, 4, 3, 1, 2, 4, 2, 5, 4]);
    expect(area([0, 0, 1, 0, 2, 0, 0, 1, 1, 1, 2, 1], idx)).toBeCloseTo(2, 9);
  });
});

describe("hexOf (the fragment shader's lattice maths)", () => {
  const h: number[] = [];
  let last = 0;
  for (let r = -1; r <= 3; r++)
    for (let c = -2; c <= 3; c++) {
      h.push(r - last, c, 63 | (63 << 6));
      last = r;
    }
  const cells = latticeCells({ side: 5, aff: [1, 0, 0, 0, 1, 0], h, e: [], x: [] } as LatticeBlock);

  it("puts the centre of every triad back in its own hexa and slot, odd rows and negatives included", () => {
    for (let i = 0; i < cells.n; i++)
      for (let t = 1; t <= 6; t++) {
        const [ax, ay] = slotCorner(5, t, 1);
        const [bx, by] = slotCorner(5, t, 2);
        const r = hexOf(cells.x[i] + (ax + bx) / 3, cells.y[i] + (ay + by) / 3, 5);
        expect([r.row, r.col, r.t + 1]).toEqual([cells.row[i], cells.col[i], t]);
        expect(r.spoke).toBeGreaterThan(0);
        expect(r.edge).toBeGreaterThan(0);
      }
  });
  it("is on a line exactly on a spoke and at the hexa's edge", () => {
    const [ax, ay] = slotCorner(5, 2, 1);
    expect(hexOf(cells.x[0] + ax * 0.5, cells.y[0] + ay * 0.5, 5).spoke).toBeCloseTo(0, 6);
    const [bx, by] = slotCorner(5, 2, 2);
    const e = hexOf(cells.x[0] + ((ax + bx) / 2) * 0.999, cells.y[0] + ((ay + by) / 2) * 0.999, 5).edge;
    expect(e).toBeGreaterThanOrEqual(0);
    expect(e).toBeLessThan(0.02);
  });
});

describe("stateTexture", () => {
  it("one texel per (hexa, triad): the scouted triad full, its hexa's others half", () => {
    const held = { cells: latticeCells({ side: 5, aff: [1, 0, 0, 0, 1, 0], h: [0, 0, 63, 0, 1, 63, 1, 0, 63], e: [], x: [] } as LatticeBlock) };
    const st = stateTexture(held, new Map([[1 * 8 + 3, [10, 20, 30]]]), new Map([[1, [10, 20, 30]]]));
    expect([st.w, st.h, st.cmin, st.rmin]).toEqual([12, 2, 0, 0]);
    const at = (row: number, col: number, t: number) => Array.from(st.data.slice((row * st.w + col * 6 + t) * 4, (row * st.w + col * 6 + t) * 4 + 4));
    expect(at(0, 1, 2)).toEqual([10, 20, 30, 255]);
    expect(at(0, 1, 0)).toEqual([10, 20, 30, 128]);
    expect(at(0, 0, 0)).toEqual([0, 0, 0, 0]);
  });
});

describe("invert4", () => {
  it("inverts a projection-like matrix", () => {
    const m = [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, -1.2, -1, 1, 2, -5, 0];
    const inv = invert4(m)!;
    const prod = (r: number, c: number) => [0, 1, 2, 3].reduce((s, k) => s + m[k * 4 + r] * inv[c * 4 + k], 0);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) expect(prod(r, c)).toBeCloseTo(r === c ? 1 : 0, 9);
  });
});

describe("surfaceBase", () => {
  it("is the farm's lowest ground (nothing below the map plane, where MapLibre would clip it)", async () => {
    const { surfaceBase } = await import("../BlockSurfaceLayer");
    expect(surfaceBase({ z: 15, x0: 0, y0: 0, w: 3, h: 1, data: new Float32Array([1900, 1960, NaN]) })).toBe(1900);
  });
});
