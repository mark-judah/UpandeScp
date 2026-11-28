import { describe, expect, it } from "vitest";
import { FarmLattice, type LatticeBlock } from "@/lib/field-geo";
import { DEFAULT_EXAGGERATION, buildHexa3d, entryFindings, hexaRing } from "../hexa-3d";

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
const base = { field: field(), groundAt, colorOf: (o: { name: string }) => (o.name === "Antestia" ? "#a00" : "#0a0"), scoutColor: (s: string) => (s === "S1" ? "#111" : "#222") };

describe("hexa 3D model", () => {
  it("filter that matches nothing: no columns, pins at ground, strings unchanged", () => {
    const entries = [e("A1 - Hexa 1 - Triad 1", "08:00", "S1", [["Antestia", 9]]), e("A1 - Hexa 2 - Triad 3", "08:10", "S1")];
    const all = buildHexa3d({ ...base, entries });
    const none = buildHexa3d({ ...base, entries, filter: () => false });
    expect(all.columns.features).toHaveLength(1);
    expect(none.columns.features).toHaveLength(0);
    // pins on the terrain where each hexa is, never lower
    for (const p of none.pins) expect(p.topM).toBeCloseTo(groundAt(p.lngLat[0]), 6);
    expect(none.strings).toEqual(all.strings);
  });
  it("two scouts through one hexa: one pin, two strings in their colours, both visits listed", () => {
    const entries = [
      e("A1 - Hexa 1 - Triad 1", "08:00", "S1"), e("A1 - Hexa 2 - Triad 1", "08:05", "S1"),
      e("A1 - Hexa 2 - Triad 4", "09:00", "S2"), e("A1 - Hexa 1 - Triad 2", "09:04", "S2"),
    ];
    const r = buildHexa3d({ ...base, entries });
    expect(r.pins.map((p) => p.key).sort()).toEqual(["A1|1", "A1|2"]);
    expect(r.strings.map((s) => s.color).sort()).toEqual(["#111", "#222"]);
    expect(r.info.get("A1|1")!.visits.map((v) => v.scout)).toEqual(["S1", "S2"]);
  });
  it("entries on an unloaded block or with no triad are skipped, never thrown", () => {
    const entries = [e("Z9 - Hexa 1 - Triad 1", "08:00", "S1", [["Antestia", 2]]), e("", "08:01", "S1"), e("A1 - Hexa 77 - Triad 1", "08:02", "S1")];
    const r = buildHexa3d({ ...base, entries });
    expect(r.pins).toEqual([]);
    expect(r.columns.features).toEqual([]);
  });
  it("column colour = the dominant matching observation; diseases count 1", () => {
    const ent = e("A1 - Hexa 1 - Triad 1", "08:00", "S1", [["Antestia", 2], ["Mealybug", 1]], ["Leaf rust"]);
    expect(entryFindings(ent).map((f) => f.count)).toEqual([2, 1, 1]);
    const r = buildHexa3d({ ...base, entries: [ent] });
    expect((r.columns.features[0] as { properties: { color: string; count: number } }).properties).toMatchObject({ color: "#a00", count: 4 });
  });
  it("columns stand on the terrain (base 0 above it); a pin tops its column", () => {
    const r = buildHexa3d({ ...base, entries: [e("A1 - Hexa 1 - Triad 1", "08:00", "S1", [["Antestia", 4]])] });
    const col = r.columns.features[0] as { properties: { base: number; top: number } };
    expect(col.properties).toMatchObject({ base: 0, top: 4 });
    expect(r.pins[0].topM).toBeCloseTo(groundAt(r.pins[0].lngLat[0]) + 4, 6);
    expect(buildHexa3d({ ...base, groundAt: undefined, entries: [e("A1 - Hexa 1 - Triad 1", "08:00", "S1", [["Antestia", 4]])] }).pins[0].topM).toBe(4);
  });
  it("a hexa's footprint is its six lattice corners, closed", () => {
    const f = field();
    const ring = hexaRing(f.get("A1")!, 0);
    expect(ring).toHaveLength(7);
    expect(ring[0]).toEqual(ring[6]);
  });
});

describe("defaults", () => {
  it("defaults to ×1", () => expect(DEFAULT_EXAGGERATION).toBe(1));
});
