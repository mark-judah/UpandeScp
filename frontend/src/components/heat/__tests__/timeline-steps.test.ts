import { describe, expect, it } from "vitest";
import type { ScoutingEntry } from "@/lib/scouting-types";
import {
  bucketByWeek,
  entriesAt,
  isoWeekMonday,
  lastFinishedWeek,
  nearestEnabled,
  nextEnabled,
  place,
  playFrom,
  stepsFromWeeks,
  weeksInRange,
} from "../timeline-steps";

const e = (date: string, block = "A") => ({ date_of_capture: date, block }) as unknown as ScoutingEntry;

describe("weeks of a range", () => {
  it("lists every ISO week touching the range, Monday to Monday, ends included", () => {
    // Wed 2026-10-14 .. Tue 2026-11-03 touches the weeks of Oct 12, 19, 26 and Nov 2
    expect(weeksInRange("2026-10-14", "2026-11-03")).toEqual(["2026-10-12", "2026-10-19", "2026-10-26", "2026-11-02"]);
  });
  it("one week, and a backwards or garbled range", () => {
    expect(weeksInRange("2026-10-12", "2026-10-18")).toEqual(["2026-10-12"]);
    expect(weeksInRange("2026-11-03", "2026-10-14")).toEqual([]);
    expect(weeksInRange("", "2026-10-14")).toEqual([]);
  });
  it("crosses a year end", () => {
    expect(weeksInRange("2026-12-24", "2027-01-05")).toEqual(["2026-12-21", "2026-12-28", "2027-01-04"]);
  });
  it("keeps the newest 120 of a very long range", () => {
    const w = weeksInRange("2020-01-01", "2026-12-31");
    expect(w).toHaveLength(120);
    expect(w[w.length - 1]).toBe("2026-12-28");
  });
  it("reads an ISO-week label back to its Monday", () => {
    expect(isoWeekMonday("2026-W29")).toBe("2026-07-13");
    expect(isoWeekMonday("2026-W01")).toBe("2025-12-29");
    expect(isoWeekMonday("nope")).toBeNull();
  });
});

describe("steps and what each shows", () => {
  const entries = [e("2026-10-13"), e("2026-10-14"), e("2026-10-28"), e("2026-10-29"), e("2026-10-30")];
  const weeks = weeksInRange("2026-10-12", "2026-11-01"); // 12, 19, 26 Oct
  const buckets = bucketByWeek(entries);
  const steps = stepsFromWeeks(weeks, buckets);

  it("a week with no visits keeps its slot, disabled", () => {
    expect(steps.map((s) => s.disabled)).toEqual([false, true, false]);
    expect(steps[2].weight).toBe(1);
    expect(steps[0].weight).toBeCloseTo(2 / 3);
  });
  it("week mode shows that week alone; build-up everything up to it; null the whole window", () => {
    expect(entriesAt(buckets, weeks, 2, "week", entries)).toHaveLength(3);
    expect(entriesAt(buckets, weeks, 2, "build", entries)).toHaveLength(5);
    expect(entriesAt(buckets, weeks, 0, "build", entries)).toHaveLength(2);
    expect(entriesAt(buckets, weeks, 1, "week", entries)).toHaveLength(0);
    expect(entriesAt(buckets, weeks, null, "week", entries)).toBe(entries);
  });
});

describe("stepping", () => {
  const s = (flags: string) => flags.split("").map((c, i) => ({ key: String(i), label: String(i), disabled: c === "x" }));
  it("skips disabled steps both ways and stops at the ends", () => {
    const st = s("oxoxxo");
    expect(nextEnabled(st, 0, 1)).toBe(2);
    expect(nextEnabled(st, 2, 1)).toBe(5);
    expect(nextEnabled(st, 5, 1)).toBeNull();
    expect(nextEnabled(st, 5, -1)).toBe(2);
    expect(nextEnabled(st, null, 1)).toBe(0);
    expect(nextEnabled(st, null, -1)).toBe(5);
  });
  it("a click on a gap lands on the nearest week", () => {
    const st = s("oxxxo");
    expect(nearestEnabled(st, 1)).toBe(0);
    expect(nearestEnabled(st, 3)).toBe(4);
  });
  it("play starts at the first week, continues from the current one, and restarts from the end", () => {
    const st = s("xooo");
    expect(playFrom(st, null)).toBe(1);
    expect(playFrom(st, 2)).toBe(2);
    expect(playFrom(st, 3)).toBe(1);
  });
  it("counts the selectable weeks and the place among them", () => {
    expect(place(s("oxoo"), 2)).toEqual({ n: 3, at: 2 });
    expect(place(s("oxoo"), null)).toEqual({ n: 3, at: 0 });
  });
});

describe("the week a timeline opens on", () => {
  const weeks = ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"];
  const steps = (off: string[] = []) => weeks.map((w) => ({ key: w, label: w, disabled: off.includes(w) }));

  it("is last week, not the week still running", () => {
    expect(lastFinishedWeek(steps(), weeks, "2026-12-10")).toBe(2);
  });

  it("falls back to the latest scouted week before it", () => {
    expect(lastFinishedWeek(steps(["2026-11-30"]), weeks, "2026-12-10")).toBe(1);
  });

  it("is the range's last scouted week when the range ended earlier", () => {
    expect(lastFinishedWeek(steps(["2026-12-07"]), weeks, "2027-03-01")).toBe(2);
  });

  it("is null when nothing was scouted", () => {
    expect(lastFinishedWeek(steps(weeks), weeks, "2026-12-10")).toBeNull();
  });
});
