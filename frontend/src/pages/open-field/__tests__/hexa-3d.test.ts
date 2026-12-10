import { describe, expect, it } from "vitest";
import { FarmLattice, type LatticeBlock } from "@/lib/field-geo";
import { DEFAULT_EXAGGERATION, PIN_BASE_M, SPREAD_RADIUS_M, buildHexa3d, entryFindings, scoutShade, spreadPaint, stationsOf } from "../hexa-3d";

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
const props = (r: ReturnType<typeof buildHexa3d>) =>
  r.triads.features.map((f) => (f as { properties: { key: string; top: number; color: string; base: number; scout: string } }).properties);
// the fake block's cells are 1 m apart: a station covers every cell within the 7.5 m radius
const near = (r: ReturnType<typeof buildHexa3d>, key: string) => props(r).find((p) => p.key === key);

describe("scouted area: flat, around each station, in the scout's colour", () => {
  it("every covered triad is flat (top 0) and carries the scout who covered it", () => {
    const r = buildHexa3d({ ...base, entries: [e(T(1, 1), "08:00", "S1", [["Antestia", 4]]), e(T(2, 3), "08:10", "S2")] });
    const ps = props(r);
    expect(ps.map((p) => p.key).sort()).toEqual([T(1, 1), T(2, 3)].sort()); // by default: only the triads stood on
    for (const p of ps) expect([p.base, p.top]).toEqual([0, 0]);
    expect(near(r, T(1, 1))?.scout).toBe("S1");
    expect(near(r, T(2, 3))?.scout).toBe("S2");
  });
  it("with a coverage radius the triads around each station light too", () => {
    const r = buildHexa3d({ ...base, radiusM: 7.5, entries: [e(T(1, 1), "08:00", "S1"), e(T(2, 3), "08:10", "S2")] });
    expect(props(r).length).toBeGreaterThan(2);
    expect(near(r, T(1, 1))?.scout).toBe("S1");
  });
  it("a picked scout: only their stations' area", () => {
    const r = buildHexa3d({ ...base, scout: "S2", entries: [e(T(1, 1), "08:00", "S1"), e(T(2, 3), "08:10", "S2")] });
    expect(new Set(props(r).map((p) => p.scout))).toEqual(new Set(["S2"]));
    expect(near(r, T(2, 3))).toBeDefined();
    expect(scoutShade("#993366")).not.toBe("#993366");
  });
  it("a filter that matches nothing keeps the scouted area and the strings", () => {
    const entries = [e(T(1, 1), "08:00", "S1", [["Antestia", 9]]), e(T(2, 3), "08:10", "S1")];
    const all = buildHexa3d({ ...base, entries });
    const none = buildHexa3d({ ...base, entries, filter: () => false });
    expect(props(none).map((p) => p.key)).toEqual(props(all).map((p) => p.key));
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
  it("a pin on each station's triad, standing on the flat scouted area", () => {
    const r = buildHexa3d({ ...base, entries: [e(T(1, 1), "08:00", "S1", [["Antestia", 4]])] });
    expect(r.pins.map((p) => p.key)).toEqual([T(1, 1)]);
    expect(r.pins[0].topM).toBeCloseTo(groundAt(r.pins[0].lngLat[0]) + PIN_BASE_M, 6);
    expect(buildHexa3d({ ...base, groundAt: undefined, entries: [e(T(1, 1), "08:00", "S1")] }).pins[0].topM).toBe(PIN_BASE_M);
  });
  it("the string joins the triads strictly in capture-time order (9:05 before 9:40), repeats collapsed", () => {
    const entries = [e(T(2, 1), "9:40", "S1"), e(T(1, 4), "9:05", "S1"), e(T(1, 4), "9:10", "S1"), e(T(1, 6), "9:20", "S1")];
    const r = buildHexa3d({ ...base, entries });
    // with each station's time after the walk's start (the marker replays them)
    expect(r.strings).toEqual([{ color: "#336699", keys: [T(1, 4), T(1, 6), T(2, 1)], secs: [0, 900, 2100] }]);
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


describe("paint by finding, spilled onto the triads around a station", () => {
  const RED = "#dc2626";
  const AMBER = "#e9a23b";
  const pick = (lng: number, lat: number) => field().pick(lng, lat);
  const st = (name: string) => stationsOf([e(name, "08:00", "S1")], field())[0];

  it("a station's ring of neighbours (edge and corner) takes a lighter shade of its colour", () => {
    const out = spreadPaint([st(T(1, 1))], () => ({ color: RED, rank: 2 }), pick, SPREAD_RADIUS_M);
    expect(out.get(T(1, 1))).toEqual({ color: RED, rank: 2, own: true });
    const nb = [...out].filter(([k]) => k !== T(1, 1));
    // 3 edge neighbours + the triads around its corners: at least the edge ring and then some
    expect(nb.length).toBeGreaterThanOrEqual(6);
    for (const [, p] of nb) {
      expect(p.own).toBe(false);
      expect(p.color).toBe(scoutShade(RED, 0.5));
    }
  });
  it("the more severe station wins where two spills overlap, whatever the order; a station keeps its own", () => {
    const a = st(T(1, 1));
    const b = st(T(1, 2)); // next to a
    const paint = (n: string) => (n === a[0] ? { color: AMBER, rank: 1 } : { color: RED, rank: 3 });
    for (const order of [[a, b], [b, a]]) {
      const out = spreadPaint(order, paint, pick, SPREAD_RADIUS_M);
      expect(out.get(a[0])).toEqual({ color: AMBER, rank: 1, own: true });
      expect(out.get(b[0])).toEqual({ color: RED, rank: 3, own: true });
      const shared = [...out].filter(([k, p]) => !p.own && k !== a[0] && k !== b[0]);
      const lightRed = scoutShade(RED, 0.5);
      // everything within reach of the severe station is its colour, never the milder one's
      const nearB = spreadPaint([b], paint, pick, SPREAD_RADIUS_M);
      for (const [k] of nearB) if (k !== a[0] && k !== b[0]) expect(out.get(k)?.color).toBe(lightRed);
      expect(shared.length).toBeGreaterThan(0);
    }
  });
  it("spreadM 0 paints only the stations", () => {
    const out = spreadPaint([st(T(1, 1))], () => ({ color: RED, rank: 1 }), pick, 0);
    expect([...out.keys()]).toEqual([T(1, 1)]);
  });
  it("buildHexa3d with paint: items carry colours, ink pins, and the scout never decides the colour", () => {
    const r = buildHexa3d({
      ...base,
      entries: [e(T(1, 1), "08:00", "S1", [["Antestia", 4]]), e(T(1, 4), "08:10", "S2")],
      paint: { of: (t) => (t === T(1, 1) ? { color: RED, rank: 2 } : { color: "#7c8b6a", rank: 0 }), spreadM: 5, pinColor: "#222" },
    });
    const ps = props(r) as Array<{ key: string; scout: string }>;
    expect(ps.find((p) => p.key === T(1, 1))?.scout).toBe(RED);
    expect(ps.find((p) => p.key === T(1, 4))?.scout).toBe("#7c8b6a");
    expect(ps.length).toBeGreaterThan(2);
    expect(r.pins.every((p) => p.color === "#222")).toBe(true);
  });
  it("spreading thousands of stations stays quick enough for a farm", () => {
    const f = field();
    const sts: [string, [number, number], string][] = [];
    for (let h = 1; h <= 2; h++) for (let t = 1; t <= 6; t++) sts.push(...stationsOf([e(T(h, t), "08:00", "S1")], f));
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) spreadPaint(sts, () => ({ color: RED, rank: 1 }), (lng, lat) => f.pick(lng, lat));
    const per = (performance.now() - t0) / 100 / sts.length;
    console.log("spread ms per station", per.toFixed(3));
    expect(per).toBeLessThan(5);
  });
});
