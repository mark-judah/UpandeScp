import { describe, expect, it } from "vitest";
import { buildGrid, idwField, makeFrame, polysFromGeojson, samplesToGrid } from "./idw";
import { computeField } from "./pest-heat";
import { computeMultiField } from "./pest-heat-multi";
import { BAND_OPACITY_EXPR, bandColors, bandOpacity, contourLevels, heatContours, obsBandColor } from "./heat-contours";
import { DEFAULT_CUTS } from "./idw";

const D = 1 / 111_320; // one metre in degrees at the equator
const sq = (x0: number, y0: number, w: number, h: number) => [
  [36 + x0 * D, y0 * D], [36 + (x0 + w) * D, y0 * D], [36 + (x0 + w) * D, (y0 + h) * D],
  [36 + x0 * D, (y0 + h) * D], [36 + x0 * D, y0 * D],
];
// two adjacent 100 m squares: A west, B east, sharing the edge at x = 100 m
const BLOCKS = {
  features: [
    { geometry: { type: "Polygon", coordinates: [sq(0, 0, 100, 100)] }, properties: { block: "A" } },
    { geometry: { type: "Polygon", coordinates: [sq(100, 0, 100, 100)] }, properties: { block: "B" } },
  ],
};
const tag = (p: any) => p.block;
const entry = (xM: number, yM: number, block: string, count: number) =>
  ({
    latitude: String(yM * D), longitude: String(36 + xM * D), block,
    pests_scouting_entry: count ? [{ pest: "Thrips", count }] : [],
    diseases_scouting_entry: [], trap_scouting_entry: [],
  }) as any;
const COLORS: [string, string, string] = ["#5bb45d", "#e9a23b", "#dc2626"];

describe("per-block interpolation (no bleed into the neighbour)", () => {
  it("a high sample near the shared edge in A gives B no value", () => {
    const polys = polysFromGeojson(BLOCKS, tag);
    const frame = makeFrame(36 + 100 * D, 50 * D);
    const grid = buildGrid(polys, frame, 10)!;
    const f = idwField(grid, samplesToGrid(grid, [{ lng: 36 + 95 * D, lat: 50 * D, v: 9, block: "A" }], true));
    const b = grid.tags.indexOf("B"), a = grid.tags.indexOf("A");
    let aFilled = 0;
    for (let i = 0; i < grid.owner.length; i++) {
      if (grid.owner[i] === b) expect(Number.isNaN(f.value[i])).toBe(true);
      if (grid.owner[i] === a && !Number.isNaN(f.value[i])) aFilled++;
    }
    expect(aFilled).toBeGreaterThan(0);
  });

  it("through computeField: B stays unscouted, A carries the find; B is hatched", () => {
    const r = computeField([entry(95, 50, "A", 9)], { kind: "pest", name: "Thrips" }, BLOCKS, {}, tag);
    if (r.kind !== "ok") throw new Error(r.kind);
    const byTag = new Map(r.blocks.map((b) => [b.tag, b]));
    expect(byTag.get("A")!.coverage).toBeGreaterThan(0);
    expect(byTag.get("B")!.coverage).toBe(0);
    const c = heatContours(r, (band) => bandColors(COLORS)[band]);
    // every band vertex lies in A (x <= 100 m)
    for (const f of c.bands.features)
      for (const poly of f.geometry.coordinates) for (const ring of poly) for (const [lng] of ring) expect(lng).toBeLessThanOrEqual(36 + 100 * D + 1e-12);
    // B (and nothing of A, which is all within 120 m) is unscouted
    const un = c.unscouted.features.flatMap((f) => f.geometry.coordinates);
    expect(un.length).toBe(1);
    for (const [lng] of un[0][0]) expect(lng).toBeGreaterThanOrEqual(36 + 100 * D - 1e-12);
  });

  it("a sample whose entry names B, standing just over the line in A, colours B only", () => {
    const polys = polysFromGeojson(BLOCKS, tag);
    const grid = buildGrid(polys, makeFrame(36 + 100 * D, 50 * D), 10)!;
    const s = samplesToGrid(grid, [{ lng: 36 + 99 * D, lat: 50 * D, v: 5, block: "B" }], true);
    expect(s[0].g).toBe(grid.tags.indexOf("B"));
    // no block named: placed by location
    expect(samplesToGrid(grid, [{ lng: 36 + 20 * D, lat: 50 * D, v: 5 }], true)[0].g).toBe(grid.tags.indexOf("A"));
  });
});

describe("plateaus on a level", () => {
  it("a block where every sample is exactly 1 (a level) is one band, no chequerboard", () => {
    const es = [];
    for (let x = 10; x < 100; x += 15) for (let y = 10; y < 100; y += 15) es.push(entry(x, y, "A", 1));
    const r = computeField(es, { kind: "pest", name: "Thrips" }, BLOCKS, {}, tag);
    if (r.kind !== "ok") throw new Error(r.kind);
    const c = heatContours(r, (band) => bandColors(COLORS)[band]);
    expect(c.bands.features.map((f) => f.properties.band)).toEqual([5]); // [1, 2): the "1 and up" band
    expect(c.lines.features.length).toBe(0);
  });
});

describe("ring winding", () => {
  it("outer rings are counter-clockwise and holes clockwise (MapLibre reads holes by winding)", () => {
    const es = [entry(20, 20, "A", 0), entry(80, 80, "A", 3), entry(20, 80, "A", 0), entry(150, 50, "B", 1)];
    const r = computeField(es, { kind: "pest", name: "Thrips" }, BLOCKS, {}, tag);
    if (r.kind !== "ok") throw new Error(r.kind);
    const c = heatContours(r, (band) => bandColors(COLORS)[band]);
    const signed = (ring: number[][]) => {
      let a = 0;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
      return a; // > 0 clockwise
    };
    let n = 0;
    for (const f of [...c.bands.features, ...c.unscouted.features])
      for (const poly of f.geometry.coordinates)
        poly.forEach((ring, k) => {
          n++;
          if (k === 0) expect(signed(ring)).toBeLessThan(0);
          else expect(signed(ring)).toBeGreaterThan(0);
        });
    expect(n).toBeGreaterThan(5);
  });
});

describe("overlapping outlines", () => {
  it("a cell in two blocks' outlines carries each block's own estimate", () => {
    const over = {
      features: [
        { geometry: { type: "Polygon", coordinates: [sq(0, 0, 100, 100)] }, properties: { block: "A" } },
        { geometry: { type: "Polygon", coordinates: [sq(80, 0, 100, 100)] }, properties: { block: "B" } },
      ],
    };
    const polys = polysFromGeojson(over, tag);
    const grid = buildGrid(polys, makeFrame(36 + 90 * D, 50 * D), 10)!;
    expect(grid.also.size).toBeGreaterThan(0);
    const f = idwField(grid, samplesToGrid(grid, [
      { lng: 36 + 20 * D, lat: 50 * D, v: 1, block: "A" },
      { lng: 36 + 160 * D, lat: 50 * D, v: 7, block: "B" },
    ], true));
    const b = grid.tags.indexOf("B");
    for (const [i, tags] of grid.also) {
      expect(tags).toContain(b);
      expect(f.value[i]).toBeCloseTo(1, 6); // the owner, A
      expect(f.also!.get(i)!.find((x) => x[0] === b)![1]).toBeCloseTo(7, 6);
    }
  });
});

describe("heatContours", () => {
  it("levels follow the cuts so None / Medium / High are map bands", () => {
    const lv = contourLevels(DEFAULT_CUTS);
    expect(lv).toEqual([0.05, 0.2, 0.35, 0.5, 1, 2]);
    const bc = bandColors(COLORS);
    expect(bc[0]).toBe(COLORS[0]);
    expect(bc[3]).toBe(COLORS[1]);
    expect(bc[4]).toBe(COLORS[2]);
    expect(obsBandColor("#3366cc", 4, [COLORS[0], "#aabbcc"])).toBe("#3366cc");
    expect(obsBandColor("#3366cc", 0, [COLORS[0], "#aabbcc"])).toBe(COLORS[0]);
  });

  it("bands cover the scouted block and stay inside it; lines are on band edges", () => {
    const es = [entry(20, 20, "A", 0), entry(80, 80, "A", 3), entry(20, 80, "A", 0), entry(80, 20, "A", 0), entry(150, 50, "B", 0)];
    const r = computeField(es, { kind: "pest", name: "Thrips" }, BLOCKS, {}, tag);
    if (r.kind !== "ok") throw new Error(r.kind);
    const c = heatContours(r, (band) => bandColors(COLORS)[band]);
    expect(c.bands.features.length).toBeGreaterThan(2);
    expect(c.lines.features.length).toBeGreaterThan(0);
    expect(c.unscouted.features.length).toBe(0);
    for (const f of c.bands.features)
      for (const poly of f.geometry.coordinates)
        for (const ring of poly)
          for (const [lng, lat] of ring) {
            expect(lng).toBeGreaterThanOrEqual(36 - 1e-12);
            expect(lng).toBeLessThanOrEqual(36 + 200 * D + 1e-12);
            expect(lat).toBeGreaterThanOrEqual(-1e-12);
            expect(lat).toBeLessThanOrEqual(100 * D + 1e-12);
          }
    // the highest band reached is red (value 3 >= high)
    expect(c.bands.features.some((f) => f.properties.c === COLORS[2] || f.properties.band >= 4)).toBe(true);
  });

  it("the part of a block beyond reach of its scouts is unscouted (hatched)", () => {
    const big = { features: [{ geometry: { type: "Polygon", coordinates: [sq(0, 0, 400, 100)] }, properties: { block: "A" } }] };
    const r = computeField([entry(20, 50, "A", 1)], { kind: "pest", name: "Thrips" }, big, {}, tag);
    if (r.kind !== "ok") throw new Error(r.kind);
    const c = heatContours(r, (band) => bandColors(COLORS)[band]);
    const un = c.unscouted.features.flatMap((f) => f.geometry.coordinates);
    expect(un.length).toBeGreaterThan(0);
    // the hatched part starts about 120 m from the scout and runs to the east end
    const xs = un.flatMap((p) => p[0].map(([lng]) => (lng - 36) / D));
    expect(Math.min(...xs)).toBeGreaterThan(100);
    expect(Math.min(...xs)).toBeLessThan(160);
    expect(Math.max(...xs)).toBeCloseTo(400, 3);
  });

  it("several observations: each region in its worst observation's colour", () => {
    const es = [
      { ...entry(30, 50, "A", 3) },
      { ...entry(70, 50, "A", 0), diseases_scouting_entry: [] },
      { ...entry(150, 50, "B", 0), diseases_scouting_entry: [{ disease: "Rust", severity_level: "4" }] },
    ];
    const r = computeMultiField(es, [{ kind: "pest", name: "Thrips" }, { kind: "disease", name: "Rust" }], BLOCKS, {}, tag);
    if (r.kind !== "ok") throw new Error(r.kind);
    const color = (b: number, ch: number) => (ch < 0 ? bandColors(COLORS)[b] : obsBandColor(ch === 0 ? "#3366cc" : "#8b5cf6", b, [COLORS[0], "#aabbcc"]));
    const c = heatContours(r, color);
    const at = (col: string) => c.bands.features.filter((f) => f.properties.c === col);
    // thrips (blue family) only west of the shared edge, rust (violet) only east
    for (const f of c.bands.features) {
      const xs = f.geometry.coordinates.flatMap((p) => p[0].map(([lng]) => lng));
      if (f.properties.c === "#3366cc") for (const x of xs) expect(x).toBeLessThanOrEqual(36 + 100 * D + 1e-12);
      if (f.properties.c === "#8b5cf6" || f.properties.c === obsBandColor("#8b5cf6", 5, [COLORS[0], ""])) for (const x of xs) expect(x).toBeGreaterThanOrEqual(36 + 100 * D - 1e-12);
    }
    expect(at("#3366cc").length + at(obsBandColor("#3366cc", 5, [COLORS[0], ""])).length).toBeGreaterThan(0);
  });
});

describe("band opacity follows prevalence", () => {
  it("peaks at 60% on the highest band and fades lower", () => {
    expect(bandOpacity(6)).toBeCloseTo(0.6);
    expect(bandOpacity(0)).toBeCloseTo(0.15);
    for (let b = 1; b < 7; b++) expect(bandOpacity(b)).toBeGreaterThan(bandOpacity(b - 1));
    expect(bandOpacity(99)).toBeCloseTo(0.6);
    expect(BAND_OPACITY_EXPR[BAND_OPACITY_EXPR.length - 1]).toBe(0.6);
  });
});
