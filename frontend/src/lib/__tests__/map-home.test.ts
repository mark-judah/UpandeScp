import { describe, expect, it, vi } from "vitest";

async function withPrefetch(map_settings: unknown) {
  vi.resetModules();
  (window as unknown as { SCP: unknown }).SCP = { prefetch: { map_settings } };
  return (await import("@/lib/scouting-api")).mapHomeSync;
}

describe("mapHomeSync", () => {
  it("opens on the only farm's centre, as [lng, lat]", async () => {
    const home = await withPrefetch({ lat: 0, lon: 0, default_zoom: 16, farms: { Mutara: { lat: 0.04, lon: 36.68, zoom: 15 } } });
    expect(home()).toEqual({ center: [36.68, 0.04], zoom: 15 });
  });

  it("prefers the named farm, then the site default", async () => {
    const home = await withPrefetch({
      lat: -1.0, lon: 36.0, default_zoom: 14,
      farms: { A: { lat: 1, lon: 30, zoom: 16 }, B: { lat: 2, lon: 31, zoom: 16 } },
    });
    expect(home("B")).toEqual({ center: [31, 2], zoom: 16 });
    expect(home()).toEqual({ center: [36, -1], zoom: 14 });
  });

  it("knows nothing without coordinates, so the map keeps its own default", async () => {
    const home = await withPrefetch({ lat: 0, lon: 0, default_zoom: 16, farms: {} });
    expect(home()).toBeNull();
  });
});

describe("farmsBoundsSync", () => {
  async function load(map_settings: unknown) {
    vi.resetModules();
    (window as unknown as { SCP: unknown }).SCP = { prefetch: { map_settings } };
    return (await import("@/lib/scouting-api")).farmsBoundsSync;
  }
  it("frames one farm's mapped blocks", async () => {
    const fb = await load({ lat: 0, lon: 0, default_zoom: 16, farms: { E: { lat: 1.06, lon: 34.81, zoom: 15, bounds: [34.79, 1.05, 34.83, 1.07] } } });
    expect(fb(["E"])).toEqual([[34.79, 1.05], [34.83, 1.07]]);
  });
  it("unions several farms and skips those without blocks", async () => {
    const fb = await load({
      lat: 0, lon: 0, default_zoom: 16,
      farms: { A: { lat: 1, lon: 30, zoom: 16, bounds: [30, 1, 30.1, 1.1] }, B: { lat: 2, lon: 31, zoom: 16, bounds: [31, 2, 31.2, 2.2] }, C: { lat: 3, lon: 32, zoom: 16 } },
    });
    expect(fb(["A", "B", "C"])).toEqual([[30, 1], [31.2, 2.2]]);
    expect(fb(["C"])).toBeNull();
    expect(fb([])).toBeNull();
  });
});
