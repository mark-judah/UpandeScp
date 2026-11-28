import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FarmLattice, clipHeights, edgePiecesGeojsonText, instanceHeights, type LatticeBlock } from "@/lib/field-geo";
import { FieldLatticeLayer } from "../FieldLatticeLayer";
import { addFieldChunk, setChunkRelief } from "../field-layers";

const R = 6378137;
const X0 = ((36.67 * Math.PI) / 180) * R;
const Y0 = Math.log(Math.tan(Math.PI / 4 + (0.04 * Math.PI) / 360)) * R;

/** Two hexas: no 7 (full t1, t3; edge piece t2) and no 9 (full t5, t6). */
function fixture(): LatticeBlock {
  return {
    side: 5,
    aff: [1, 0, X0, 0, 1, Y0],
    h: [0, 0, 63 | (0b000101 << 6), 0, 1, 63 | (0b110000 << 6)],
    e: [[0, 2, [0, 0, 400, 100, 300, 300]]],
    x: [["B - Hexa 9 - Triad 4", [366700000, 400000, 100, 0, 0, 100]]],
    no: [7, 9],
  };
}
const heldOf = () => new FarmLattice().add("B", fixture(), "fg-c-0");

describe("instanceHeights", () => {
  it("gives one height per full triangle, in the instance order of held.inst", () => {
    const held = heldOf();
    const byHexa = { 7: 2.5, 9: 11 };
    const h = instanceHeights(held, byHexa);
    expect(h).toBeInstanceOf(Float32Array);
    expect(h.length).toBe(held.inst.size);
    for (const [key, k] of held.inst) expect(h[k]).toBeCloseTo(byHexa[held.cells.no[key >> 3] as 7 | 9]);
    expect([...h]).toEqual([2.5, 2.5, 11, 11]);
  });
  it("is 0 for a hexa without a height, and all 0 with no heights", () => {
    const held = heldOf();
    expect([...instanceHeights(held, { 9: 4 })]).toEqual([0, 0, 4, 4]);
    expect([...instanceHeights(held, undefined)]).toEqual([0, 0, 0, 0]);
  });
});

describe("edge pieces carry their hexa's height", () => {
  it("clipHeights maps clip feature ids to heights (off-lattice pieces by name)", () => {
    const held = heldOf();
    const m = clipHeights(held, { 7: 3, 9: 6 });
    expect(m.get(held.clip.get(0 * 8 + 2)!)).toBe(3);
    expect(m.get(held.clip.get("B - Hexa 9 - Triad 4")!)).toBe(6);
    expect(clipHeights(held, undefined).size).toBe(0);
  });
  it("edgePiecesGeojsonText writes property h when heights are given, none otherwise", () => {
    const held = heldOf();
    const flat = JSON.parse(edgePiecesGeojsonText([held]));
    expect(flat.features.map((f: { properties: object }) => f.properties)).toEqual([{}, {}]);
    const lifted = JSON.parse(edgePiecesGeojsonText([held], { B: { 7: 3, 9: 6 } }));
    expect(lifted.features.map((f: { properties: { h: number } }) => f.properties.h)).toEqual([3, 6]);
  });
});

describe("setChunkRelief", () => {
  const chunkMap = () => {
    const layers: Array<Record<string, unknown>> = [];
    const sources = new Map<string, unknown>();
    const paint: unknown[][] = [];
    const map = {
      getLayer: (id: string) => layers.find((l) => l.id === id),
      getSource: (id: string) => sources.get(id),
      addSource: (id: string, s: unknown) => sources.set(id, s),
      addLayer: (l: Record<string, unknown>, before?: string) => {
        const at = before ? layers.findIndex((x) => x.id === before) : -1;
        if (at < 0) layers.push(l);
        else layers.splice(at, 0, l);
      },
      removeLayer: (id: string) => layers.splice(layers.findIndex((l) => l.id === id), 1),
      getStyle: () => ({ layers, sources: Object.fromEntries(sources) }),
      setPaintProperty: (...a: unknown[]) => paint.push(a),
      getLayoutProperty: (id: string) => (layers.find((l) => l.id === id)?.layout as { visibility?: string } | undefined)?.visibility,
    };
    return { map: map as never, layers, paint };
  };
  it("swaps the edge-piece fill to fill-extrusion at h*ex .. +0.2 m, in place, and back", () => {
    const f = chunkMap();
    addFieldChunk(f.map, "0", "blob:x", 17.5, { tri: true, hexa: false });
    setChunkRelief(f.map, 3, 17.5);
    expect(f.layers.map((l) => [l.id, l.type])).toEqual([
      ["fg-c-0-fill", "fill-extrusion"],
      ["fg-c-0-tline", "line"],
      ["fg-c-0-hexa", "line"],
    ]);
    const ext = f.layers[0] as { paint: Record<string, unknown>; layout: Record<string, unknown> };
    const base = ["*", ["coalesce", ["feature-state", "h"], ["get", "h"], 0], 3];
    expect(ext.paint["fill-extrusion-base"]).toEqual(base);
    expect(ext.paint["fill-extrusion-height"]).toEqual(["+", base, 0.2]);
    expect(ext.layout.visibility).toBe("visible");
    expect(f.paint).toEqual([
      ["fg-c-0-tline", "line-opacity", 0],
      ["fg-c-0-hexa", "line-opacity", 0],
    ]); // flat outlines hidden under the slabs
    setChunkRelief(f.map, null, 17.5);
    expect(f.layers.map((l) => [l.id, l.type])).toEqual([
      ["fg-c-0-fill", "fill"],
      ["fg-c-0-tline", "line"],
      ["fg-c-0-hexa", "line"],
    ]);
    expect(f.paint.at(-2)?.[2]).toEqual(["interpolate", ["linear"], ["zoom"], 17.5, 0, 18, 0.35]);
    expect(f.paint.at(-1)?.[0]).toBe("fg-c-0-hexa");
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
        switch (p) {
          case "shaderSource":
            sources.push(a[1] as string);
            return undefined;
          case "getShaderParameter":
          case "getProgramParameter":
            return true;
          case "getAttribLocation":
            return 0;
          case "getUniformLocation":
            return `${(a[0] as { id: number }).id}:${a[1]}`;
          case "createProgram":
            return { id: ++n };
          default:
            return { id: ++n };
        }
      };
    },
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls, sources };
}
const fakeMap = () =>
  ({
    getZoom: () => 20,
    getBounds: () => ({ getWest: () => -180, getEast: () => 180, getNorth: () => 85, getSouth: () => -85 }),
    triggerRepaint: () => undefined,
  }) as never;
const I16 = { defaultProjectionData: { mainMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } };

describe("FieldLatticeLayer relief", () => {
  const saved = (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext;
  beforeEach(() => {
    (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext = FakeGL;
  });
  afterEach(() => {
    (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext = saved;
  });
  const setup = () => {
    const f = fakeGl();
    const layer = new FieldLatticeLayer(15);
    layer.onAdd(fakeMap(), f.gl);
    const held = heldOf();
    layer.addBlocks([held]);
    return { ...f, layer, held };
  };
  const frame = (f: ReturnType<typeof setup>) => {
    f.calls.length = 0;
    f.layer.render(f.gl, I16);
    return f.calls.slice();
  };
  const programsUsed = (calls: Call[]) => calls.filter((c) => c[0] === "useProgram").map((c) => (c[1] as { id: number }).id);

  it("compiles relief programs that lift by a_h * u_ex, and sets u_ex to the exaggeration", () => {
    const f = setup();
    expect(f.layer.renderingMode).toBe("2d");
    f.layer.setRelief(new Map([[f.held, instanceHeights(f.held, { 7: 2, 9: 4 })]]), 3);
    expect(f.layer.renderingMode).toBe("3d");
    const relief = f.sources.filter((s) => s.includes("a_h") && s.includes("u_ex"));
    expect(relief.length).toBe(3); // triangles, triangle lines, Hexa outlines
    const calls = frame(f);
    const ex = calls.filter((c) => c[0] === "uniform1f" && String(c[1]).endsWith(":u_ex"));
    expect(ex.length).toBeGreaterThan(0);
    for (const c of ex) expect(c[2]).toBe(3);
    // depth is MapLibre's (3D): the layer does not turn it off
    expect(calls.some((c) => c[0] === "disable" && c[1] === "DEPTH_TEST")).toBe(false);
    // block-latitude metres -> mercator units (≈ 1 / 40 075 km at the equator)
    const mpm = calls.find((c) => c[0] === "uniform1f" && String(c[1]).endsWith(":u_mpm"));
    // (MapLibre's own earth radius, 6 371 km mean: within 0.2% of the lattice's 6 378 km)
    expect(Math.abs((mpm?.[2] as number) * 2 * Math.PI * R - 1)).toBeLessThan(0.002);
  });

  it("setRelief(null) draws exactly as flat: same programs, no u_ex, depth off, 2d", () => {
    const f = setup();
    const before = frame(f);
    f.layer.setRelief(new Map([[f.held, instanceHeights(f.held, { 7: 2 })]]), 5);
    const lifted = frame(f);
    f.layer.setRelief(null, 5);
    const after = frame(f);
    expect(f.layer.renderingMode).toBe("2d");
    expect(programsUsed(after)).toEqual(programsUsed(before));
    expect(programsUsed(lifted)).not.toEqual(programsUsed(before));
    expect(after.map((c) => c[0])).toEqual(before.map((c) => c[0]));
    expect(after.some((c) => String(c[1]).endsWith(":u_ex"))).toBe(false);
    expect(after.some((c) => c[0] === "disable" && c[1] === "DEPTH_TEST")).toBe(true);
  });

  it("uploads heights given before the blocks arrive", () => {
    const f = fakeGl();
    const layer = new FieldLatticeLayer(15);
    layer.onAdd(fakeMap(), f.gl);
    const held = heldOf();
    const h = instanceHeights(held, { 7: 2, 9: 4 });
    layer.setRelief(new Map([[held, h]]), 3);
    f.calls.length = 0;
    layer.addBlocks([held]);
    expect(f.calls.some((c) => c[0] === "bufferData" && c[2] === h)).toBe(true);
  });
});
