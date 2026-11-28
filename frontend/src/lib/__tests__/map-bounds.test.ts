import { describe, expect, it } from "vitest";
import { FARM_PAN_LIMIT_M, bufferBounds, zoomToFit } from "@/lib/map-bounds";

describe("farm pan limit", () => {
  it("grows the farm's box by 4 km on every side", () => {
    expect(FARM_PAN_LIMIT_M).toBe(4000);
    const [[w, s], [e, n]] = bufferBounds([[34.7948, 1.0574], [34.8308, 1.0755]]);
    const km = (deg: number, lat = 0) => (deg * 111.32 * Math.cos((lat * Math.PI) / 180));
    expect(km(34.7948 - w, 1.066)).toBeCloseTo(4, 2);
    expect(km(e - 34.8308, 1.066)).toBeCloseTo(4, 2);
    expect(km(1.0574 - s)).toBeCloseTo(4, 2);
    expect(km(n - 1.0755)).toBeCloseTo(4, 2);
  });
  it("the lowest zoom fits the buffered box in the view, no further out", () => {
    const b = bufferBounds([[34.7948, 1.0574], [34.8308, 1.0755]]);
    const z = zoomToFit(b, 1200, 700);
    expect(z).toBeGreaterThan(11);
    expect(z).toBeLessThan(13);
    expect(zoomToFit(b, 2400, 1400)).toBeCloseTo(z + 1, 6); // twice the pixels: one zoom more
  });
});
