import { describe, expect, it } from "vitest";
import { SCOUT_PALETTE, deriveScoutColorMap, deriveScoutColors } from "../derive-scouts";
import type { ProcessedData } from "@/lib/scouting-types";

const data = (entries: Record<string, unknown>[]) => ({ entries } as unknown as ProcessedData);

describe("deriveScoutColorMap", () => {
  it("gives each scout on a Hexa farm (triads, no trees) their own palette colour", () => {
    const m = deriveScoutColorMap(data([
      { name: "1", scouts_name: "Ann", triad: "B - Hexa 1 - Triad 1" },
      { name: "2", scouts_name: "Bo", triad: "B - Hexa 2 - Triad 3" },
    ]));
    expect(m.get("Ann")).toBe(SCOUT_PALETTE[0]);
    expect(m.get("Bo")).toBe(SCOUT_PALETTE[1]);
  });
  it("agrees with the per-unit colours (same first-seen order)", () => {
    const d = data([
      { name: "1", scouts_name: "Ann", tree: "T1" },
      { name: "2", scouts_name: "Bo", triad: "B - Hexa 2 - Triad 3" },
    ]);
    const m = deriveScoutColorMap(d);
    const u = deriveScoutColors(d);
    expect(u.get("T1")).toBe(m.get("Ann"));
    expect(u.get("B - Hexa 2 - Triad 3")).toBe(m.get("Bo"));
  });
});
