import { describe, expect, it, vi } from "vitest";
import { WARM_MAX_TILES, basemapTileUrls, warmBasemapTiles } from "../warm-basemap";

describe("basemapTileUrls", () => {
  const T = "https://t/{z}/{x}/{y}.pbf";
  const farm: [number, number, number, number] = [34.78, 1.05, 34.84, 1.08]; // ~6.7 x 3.3 km
  it("covers the farm from z12 to the source's max zoom, a handful of tiles", () => {
    const urls = basemapTileUrls(T, farm, 0, 14);
    expect(urls.some((u) => u.startsWith("https://t/12/"))).toBe(true);
    expect(urls.some((u) => u.startsWith("https://t/14/"))).toBe(true);
    expect(urls.some((u) => u.startsWith("https://t/15/"))).toBe(false);
    expect(urls.length).toBeLessThan(40);
  });
  it("stops before passing the cap", () => {
    expect(basemapTileUrls(T, farm, 0, 19).length).toBeLessThanOrEqual(WARM_MAX_TILES);
  });
});

describe("warmBasemapTiles", () => {
  it("fetches only web tiles: a source drawn in the page (custom protocol) is skipped", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      calls.push(u);
      return new Response("");
    }));
    const sources: Record<string, unknown> = {
      base: { type: "vector", tiles: ["https://t/{z}/{x}/{y}.pbf"], maxzoom: 14 },
      hexa: { type: "raster", tiles: ["hexatiles://k/1/{z}/{x}/{y}"], maxzoom: 22 },
    };
    const map = { getStyle: () => ({ sources }), getSource: (id: string) => sources[id] } as never;
    await warmBasemapTiles(map, [34.78, 1.05, 34.84, 1.08]);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((u) => u.startsWith("https://"))).toBe(true);
    vi.unstubAllGlobals();
  });
});
