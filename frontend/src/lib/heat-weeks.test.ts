import { describe, expect, it } from "vitest";
import { isoWeekNo, sliceByWeek, weekLabel, weekStartOf } from "./heat-weeks";

describe("heat-weeks", () => {
  it("puts a date in its Monday-start ISO week", () => {
    expect(weekStartOf("2026-11-16")).toBe("2026-11-16"); // Monday
    expect(weekStartOf("2026-11-22 17:00:00")).toBe("2026-11-16"); // Sunday
    expect(weekStartOf("2026-01-01")).toBe("2025-12-29");
    expect(weekStartOf("")).toBeNull();
  });

  it("numbers ISO weeks", () => {
    expect(isoWeekNo("2026-11-16")).toBe(47);
    expect(isoWeekNo("2025-12-29")).toBe(1);
    expect(weekLabel("2026-10-26")).toBe("Wk 44 · 26 Oct – 1 Nov");
  });

  it("slices by week, oldest first, skipping undated entries", () => {
    const e = (d: string) => ({ date_of_capture: d }) as any;
    const w = sliceByWeek([e("2026-11-10"), e("2026-11-03"), e("2026-11-11"), e("")]);
    expect(w.map((x) => [x.start, x.entries.length])).toEqual([
      ["2026-11-02", 1],
      ["2026-11-09", 2],
    ]);
  });
});
