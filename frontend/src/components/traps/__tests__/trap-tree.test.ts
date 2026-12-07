import { describe, expect, it } from "vitest";
import { buildTrapTree, checkedTraps, normalizeTrapPick, trapShown } from "../trap-tree";

const traps = [
  { trap: "Lok - T2", farm: "Lokitela", house: "R2", count: 3 },
  { trap: "Lok - T1", farm: "Lokitela", house: "R2", count: 1 },
  { trap: "Lok - T9", farm: "Lokitela", house: "R1", count: 0 },
  { trap: "Stray", farm: "", house: "", count: 2 },
];

describe("trap tree", () => {
  it("groups farm → block → trap, sorted, with catch sums", () => {
    const tree = buildTrapTree(traps);
    expect(tree.map((n) => n.label)).toEqual(["Lokitela", "Other traps"]);
    expect(tree[0].count).toBe(4);
    expect(tree[0].children!.map((h) => h.label)).toEqual(["R1", "R2"]);
    expect(tree[0].children![1].children!.map((t) => t.id)).toEqual(["Lok - T1", "Lok - T2"]);
  });

  it("treats everything picked as no filter, and a pick as the explicit set", () => {
    const ids = traps.map((t) => t.trap);
    expect(normalizeTrapPick(new Set(ids), ids)).toBeNull();
    const some = normalizeTrapPick(new Set(["Lok - T1"]), ids);
    expect([...some!]).toEqual(["Lok - T1"]);
    expect(trapShown(null, "x")).toBe(true);
    expect(trapShown(some, "Lok - T2")).toBe(false);
    expect(checkedTraps(null, ids).size).toBe(4);
    expect([...checkedTraps(some, ids)]).toEqual(["Lok - T1"]);
  });
});
