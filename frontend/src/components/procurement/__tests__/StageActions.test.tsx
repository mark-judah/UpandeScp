import { describe, expect, it } from "vitest";
import { actionsFor } from "../StageActions";

const one = { singleStore: true, blockers: [] as string[] };

describe("actionsFor", () => {
  it("offers Close collecting, disabled with the reason while requirements are undecided", () => {
    const [a] = actionsFor("Collecting", { ...one, blockers: ["2 requirements are waiting for your review"] });
    expect(a.key).toBe("close_collecting");
    expect(a.disabledReason).toMatch(/2 requirements/);
    expect(actionsFor("Collecting", one)[0].disabledReason).toBeUndefined();
  });

  it("in Consolidation: Reopen collecting (until an order exists) and Raise order (until every line is locked)", () => {
    const acts = actionsFor("Consolidation", { ...one, blockers: ["Lock every line first (3 open)"] });
    expect(acts.map((a) => a.label)).toEqual(["Reopen collecting", "Raise order"]);
    expect(acts[0].disabledReason).toBeUndefined();
    expect(acts[1].disabledReason).toBe("Lock every line first (3 open)");
    expect(actionsFor("Consolidation", { ...one, hasMaterialRequest: true })[0].disabledReason).toBeTruthy();
  });

  it("walks the later steps", () => {
    expect(actionsFor("Ordered", one).map((a) => a.label)).toEqual(["Mark received", "Take back order"]);
    expect(actionsFor("Received", one).map((a) => a.label)).toEqual(["Publish allocation"]);
    expect(actionsFor("Allocated", one).map((a) => a.label)).toEqual(["Publish again", "Transfer to farm stores"]);
    expect(actionsFor("Transferred", one).map((a) => a.label)).toEqual(["Close cycle"]);
    expect(actionsFor("Closed", one)).toEqual([]);
  });

  it("without a general store, Received closes the cycle instead of publishing", () => {
    expect(actionsFor("Received", { singleStore: false, blockers: [] }).map((a) => a.label)).toEqual(["Close cycle"]);
  });

  it("every action has a confirmation", () => {
    for (const s of ["Collecting", "Consolidation", "Ordered", "Received", "Allocated", "Transferred"] as const) {
      for (const a of actionsFor(s, one)) expect(a.confirm.action).toBeTruthy();
    }
  });
});

describe("actionsFor on a practice cycle", () => {
  it("swaps Mark received for Simulate delivery and always offers End practice", () => {
    const labels = (s: Parameters<typeof actionsFor>[0]) =>
      actionsFor(s, { ...one, practice: true }).map((a) => a.label);
    expect(labels("Ordered")).toEqual(["Simulate delivery", "Take back order", "End practice"]);
    expect(labels("Closed")).toEqual(["End practice"]);
    expect(labels("Collecting").at(-1)).toBe("End practice");
    expect(actionsFor("Ordered", one).map((a) => a.label)).toEqual(["Mark received", "Take back order"]);
  });
});
