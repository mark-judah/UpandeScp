import { describe, expect, it } from "vitest";
import { demGradient, type DemGrid } from "../farm-dem";

describe("demGradient", () => {
  // zoom 15 at the equator-ish: ~4.78 m per pixel
  const grid = (f: (i: number, j: number) => number): DemGrid => {
    const w = 8, h = 8;
    const data = new Float32Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data[j * w + i] = f(i, j);
    return { z: 15, x0: 256 * 2 ** 14, y0: 256 * 2 ** 14, w, h, data };
  };
  it("flat ground has no slope", () => {
    expect(Array.from(demGradient(grid(() => 1900))).every((v) => v === 0)).toBe(true);
  });
  it("rising east gives dh/dx = rise per metre, no dh/dy; computed once per grid", () => {
    const g = grid((i) => 1900 + i * 4.777);
    const d = demGradient(g);
    expect(d[(3 * 8 + 3) * 2]).toBeCloseTo(1, 1);
    expect(d[(3 * 8 + 3) * 2 + 1]).toBeCloseTo(0, 6);
    expect(demGradient(g)).toBe(d);
  });
  it("a missing height gives flat, never NaN", () => {
    const d = demGradient(grid((i) => (i === 4 ? NaN : 1900)));
    expect(Array.from(d).every(Number.isFinite)).toBe(true);
  });
});
