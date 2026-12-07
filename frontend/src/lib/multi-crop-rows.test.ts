import { describe, expect, it } from "vitest";
import { labelByCrop, rowKey } from "./multi-crop-rows";

describe("crop-tagged dashboard rows", () => {
  it("charts tell the same pest on two crops apart; colours keep the pest", () => {
    const rows = labelByCrop([
      { name: "Thrips", crop: "Onion" },
      { name: "Thrips", crop: "Potato" },
    ]);
    expect(rows.map((r) => r.name)).toEqual(["Thrips · Onion", "Thrips · Potato"]);
    expect(rows.map((r) => r.obs)).toEqual(["Thrips", "Thrips"]);
  });

  it("a single crop's rows are unchanged", () => {
    expect(labelByCrop([{ name: "Thrips" }])[0].name).toBe("Thrips");
    expect(labelByCrop([{ name: "Thrips", crop: "Rose" }])[0].name).toBe("Thrips");
    expect(labelByCrop(undefined)).toEqual([]);
  });

  it("list keys stay unique per crop", () => {
    expect(rowKey({ name: "Thrips", crop: "Onion" })).not.toBe(rowKey({ name: "Thrips", crop: "Potato" }));
  });
});
