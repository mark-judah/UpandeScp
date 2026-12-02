import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POLE_M, REPLAY_SPEED, headMerc, loopOffset, mercPerMetre, pickPin, pointAlong, projectMerc, stringPolyline, type PinDatum } from "../pins-geometry";
import { ScoutPinsLayer } from "../ScoutPinsLayer";

const pin = (key: string, lng: number, lat: number, topM = 0): PinDatum => ({ key, lngLat: [lng, lat], topM });
const pins = new Map([pin("A", 34.8, 1.06, 2), pin("B", 34.8001, 1.06), pin("C", 34.8002, 1.0601, 12)].map((p) => [p.key, p]));

describe("stringPolyline", () => {
  it("keeps walking order and skips keys with no pin", () => {
    const pl = stringPolyline({ color: "#f00", keys: ["C", "X", "A", "B", "A"] }, pins);
    expect(pl).toEqual(["C", "A", "B", "A"].map((k) => headMerc(pins.get(k)!)));
  });
  it("puts each head at the column top plus the pole, in mercator units", () => {
    const [, , z] = headMerc(pins.get("A")!);
    expect(z / mercPerMetre(1.06)).toBeCloseTo(2 + POLE_M, 6);
  });
});

describe("loopOffset", () => {
  it("moves at a steady pace and wraps at the string length", () => {
    expect(loopOffset(1, 100)).toBe(5);
    expect(loopOffset(1, 100, 6)).toBe(6);
    expect(loopOffset(12, 50)).toBeCloseTo(10);
    expect(loopOffset(2, 40, 20)).toBe(0);
    expect(loopOffset(5, 0)).toBe(0);
    expect(loopOffset(Number.NaN, 10)).toBe(0);
  });
});

describe("pointAlong", () => {
  // an L: 3 m east, then 4 m up
  const pts = new Float32Array([0, 0, 0, 3, 0, 0, 3, 4, 0]);
  const cum = new Float32Array([0, 3, 7]);
  it("interpolates within the segment it falls in, with that segment's heading", () => {
    expect(pointAlong(pts, cum, 1.5)).toEqual({ p: [1.5, 0, 0], dir: [1, 0, 0] });
    const r = pointAlong(pts, cum, 5);
    expect(r.p[0]).toBeCloseTo(3);
    expect(r.p[1]).toBeCloseTo(2);
    expect(r.dir).toEqual([0, 1, 0]);
  });
  it("clamps to the ends and survives empty or zero-length lines", () => {
    expect(pointAlong(pts, cum, -2).p).toEqual([0, 0, 0]);
    expect(pointAlong(pts, cum, 99).p).toEqual([3, 4, 0]);
    expect(pointAlong([], [], 1)).toEqual({ p: [0, 0, 0], dir: [0, 0, 0] });
    expect(pointAlong([1, 1, 1, 1, 1, 1], [0, 0], 0)).toEqual({ p: [1, 1, 1], dir: [0, 0, 0] });
  });
});

describe("pickPin", () => {
  const proj = [
    { key: "A", xy: [100, 100] as [number, number] },
    { key: "B", xy: [106, 100] as [number, number] },
  ];
  it("returns the nearest pin within the radius", () => {
    expect(pickPin([104, 101], proj)).toBe("B");
    expect(pickPin([101, 100], proj)).toBe("A");
  });
  it("returns null beyond the radius", () => {
    expect(pickPin([130, 100], proj)).toBeNull();
    expect(pickPin([100, 100], [])).toBeNull();
  });
});

describe("projectMerc", () => {
  it("maps clip space to CSS pixels and drops points behind the camera", () => {
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(projectMerc(I, [0, 0, 0], 200, 100)).toEqual([100, 50]);
    expect(projectMerc(I, [1, 1, 0], 200, 100)).toEqual([200, 0]);
    const behind = [...I];
    behind[15] = -1;
    expect(projectMerc(behind, [0, 0, 0], 200, 100)).toBeNull();
  });
});

/** The layer without a real WebGL renderer: the three.js scene is still built. */
class TestPins extends ScoutPinsLayer {
  protected initRenderer(): void {}
}
const I16 = { defaultProjectionData: { mainMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } };

describe("ScoutPinsLayer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const setup = (reduced = false, shown = true) => {
    const map = { triggerRepaint: vi.fn(), getCanvas: () => ({ clientWidth: 200, clientHeight: 100 }) };
    const layer = new TestPins(reduced);
    layer.onAdd(map as never, {} as never);
    if (shown) {
      layer.setVisible(true);
      layer.setMover(true);
    }
    layer.setData([...pins.values()], [
      { color: "#c0392b", keys: ["A", "B", "C"] },
      { color: "#2e86c1", keys: ["B", "A"] },
    ]);
    map.triggerRepaint.mockClear();
    return { map, layer };
  };
  it("is the 'scout-pins' 3D layer, one string per walk", () => {
    const { layer } = setup();
    expect(layer.id).toBe("scout-pins");
    expect(layer.renderingMode).toBe("3d");
    expect(layer.stringCount).toBe(2);
  });
  it("keeps the glow moving: one paced frame request per frame drawn while the mover is on", () => {
    const { map, layer } = setup();
    layer.render({} as never, I16);
    layer.render({} as never, I16); // a map frame in between does not stack timers
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40);
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
    expect(layer.isMoving).toBe(true);
  });
  it("replays each walk at its capture times: a station-to-station move takes the time the scout took", () => {
    const { layer } = setup();
    layer.setData([...pins.values()], [{ color: "#c0392b", keys: ["A", "B", "C"], secs: [0, 600, 660] }]);
    const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const [a0] = layer.moverPositions(0);
    const [b] = layer.moverPositions(600 / REPLAY_SPEED); // 10 min walked = 10 s on screen: at B
    const [half] = layer.moverPositions(300 / REPLAY_SPEED);
    const [bc] = layer.moverPositions(630 / REPLAY_SPEED); // the quick B -> C leg, halfway
    const full = d(a0, b);
    expect(full).toBeGreaterThan(1);
    expect(d(a0, half)).toBeCloseTo(full / 2, 3);
    expect(d(b, bc)).toBeGreaterThan(0);
  });
  it("reduced motion parks the glow at the walk start and requests no frames; strings stay drawn", () => {
    const { map, layer } = setup();
    layer.setReducedMotion(true);
    expect(layer.moverPositions(3)).toEqual(layer.moverPositions(0));
    map.triggerRepaint.mockClear();
    layer.render({} as never, I16);
    layer.render({} as never, I16);
    vi.advanceTimersByTime(100);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    expect(layer.stringCount).toBe(2);
    const fromStart = setup(true);
    fromStart.layer.render({} as never, I16);
    vi.advanceTimersByTime(100);
    expect(fromStart.map.triggerRepaint).not.toHaveBeenCalled();
  });
  it("projects pin heads with the last frame's matrix for picking", () => {
    const { layer } = setup();
    expect(layer.projectedPins()).toEqual([]);
    layer.render({} as never, I16);
    expect(layer.projectedPins().map((p) => p.key)).toEqual(["A", "B", "C"]);
  });
  it("starts hidden with the mover off: draws nothing, schedules nothing, picks nothing", () => {
    const { map, layer } = setup(false, false);
    expect(layer.isVisible).toBe(false);
    expect(layer.isMoving).toBe(false);
    layer.render({} as never, I16);
    vi.advanceTimersByTime(100);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    expect(layer.projectedPins()).toEqual([]);
  });
  it("visible without the mover: static strings, no frame loop; setPulse is the old name", () => {
    const { map, layer } = setup(false, false);
    layer.setVisible(true);
    map.triggerRepaint.mockClear();
    layer.render({} as never, I16);
    vi.advanceTimersByTime(100);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    expect(layer.projectedPins().map((p) => p.key)).toEqual(["A", "B", "C"]);
    layer.setPulse(true);
    map.triggerRepaint.mockClear();
    layer.render({} as never, I16);
    vi.advanceTimersByTime(40);
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
    expect(layer.isMoving).toBe(true);
    expect(layer.isPulsing).toBe(true);
  });
  it("hiding or turning the mover off stops the frame loop (and hiding the picking)", () => {
    const { map, layer } = setup();
    layer.render({} as never, I16);
    layer.setVisible(false);
    map.triggerRepaint.mockClear();
    vi.advanceTimersByTime(100);
    layer.render({} as never, I16);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    expect(layer.projectedPins()).toEqual([]);
    const b = setup();
    b.layer.render({} as never, I16);
    b.layer.setMover(false);
    b.map.triggerRepaint.mockClear();
    vi.advanceTimersByTime(100);
    expect(b.map.triggerRepaint).not.toHaveBeenCalled();
  });
  it("relief 0 (the top view) lays pins and strings flat but still draws and picks them", async () => {
    const { flatK, FLAT_RELIEF } = await import("../ScoutPinsLayer");
    expect(flatK(0)).toBe(FLAT_RELIEF);
    expect(flatK(0.5)).toBe(0.5);
    const { map, layer } = setup();
    layer.setRelief(0);
    layer.render({} as never, I16);
    vi.advanceTimersByTime(100);
    expect(layer.projectedPins()).toHaveLength(3);
    expect(layer.isMoving).toBe(false);
    layer.setRelief(1);
    map.triggerRepaint.mockClear();
    layer.render({} as never, I16);
    expect(layer.projectedPins()).toHaveLength(3);
  });
});

describe("stringShade (walk strings are a calmer shade of the scout's colour)", () => {
  it("keeps the hue but is less saturated and lighter than the full colour", async () => {
    const { stringShade } = await import("../ScoutPinsLayer");
    const red: [number, number, number] = [0.9, 0.15, 0.15];
    const s = stringShade(red);
    const sat = (c: number[]) => Math.max(...c) - Math.min(...c);
    expect(sat(s)).toBeLessThan(sat(red));
    expect(s[0]).toBeGreaterThan(s[1]); // still red
    expect(s[1]).toBeGreaterThan(red[1]); // lifted toward the paper
  });
});
