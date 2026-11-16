import { describe, expect, it } from "vitest";
import { blendFrames, easeInOutCubic, isoWeekNo, sliceByWeek, weekLabel, weekStartOf } from "./heat-weeks";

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

  it("eases in and out", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(0.5)).toBe(0.5);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.1)).toBeLessThan(0.1);
  });

  it("fades a patch in place instead of through black", () => {
    const a = new Uint8ClampedArray([0, 0, 0, 0, 10, 20, 30, 200]);
    const b = new Uint8ClampedArray([200, 100, 50, 255, 30, 40, 50, 100]);
    const out = new Uint8ClampedArray(8);
    blendFrames(a, b, 0.5, out);
    expect([...out.slice(0, 4)]).toEqual([200, 100, 50, 128]);
    expect([...out.slice(4)]).toEqual([20, 30, 40, 150]);
  });
});
