import { describe, expect, it } from "vitest";
import { bezier, EASE_MOVE, isOrtho, orthoPitchOf, viewCamera, CAM_MS, FADE_AT_MS, FADE_MS, CLOSE_CAM_MS } from "../scene-motion";

describe("easing", () => {
  it("bezier is 0 at 0, 1 at 1, monotone, and the move curve pulls away and brakes", () => {
    expect(EASE_MOVE(0)).toBe(0);
    expect(EASE_MOVE(1)).toBe(1);
    let prev = 0;
    for (let i = 1; i <= 20; i++) {
      const y = EASE_MOVE(i / 20);
      expect(y).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = y;
    }
    expect(EASE_MOVE(0.1)).toBeLessThan(0.1); // slow start
    expect(EASE_MOVE(0.9)).toBeGreaterThan(0.9); // soft landing
    expect(bezier(0, 0, 1, 1)(0.3)).toBeCloseTo(0.3, 3); // linear
  });
  it("the fade covers the camera's second half and the way back is shorter than the way in", () => {
    expect(FADE_AT_MS).toBe(CAM_MS / 2);
    expect(FADE_AT_MS + FADE_MS).toBe(CAM_MS);
    expect(CLOSE_CAM_MS).toBeLessThan(CAM_MS);
  });
});

describe("view cameras", () => {
  it("3D is the tilted isometric corner view; Top is straight down; the sides are near level (orthographic takes them to 90)", () => {
    expect(viewCamera("iso", 0).pitch).toBe(58);
    expect(viewCamera("iso", 0).bearing).toBeCloseTo(45);
    expect(viewCamera("top", 0).pitch).toBe(0);
    expect(viewCamera("left", 0).pitch).toBe(85);
    expect(viewCamera("right", 0).pitch).toBe(85);
  });
  it("only 3D is a perspective view; the others are orthographic at an exact pitch", () => {
    expect(isOrtho("iso")).toBe(false);
    expect([isOrtho("top"), isOrtho("left"), isOrtho("right")]).toEqual([true, true, true]);
    expect(orthoPitchOf("top")).toBe(0);
    expect(orthoPitchOf("left")).toBe(90);
    expect(orthoPitchOf("right")).toBe(90);
    expect(orthoPitchOf("iso")).toBeNull();
  });
  it("the side views face along the block's short axis, from opposite sides, so the long side crosses the screen", () => {
    expect(viewCamera("top", 0).bearing).toBeCloseTo(0);
    expect(viewCamera("top", Math.PI / 2).bearing).toBeCloseTo(-90);
    expect(viewCamera("top", Math.PI / 6).bearing).toBeCloseTo(-30);
    expect(viewCamera("right", Math.PI / 6).bearing).toBeCloseTo(-30);
    expect(Math.abs(viewCamera("left", 0).bearing)).toBeCloseTo(180);
  });
});
