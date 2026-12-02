import { describe, expect, it } from "vitest";
import type { LatticeBlock } from "@/lib/field-geo";
import { blockWire, gridHexas, latticeHexas, wireFromHexas, type HexaSet } from "../block-wire";
import { lerpInto, plateauHeights, sampleShown, type LocalFrame } from "../block-field";

// a frame at (0, 0) with ~1 m per 1/111320 degree, no turn
const FRAME: LocalFrame = { lng0: 0, lat0: 0, mx: 111320, my: 111320, theta: 0, cos: 1, sin: 0 };
const ONE_HEXA: LatticeBlock = { aff: [1, 0, 0, 0, 1, 0], side: 5, h: [0, 0, 63 | (63 << 6)], e: [], x: [] };
const TWO_HEXAS: LatticeBlock = { aff: [1, 0, 0, 0, 1, 0], side: 5, h: [0, 0, 63 | (63 << 6), 0, 1, 63 | (63 << 6)], e: [], x: [] };
const segs = (a: Float32Array) => a.length / 4;

describe("wire from the lattice", () => {
  it("one full hexa: six outline edges and six spokes, cut to the piece length", () => {
    const set = latticeHexas(ONE_HEXA, FRAME)!;
    expect(set.cells).toHaveLength(1);
    const w = wireFromHexas(set, 100); // pieces longer than any edge: one each
    expect(segs(w.hexa)).toBe(6);
    expect(segs(w.triad)).toBe(6);
    // 5 m edges cut to 1.5 m pieces: 4 pieces each
    const fine = wireFromHexas(set, 1.5);
    expect(segs(fine.hexa)).toBe(24);
    expect(segs(fine.triad)).toBe(24);
  });

  it("an edge shared by neighbouring hexas is drawn once", () => {
    const w = wireFromHexas(latticeHexas(TWO_HEXAS, FRAME)!, 100);
    expect(segs(w.hexa)).toBe(11); // 12 outline edges, one shared
    expect(segs(w.triad)).toBe(12);
  });

  it("a slot that is not a full triangle draws no outline of its own", () => {
    const half: HexaSet = { ...latticeHexas(ONE_HEXA, FRAME)! };
    half.cells = [{ ...half.cells[0], full: 0b000111 }];
    const w = wireFromHexas(half, 100);
    expect(segs(w.hexa)).toBe(3);
    expect(segs(w.triad)).toBe(4); // spokes around slots 1-3
  });

  it("has no lattice to draw without a frame or hexas", () => {
    expect(latticeHexas(null, FRAME)).toBeNull();
    expect(latticeHexas({ h: [], e: [], x: [] }, FRAME)).toBeNull();
  });
});

describe("wire fallback for blocks without a lattice", () => {
  const SQUARE = [[[[0, 0], [60, 0], [60, 60], [0, 60], [0, 0]]]] as never;
  it("a regular grid clipped to the outline", () => {
    const { wire, source } = blockWire(null, FRAME, SQUARE, 1);
    expect(source).toBe("grid");
    expect(segs(wire.hexa) + segs(wire.triad)).toBeGreaterThan(100);
    for (let i = 0; i < wire.triad.length; i += 4) {
      const mx = (wire.triad[i] + wire.triad[i + 2]) / 2, my = (wire.triad[i + 1] + wire.triad[i + 3]) / 2;
      expect(mx).toBeGreaterThanOrEqual(0);
      expect(mx).toBeLessThanOrEqual(60);
      expect(my).toBeGreaterThanOrEqual(0);
      expect(my).toBeLessThanOrEqual(60);
    }
    expect(gridHexas(SQUARE).cells.length).toBeGreaterThan(20);
  });
  it("uses the block's own lattice when it has one", () => {
    expect(blockWire(ONE_HEXA, FRAME, SQUARE, 1).source).toBe("lattice");
  });
});

describe("morph maths", () => {
  it("interpolates between two surfaces, and a new target continues from where it is", () => {
    const out = new Float32Array(3);
    lerpInto(out, [0, 10, 4], [10, 0, 4], 0.25);
    expect([...out]).toEqual([2.5, 7.5, 4]);
    // interrupted at k = 0.25: the next morph starts from the current heights
    const cur = out.slice();
    lerpInto(out, cur, [0, 0, 0], 0);
    expect([...out]).toEqual([2.5, 7.5, 4]);
    lerpInto(out, cur, [0, 0, 0], 1);
    expect([...out]).toEqual([0, 0, 0]);
  });
  it("the plateau stands only over used vertices", () => {
    expect([...plateauHeights([1, 0, 2], 3)]).toEqual([3, 0, 3]);
  });
  it("heights are sampled bilinearly from the field and ignore missing vertices", () => {
    const f: any = { minX: 0, minY: 0, step: 1, cols: 2, rows: 2, kind: new Uint8Array([1, 1, 1, 1]), shown: new Float32Array([0, 10, 0, 10]) };
    expect(sampleShown(f, 0.5, 0.5)).toBeCloseTo(5);
    f.kind[1] = 0;
    f.kind[3] = 0;
    expect(sampleShown(f, 0.9, 0.5)).toBeCloseTo(0);
    expect(sampleShown(f, 50, 50)).toBe(0);
  });
});
