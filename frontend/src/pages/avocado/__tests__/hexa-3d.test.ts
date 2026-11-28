import { describe, expect, it } from "vitest";
import { FarmLattice, type LatticeBlock } from "@/lib/field-geo";
import { DEFAULT_EXAGGERATION, RAISED_COLOR, RAISE_BASE_M, buildHexa3d, entryFindings, scoutShade } from "../hexa-3d";

const R = 6378137;
const X0 = ((34.81 * Math.PI) / 180) * R;
const Y0 = Math.log(Math.tan(Math.PI / 4 + (1.06 * Math.PI) / 360)) * R;
const BLOCK: LatticeBlock = { side: 5, aff: [1, 0, X0, 0, 1, Y0], h: [0, 0, 63 | (63 << 6), 0, 1, 63 | (63 << 6)], e: [], x: [], no: [1, 2] };
const field = () => {
  const f = new FarmLattice();
  f.add("A1", BLOCK, "fg-c-0");
  return f;
};
const e = (triad: string, time: string, scout: string, pests: Array<[string, number]> = [], diseases: string[] = []) => ({
  triad,
  scouts_name: scout,
  date_of_capture: "2026-11-20",
  time_of_capture: time,
  pests_scouting_entry: pests.map(([pest, count]) => ({ pest, count })) as never,
  diseases_scouting_entry: diseases.map((disease) => ({ disease })) as never,
});
// drawn ground: 1900 m west, rising 10 m per 0.0001° east (× exaggeration already applied)
const groundAt = (lng: number) => 1900 + (lng - 34.81) * 1e5;
const base = { field: field(), groundAt, scoutColor: (s: string) => (s === "S1" ? "#336699" : "#993366") };

const T = (h: number, t: number) => `A1 - Hexa ${h} - Triad ${t}`;
const props = (r: ReturnType<typeof buildHexa3d>) => r.triads.features.map((f) => (f as { properties: { key: string; top: number; color: string; base: number } }).properties);

describe("scouted area: raised triads", () => {
  it("raises every scouted triad in ONE colour, height from its findings (√), on the terrain", () => {
    const r = buildHexa3d({ ...base, entries: [e(T(1, 1), "08:00", "S1", [["Antestia", 4]]), e(T(2, 3), "08:10", "S2", [["Mealybug", 9]], ["Leaf rust"])] });
    expect(props(r).map((p) => [p.key, p.base, p.top, p.color])).toEqual([
      [T(1, 1), 0, RAISE_BASE_M + 4, RAISED_COLOR],
      [T(2, 3), 0, RAISE_BASE_M + 2 * Math.sqrt(10), RAISED_COLOR],
    ]);
  });
  it("a picked scout: only their triads, in a shade of their colour", () => {
    const r = buildHexa3d({ ...base, scout: "S2", entries: [e(T(1, 1), "08:00", "S1"), e(T(2, 3), "08:10", "S2")] });
    expect(props(r).map((p) => [p.key, p.color])).toEqual([[T(2, 3), scoutShade("#993366")]]);
    expect(scoutShade("#993366")).not.toBe("#993366");
  });
  it("filter that matches nothing: every scouted triad still raised at the base, strings unchanged", () => {
    const entries = [e(T(1, 1), "08:00", "S1", [["Antestia", 9]]), e(T(2, 3), "08:10", "S1")];
    const all = buildHexa3d({ ...base, entries });
    const none = buildHexa3d({ ...base, entries, filter: () => false });
    expect(props(none).map((p) => p.top)).toEqual([RAISE_BASE_M, RAISE_BASE_M]);
    expect(none.strings).toEqual(all.strings);
  });
  it("entries on an unloaded block, with no triad or an unknown one are skipped, never thrown", () => {
    const r = buildHexa3d({ ...base, entries: [e("Z9 - Hexa 1 - Triad 1", "08:00", "S1"), e("", "08:01", "S1"), e(T(77, 1), "08:02", "S1")] });
    expect(r.pins).toEqual([]);
    expect(r.triads.features).toEqual([]);
  });
  it("diseases count 1, pests by their count", () => {
    expect(entryFindings(e(T(1, 1), "08:00", "S1", [["Antestia", 2], ["Mealybug", 1]], ["Leaf rust"])).map((f) => f.count)).toEqual([2, 1, 1]);
  });
});

describe("pins and the path walked", () => {
  it("a pin on each scouted triad, standing on the raised triad above the terrain", () => {
    const r = buildHexa3d({ ...base, entries: [e(T(1, 1), "08:00", "S1", [["Antestia", 4]])] });
    expect(r.pins.map((p) => p.key)).toEqual([T(1, 1)]);
    expect(r.pins[0].topM).toBeCloseTo(groundAt(r.pins[0].lngLat[0]) + RAISE_BASE_M + 4, 6);
    expect(buildHexa3d({ ...base, groundAt: undefined, entries: [e(T(1, 1), "08:00", "S1")] }).pins[0].topM).toBe(RAISE_BASE_M);
  });
  it("the string joins the triads strictly in capture-time order (9:05 before 9:40), repeats collapsed", () => {
    const entries = [e(T(2, 1), "9:40", "S1"), e(T(1, 4), "9:05", "S1"), e(T(1, 4), "9:10", "S1"), e(T(1, 6), "9:20", "S1")];
    const r = buildHexa3d({ ...base, entries });
    expect(r.strings).toEqual([{ color: "#336699", keys: [T(1, 4), T(1, 6), T(2, 1)] }]);
  });
  it("breaks on a gap over 30 minutes and never joins two scouts", () => {
    const entries = [e(T(1, 1), "08:00", "S1"), e(T(1, 2), "08:10", "S1"), e(T(2, 1), "08:50", "S1"), e(T(2, 2), "08:55", "S1"), e(T(1, 3), "08:12", "S2"), e(T(1, 5), "08:14", "S2")];
    const r = buildHexa3d({ ...base, entries });
    expect(r.strings.map((s) => [s.color, s.keys])).toEqual([
      ["#336699", [T(1, 1), T(1, 2)]],
      ["#336699", [T(2, 1), T(2, 2)]],
      ["#993366", [T(1, 3), T(1, 5)]],
    ]);
  });
  it("tooltip info: triangle, visits of both scouts, findings by pest", () => {
    const r = buildHexa3d({ ...base, entries: [e(T(1, 1), "08:00", "S1", [["Antestia", 2]]), e(T(1, 1), "09:00", "S2", [["Antestia", 1]])] });
    const i = r.info.get(T(1, 1))!;
    expect([i.block, i.hexa, i.t]).toEqual(["A1", 1, 1]);
    expect(i.visits.map((v) => v.scout)).toEqual(["S1", "S2"]);
    expect(i.byObs.get("pest|Antestia")?.count).toBe(3);
  });
});

describe("defaults", () => {
  it("defaults to ×1", () => expect(DEFAULT_EXAGGERATION).toBe(1));
});
