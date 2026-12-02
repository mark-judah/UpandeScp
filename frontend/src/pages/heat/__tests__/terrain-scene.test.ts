import { beforeEach, describe, expect, it } from "vitest";
import { heightField, type LocalPoly } from "../block-field";
import { createTerrainScene, type TerrainModel } from "../terrain-scene";

const POLY: LocalPoly[] = [[[[-50, -25], [50, -25], [50, 25], [-50, 25], [-50, -25]]]];
const samples = [{ x: -20, y: 0, v: 2 }, { x: 25, y: 5, v: 9 }];
const model = (): TerrainModel => ({
  key: "A",
  polys: POLY,
  field: heightField(POLY, samples, 40)!,
  samples,
  scaleMax: 10,
  levels: [0, 5, 10],
  bands: [],
  north: [0, 1],
  plateau: { h: 6, color: "#cc8844" },
});

beforeEach(() => {
  // reduced motion: every step lands at once
  window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
});

describe("terrain scene", () => {
  it("starts as the farm's block (the plateau), then deforms; the ground is not there until it rises in", () => {
    const sc = createTerrainScene(() => {});
    sc.setModel(model());
    expect(sc.hasModel).toBe(true);
    expect(sc.groundK).toBe(0);
    sc.groundTo(1);
    expect(sc.groundK).toBe(1);
    // the N marker rides with the ground, the value scale with the side views
    expect(sc.labels.some((l) => l.kind === "ground" && l.text === "N")).toBe(true);
    expect(sc.labels.some((l) => l.kind === "axis")).toBe(false); // 3D and Top: no value scale
    sc.setAxis("left");
    const ticks = sc.labels.filter((l) => l.kind === "axis");
    expect(ticks.length).toBe(3); // 0, 5, 10: a tick at each level
    expect(sc.axisOn).toBe(true);
    sc.setAxis(null);
    expect(sc.labels.some((l) => l.kind === "axis")).toBe(false);
  });

  it("flattening takes the ground away and calls back", () => {
    const sc = createTerrainScene(() => {});
    sc.setModel(model());
    sc.groundTo(1);
    let done = false;
    sc.flatten(() => (done = true));
    expect(done).toBe(true);
    expect(sc.groundK).toBe(0);
    expect(sc.dynK).toBe(0);
  });

  it("the ground survives a new model for the same block (a week change does not drop the plinth)", () => {
    const sc = createTerrainScene(() => {});
    sc.setModel(model());
    sc.groundTo(1);
    sc.setModel({ ...model(), scaleMax: 12 });
    expect(sc.groundK).toBe(1);
  });
});

// ---- the wire rides the surface
import * as THREE from "three";
import gsap from "gsap";
import { sampleShown } from "../block-field";
import { gridHexas, wireFromHexas } from "../block-wire";

function wires(sc: ReturnType<typeof createTerrainScene>) {
  const out: THREE.BufferAttribute[] = [];
  sc.scene.traverse((o) => {
    if ((o as THREE.LineSegments).isLineSegments && o.renderOrder === 3) out.push((o as THREE.LineSegments).geometry.attributes.position as THREE.BufferAttribute);
  });
  return out;
}
function wireModel(): TerrainModel {
  const m = model();
  const wire = wireFromHexas(gridHexas(POLY, 8), 3);
  return { ...m, wire };
}
function expectRides(sc: ReturnType<typeof createTerrainScene>, m: TerrainModel, lift: number) {
  const pos = wires(sc);
  expect(pos.length).toBe(2);
  const sets = [m.wire!.hexa, m.wire!.triad];
  const relief = sc.box.L * 0.34;
  let checked = 0, raised = 0;
  pos.forEach((p, k) => {
    const xy = sets[k];
    for (let i = 0; i < xy.length / 2; i++) {
      const surface = (Math.max(0, sampleShown(m.field, xy[i * 2], xy[i * 2 + 1])) / m.scaleMax) * relief;
      expect(p.getY(i)).toBeCloseTo(surface + lift, 3);
      if (surface > 1) raised++;
      checked++;
    }
  });
  expect(checked).toBeGreaterThan(50);
  expect(raised).toBeGreaterThan(5); // the target is not flat: some of the wire stands high
}

describe("the wire rides the surface at every morph step", () => {
  it("lands on the surface (plus the lift) after the morph from the plateau to a non-flat target", () => {
    const sc = createTerrainScene(() => {});
    const m = wireModel();
    sc.setModel(m);
    expectRides(sc, m, sc.box.L * 0.003);
  });

  it("animated: starts on the plateau, is between it and the target on the way, and ends on the surface", () => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
    const sc = createTerrainScene(() => {});
    const m = wireModel();
    sc.setModel(m);
    const p = wires(sc)[0];
    const lift = sc.box.L * 0.003;
    // at the start every wire vertex stands at the plateau (the farm view's height)
    expect(p.getY(0)).toBeCloseTo(6 + lift, 3);
    const t0 = gsap.globalTimeline.time();
    gsap.updateRoot(t0 + 0.3);
    const mid = Array.from({ length: p.count }, (_, i) => p.getY(i));
    expect(mid.some((y) => Math.abs(y - (6 + lift)) > 0.05)).toBe(true); // it has moved off the plateau
    // and every vertex sits between the plateau and its own surface height
    const xy = m.wire!.hexa;
    const relief = sc.box.L * 0.34;
    for (let i = 0; i < Math.min(60, xy.length / 2); i++) {
      const target = (sampleShown(m.field, xy[i * 2], xy[i * 2 + 1]) / m.scaleMax) * relief + lift;
      const lo = Math.min(6 + lift, target) - 1e-3, hi = Math.max(6 + lift, target) + 1e-3;
      expect(mid[i]).toBeGreaterThanOrEqual(lo);
      expect(mid[i]).toBeLessThanOrEqual(hi);
    }
    gsap.updateRoot(t0 + 3);
    expectRides(sc, m, lift);
  });

  it("a wire that arrives after the surface joins it on the surface", () => {
    const sc = createTerrainScene(() => {});
    sc.setModel(model());
    const m = wireModel();
    sc.setModel(m);
    expectRides(sc, m, sc.box.L * 0.003);
  });
});

describe("the value ruler", () => {
  it("ticks stand at the true heights of the levels (an exact ruler in the orthographic side views)", () => {
    const sc = createTerrainScene(() => {});
    const m = model();
    sc.setModel(m);
    sc.setAxis("right");
    const relief = sc.box.L * 0.34;
    const ticks = sc.labels.filter((l) => l.kind === "axis");
    expect(ticks.map((t) => t.text.split(" ")[0])).toEqual(["0", "5", "10"]);
    ticks.forEach((t, i) => expect(t.pos[1]).toBeCloseTo((m.levels[i] / m.scaleMax) * relief, 9));
    // all at one end of the block, right-aligned so the values read to the left of the ruler
    expect(new Set(ticks.map((t) => t.pos[0])).size).toBe(1);
    expect(ticks.every((t) => t.ax === 1)).toBe(true);
  });
});
