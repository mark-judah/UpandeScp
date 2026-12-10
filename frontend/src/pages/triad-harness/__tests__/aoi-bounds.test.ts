import { describe, expect, it } from "vitest";
import * as aoi from "../endebess-aoi";

describe("triad harness opening view", () => {
  it("frames the AOI ring itself; there is no fixed centre", () => {
    expect(aoi.aoiBounds([[1, 2], [3, 0], [2, 5]])).toEqual([[1, 0], [3, 5]]);
    expect("ENDEBESS_CENTER" in aoi).toBe(false);
  });
});
