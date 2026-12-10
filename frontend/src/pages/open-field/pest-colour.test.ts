import { describe, expect, it } from "vitest";
import {
  SCALE_COLORS, UNSCOUTED_TONE, deriveMultiColors, deriveMultiPaint, deriveSinglePaint, deriveSingleColors, dominantPerTree, dominantPerUnit, levelFor, mix, scaleCuts,
} from "./pest-colour";

const e = (tree: string, pests: Array<[string, number]> = [], diseases: string[] = []) =>
  ({
    tree,
    pests_scouting_entry: pests.map(([pest, count]) => ({ pest, count })),
    diseases_scouting_entry: diseases.map((disease) => ({ disease })),
  }) as any;
const data = (entries: any[]) => ({ entries }) as any;
const col = (o: { name: string }) => ({ FCM: "#dc2626", Thrips: "#2563eb", Rust: "#c8a165" } as any)[o.name];

describe("multi-colour overview", () => {
  it("uses the one band left when the others are switched off", () => {
    const top = scaleCuts(100, { measure: "Count", low: 0, moderate: 0, high: 12, unit: "per tree" } as any);
    expect(top).toEqual({ moderate: 12, high: 12, fromThreshold: true });
    const lowHigh = scaleCuts(100, { measure: "Count", low: 3, moderate: 0, high: 12, unit: "per tree" } as any);
    expect(lowHigh).toEqual({ moderate: 3, high: 12, fromThreshold: true });
  });

  it("colours each tree by its dominant observation", () => {
    const d = data([e("t1", [["FCM", 5], ["Thrips", 2]]), e("t2", [["Thrips", 4]]), e("t3", [], ["Rust"])]);
    const dom = dominantPerUnit(d);
    expect(dom.get("t1")!.id).toBe("pest|FCM");
    expect(dom.get("t2")!.id).toBe("pest|Thrips");
    expect(dom.get("t3")!.id).toBe("disease|Rust");
  });
  it("fades a minor hit toward the unscouted tone, peak tree shows the full colour", () => {
    const d = data([e("t1", [["FCM", 10]]), e("t2", [["FCM", 1]])]);
    const m = deriveMultiColors(d, col);
    expect(m.get("t1")).toBe("#dc2626");
    expect(m.get("t2")).not.toBe("#dc2626");
    expect(m.get("t2")).toBe(mix("#dc2626", UNSCOUTED_TONE, dominantPerUnit(d).get("t2")!.intensity));
  });
});

describe("dominant among a selection", () => {
  const d = data([e("t1", [["FCM", 5], ["Thrips", 2]]), e("t2", [["FCM", 4]]), e("t3", [["Thrips", 3]])]);
  it("only the selected observations compete: the dominant one changes", () => {
    const only = (id: string) => (x: string) => x === id;
    expect(dominantPerTree(d).get("t1")!.id).toBe("pest|FCM");
    expect(dominantPerTree(d, only("pest|Thrips")).get("t1")!.id).toBe("pest|Thrips");
  });
  it("units with none of the selection are left out (the map shows them neutral)", () => {
    const m = deriveMultiPaint(d, col, (id) => id === "pest|Thrips");
    expect([...m.keys()].sort()).toEqual(["t1", "t3"]);
    expect(deriveMultiColors(d, col, (id) => id === "pest|Thrips").get("t3")).toBe("#2563eb");
  });
  it("several selected: the higher count wins among just those (FCM 3 beats Rust 1)", () => {
    const three = data([e("t1", [["FCM", 3], ["Thrips", 9]], ["Rust"])]);
    const m = deriveMultiColors(three, col, (id) => id !== "pest|Thrips");
    expect(m.get("t1")).toBe("#dc2626");
  });
});

describe("single pest scale", () => {
  it("uses thirds of the peak without a threshold", () => {
    const c = scaleCuts(9);
    expect([levelFor(1, c), levelFor(4, c), levelFor(9, c)]).toEqual([0, 1, 2]);
  });
  it("uses Count thresholds when set", () => {
    const c = scaleCuts(100, { measure: "Count", moderate: 5, high: 20, unit: "per tree" } as any);
    expect(c.fromThreshold).toBe(true);
    expect([levelFor(4, c), levelFor(5, c), levelFor(20, c)]).toEqual([0, 1, 2]);
  });
  it("ignores Percentage bands", () => {
    expect(scaleCuts(9, { measure: "Percentage", moderate: 5, high: 20, unit: "%" } as any).fromThreshold).toBe(false);
  });
  it("gives clean visited trees green and hot trees red", () => {
    const d = data([e("t1", [["FCM", 9]]), e("t2", [["Thrips", 3]]), e("t3", [["FCM", 1]])]);
    const m = deriveSingleColors(d, { kind: "pest", name: "FCM" });
    expect(m.get("t1")).toBe(SCALE_COLORS[2]);
    expect(m.get("t2")).toBe(SCALE_COLORS[0]);
    expect(m.get("t3")).toBe(SCALE_COLORS[0]);
  });
});


describe("Hexa triads are coloured like trees", () => {
  const tri = (triad: string, pests: Array<[string, number]> = [], diseases: string[] = []) => ({ ...e("", pests, diseases), tree: "", triad }) as any;
  it("multi: a triad takes its dominant observation's colour; rank is the intensity", () => {
    const d = data([tri("T1", [["FCM", 5]]), tri("T2", [["FCM", 1]]), tri("T3", [], ["Rust"])]);
    const m = deriveMultiPaint(d, col);
    expect(m.get("T1")).toEqual({ color: mix("#dc2626", UNSCOUTED_TONE, 1), rank: 1 });
    expect(m.get("T2")!.rank).toBeLessThan(m.get("T1")!.rank);
    expect(m.get("T3")!.color).toBe(mix("#c8a165", UNSCOUTED_TONE, 1));
    expect(deriveMultiColors(d, col).get("T1")).toBe(m.get("T1")!.color);
  });
  it("single: visited triads run green/amber/red; clean is rank 0, levels rank 1..3", () => {
    const d = data([tri("T1", [["FCM", 9]]), tri("T2", [["FCM", 5]]), tri("T3", [["FCM", 1]]), tri("T4", [["Thrips", 2]])]);
    const m = deriveSinglePaint(d, { kind: "pest", name: "FCM" });
    expect(m.get("T1")).toEqual({ color: SCALE_COLORS[2], rank: 3 });
    expect(m.get("T2")).toEqual({ color: SCALE_COLORS[1], rank: 2 });
    expect(m.get("T3")).toEqual({ color: SCALE_COLORS[0], rank: 1 });
    expect(m.get("T4")).toEqual({ color: SCALE_COLORS[0], rank: 0 });
  });
  it("trees still colour as before, and a tree entry wins over a triad name on the same entry", () => {
    const both = { ...e("t1", [["FCM", 5]]), triad: "T1" } as any;
    expect([...deriveMultiPaint(data([both]), col).keys()]).toEqual(["t1"]);
    expect(deriveSingleColors(data([e("t1")]), { kind: "pest", name: "FCM" }).get("t1")).toBe(SCALE_COLORS[0]);
  });
});
