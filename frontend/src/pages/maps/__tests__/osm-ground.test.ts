import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_BUILDING_M, OSM_STYLE, bakeFrame, bakeOsm, extrudeBuildings, ringCentre, tilesForMercBox, wallShade, type OsmFeature } from "../osm-ground";

// a recording OffscreenCanvas: every stroke / fill with the style it was drawn in
const ops: Array<{ op: string; style: string; width: number }> = [];
beforeAll(() => {
  class Ctx {
    fillStyle = "";
    strokeStyle = "";
    lineWidth = 1;
    globalAlpha = 1;
    font = "";
    textAlign = "";
    textBaseline = "";
    lineJoin = "";
    lineCap = "";
    fill() { ops.push({ op: "fill", style: this.fillStyle, width: 0 }); }
    stroke() { ops.push({ op: "stroke", style: this.strokeStyle, width: this.lineWidth }); }
    fillText(t: string) { ops.push({ op: "text:" + t, style: this.fillStyle, width: 0 }); }
    strokeText() {}
    fillRect() { ops.push({ op: "rect", style: this.fillStyle, width: 0 }); }
    setTransform() {}
    beginPath() {}
    moveTo() {}
    lineTo() {}
    closePath() {}
  }
  (globalThis as any).OffscreenCanvas = class {
    constructor(public width: number, public height: number) {}
    getContext() { return new Ctx(); }
    transferToImageBitmap() { return { width: this.width, height: this.height } as unknown as ImageBitmap; }
  };
});

describe("tilesForMercBox", () => {
  it("lists every tile the box touches", () => {
    const n = 2 ** 14;
    const t = tilesForMercBox([10.2 / n, 20.5 / n, 12.1 / n, 21.9 / n], 14);
    expect(t).toEqual([[10, 20], [10, 21], [11, 20], [11, 21], [12, 20], [12, 21]]);
  });
});

describe("bakeFrame", () => {
  it("sizes the canvas to the box at the resolution, capped, one scale for both axes", () => {
    const mpm = 1e-7; // mercator units per metre
    const f = bakeFrame([0, 0, 1000 * mpm, 500 * mpm], 2, mpm);
    expect([f.w, f.h]).toEqual([500, 250]);
    expect(f.s).toBeCloseTo(500 / (1000 * mpm), 3);
    expect(bakeFrame([0, 0, 1e6 * mpm, 1e3 * mpm], 1, mpm).w).toBe(4096);
  });
});

describe("ringCentre", () => {
  it("is the area centre of a ring", () => {
    expect(ringCentre([[0, 0], [4, 0], [4, 2], [0, 2]])).toEqual([2, 1]);
  });
});

describe("buildings", () => {
  const square = (x: number, y: number, d = 1e-6): [number, number][] => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
  it("a footprint becomes a roof and four walls; no height known = the default", () => {
    const f: OsmFeature = { layer: "building", cls: "", kind: "poly", parts: [square(0.5, 0.5)], polys: [[0]] };
    const m = extrudeBuildings([f], [0.5, 0.5]);
    const zs = new Set<number>();
    for (let i = 2; i < m.data.length; i += 4) zs.add(m.data[i]);
    expect([...zs].sort()).toEqual([0, DEFAULT_BUILDING_M]);
    expect(m.index.length).toBe(2 * 3 + 4 * 6); // roof (2 triangles) + 4 walls
  });
  it("the same building cut into two tiles is raised once; a known height is used", () => {
    const f: OsmFeature = { layer: "building", cls: "", kind: "poly", parts: [square(0.5, 0.5)], polys: [[0]], height: 9 };
    const m = extrudeBuildings([f, { ...f }], [0.5, 0.5]);
    expect(m.index.length).toBe(2 * 3 + 4 * 6);
    expect(Math.max(...Array.from(m.data).filter((_v, i) => i % 4 === 2))).toBe(9);
  });
  it("walls facing the north-west sun are lighter than those facing away", () => {
    expect(wallShade(-1, -1)).toBeGreaterThan(wallShade(1, 1));
  });
});

describe("bakeOsm", () => {
  it("paints ground, areas, roads (casing under fill, wider classes wider), footprints, outlines and names in that order", () => {
    ops.length = 0;
    const mpm = 1e-7;
    const line = (cls: string): OsmFeature => ({ layer: "transportation", cls, kind: "line", parts: [[[0, 0], [100 * mpm, 0]]] });
    const feats: OsmFeature[] = [
      { layer: "water", cls: "lake", kind: "poly", parts: [[[0, 0], [1e-5, 0], [1e-5, 1e-5]]], polys: [[0]] },
      line("primary"),
      line("track"),
      { layer: "building", cls: "", kind: "poly", parts: [[[0, 0], [1e-6, 0], [1e-6, 1e-6]]], polys: [[0]] },
    ];
    const out = bakeOsm(feats, [{ name: "B", label: "B1", rings: [[[0, 0], [1e-5, 0], [1e-5, 1e-5], [0, 1e-5]]] }], [0, 0, 2e-5, 2e-5], 1, mpm, "overview");
    const seq = ops.map((o) => `${o.op}:${o.style}`);
    const at = (s: string) => seq.indexOf(s);
    expect(at(`rect:${OSM_STYLE.ground}`)).toBe(0);
    expect(at(`fill:${OSM_STYLE.water}`)).toBeLessThan(at(`stroke:${OSM_STYLE.roadCasing}`));
    expect(at(`stroke:${OSM_STYLE.roadCasing}`)).toBeLessThan(at(`stroke:${OSM_STYLE.road}`));
    expect(at(`stroke:${OSM_STYLE.road}`)).toBeLessThan(at(`fill:${OSM_STYLE.building}`));
    expect(at(`fill:${OSM_STYLE.building}`)).toBeLessThan(at(`stroke:${OSM_STYLE.blockLine}`));
    expect(seq.some((s) => s.startsWith("text:B1"))).toBe(true);
    const primary = ops.find((o) => o.style === OSM_STYLE.road)!.width;
    const track = ops.find((o) => o.style === OSM_STYLE.track)!.width;
    expect(primary).toBeGreaterThan(track);
    expect(out.box[0]).toBe(0);
  });
});
