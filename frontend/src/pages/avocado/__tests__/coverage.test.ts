import { describe, expect, it } from "vitest";
import { COVER_RADIUS_M, coveredTriads } from "../hexa-3d";
import { scopeStats } from "../scope-stats";
import { instanceColors } from "../../maps/ScoutedTriadsLayer";

// a fake lattice: 1 m square cells named "<block> - Hexa <ix> - Triad <iy>"
const LAT0 = 1;
const M_LAT = 1 / 111320;
const M_LNG = 1 / (111320 * Math.cos((LAT0 * Math.PI) / 180));
const pick = (lng: number, lat: number) => {
  const x = Math.floor(lng / M_LNG);
  const y = Math.floor((lat - LAT0) / M_LAT);
  return Math.abs(x) > 200 || Math.abs(y) > 200 ? null : `B - Hexa ${x + 1000} - Triad ${y + 1000}`;
};

describe("coveredTriads", () => {
  it("covers the station and the triads within the inspected radius, not beyond", () => {
    const cov = coveredTriads([["S", [0.5 * M_LNG, LAT0 + 0.5 * M_LAT], "Ann"]], pick, 7.5);
    expect(cov.get("S")).toBe("Ann");
    expect(cov.has(pick(0.5 * M_LNG + 6 * M_LNG, LAT0)!)).toBe(true);
    expect(cov.has(pick(0.5 * M_LNG + 12 * M_LNG, LAT0)!)).toBe(false);
    // roughly the circle's area in 2 m samples: π·7.5² / 2² ≈ 44
    expect(cov.size).toBeGreaterThan(30);
    expect(cov.size).toBeLessThan(60);
  });
  it("the last scout to cover a triad owns it; a station triad keeps its own scout", () => {
    const cov = coveredTriads(
      [
        ["S1", [0, LAT0], "Ann"],
        ["S2", [4 * M_LNG, LAT0], "Bo"],
      ],
      pick,
      7.5,
    );
    expect(cov.get(pick(2 * M_LNG, LAT0)!)).toBe("Bo");
    expect(cov.get("S1")).toBe("Ann");
  });
  it("by default only the triad the scout stood on is lit", () => {
    expect(COVER_RADIUS_M).toBe(0);
    const cov = coveredTriads([["S", [0.5 * M_LNG, LAT0 + 0.5 * M_LAT], "Ann"]], pick);
    expect([...cov]).toEqual([["S", "Ann"]]);
  });
});

describe("scopeStats with coverage", () => {
  it("area visited counts the covered triads in scope; stations stay the station triads", () => {
    const entries = [{ triad: "B - Hexa 1 - Triad 1", block: "B" }];
    const covered = ["B - Hexa 1 - Triad 1", "B - Hexa 1 - Triad 2", "B - Hexa 2 - Triad 1", "C - Hexa 1 - Triad 1"];
    const s = scopeStats(entries, { B: [100, 20], C: [100, 20] }, new Set(["B"]), covered);
    expect(s.areaPct).toBe(3);
    expect(s.stations).toBe(1);
  });
});

describe("instanceColors", () => {
  it("each triad its scout's colour; another scout highlighted pales it", () => {
    const col = (sc: string) => (sc === "Ann" ? "#ff0000" : "#0000ff");
    const a = instanceColors(["Ann", "Bo"], col, null);
    expect(a[0]).toBeGreaterThan(a[2]); // Ann reddish
    expect(a[5]).toBeGreaterThan(a[3]); // Bo bluish
    const h = instanceColors(["Ann", "Bo"], col, "Ann");
    expect(Array.from(h.slice(0, 3))).toEqual(Array.from(a.slice(0, 3)));
    expect(h[3]).toBeGreaterThan(a[3]); // Bo paled toward the paper
  });
});

describe("coverage radius setting", () => {
  it("defaults to triad only, remembers a valid choice, ignores junk", async () => {
    const { loadCoverRadius, saveCoverRadius } = await import("../dev-switches");
    window.localStorage.removeItem("scp.hexa3d.coverRadius");
    expect(loadCoverRadius()).toBe(0);
    saveCoverRadius(7.5);
    expect(loadCoverRadius()).toBe(7.5);
    window.localStorage.setItem("scp.hexa3d.coverRadius", "33");
    expect(loadCoverRadius()).toBe(0);
  });
});
