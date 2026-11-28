import { describe, expect, it, vi } from "vitest";
import { POLE_M, headMerc, mercPerMetre, pickPin, projectMerc, pulseOffset, stringPolyline, type PinDatum } from "../pins-geometry";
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

describe("pulseOffset", () => {
  it("moves at the speed and wraps at the string length", () => {
    expect(pulseOffset(1, 100)).toBe(6);
    expect(pulseOffset(10, 50)).toBeCloseTo(10);
    expect(pulseOffset(2, 40, 20)).toBe(0);
    expect(pulseOffset(5, 0)).toBe(0);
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
  const setup = (reduced = false, shown = true) => {
    const map = { triggerRepaint: vi.fn(), getCanvas: () => ({ clientWidth: 200, clientHeight: 100 }) };
    const layer = new TestPins(reduced);
    layer.onAdd(map as never, {} as never);
    if (shown) {
      layer.setVisible(true);
      layer.setPulse(true);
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
  it("keeps the pulse going (asks for frames) while motion is on", () => {
    const { map, layer } = setup();
    layer.render({} as never, I16);
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
  });
  it("reduced motion stops scheduling repaints; strings stay drawn", () => {
    const { map, layer } = setup();
    layer.setReducedMotion(true);
    map.triggerRepaint.mockClear();
    layer.render({} as never, I16);
    layer.render({} as never, I16);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    expect(layer.stringCount).toBe(2);
    const fromStart = setup(true);
    fromStart.layer.render({} as never, I16);
    expect(fromStart.map.triggerRepaint).not.toHaveBeenCalled();
  });
  it("projects pin heads with the last frame's matrix for picking", () => {
    const { layer } = setup();
    expect(layer.projectedPins()).toEqual([]);
    layer.render({} as never, I16);
    expect(layer.projectedPins().map((p) => p.key)).toEqual(["A", "B", "C"]);
  });
  it("starts hidden with the pulse off: draws nothing, schedules nothing, picks nothing", () => {
    const { map, layer } = setup(false, false);
    expect(layer.isVisible).toBe(false);
    expect(layer.isPulsing).toBe(false);
    layer.render({} as never, I16);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    expect(layer.projectedPins()).toEqual([]);
  });
  it("visible without the pulse: static strings, no frame loop", () => {
    const { map, layer } = setup(false, false);
    layer.setVisible(true);
    map.triggerRepaint.mockClear();
    layer.render({} as never, I16);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    expect(layer.projectedPins().map((p) => p.key)).toEqual(["A", "B", "C"]);
    layer.setPulse(true);
    map.triggerRepaint.mockClear();
    layer.render({} as never, I16);
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
    expect(layer.isPulsing).toBe(true);
  });
  it("hiding stops the frame loop and the picking", () => {
    const { map, layer } = setup();
    layer.render({} as never, I16);
    layer.setVisible(false);
    map.triggerRepaint.mockClear();
    layer.render({} as never, I16);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    expect(layer.projectedPins()).toEqual([]);
  });
});
