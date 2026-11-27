import { describe, expect, it } from "vitest";
import {
  buildWalks, columnHeightM, hexaKeyOf, hexaPressure, pinVisits,
  COLUMN_MAX_M, COLUMN_UNIT_M, WALK_GAP_MIN,
} from "../scout-walks";

const t = (h: number, tri = 1, b = "GH1") => `${b} - Hexa ${h} - Triad ${tri}`;
const e = (scout: string, h: number, time: string, day = "2026-11-01", b = "GH1") => ({
  scouts_name: scout, triad: t(h, 1, b), date_of_capture: day, time_of_capture: time,
});

describe("scout-walks", () => {
  it("constants", () => {
    expect([WALK_GAP_MIN, COLUMN_UNIT_M, COLUMN_MAX_M]).toEqual([30, 2, 12]);
  });
  it("hexaKeyOf parses and rejects", () => {
    expect(hexaKeyOf("GH1 - Hexa 3 - Triad 2")).toEqual({ block: "GH1", hexa: 3, key: "GH1|3" });
    expect(hexaKeyOf("To be mapped")).toBeNull();
    expect(hexaKeyOf("")).toBeNull();
  });
  it("skips entries without a usable triad", () => {
    const w = buildWalks([{ scouts_name: "A", triad: null, date_of_capture: "d", time_of_capture: "9:00:00" },
      { scouts_name: "A", triad: "To be mapped", date_of_capture: "d", time_of_capture: "9:01:00" }]);
    expect(w).toEqual([]);
    expect(hexaPressure([{ triad: "x" }], () => 3).size).toBe(0);
    expect(pinVisits([{ scouts_name: "A", triad: "x" }]).size).toBe(0);
  });
  it("sorts 9:05 before 10:00", () => {
    const w = buildWalks([e("A", 2, "10:00:00"), e("A", 1, "9:35:00")]);
    expect(w).toHaveLength(1);
    expect(w[0].keys).toEqual(["GH1|1", "GH1|2"]);
  });
  it("breaks on gaps over 30 minutes", () => {
    const w = buildWalks([e("A", 1, "10:00:00"), e("A", 2, "10:20:00"), e("A", 3, "11:00:00")]);
    expect(w.map((x) => x.keys)).toEqual([["GH1|1", "GH1|2"], ["GH1|3"]]);
  });
  it("splits by day, scout and block", () => {
    expect(buildWalks([e("A", 1, "9:00:00"), e("A", 2, "9:05:00", "2026-11-02")])).toHaveLength(2);
    expect(buildWalks([e("A", 1, "9:00:00"), e("B", 2, "9:05:00")])).toHaveLength(2);
    expect(buildWalks([e("A", 1, "9:00:00"), e("A", 2, "9:05:00", "2026-11-01", "GH2")])).toHaveLength(2);
  });
  it("collapses consecutive repeats only", () => {
    const w = buildWalks([e("A", 1, "9:00:00"), e("A", 1, "9:02:00"), e("A", 2, "9:04:00"), e("A", 1, "9:06:00")]);
    expect(w[0].keys).toEqual(["GH1|1", "GH1|2", "GH1|1"]);
    expect(w[0]).toMatchObject({ scout: "A", block: "GH1", day: "2026-11-01" });
  });
  it("two scouts in one hexa: two walks, both visits", () => {
    const es = [e("A", 1, "9:00:00"), e("B", 1, "9:10:00")];
    expect(buildWalks(es)).toHaveLength(2);
    const v = pinVisits(es).get("GH1|1")!;
    expect(v.map((x) => x.scout).sort()).toEqual(["A", "B"]);
    expect(v[0].stamp).toBe("2026-11-01 09:00:00");
  });
  it("pinVisits keeps every entry of a repeated hexa", () => {
    const es = [e("A", 1, "9:00:00"), e("A", 1, "9:02:00"), e("A", 1, "9:04:00")];
    expect(buildWalks(es)[0].keys).toEqual(["GH1|1"]);
    expect(pinVisits(es).get("GH1|1")!.map((v) => v.stamp)).toEqual([
      "2026-11-01 09:00:00", "2026-11-01 09:02:00", "2026-11-01 09:04:00"]);
  });
  it("pressure counts matches; none matching gives empty, walks unchanged", () => {
    const es = [e("A", 1, "9:00:00"), e("A", 1, "9:01:00"), e("A", 2, "9:02:00")];
    const p = hexaPressure(es, (x) => (x.time_of_capture === "9:02:00" ? 0 : 2));
    expect(p.get("GH1|1")).toBe(4);
    expect(p.has("GH1|2")).toBe(false);
    expect(hexaPressure(es, () => 0).size).toBe(0);
    expect(buildWalks(es)[0].keys).toEqual(["GH1|1", "GH1|2"]);
  });
  it("columnHeightM", () => {
    expect(columnHeightM(0)).toBe(0);
    expect(columnHeightM(1)).toBe(2);
    expect(columnHeightM(4)).toBe(4);
    expect(columnHeightM(100)).toBe(12);
  });
});
