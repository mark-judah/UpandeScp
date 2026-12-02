import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DemGrid } from "@/lib/farm-dem";
import { mercXY } from "../pins-geometry";
import {
  CLUSTER_ZOOM,
  FLOATS_PER_INSTANCE,
  PRISM_VERTS,
  TRIAD_EXTRUDE_M,
  ScoutedTriadsLayer,
  buildPrismTemplate,
  buildTriadInstances,
  highlightMask,
  triadColors,
  clayTint,
  softTone,
  type TriadItem,
  focusFlags,
  shownAt,
} from "../ScoutedTriadsLayer";
import { FOCUS_MIN_ZOOM, focusAt } from "../focus";
import { FADE_DZ, HEXA_LINE_ZOOM } from "../field-layers";

const tri = (key: string, lng: number, lat: number, raiseM: number, scout: string): TriadItem => ({
  key,
  ring: [
    [lng, lat],
    [lng + 0.00004, lat],
    [lng + 0.00002, lat + 0.00004],
  ],
  raiseM,
  scout,
});
const ITEMS = [tri("B - Hexa 1 - Triad 1", 34.8, 1.06, 0.6, "Ann"), tri("B - Hexa 1 - Triad 2", 34.8001, 1.06, 2.4, "Bo"), tri("B - Hexa 2 - Triad 5", 34.8002, 1.0601, 6, "Ann")];

describe("buildPrismTemplate", () => {
  const t = buildPrismTemplate();
  const verts = Array.from({ length: t.length / 4 }, (_, i) => ({ c: t[i * 4], inset: t[i * 4 + 1], level: t[i * 4 + 2], face: t[i * 4 + 3] }));
  it("is a bevelled prism: top 3 + three chamfers 18 + three walls 18 = 39 vertices", () => {
    expect(verts.length).toBe(PRISM_VERTS);
    expect(PRISM_VERTS).toBe(39);
    expect(verts.filter((v) => v.face === -1).length).toBe(3);
    for (let k = 0; k < 3; k++) {
      expect(verts.filter((v) => v.face === k).length).toBe(6);
      expect(verts.filter((v) => v.face === 3 + k).length).toBe(6);
    }
  });
  it("the top is inset at full height; chamfers run shoulder → inset top; walls ground → shoulder, never inset", () => {
    for (const v of verts.filter((v) => v.face === -1)) expect([v.inset, v.level]).toEqual([1, 2]);
    for (const v of verts.filter((v) => v.face >= 0 && v.face < 3)) expect(v.inset === 1 ? v.level === 2 : v.level === 1).toBe(true);
    for (const v of verts.filter((v) => v.face >= 3)) {
      expect(v.inset).toBe(0);
      expect([0, 1]).toContain(v.level);
    }
  });
  it("each chamfer / wall uses only its edge's two corners", () => {
    for (let k = 0; k < 3; k++) {
      const edge = new Set([k, (k + 1) % 3]);
      for (const v of verts.filter((v) => v.face === k || v.face === 3 + k)) expect(edge.has(v.c)).toBe(true);
    }
  });
});

describe("buildTriadInstances", () => {
  it("packs three corners relative to the reference and the raise, per instance", () => {
    const inst = buildTriadInstances(ITEMS);
    expect(inst.n).toBe(3);
    expect(inst.data.length).toBe(3 * FLOATS_PER_INSTANCE);
    expect(inst.ref).toEqual(mercXY(34.8, 1.06));
    const [x0, y0] = mercXY(34.8001, 1.06);
    const [x2, y2] = mercXY(34.8001 + 0.00002, 1.06004);
    const o = FLOATS_PER_INSTANCE;
    expect(inst.data[o]).toBeCloseTo(x0 - inst.ref[0], 12);
    expect(inst.data[o + 1]).toBeCloseTo(y0 - inst.ref[1], 12);
    expect(inst.data[o + 4]).toBeCloseTo(x2 - inst.ref[0], 12);
    expect(inst.data[o + 5]).toBeCloseTo(y2 - inst.ref[1], 12);
    expect(inst.data[o + 6]).toBeCloseTo(2.4);
    expect(inst.data[0]).toBe(0);
    expect(inst.keys).toEqual(ITEMS.map((i) => i.key));
    expect(inst.scouts).toEqual(["Ann", "Bo", "Ann"]);
  });
  it("keeps millimetres in float32 (offsets from the reference are small)", () => {
    const inst = buildTriadInstances(ITEMS);
    const side = inst.data[2] - inst.data[0]; // mercator units across ~4.4 m
    const metres = side * 2 * Math.PI * 6371008.8 * Math.cos((1.06 * Math.PI) / 180);
    expect(metres).toBeCloseTo(0.00004 * 111320 * Math.cos((1.06 * Math.PI) / 180) * (6371008.8 / 6378137), 2);
  });
  it("skips rings with fewer than three corners", () => {
    const inst = buildTriadInstances([{ key: "x", ring: [[1, 1]], raiseM: 1, scout: "A" }, ...ITEMS]);
    expect(inst.n).toBe(3);
    expect(buildTriadInstances([]).n).toBe(0);
  });
  it("builds thousands of triads well under 50 ms", () => {
    const many: TriadItem[] = [];
    for (let i = 0; i < 20000; i++) many.push(tri(`T${i}`, 34.8 + (i % 200) * 0.00005, 1.06 + Math.floor(i / 200) * 0.00005, 0.6 + (i % 7), i % 3 ? "Ann" : "Bo"));
    buildTriadInstances(many.slice(0, 100)); // warm
    const t0 = performance.now();
    const inst = buildTriadInstances(many);
    const ms = performance.now() - t0;
    expect(inst.n).toBe(20000);
    expect(ms).toBeLessThan(50);
  });
});

describe("softTone", () => {
  it("keeps the hue but calms it: less saturated and a little lighter", () => {
    const base: [number, number, number] = [0xc8, 0x55, 0x3d];
    const s = softTone(base);
    const sat = (c: number[]) => Math.max(...c) - Math.min(...c);
    expect(sat(s)).toBeLessThan(sat(base));
    expect(s.reduce((a, b) => a + b)).toBeGreaterThan(base.reduce((a, b) => a + b));
    expect(s[0]).toBeGreaterThan(s[1]); // still red-dominant
    expect(s[1]).toBeGreaterThan(s[2] - 1e-9);
  });
});

describe("highlight", () => {
  it("marks every triad on with no scout, only that scout's with one", () => {
    expect(Array.from(highlightMask(["Ann", "Bo", "Ann"], null))).toEqual([1, 1, 1]);
    expect(Array.from(highlightMask(["Ann", "Bo", "Ann"], "Ann"))).toEqual([1, 0, 1]);
    expect(Array.from(highlightMask(["Ann", "Bo"], "Zed"))).toEqual([0, 0]);
  });
  it("colours: the base's clay tint for highlighted, a pale dim toward the paper for the rest", () => {
    const { on, dim } = triadColors("#C8553D");
    expect(on.map((v) => Math.round(v * 255))).toEqual(clayTint([0xc8, 0x55, 0x3d]).map(Math.round)); // the scout's clay tint
    for (let i = 0; i < 3; i++) expect(dim[i]).toBeGreaterThan(on[i] - 1e-9);
    expect(Math.max(...dim) - Math.min(...dim)).toBeLessThan(Math.max(...on) - Math.min(...on)); // less saturated
  });
});

/* ---------- the layer, on a fake WebGL2 context ---------- */

type Call = [string, ...unknown[]];
class FakeGL {}
function fakeGl() {
  const calls: Call[] = [];
  const sources: string[] = [];
  let n = 0;
  const gl = new Proxy(new FakeGL(), {
    get(_t, p: string) {
      if (/^[A-Z_0-9]+$/.test(p)) return p;
      return (...a: unknown[]) => {
        calls.push([p, ...a]);
        if (p === "shaderSource") sources.push(a[1] as string);
        if (p === "getShaderParameter" || p === "getProgramParameter") return true;
        if (p === "getUniformLocation") return `${(a[0] as { id: number }).id}:${a[1]}`;
        return { id: ++n };
      };
    },
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls, sources };
}
const I16 = { defaultProjectionData: { mainMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } };
const DEM: DemGrid = { z: 15, x0: 19720 * 256, y0: 16380 * 256, w: 512, h: 512, data: new Float32Array(512 * 512).fill(1800) };

describe("ScoutedTriadsLayer", () => {
  const saved = (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext;
  beforeEach(() => {
    (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext = FakeGL;
  });
  afterEach(() => {
    (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext = saved;
  });
  const setup = () => {
    const f = fakeGl();
    // centred on the triads, zoomed in: their block (none given = always fine) is in focus
    const map = { triggerRepaint: vi.fn(), getCanvas: () => ({ clientWidth: 200, clientHeight: 100 }), getCenter: () => ({ lng: 34.8, lat: 1.06 }), getZoom: () => 19 };
    const layer = new ScoutedTriadsLayer();
    layer.onAdd(map as never, f.gl);
    layer.setData(ITEMS);
    return { ...f, layer, map };
  };
  const draws = (calls: Call[]) => calls.filter((c) => c[0] === "drawArraysInstanced");

  it("starts hidden: draws nothing until shown", () => {
    const { layer, calls } = setup();
    layer.render({} as never, I16);
    expect(draws(calls)).toEqual([]);
  });
  it("shown: ONE instanced draw of every triad as a minimal, uniform block (top and walls), depth-tested; flat at extrusion 0", () => {
    const { layer, calls } = setup();
    layer.setVisible(true);
    layer.render({} as never, I16);
    expect(draws(calls)).toEqual([["drawArraysInstanced", "TRIANGLES", 0, PRISM_VERTS, 3]]);
    expect(calls).toContainEqual(["uniform1f", expect.stringMatching(/:u_extrude$/), TRIAD_EXTRUDE_M]);
    calls.length = 0;
    layer.setExtrude(0);
    layer.render({} as never, I16);
    expect(draws(calls)).toEqual([["drawArraysInstanced", "TRIANGLES", 0, 3, 3]]);
    expect(calls).toContainEqual(["uniform1f", expect.stringMatching(/:u_bevel$/), 0]);
    expect(calls).toContainEqual(["enable", "DEPTH_TEST"]);
    expect(layer.count).toBe(3);
  });
  it("relief eases the raise (u_k); the flat area is still drawn in the top view (0)", () => {
    const { layer, calls } = setup();
    layer.setVisible(true);
    layer.setRelief(0.4);
    layer.render({} as never, I16);
    expect(calls.filter((c) => String(c[1]).endsWith(":u_k")).at(-1)?.[2]).toBeCloseTo(0.4);
    expect(draws(calls)).toHaveLength(1);
    calls.length = 0;
    layer.setRelief(0);
    layer.render({} as never, I16);
    expect(draws(calls)).toHaveLength(1);
  });
  it("uploads the instance buffer once, not per frame", () => {
    const { layer, calls } = setup();
    layer.setVisible(true);
    layer.render({} as never, I16);
    layer.render({} as never, I16);
    const floatUploads = calls.filter((c) => c[0] === "bufferData" && c[2] instanceof Float32Array && (c[2] as Float32Array).length === 3 * FLOATS_PER_INSTANCE);
    expect(floatUploads.length).toBe(1);
  });
  it("each triad in its scout's clay tint; a highlight pales the other scouts", () => {
    const { layer, calls } = setup();
    layer.setVisible(true);
    layer.setScoutColors((sc) => (sc === "Bo" ? "#2BA6E0" : "#C8553D"));
    layer.setHighlight("Bo");
    layer.render({} as never, I16);
    const col = calls.filter((c) => c[0] === "bufferData" && c[2] instanceof Float32Array && (c[2] as Float32Array).length === 9).pop();
    const a = Array.from(col![2] as Float32Array).map((v) => Math.round(v * 255));
    // Bo, lit: Bo's clay tint (float32 in the buffer: within one step)
    clayTint([0x2b, 0xa6, 0xe0]).forEach((v, i) => expect(Math.abs(a[3 + i] - v)).toBeLessThanOrEqual(1));
    const ann = triadColors("#C8553D");
    expect(a.slice(0, 3)).toEqual(ann.dim.map((v) => Math.round(v * 255))); // Ann, paled
  });
  it("on terrain it stands on the shared DEM (the lattice's demH) and uploads it once", () => {
    const { layer, calls, sources } = setup();
    layer.setVisible(true);
    layer.setTerrain(DEM, 1);
    layer.render({} as never, I16);
    layer.render({} as never, I16);
    expect(sources.some((s) => s.includes("float demH(vec2 q)") && s.includes("demH(p) * u_ex"))).toBe(true);
    expect(calls.filter((c) => c[0] === "texImage2D").length).toBe(2); // heights + slope, once
    expect(calls).toContainEqual(["uniform1f", expect.stringMatching(/:u_ex$/), 1]);
  });
  it("picks the triad under the pointer on its top face, null elsewhere or when hidden", () => {
    const { layer } = setup();
    const inst = buildTriadInstances(ITEMS);
    // A matrix that maps the first triad's neighbourhood onto the 200 x 100 canvas.
    const [rx, ry] = inst.ref;
    const s = 2 / 0.0000003;
    const M = [s, 0, 0, 0, 0, -s, 0, 0, 0, 0, 1, 0, -s * rx - 1, s * ry + 1, 0, 1];
    layer.setVisible(true);
    layer.render({} as never, { defaultProjectionData: { mainMatrix: M } });
    // centroid of triad 1 in screen px
    const c = ITEMS[0].ring.map((p) => mercXY(p[0], p[1]));
    const cx = (c[0][0] + c[1][0] + c[2][0]) / 3;
    const cy = (c[0][1] + c[1][1] + c[2][1]) / 3;
    const px = (((cx - rx) * s - 1 + 1) / 2) * 200;
    const py = ((1 - (-(cy - ry) * s + 1)) / 2) * 100;
    expect(layer.pick(px, py)).toBe(ITEMS[0].key);
    expect(layer.pick(-50, -50)).toBeNull();
    layer.setVisible(false);
    expect(layer.pick(px, py)).toBeNull();
  });
});

describe("focus: triads near the view centre, Hexas elsewhere", () => {
  const items: TriadItem[] = [
    { ...tri("A - Hexa 1 - Triad 1", 34.8, 1.06, 0, "Ann"), block: "A" },
    { ...tri("A - Hexa 1 - Triad 1", 34.8, 1.06, 0, "Ann"), block: "A", coarse: true },
    { ...tri("Z - Hexa 1 - Triad 1", 34.81, 1.06, 0, "Ann"), block: "Z" }, // ~1.1 km east
    { ...tri("Z - Hexa 1 - Triad 1", 34.81, 1.06, 0, "Ann"), block: "Z", coarse: true },
  ];
  const inst = buildTriadInstances(items);
  const shown = (f: ReturnType<typeof focusAt>) => {
    const flags = focusFlags(inst.boxes, inst.blocks.length, f);
    return items.map((_, i) => shownAt(inst.meta, i, flags));
  };
  it("zoomed in on block A: A's triads, Z's Hexas", () => {
    expect(shown(focusAt(34.8, 1.06, 19))).toEqual([true, false, false, true]);
  });
  it("zoomed out: every block as Hexas", () => {
    expect(shown(focusAt(34.8, 1.06, 15))).toEqual([false, true, false, true]);
  });
  it("the shader makes the same choice", () => {
    expect(FOCUS_MIN_ZOOM).toBeGreaterThan(15);
  });
});

describe("clusters: the level above the Hexa, zoomed out", () => {
  const items: TriadItem[] = [
    { ...tri("A - Hexa 1 - Triad 1", 34.8, 1.06, 0, "Ann"), block: "A" },
    { ...tri("A - Hexa 1 - Triad 1", 34.8, 1.06, 0, "Ann"), block: "A", coarse: true },
    { ...tri("A - Cluster 0,0 - 1", 34.8, 1.06, 0, "Ann"), block: "A", cluster: true },
  ];
  const inst = buildTriadInstances(items);
  it("below CLUSTER_ZOOM only the clusters are drawn", () => {
    const flags = focusFlags(inst.boxes, inst.blocks.length, focusAt(34.8, 1.06, CLUSTER_ZOOM - 1));
    expect(items.map((_, i) => shownAt(inst.meta, i, flags, true))).toEqual([false, false, true]);
  });
  it("above it the clusters are hidden and triads / Hexas choose by focus as before", () => {
    const flags = focusFlags(inst.boxes, inst.blocks.length, focusAt(34.8, 1.06, 19));
    expect(items.map((_, i) => shownAt(inst.meta, i, flags, false))).toEqual([true, false, false]);
  });
  it("hands over to the Hexas at the zoom the Hexa outline starts fading in", () => {
    expect(CLUSTER_ZOOM).toBe(HEXA_LINE_ZOOM - FADE_DZ);
  });
});
