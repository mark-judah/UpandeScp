import { describe, expect, it } from "vitest";
import { activeObs, buildThumbnail, followsTarget, levelOfBlock, samplesFor, topObs, type BlockHeat } from "@/lib/block-heat";
import { PLAN_COLUMN_CLASS, MAP_COLUMN_CLASS } from "@/lib/plan-layout";

const SQUARE = {
  type: "Polygon",
  coordinates: [[[36.0, -0.01], [36.002, -0.01], [36.002, -0.008], [36.0, -0.008], [36.0, -0.01]]],
};
const feat = (block: string, extra: object = {}) => ({ geometry: SQUARE, properties: { block, ...extra } });

const heat: BlockHeat = {
  visits: 6,
  obs: [
    { kind: "pest", name: "Thrips", count: 9 },
    { kind: "disease", name: "Rust", count: 2 },
  ],
  locs: [[36.0005, -0.0095, 2], [36.0015, -0.0085, 4]],
  hits: [[0, 0, 1], [1, 0, 8], [1, 1, 2]],
};

describe("activeObs", () => {
  it("follows the plan's target when it was seen on the block, whatever its case", () => {
    expect(activeObs(heat, ["rust"], "Thrips")).toBe(1);
  });
  it("falls back to the planner's pick, then to the most seen", () => {
    expect(activeObs(heat, ["Mites"], "Rust")).toBe(1);
    expect(activeObs(heat, [], null)).toBe(0);
    expect(activeObs(heat, ["Mites"], "Gone")).toBe(0);
  });
  it("is -1 when nothing was seen", () => {
    expect(activeObs({ ...heat, obs: [] }, ["Thrips"])).toBe(-1);
    expect(activeObs(undefined)).toBe(-1);
  });
  it("says whether the card follows a target", () => {
    expect(followsTarget(heat, ["Rust"])).toBe(true);
    expect(followsTarget(heat, ["Mites"])).toBe(false);
  });
});

describe("samplesFor and levels", () => {
  it("is finds per visit at each place, clean places counted as zero", () => {
    expect(samplesFor(heat, 1).map((s) => s.v)).toEqual([0, 0.5]);
    expect(samplesFor(heat, 0).map((s) => s.v)).toEqual([0.5, 2]);
  });
  it("grades the block by its worst place on the map's cuts", () => {
    expect(levelOfBlock(heat, 0)).toBe("high");
    expect(levelOfBlock(heat, 1)).toBe("high");
    expect(levelOfBlock({ ...heat, hits: [[0, 0, 0.6]] }, 0)).toBe("medium");
    expect(levelOfBlock({ ...heat, hits: [] }, 0)).toBe("none");
    expect(levelOfBlock(undefined, 0)).toBe("none");
  });
  it("lists the top finds with counts", () => {
    expect(topObs(heat, 1)).toEqual([{ kind: "pest", name: "Thrips", count: 9 }]);
    expect(topObs(undefined)).toEqual([]);
  });
});

describe("buildThumbnail", () => {
  const alphaAt = (t: NonNullable<ReturnType<typeof buildThumbnail>>, fx: number, fy: number) =>
    t.rgba[(Math.floor(fy * t.rows) * t.cols + Math.floor(fx * t.cols)) * 4 + 3];

  it("smears the pest across its block: strong near the hot place, fainter far from it", () => {
    const t = buildThumbnail("B1", [feat("B1")], heat, 0, "#3366cc")!;
    expect(t.cols * t.rows).toBeGreaterThan(300);
    expect(t.cols * t.rows).toBeLessThan(2200);
    expect(t.aspect).toBeGreaterThan(0.8); // a square block of about 220 m
    expect(t.aspect).toBeLessThan(1.3);
    expect(alphaAt(t, 0.75, 0.2)).toBeGreaterThan(alphaAt(t, 0.25, 0.8));
    // the colour is the pest's own
    const i = (Math.floor(0.2 * t.rows) * t.cols + Math.floor(0.75 * t.cols)) * 4;
    expect([t.rgba[i], t.rgba[i + 1], t.rgba[i + 2]]).toEqual([0x33, 0x66, 0xcc]);
  });
  it("returns the outline in unit coordinates of its box", () => {
    const t = buildThumbnail("B1", [feat("B1")], heat, 0, "#3366cc")!;
    const xs = t.outline[0].map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0);
    expect(Math.max(...xs)).toBeGreaterThan(0.95);
    expect(Math.max(...xs)).toBeLessThanOrEqual(1);
  });
  it("takes only its own block's polygon", () => {
    const other = { geometry: { type: "Polygon", coordinates: [[[40, 1], [40.1, 1], [40.1, 1.1], [40, 1]]] }, properties: { block: "B2" } };
    const t = buildThumbnail("B1", [other, feat("B1")], heat, 0, "#3366cc")!;
    expect(t.outline).toHaveLength(1);
  });
  it("falls back to a box round the scouted places when the block has no outline", () => {
    const t = buildThumbnail("B9", [], heat, 0, "#3366cc");
    expect(t).not.toBeNull();
    expect(t!.outline).toHaveLength(1);
  });
  it("is null with no heat data or nothing to frame", () => {
    expect(buildThumbnail("B1", [feat("B1")], undefined, 0, "#fff")).toBeNull();
    expect(buildThumbnail("B9", [], { ...heat, locs: [], hits: [] }, -1, "#fff")).toBeNull();
  });
  it("draws a block with nothing found as faint hatch only", () => {
    const t = buildThumbnail("B1", [feat("B1")], { ...heat, obs: [], hits: [] }, -1, "#3366cc")!;
    const max = Math.max(...Array.from({ length: t.rgba.length / 4 }, (_, i) => t.rgba[i * 4 + 3]));
    expect(max).toBeLessThan(100);
  });
  it("paints Solid blocks as patches: places far from a visit stay unfilled", () => {
    const smear = buildThumbnail("B1", [feat("B1")], heat, 0, "#3366cc", "Smear")!;
    const solid = buildThumbnail("B1", [feat("B1")], heat, 0, "#3366cc", "Solid")!;
    const filled = (t: typeof smear) => Array.from({ length: t.rgba.length / 4 }, (_, i) => t.rgba[i * 4 + 3]).filter((a) => a > 70).length;
    expect(filled(solid)).toBeLessThan(filled(smear));
  });
});

describe("plan layout", () => {
  it("gives the planning column the larger share on a wide screen and stacks below it", () => {
    expect(PLAN_COLUMN_CLASS).toContain("lg:w-[58%]");
    expect(PLAN_COLUMN_CLASS).toContain("w-full");
    expect(MAP_COLUMN_CLASS).toContain("flex-1");
    expect(MAP_COLUMN_CLASS).toContain("lg:min-w-[24rem]");
  });
});
