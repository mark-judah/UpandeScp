/**
 * The pure helpers behind the procurement page.
 *
 * `resolveAdjustment` mirrors the server so the GM sees what an adjustment resolves to
 * before committing — which means the two must agree. The cases here are the same
 * ones `test_apportion` / `test_procurement` pin server-side.
 */
import { describe, expect, it, vi } from "vitest";
import {
  describeCredit,
  describeRequirement,
  isEditable,
  resolveAdjustment,
  adjustmentPreview,
  parseAdjustInput,
  defaultCycleName,
  dateRangeProblem,
  type Requirement,
} from "./procurement-api";

describe("resolveAdjustment", () => {
  it("leaves the total alone when there is no change", () => {
    expect(resolveAdjustment(100, "None", null)).toBe(100);
    expect(resolveAdjustment(100, "None", 42)).toBe(100);
  });

  it("takes a new total as it is, up or down", () => {
    expect(resolveAdjustment(100, "Absolute", 80)).toBe(80);
    expect(resolveAdjustment(100, "Absolute", 5000)).toBe(5000);
    expect(resolveAdjustment(100, "Absolute", 0)).toBe(0);
  });

  it("refuses a blank or negative new total instead of zeroing the line", () => {
    expect(() => resolveAdjustment(100, "Absolute", null)).toThrow(/new total/i);
    expect(() => resolveAdjustment(100, "Absolute", NaN)).toThrow();
    expect(() => resolveAdjustment(100, "Absolute", -1)).toThrow(/negative/i);
  });

  it("takes a signed percentage: +20 raises, -15 cuts", () => {
    expect(resolveAdjustment(100, "Percentage", 20)).toBe(120);
    expect(resolveAdjustment(100, "Percentage", -15)).toBe(85);
    expect(resolveAdjustment(50, "Percentage", -10)).toBe(45);
    expect(resolveAdjustment(100, "Percentage", -100)).toBe(0);
  });

  it("floors a percentage at -100 and refuses a blank one", () => {
    expect(() => resolveAdjustment(100, "Percentage", -150)).toThrow(/100%/);
    expect(() => resolveAdjustment(100, "Percentage", null)).toThrow();
  });

  it("cannot raise a line nobody requested", () => {
    expect(() => resolveAdjustment(0, "Absolute", 5)).toThrow(/ratio/);
    expect(resolveAdjustment(0, "Percentage", 20)).toBe(0); // 0 x 1.2: nothing to raise, as on the server
    expect(resolveAdjustment(0, "Absolute", 0)).toBe(0);
  });
});

describe("adjustmentPreview and parseAdjustInput", () => {
  it("returns the figure or the reason, never both", () => {
    expect(adjustmentPreview(100, "Percentage", 20)).toEqual({ value: 120, error: null });
    const bad = adjustmentPreview(100, "Absolute", null);
    expect(bad.value).toBeNull();
    expect(bad.error).toBeTruthy();
  });

  it("reads typed text, including a typographic minus and blank", () => {
    expect(parseAdjustInput("+20")).toBe(20);
    expect(parseAdjustInput("\u221215")).toBe(-15);
    expect(parseAdjustInput("  ")).toBeNull();
    expect(parseAdjustInput("abc")).toBeNull();
  });
});

describe("new cycle helpers", () => {
  it("names a cycle after its month and year", () => {
    expect(defaultCycleName(new Date(2026, 11, 17))).toBe("December 2026");
  });

  it("checks the date range before it is sent", () => {
    expect(dateRangeProblem("2026-12-01", "2026-12-31")).toBeNull();
    expect(dateRangeProblem("2026-12-01", "2026-12-01")).toBeNull();
    expect(dateRangeProblem("2026-12-31", "2026-12-01")).toMatch(/before/);
    expect(dateRangeProblem("", "2026-12-01")).toBeTruthy();
  });
});

describe("describeCredit", () => {
  it("says which way the debt runs", () => {
    expect(describeCredit(0.4, "kg")).toBe("owed 0.4 kg");
    expect(describeCredit(-0.4, "kg")).toBe("paid ahead 0.4 kg");
  });

  it("calls float dust settled rather than showing 0.000", () => {
    expect(describeCredit(1e-12)).toBe("settled");
    expect(describeCredit(0)).toBe("settled");
  });

  it("trims trailing zeros so the number reads as a quantity", () => {
    expect(describeCredit(5, "g")).toBe("owed 5 g");
    expect(describeCredit(2.5, "g")).toBe("owed 2.5 g");
  });
});

describe("isEditable", () => {
  it("only a draft is edited in place — everything else needs an amendment", () => {
    expect(isEditable("Draft")).toBe(true);
    for (const s of [
      "Submitted",
      "Planner Approved",
      "Rejected",
      "Amendment Requested",
      "Superseded",
    ] as const) {
      expect(isEditable(s)).toBe(false);
    }
  });
});

describe("describeRequirement", () => {
  const base: Requirement = {
    name: "CPR-1",
    farm: "Karen",
    cycle: "CPC-1",
    status: "Draft",
    items: [],
  };

  it("distinguishes an empty draft from a filled one", () => {
    expect(describeRequirement(base)).toBe("nothing added yet");
    expect(
      describeRequirement({
        ...base,
        items: [{ item_code: "A", requested_qty: 1 }],
      }),
    ).toContain("1 chemical");
  });

  it("puts the rejection reason in front of the planner", () => {
    expect(
      describeRequirement({
        ...base,
        status: "Rejected",
        rejection_reason: "too much for the block",
      }),
    ).toBe("rejected: too much for the block");
  });

  it("still explains a rejection with no reason recorded", () => {
    expect(describeRequirement({ ...base, status: "Rejected" })).toContain(
      "amendment",
    );
  });
});

describe("list calls surface failures", () => {
  it("does not swallow a failed read into an empty list", async () => {
    const frappe = await import("./frappe");
    const spy = vi.spyOn(frappe, "call").mockRejectedValue(new Error("boom"));
    const api = await import("./procurement-api");
    await expect(api.listCycles()).rejects.toThrow("boom");
    await expect(api.requirementsFor("C")).rejects.toThrow("boom");
    await expect(api.listAmendments("C")).rejects.toThrow("boom");
    await expect(api.poolStatus()).rejects.toThrow("boom");
    await expect(api.listPoolRequests("incoming")).rejects.toThrow("boom");
    await expect(api.companiesForCycle()).rejects.toThrow("boom");
    spy.mockRestore();
  });
});
