import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FarmLattice, type LatticeBlock } from "@/lib/field-geo";
import { demScale, type DemGrid } from "@/lib/farm-dem";
import { FieldLatticeLayer } from "../FieldLatticeLayer";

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

/** A 2 × 2 tile DEM at z15 around the fixture (heights 1800..1803 m). */
const DEM: DemGrid = { z: 15, x0: 19720 * 256, y0: 16380 * 256, w: 512, h: 512, data: new Float32Array(512 * 512).map((_, k) => 1800 + (k % 4)) };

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
const Y_LAT = (2 * Math.atan(Math.exp(Y0 / R)) - Math.PI / 2) * (180 / Math.PI);
const fakeMap = () =>
  ({
    getZoom: () => 20,
    // the view centred on the test block, zoomed in: the block is in focus (draws its triangles)
    getCenter: () => ({ lng: 36.67, lat: Y_LAT }),
    getBounds: () => ({ getWest: () => -180, getEast: () => 180, getNorth: () => 85, getSouth: () => -85 }),
    triggerRepaint: () => undefined,
  }) as never;
const I16 = { defaultProjectionData: { mainMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } };

describe("FieldLatticeLayer on terrain", () => {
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

  it("compiles terrain programs that sample the DEM per vertex, uploads it once as a float texture", () => {
    const f = setup();
    expect(f.layer.renderingMode).toBe("2d");
    f.calls.length = 0;
    f.layer.setTerrain(DEM, 3);
    expect(f.layer.renderingMode).toBe("3d");
    const up = f.calls.filter((c) => c[0] === "texImage2D");
    // the heights, and the slope for the clay light (computed once, filtered: one fetch per vertex)
    expect(up).toHaveLength(2);
    expect(up[0].slice(3, 6)).toEqual(["R32F", 512, 512]);
    expect(up[0][9]).toBe(DEM.data);
    expect(up[1].slice(3, 6)).toEqual(["RG16F", 512, 512]);
    const terr = f.sources.filter((s) => s.includes("texelFetch(u_dem") && s.includes("demH(q)"));
    expect(terr.length).toBe(3); // triangles, triangle lines, Hexa outlines: per vertex, from q
    f.layer.setTerrain(DEM, 5); // same DEM, new exaggeration: no re-upload
    expect(f.calls.filter((c) => c[0] === "texImage2D")).toHaveLength(2);
  });

  it("draws in MapLibre's depth with the exaggeration and the DEM origin relative to the farm reference", () => {
    const f = setup();
    f.layer.setTerrain(DEM, 3);
    const calls = frame(f);
    expect(calls.some((c) => c[0] === "disable" && c[1] === "DEPTH_TEST")).toBe(false);
    const u = (name: string) => calls.filter((c) => String(c[1]).endsWith(`:${name}`));
    expect(u("u_ex").every((c) => c[2] === 3)).toBe(true);
    expect(u("u_ex").length).toBeGreaterThan(0);
    expect(u("u_dem_n")[0][2]).toBe(demScale(DEM));
    const o = u("u_dem_o")[0][2] as Float32Array;
    // the reference is the first block's origin: X0 / Y0 in mercator units
    const C = 2 * Math.PI * R;
    const ref = [X0 / C + 0.5, 0.5 - Y0 / C];
    expect(o[0]).toBeCloseTo(DEM.x0 / demScale(DEM) - ref[0], 9);
    expect(o[1]).toBeCloseTo(DEM.y0 / demScale(DEM) - ref[1], 9);
    expect(calls.some((c) => c[0] === "bindTexture" && c[2] !== null)).toBe(true);
  });

  it("setTerrain(null) draws exactly as flat: same programs, no DEM, depth off, 2d", () => {
    const f = setup();
    const before = frame(f);
    f.layer.setTerrain(DEM, 5);
    const lifted = frame(f);
    f.layer.setTerrain(null, 5);
    const after = frame(f);
    expect(f.layer.renderingMode).toBe("2d");
    expect(programsUsed(after)).toEqual(programsUsed(before));
    expect(programsUsed(lifted)).not.toEqual(programsUsed(before));
    // the same GL calls (uniform locations are cached after the first frame, and the programs'
    // link status is asked once, on the first frame: neither is compared)
    const ONCE = new Set(["getUniformLocation", "getProgramParameter", "getAttachedShaders"]);
    const ops = (fr: typeof before) => fr.map((c) => c[0]).filter((op) => !ONCE.has(op as string));
    expect(ops(after)).toEqual(ops(before));
    expect(after.some((c) => String(c[1]).endsWith(":u_dem_o"))).toBe(false);
    expect(after.some((c) => c[0] === "disable" && c[1] === "DEPTH_TEST")).toBe(true);
  });

  it("exaggeration eased to 0 (the top view) draws flat with the DEM kept; back up, no re-upload", () => {
    const f = setup();
    const flat = frame(f);
    f.layer.setTerrain(DEM, 1);
    const relief = frame(f);
    f.layer.setTerrain(DEM, 0);
    expect(f.layer.renderingMode).toBe("2d");
    expect(programsUsed(frame(f))).toEqual(programsUsed(flat));
    f.calls.length = 0;
    f.layer.setTerrain(DEM, 0.5);
    expect(f.calls.filter((c) => c[0] === "texImage2D")).toHaveLength(0); // same DEM: no re-upload
    expect(f.layer.renderingMode).toBe("3d");
    expect(programsUsed(frame(f))).toEqual(programsUsed(relief));
  });

  it("outlines are a light warm grey that fades by on-screen size and into the haze", () => {
    const f = setup();
    f.layer.setTerrain(DEM, 1);
    const calls = frame(f);
    const col = calls.filter((c) => String(c[1]).endsWith(":u_col"));
    expect(col.length).toBeGreaterThan(0);
    for (const c of col) {
      expect(c[2] as number).toBeGreaterThan(0.3); // not ink-black
      expect(c[5] as number).toBeLessThanOrEqual(0.34);
    }
    expect(f.sources.filter((s) => s.includes("sizeFade(") && s.includes("v_a =")).length).toBeGreaterThanOrEqual(4);
    expect(calls.some((c) => String(c[1]).endsWith(":u_pxk"))).toBe(true);
  });

  it("a DEM given before the layer is on the map is uploaded when it is added", () => {
    const f = fakeGl();
    const layer = new FieldLatticeLayer(15);
    layer.setTerrain(DEM, 1);
    layer.onAdd(fakeMap(), f.gl);
    expect(f.calls.some((c) => c[0] === "texImage2D" && c[9] === DEM.data)).toBe(true);
  });
});
