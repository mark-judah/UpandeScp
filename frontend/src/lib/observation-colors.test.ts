import { describe, expect, it, vi, beforeEach } from "vitest";

const callMock = vi.fn();
vi.mock("./frappe", () => ({ call: (...a: unknown[]) => callMock(...a) }));

import {
  OBS_DEFAULT_COLOR,
  diseaseColor,
  getObservationColors,
  hashColor,
  loadObservationColors,
  pestColor,
} from "./observation-colors";

beforeEach(() => callMock.mockReset());

describe("observation colours", () => {
  it("knows coffee and avocado names without the live map", () => {
    expect(pestColor("Berry Borer", {})).toBe("#831843");
    expect(pestColor("berry moth", {})).toBe("#e11d48");
    expect(diseaseColor("Coffee Leaf Rust", {})).toBe("#ea580c");
  });
  it("never greys a known-but-unlisted name, and is stable", () => {
    const a = pestColor("Some New Bug", {});
    expect(a).not.toBe(OBS_DEFAULT_COLOR);
    expect(pestColor("  some new  bug ", {})).toBe(a);
    expect(hashColor("x", "pest")).toMatch(/^#[0-9a-f]{6}$/);
  });
  it("blank name stays grey; live colour wins", () => {
    expect(pestColor("", {})).toBe(OBS_DEFAULT_COLOR);
    expect(pestColor("Berry Borer", { "Berry Borer": "#123456" })).toBe("#123456");
  });
  it("a failed load is retried, not cached", async () => {
    callMock.mockRejectedValueOnce(new Error("net"));
    await loadObservationColors(true);
    callMock.mockResolvedValueOnce({ pests: { Foo: "#abcdef" }, diseases: {} });
    await loadObservationColors();
    expect(callMock).toHaveBeenCalledTimes(2);
    expect(getObservationColors().pests.Foo).toBe("#abcdef");
  });
});
