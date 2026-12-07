import { describe, expect, it } from "vitest";
import { computeMultiField, rankBlocks } from "./pest-heat-multi";

const ring = (x0: number) => [[[x0, 0], [x0 + 0.001, 0], [x0 + 0.001, 0.001], [x0, 0.001], [x0, 0]]];
const BLOCKS = {
  features: ["A", "B"].map((b, i) => ({ geometry: { type: "Polygon", coordinates: ring(36 + i * 0.001) }, properties: { block: b } })),
};
const tag = (p: any) => p.block;
const e = (lng: number, pest?: [string, number], disease?: [string, string]) =>
  ({
    latitude: "0.0005", longitude: String(lng),
    pests_scouting_entry: pest ? [{ pest: pest[0], count: pest[1] }] : [],
    diseases_scouting_entry: disease ? [{ disease: disease[0], severity_level: disease[1] }] : [],
    trap_scouting_entry: [],
  }) as any;
// block A: thrips 3 per tree, block B: anthracnose severity 5
const ENTRIES = [e(36.0003, ["Thrips", 3]), e(36.0006, ["Thrips", 3]), e(36.0013, undefined, ["Anthracnose", "5"]), e(36.0016, undefined, ["Anthracnose", "5"])];
const OBS = [{ kind: "pest" as const, name: "Thrips" }, { kind: "disease" as const, name: "Anthracnose" }];

describe("computeMultiField", () => {
  it("colours each block by its own dominant selected observation, in that colour", () => {
    const r = computeMultiField(ENTRIES, OBS, BLOCKS, {}, tag);
    if (r.kind !== "ok") throw new Error(r.kind);
    expect(r.dominant.get("A")).toBe("pest|Thrips");
    expect(r.dominant.get("B")).toBe("disease|Anthracnose");
    expect(r.share.size).toBe(2);
    // each block's own observation is its channel there; the other is absent (per-block, no bleed)
    const cell = (lng: number) => {
      const c = Math.floor((lng - r.grid.west) / ((r.grid.east - r.grid.west) / r.grid.cols));
      return Math.floor(r.grid.rows / 2) * r.grid.cols + c;
    };
    expect(r.channels[0].value[cell(36.0004)]).toBeCloseTo(3, 3);
    expect(r.channels[1].value[cell(36.0015)]).toBeCloseTo(5, 3);
    expect(r.channels[0].value[cell(36.0015)]).toBe(0);
  });

  it("ranks by the worst of the selected, not their sum, and follows the selection", () => {
    const both = computeMultiField(ENTRIES, OBS, BLOCKS, {}, tag);
    if (both.kind !== "ok") throw new Error();
    expect(rankBlocks(both.blocks).map((b) => b.tag)).toEqual(["B", "A"]);
    const pestOnly = computeMultiField(ENTRIES, [OBS[0], { kind: "pest", name: "Mites" }], BLOCKS, {}, tag);
    if (pestOnly.kind !== "ok") throw new Error();
    expect(rankBlocks(pestOnly.blocks)[0].tag).toBe("A");
  });

  it("reports no samples when nothing selected was located", () => {
    expect(computeMultiField([], OBS, BLOCKS, {}, tag).kind).toBe("no-samples");
  });
});
