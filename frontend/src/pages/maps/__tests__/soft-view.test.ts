import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HAZE_FAR, HAZE_NEAR, easeInOut, easeViewMode, hazeRange, setSoftHillshade, setTerrainExaggeration } from "../soft-view";

describe("easeInOut", () => {
  it("starts and ends still, passes the middle at half, clamps", () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(0.05)).toBeLessThan(0.01);
    expect(easeInOut(-1)).toBe(0);
    expect(easeInOut(2)).toBe(1);
  });
});

describe("hazeRange", () => {
  it("is a window relative to the centre's clip w (zoom-invariant), none behind the camera", () => {
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 200]; // w = 200 everywhere
    expect(hazeRange(m, [0.5, 0.5])).toEqual({ near: 200 * HAZE_NEAR, far: 200 * HAZE_FAR, w0: 200 });
    const behind = [...m];
    behind[15] = -1;
    expect(hazeRange(behind, [0.5, 0.5]).near).toBeGreaterThan(1e29);
  });
});

function fakeMap(withTerrain = true) {
  const layers = new Map<string, { visibility?: string; before?: string }>();
  const sources = new Set<string>();
  return {
    terrain: withTerrain ? { exaggeration: 1 } : null,
    eases: [] as Record<string, unknown>[],
    jumps: [] as Array<{ pitch: number; bearing: number }>,
    pitch: 60,
    bearing: -20,
    getPitch() {
      return this.pitch;
    },
    jumpTo(o: { pitch: number; bearing: number }) {
      this.jumps.push(o);
      this.pitch = o.pitch;
      this.bearing = o.bearing;
    },
    triggerRepaint: vi.fn(),
    setTerrain: vi.fn(),
    easeTo(o: Record<string, unknown>) {
      this.eases.push(o);
    },
    getBearing() {
      return this.bearing;
    },
    getLayer: (id: string) => layers.get(id),
    getSource: (id: string) => (sources.has(id) ? {} : undefined),
    addSource: (id: string) => sources.add(id),
    addLayer: (l: { id: string }, before?: string) => layers.set(l.id, { before }),
    setLayoutProperty: (id: string, _k: string, v: string) => {
      layers.get(id)!.visibility = v;
    },
    layers,
    sources,
  };
}

describe("setTerrainExaggeration", () => {
  it("changes the live terrain in place (never setTerrain: no rebuild, no tile reload)", () => {
    const map = fakeMap();
    expect(setTerrainExaggeration(map as never, 0.25)).toBe(true);
    expect(map.terrain!.exaggeration).toBe(0.25);
    expect(map.setTerrain).not.toHaveBeenCalled();
    expect(map.triggerRepaint).toHaveBeenCalled();
    expect(setTerrainExaggeration(fakeMap(false) as never, 1)).toBe(false);
  });
});

describe("easeViewMode", () => {
  let now = 0;
  const frames: FrameRequestCallback[] = [];
  beforeEach(() => {
    now = 0;
    frames.length = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const run = (ms: number) => {
    now = ms;
    const f = frames.shift();
    f?.(ms);
  };
  it("steps pitch and relief together on one clock (no easeTo); terrain stays, exaggeration goes to 0 and back", () => {
    const map = fakeMap();
    const ks: number[] = [];
    easeViewMode(map as never, { to3d: false, exaggeration: 1, duration: 1000, onFrame: (k) => ks.push(k) });
    expect(map.eases).toHaveLength(0); // an easeTo would freeze the ground elevation under terrain
    expect(ks[0]).toBe(1);
    expect(map.jumps[0]).toEqual({ pitch: 60, bearing: -20 });
    run(500);
    expect(ks.at(-1)).toBeCloseTo(0.5);
    expect(map.terrain!.exaggeration).toBeCloseTo(0.5);
    expect(map.jumps.at(-1)!.pitch).toBeCloseTo(30);
    run(1000);
    expect(map.jumps.at(-1)).toEqual({ pitch: 0, bearing: 0 });
    expect(ks.at(-1)).toBe(0);
    expect(map.terrain).not.toBeNull();
    expect(map.terrain!.exaggeration).toBe(0);
    expect(map.setTerrain).not.toHaveBeenCalled();
    // and back to 3D
    const done = vi.fn();
    easeViewMode(map as never, { to3d: true, exaggeration: 1.5, duration: 1000, onFrame: (k) => ks.push(k), onDone: done });
    run(2000);
    expect(map.jumps.at(-1)!.pitch).toBe(60);
    expect(ks.at(-1)).toBe(1);
    expect(map.terrain!.exaggeration).toBe(1.5);
    expect(done).toHaveBeenCalled();
    // monotonic: no jump back and forth
    const down = ks.slice(0, ks.indexOf(0) + 1);
    for (let i = 1; i < down.length; i++) expect(down[i]).toBeLessThanOrEqual(down[i - 1]);
  });
  it("reduced motion: one step, no frames", () => {
    const map = fakeMap();
    const ks: number[] = [];
    easeViewMode(map as never, { to3d: false, exaggeration: 1, reducedMotion: true, onFrame: (k) => ks.push(k) });
    expect(ks).toEqual([0]);
    expect(map.jumps).toEqual([{ pitch: 0, bearing: 0 }]);
    expect(frames).toHaveLength(0);
  });
  it("cancel stops the relief where it is", () => {
    const map = fakeMap();
    const ks: number[] = [];
    const cancel = easeViewMode(map as never, { to3d: false, exaggeration: 1, duration: 1000, onFrame: (k) => ks.push(k) });
    cancel();
    run(1000);
    expect(ks).toEqual([1]);
  });
});

describe("setSoftHillshade", () => {
  it("adds its own DEM source (not the terrain's) and a hillshade layer once, then toggles visibility", () => {
    const map = fakeMap();
    setSoftHillshade(map as never, true, { tiles: "https://dem/{z}/{x}/{y}.png", maxzoom: 15 });
    setSoftHillshade(map as never, true, { tiles: "https://dem/{z}/{x}/{y}.png", maxzoom: 15 });
    expect([...map.sources]).toEqual(["soft-hillshade-dem"]);
    expect(map.layers.size).toBe(1);
    setSoftHillshade(map as never, false, { tiles: "x", maxzoom: 15 });
    expect(map.layers.get("soft-hillshade")!.visibility).toBe("none");
  });
});
