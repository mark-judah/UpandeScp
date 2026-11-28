import { describe, expect, it, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";

const opts: Record<string, unknown>[] = [];
vi.mock("maplibre-gl", () => {
  class FakeMap {
    constructor(o: Record<string, unknown>) {
      opts.push(o);
    }
    addControl() {}
    once() {}
    on() {}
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
});
