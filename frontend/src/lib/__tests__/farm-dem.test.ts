import { describe, expect, it, vi } from "vitest";
import { assembleDem, demScale, loadFarmDem, sampleDem, terrariumM } from "@/lib/farm-dem";

const enc = (m: number): [number, number, number] => {
  const v = Math.round((m + 32768) * 256);
  return [v >> 16, (v >> 8) & 255, v & 255];
};
/** A 256² tile whose height is fn(global pixel x, y). */
const tile = (x: number, y: number, fn: (gx: number, gy: number) => number) => {
  const rgba = new Uint8ClampedArray(256 * 256 * 4);
  for (let j = 0; j < 256; j++)
    for (let i = 0; i < 256; i++) {
      const [r, g, b] = enc(fn(x * 256 + i, y * 256 + j));
      rgba.set([r, g, b, 255], (j * 256 + i) * 4);
    }
  return { x, y, rgba };
};
// lng/lat of a global pixel centre at z
const lngOf = (gx: number, z: number) => (gx / (256 * 2 ** z)) * 360 - 180;
const latOf = (gy: number, z: number) => {
  const n = Math.PI - (2 * Math.PI * gy) / (256 * 2 ** z);
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
};

describe("farm DEM", () => {
  it("decodes Terrarium as MapLibre does", () => {
    expect(terrariumM(128, 0, 0)).toBe(0);
    expect(terrariumM(135, 8, 128)).toBe(1800.5);
  });

  it("is one continuous surface across tile seams (a ramp stays a ramp)", () => {
    const ramp = (gx: number) => 1800 + gx * 0.01;
    const dem = assembleDem(15, [tile(10, 20, ramp), tile(11, 20, ramp)])!;
    expect(dem.w).toBe(512);
    expect(demScale(dem)).toBe(256 * 2 ** 15);
    // MapLibre's convention: pixel k is the height at position k; between, the line through both
    const at = (gx: number) => sampleDem(dem, lngOf(gx, 15), latOf(20 * 256 + 100, 15));
    expect(at(10 * 256 + 255)).toBeCloseTo(ramp(10 * 256 + 255), 2);
    expect(at(11 * 256)).toBeCloseTo(ramp(11 * 256), 2);
    expect(at(10 * 256 + 255.5)).toBeCloseTo((ramp(10 * 256 + 255) + ramp(11 * 256)) / 2, 2); // across the seam
  });

  it("a missing tile takes the median, never NaN or -32 km; none at all is null", () => {
    const dem = assembleDem(15, [tile(0, 0, () => 1900), { x: 1, y: 0, rgba: null }])!;
    expect(dem.data.reduce((a, b) => Math.min(a, b), Infinity)).toBe(1900);
    expect(assembleDem(15, [{ x: 0, y: 0, rgba: null }])).toBeNull();
  });

  it("fetches each tile under the farm's box once", async () => {
    const fetchTile = vi.fn(async () => tile(0, 0, () => 1850).rgba);
    const dem = await loadFarmDem([34.795, 1.057, 34.831, 1.076], 15, fetchTile);
    const keys = fetchTile.mock.calls.map((c) => (c as unknown as number[]).join("/"));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThan(3);
    expect(sampleDem(dem!, 34.81, 1.066)).toBeCloseTo(1850);
  });
});
