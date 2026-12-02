import { describe, expect, it, vi } from "vitest";
import { FARM_PAN_LIMIT_M, bufferBounds, limitToFarm } from "../map-bounds";

function fakeMap() {
  const handlers: Array<() => void> = [];
  const m = {
    maxBounds: undefined as unknown,
    minZoom: undefined as unknown,
    setMaxBounds: vi.fn((b: unknown) => void (m.maxBounds = b)),
    setMinZoom: vi.fn((z: unknown) => void (m.minZoom = z)),
    canvas: { clientWidth: 800, clientHeight: 600 },
    getCanvas: () => m.canvas,
    on: vi.fn((_t: "resize", fn: () => void) => void handlers.push(fn)),
    off: vi.fn((_t: "resize", fn: () => void) => void handlers.splice(handlers.indexOf(fn), 1)),
    resize: () => handlers.slice().forEach((h) => h()),
    handlers,
  };
  return m;
}
const farm: [[number, number], [number, number]] = [[36.7, -1.4], [36.72, -1.38]];

describe("limitToFarm", () => {
  it("is 2 km", () => expect(FARM_PAN_LIMIT_M).toBe(2000));
  it("sets the buffered box and a positive min zoom", () => {
    const m = fakeMap();
    const lim = limitToFarm(m, farm);
    expect(lim).toEqual(bufferBounds(farm));
    expect(m.maxBounds).toEqual(lim);
    expect(m.minZoom as number).toBeGreaterThan(5);
  });
  it("lifts the limit for no farm", () => {
    const m = fakeMap();
    limitToFarm(m, farm);
    expect(limitToFarm(m, null)).toBeNull();
    expect(m.maxBounds).toBeNull();
    expect(m.minZoom).toBeNull();
    expect(m.handlers).toHaveLength(0);
  });
  it("recomputes min zoom on resize and never stacks listeners", () => {
    const m = fakeMap();
    limitToFarm(m, farm);
    limitToFarm(m, farm);
    expect(m.handlers).toHaveLength(1);
    const z = m.minZoom as number;
    m.canvas = { clientWidth: 1600, clientHeight: 1200 };
    m.resize();
    expect(m.minZoom as number).toBeGreaterThan(z);
  });
});
