import { describe, expect, it, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";

const opts: Record<string, unknown>[] = [];
const handlers: Record<string, Array<() => void>> = {};
const sky: unknown[] = [];
vi.mock("maplibre-gl", () => {
  class FakeMap {
    constructor(o: Record<string, unknown>) {
      opts.push(o);
    }
    addControl() {}
    once() {}
    on(ev: string, fn: () => void) {
      (handlers[ev] ??= []).push(fn);
    }
    setSky(v: unknown) {
      sky.push(v);
    }
    setStyle() {}
    remove() {}
    resize() {}
  }
  return { default: { Map: FakeMap, NavigationControl: class {}, ScaleControl: class {} } };
});
vi.mock("@/lib/scouting-api", () => ({ mapHomeSync: () => ({ center: [34.81, 1.06], zoom: 15 }) }));

import { Map3D, DEFAULT_CENTER } from "../Map3D";

describe("Map3D opening view", () => {
  beforeEach(() => {
    opts.length = 0;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };
  });
  it("opens on the farm home, never the national default, when no view is given", () => {
    render(<Map3D onReady={() => {}} />);
    expect(opts[0].center).toEqual([34.81, 1.06]);
    expect(opts[0].center).not.toEqual(DEFAULT_CENTER);
    expect(opts[0].bounds).toBeUndefined();
  });
  it("opens framed on given bounds (block maps), at the given pitch", () => {
    const b: [[number, number], [number, number]] = [[34.79, 1.05], [34.83, 1.07]];
    render(<Map3D onReady={() => {}} initialBounds={b} initialPitch={0} />);
    expect(opts[0].bounds).toEqual(b);
    expect(opts[0].fitBoundsOptions).toMatchObject({ pitch: 0 });
  });
  it("antialiases the canvas and sets the soft paper sky on every style load", () => {
    sky.length = 0;
    for (const k of Object.keys(handlers)) delete handlers[k];
    render(<Map3D onReady={() => {}} />);
    expect(opts[0].canvasContextAttributes).toMatchObject({ antialias: true });
    handlers["style.load"]?.forEach((f) => f());
    handlers["style.load"]?.forEach((f) => f());
    expect(sky).toHaveLength(2);
    expect(sky[0]).toMatchObject({ "fog-color": expect.any(String), "sky-color": expect.any(String) });
  });
});

describe("scale bar (no unproject: terrain-safe)", () => {
  it("metres per pixel follow zoom and latitude", async () => {
    const { metresPerPixel } = await import("../Map3D");
    expect(metresPerPixel(0, 0)).toBeCloseTo(78271.5, 0);
    expect(metresPerPixel(1, 0)).toBeCloseTo(metresPerPixel(0, 0) / 2, 6);
    expect(metresPerPixel(10, 60)).toBeCloseTo(metresPerPixel(10, 0) / 2, 6);
  });
  it("rounds to 1/2/3/5 × 10^n within the max width", async () => {
    const { scaleBar, wantsMsaa } = await import("../Map3D");
    expect(wantsMsaa(1)).toBe(true);
    expect(wantsMsaa(2)).toBe(false);
    expect(scaleBar(0.37)).toEqual({ metres: 30, px: 81, label: "30 m" });
    expect(scaleBar(12)).toEqual({ metres: 1000, px: 83, label: "1 km" });
    expect(scaleBar(0.05).metres).toBe(5);
  });
});
