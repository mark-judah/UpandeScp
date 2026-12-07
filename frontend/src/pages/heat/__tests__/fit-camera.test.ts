import { describe, expect, it } from "vitest";
import { clampCentre, fitCamera, freeRect, metresPerPixel, targetRegion, zoomLimits, type FitMap, type Padding } from "../fit-camera";

/** A flat, unrotated map: 100 px per degree at zoom 0, doubling per zoom. */
function fakeMap(W = 1400, H = 900) {
  let cam: { center: [number, number]; zoom: number; bearing: number; pitch: number; padding?: Padding } = { center: [35, 1], zoom: 10, bearing: 0, pitch: 0 };
  const px = () => 100 * 2 ** cam.zoom;
  const ox = () => ((cam.padding?.left ?? 0) - (cam.padding?.right ?? 0)) / 2;
  const oy = () => ((cam.padding?.top ?? 0) - (cam.padding?.bottom ?? 0)) / 2;
  const m: FitMap & { cam: typeof cam } = {
    get cam() {
      return cam;
    },
    getCenter: () => ({ lng: cam.center[0], lat: cam.center[1] }),
    getZoom: () => cam.zoom,
    getBearing: () => cam.bearing,
    getPitch: () => cam.pitch,
    jumpTo: (o) => {
      cam = { ...o };
    },
    project: ([lng, lat]) => ({ x: W / 2 + ox() + (lng - cam.center[0]) * px(), y: H / 2 + oy() - (lat - cam.center[1]) * px() }),
    unproject: ([x, y]) => ({ lng: cam.center[0] + (x - W / 2 - ox()) / px(), lat: cam.center[1] - (y - H / 2 - oy()) / px() }),
  };
  return m;
}

const BLOCK: Array<[number, number]> = [[35.001, 1.0005], [35.0035, 1.0005], [35.0035, 1.0015], [35.001, 1.0015]];

describe("fit the block to the free area", () => {
  const region = { x0: 100, x1: 1100, y0: 100, y1: 700 };

  it("fills the region and is centred in it, and leaves the camera where it found it", () => {
    const map = fakeMap();
    const before = { ...map.cam };
    const fit = fitCamera(map, BLOCK, { bearing: 0, pitch: 0 }, region, 0, { x: 700, y: 450 })!;
    expect(map.cam).toMatchObject(before);
    map.jumpTo({ center: fit.center, zoom: fit.zoom, bearing: 0, pitch: 0, padding: fit.padding });
    const q = BLOCK.map((p) => map.project(p));
    const x0 = Math.min(...q.map((p) => p.x)), x1 = Math.max(...q.map((p) => p.x));
    const y0 = Math.min(...q.map((p) => p.y)), y1 = Math.max(...q.map((p) => p.y));
    expect(x1 - x0).toBeCloseTo(1000, -1); // the long side spans the region's width
    expect((x0 + x1) / 2).toBeCloseTo(600, 0);
    expect((y0 + y1) / 2).toBeCloseTo(400, 0);
    expect(y1 - y0).toBeLessThanOrEqual(600.5);
  });

  it("a peak adds screen height at pitch, so the footprint is fitted smaller to keep it in", () => {
    const flat = fitCamera(fakeMap(), BLOCK, { bearing: 0, pitch: 70 }, region, 0, { x: 700, y: 450 })!;
    const tall = fitCamera(fakeMap(), BLOCK, { bearing: 0, pitch: 70 }, region, 6000, { x: 700, y: 450 })!;
    expect(tall.zoom).toBeLessThan(flat.zoom);
  });

  it("no rise from a peak when looking straight down", () => {
    const a = fitCamera(fakeMap(), BLOCK, { bearing: 0, pitch: 0 }, region, 0, { x: 700, y: 450 })!;
    const b = fitCamera(fakeMap(), BLOCK, { bearing: 0, pitch: 0 }, region, 400, { x: 700, y: 450 })!;
    expect(b.zoom).toBeCloseTo(a.zoom, 6);
  });

  it("the free rect is the map minus the panels' real rects, and the block takes about 78% of it", () => {
    const free = freeRect({ width: 1400, height: 900 }, [{ bottom: 52 }], [{ top: 640 }, { top: 700 }], 12, 64);
    expect(free).toEqual({ x0: 12, x1: 1336, y0: 64, y1: 628 });
    const t = targetRegion(free);
    expect((t.x1 - t.x0) / (free.x1 - free.x0)).toBeCloseTo(0.78);
    expect((t.x0 + t.x1) / 2).toBeCloseTo((free.x0 + free.x1) / 2);
  });

  it("metres per pixel halves with each zoom", () => {
    expect(metresPerPixel(11, 0) * 2).toBeCloseTo(metresPerPixel(10, 0));
  });
});

// ---- a real perspective camera (MapLibre's: 36.87 deg vertical fov, camera tilted from straight down)
import { viewCamera, paddingFor } from "../scene-motion";

function perspMap(W = 1400, H = 900) {
  const M = 111320;
  const fov = 0.6435; // rad
  let cam: { center: [number, number]; zoom: number; bearing: number; pitch: number; padding?: Padding } = { center: [35, 1], zoom: 16, bearing: 0, pitch: 0 };
  const basis = () => {
    const b = (cam.bearing * Math.PI) / 180, p = (cam.pitch * Math.PI) / 180;
    const d = (H / 2 / Math.tan(fov / 2)) * metresPerPixel(cam.zoom, cam.center[1]);
    const hx = Math.sin(b), hy = Math.cos(b); // heading on the ground (east, north)
    const T = [0, 0, 0];
    const P = [-hx * d * Math.sin(p), -hy * d * Math.sin(p), d * Math.cos(p)];
    const f = [hx * Math.sin(p), hy * Math.sin(p), -Math.cos(p)];
    const r = [hy, -hx, 0]; // right of the heading
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    const uu = u[2] < 0 ? u.map((v) => -v) : u; // up on screen has a positive z
    return { P, f, r, u: uu, T, d };
  };
  const toM = ([lng, lat]: [number, number]) => [(lng - cam.center[0]) * M * Math.cos((cam.center[1] * Math.PI) / 180), (lat - cam.center[1]) * M];
  const fromM = (x: number, y: number): [number, number] => [cam.center[0] + x / (M * Math.cos((cam.center[1] * Math.PI) / 180)), cam.center[1] + y / M];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const k = H / 2 / Math.tan(fov / 2);
  const m: FitMap = {
    getCenter: () => ({ lng: cam.center[0], lat: cam.center[1] }),
    getZoom: () => cam.zoom,
    getBearing: () => cam.bearing,
    getPitch: () => cam.pitch,
    jumpTo: (o) => {
      cam = { ...o };
    },
    project: (p) => {
      const B = basis();
      const [x, y] = toM(p);
      const v = [x - B.P[0], y - B.P[1], -B.P[2]];
      const zc = dot(v, B.f);
      const ox = ((cam.padding?.left ?? 0) - (cam.padding?.right ?? 0)) / 2, oy = ((cam.padding?.top ?? 0) - (cam.padding?.bottom ?? 0)) / 2;
      return { x: W / 2 + ox + (dot(v, B.r) / zc) * k, y: H / 2 + oy - (dot(v, B.u) / zc) * k };
    },
    unproject: ([sx, sy]) => {
      const B = basis();
      const ox = ((cam.padding?.left ?? 0) - (cam.padding?.right ?? 0)) / 2, oy = ((cam.padding?.top ?? 0) - (cam.padding?.bottom ?? 0)) / 2;
      const nx = (sx - W / 2 - ox) / k, ny = -(sy - H / 2 - oy) / k;
      const dir = [B.f[0] + nx * B.r[0] + ny * B.u[0], B.f[1] + nx * B.r[1] + ny * B.u[1], B.f[2] + nx * B.r[2] + ny * B.u[2]];
      const t = -B.P[2] / dir[2];
      const q = fromM(B.P[0] + dir[0] * t, B.P[1] + dir[1] * t);
      return { lng: q[0], lat: q[1] };
    },
  };
  return { m, project: m.project, jump: m.jumpTo };
}

describe("every view lands inside the free region (a real perspective camera)", () => {
  const W = 1400, H = 900;
  // a 570 x 330 m block turned 20 degrees, 240 m peak: the shape of D12
  const theta = (20 * Math.PI) / 180;
  const M = 111320;
  const pts: Array<[number, number]> = [[-285, -165], [285, -165], [285, 165], [-285, 165]].map(([x, y]) => {
    const e = x * Math.cos(theta) - y * Math.sin(theta), n = x * Math.sin(theta) + y * Math.cos(theta);
    return [35 + e / (M * Math.cos((1 * Math.PI) / 180)), 1 + n / M] as [number, number];
  });
  const rise = 330 * 0.34 * 0.8;

  for (const [view, frac] of [["iso", 0.5], ["top", 0.5], ["left", 0.5], ["right", 0.5]] as const) {
    it(`${view}: the projected block and its peak sit inside the region, spanning about ${frac * 100}% of the width`, () => {
      const { m, project } = perspMap(W, H);
      const cam = viewCamera(view, theta);
      expect(paddingFor(view, W).top).toBeGreaterThan(0);
      const region = { x0: W / 2 - (W * frac) / 2, x1: W / 2 + (W * frac) / 2, y0: 250, y1: 790 };
      const fit = fitCamera(m, pts, cam, region, rise, { x: W / 2, y: H / 2 })!;
      m.jumpTo({ center: fit.center, zoom: fit.zoom, bearing: fit.bearing, pitch: fit.pitch, padding: fit.padding });
      const q = pts.map((p) => project(p));
      const x0 = Math.min(...q.map((p) => p.x)), x1 = Math.max(...q.map((p) => p.x));
      const base = Math.max(...q.map((p) => p.y));
      const top = Math.min(...q.map((p) => p.y)) - (rise / metresPerPixel(fit.zoom, 1)) * Math.sin((fit.pitch * Math.PI) / 180);
      const tol = 4;
      expect(x0).toBeGreaterThanOrEqual(region.x0 - tol);
      expect(x1).toBeLessThanOrEqual(region.x1 + tol);
      expect(top).toBeGreaterThanOrEqual(region.y0 - tol);
      expect(base).toBeLessThanOrEqual(region.y1 + tol);
      // and it is not left small or pushed aside: fills one side of the region, centred on it
      const w = x1 - x0, h = base - top;
      expect(Math.max(w / (region.x1 - region.x0), h / (region.y1 - region.y0))).toBeGreaterThan(0.93);
      expect((x0 + x1) / 2).toBeCloseTo(W / 2, -1);
      expect((top + base) / 2).toBeGreaterThan(region.y0);
      expect((top + base) / 2).toBeLessThan(region.y1);
    });
  }
});

describe("the pivot is the block", () => {
  it("the fitted camera is centred on the block, and the padding (not the centre) places it on screen", () => {
    const map = fakeMap();
    const fit = fitCamera(map, BLOCK, { bearing: 0, pitch: 0 }, { x0: 100, x1: 1100, y0: 300, y1: 800 }, 0, { x: 700, y: 450 })!;
    expect(fit.center[0]).toBeCloseTo((35.001 + 35.0035) / 2, 9);
    expect(fit.center[1]).toBeCloseTo((1.0005 + 1.0015) / 2, 9);
    // the region sits low and left of the screen middle: padding shifts the pivot there
    expect(fit.padding.top).toBeGreaterThan(0);
    expect(fit.padding.right).toBeGreaterThan(0);
    expect(fit.padding.bottom).toBe(0);
  });
  it("the centre is held inside the block's box plus a margin", () => {
    const box: [number, number, number, number] = [35, 1, 35.002, 1.001];
    expect(clampCentre([35.001, 1.0005], box)).toEqual([35.001, 1.0005]); // already on the block
    const far = clampCentre([36, 2], box);
    expect(far[0]).toBeLessThan(35.003);
    expect(far[0]).toBeGreaterThan(35.002);
    expect(far[1]).toBeLessThan(1.0015);
    const west = clampCentre([34, 0], box);
    expect(west[0]).toBeLessThan(35);
    expect(west[0]).toBeGreaterThan(34.999);
  });
});

describe("zoom limits and the pivot", () => {
  it("out to the disc-filling zoom (never above the framing), in to 4x the framing", () => {
    expect(zoomLimits(17, 15.2)).toEqual({ min: 15.2, max: 19 });
    expect(zoomLimits(17, 16.9).min).toBeCloseTo(16.75); // the way out is never less than a quarter level
    expect(zoomLimits(17, 15, 8).max).toBeCloseTo(20);
  });
  it("an explicit pivot is the camera's centre, not the box centre", () => {
    const map = fakeMap();
    const fit = fitCamera(map, BLOCK, { bearing: 0, pitch: 0 }, { x0: 100, x1: 1100, y0: 300, y1: 800 }, 0, { x: 700, y: 450 }, 3, [35.002, 1.001])!;
    expect(fit.center).toEqual([35.002, 1.001]);
  });
});
