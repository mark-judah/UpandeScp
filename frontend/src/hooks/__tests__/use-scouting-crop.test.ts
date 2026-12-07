import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getMissingWeeks = vi.fn();
const refreshRecentWeeks = vi.fn();
const readEntries = vi.fn();
vi.mock("@/lib/scouting-sync", () => ({
  getMissingWeeks: (...a: unknown[]) => getMissingWeeks(...a),
  hydrateRange: vi.fn(),
  invalidateMonth: vi.fn(),
  primeAndDelta: vi.fn().mockResolvedValue(undefined),
  readEntries: (...a: unknown[]) => readEntries(...a),
  refreshRecentWeeks: (...a: unknown[]) => refreshRecentWeeks(...a),
}));
vi.mock("@/hooks/use-realtime", () => ({ useRealtime: vi.fn() }));

import { cropSlices, useScouting } from "@/hooks/use-scouting";

beforeEach(() => {
  getMissingWeeks.mockReset().mockResolvedValue([]);
  refreshRecentWeeks.mockReset().mockResolvedValue(false);
  readEntries.mockReset().mockResolvedValue([]);
});

describe("useScouting crop scoping", () => {
  it("fetches the Rose slice from the server instead of the all-crop one", async () => {
    renderHook(() => useScouting({ from: "2026-09-01", to: "2026-09-07", crop: "Rose" }));
    await waitFor(() => expect(getMissingWeeks).toHaveBeenCalled());
    expect(getMissingWeeks).toHaveBeenCalledWith("2026-09-01", "2026-09-07", "Rose", undefined);
  });

  it("keeps the all-crop path when no crop is given", async () => {
    renderHook(() => useScouting({ from: "2026-09-01", to: "2026-09-07" }));
    await waitFor(() => expect(getMissingWeeks).toHaveBeenCalled());
    expect(getMissingWeeks).toHaveBeenCalledWith("2026-09-01", "2026-09-07", undefined, undefined);
  });
});

describe("a crop group's selection", () => {
  it("reads each crop as its own slice", () => {
    expect(cropSlices("Onion", ["Onion", "Potato", "Onion"])).toEqual(["Onion", "Potato"]);
    expect(cropSlices("Onion", ["Potato"])).toEqual(["Potato"]);
    expect(cropSlices("Onion", [])).toEqual(["Onion"]);
    expect(cropSlices(undefined, undefined)).toEqual([undefined]);
  });

  it("fetches and reads every crop of the selection", async () => {
    renderHook(() =>
      useScouting({ from: "2026-09-01", to: "2026-09-07", crop: "Onion", crops: ["Onion", "Potato"] }),
    );
    await waitFor(() => expect(getMissingWeeks).toHaveBeenCalledTimes(2));
    expect(getMissingWeeks).toHaveBeenCalledWith("2026-09-01", "2026-09-07", "Onion", undefined);
    expect(getMissingWeeks).toHaveBeenCalledWith("2026-09-01", "2026-09-07", "Potato", undefined);
    await waitFor(() => expect(readEntries).toHaveBeenCalledWith("2026-09-01", "2026-09-07", expect.objectContaining({ crop: "Potato" })));
    expect(readEntries).toHaveBeenCalledWith("2026-09-01", "2026-09-07", expect.objectContaining({ crop: "Onion" }));
  });
});
