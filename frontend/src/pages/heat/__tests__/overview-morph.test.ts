import { describe, expect, it } from "vitest";
import { lerpHex, looksAt, looksDiffer, hexToRgb, type BlockLook } from "../overview-morph";

const L = (h: number, color: string): BlockLook => ({ h, color });

describe("overview morph", () => {
  it("interpolates height and colour, ends exactly on the target", () => {
    const from = new Map([["A", L(2, "#000000")]]);
    const to = new Map([["A", L(10, "#ff8040")]]);
    const mid = looksAt(from, to, 0.5).get("A")!;
    expect(mid.h).toBeCloseTo(6);
    expect(hexToRgb(mid.color)).toEqual([128, 64, 32]);
    expect(looksAt(from, to, 1).get("A")).toEqual({ h: 10, color: "#ff8040" });
    expect(looksAt(from, to, 0).get("A")).toEqual({ h: 2, color: "#000000" });
  });
  it("a block with no earlier reading appears at its target; a gone block is dropped", () => {
    const from = new Map([["gone", L(5, "#111111")]]);
    const to = new Map([["new", L(7, "#222222")]]);
    const out = looksAt(from, to, 0.3);
    expect([...out.keys()]).toEqual(["new"]);
    expect(out.get("new")).toEqual(L(7, "#222222"));
  });
  it("knows when nothing changed", () => {
    const a = new Map([["A", L(2, "#aabbcc")]]);
    expect(looksDiffer(a, new Map(a))).toBe(false);
    expect(looksDiffer(a, new Map([["A", L(3, "#aabbcc")]]))).toBe(true);
    expect(lerpHex("#ffffff", "#ffffff", 0.4)).toBe("#ffffff");
  });
});
