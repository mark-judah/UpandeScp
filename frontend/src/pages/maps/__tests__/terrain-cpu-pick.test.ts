import { describe, expect, it } from "vitest";
import { solveRay } from "../terrain-cpu-pick";

describe("solveRay (the ground under the pointer, on the CPU)", () => {
  // a ray descending as it goes north (y): at height z it is at y = 1 - z
  const ray = (z: number) => ({ x: 0, y: 1 - z });
  it("meets flat ground at its height", () => {
    expect(solveRay(ray, () => 0.25, 1)).toBeCloseTo(0.25, 6);
  });
  it("meets a slope where the ray and the ground cross", () => {
    // ground rises northward: g(y) = 0.5 * y  -> z = 0.5(1 - z) -> z = 1/3
    expect(solveRay(ray, (_x, y) => 0.5 * y, 1)).toBeCloseTo(1 / 3, 6);
  });
  it("below the lowest ground or above the top: clamps", () => {
    expect(solveRay(ray, () => -1, 1)).toBe(0);
    expect(solveRay(ray, () => 5, 1)).toBe(1);
  });
});
