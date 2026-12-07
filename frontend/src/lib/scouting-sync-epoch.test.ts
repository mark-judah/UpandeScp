import { beforeEach, describe, expect, it, vi } from "vitest";

const meta = new Map<string, unknown>();
const cleared = vi.fn();
let serverEpoch: unknown = "e2";
let calls = 0;

vi.mock("@/lib/idb", async (orig) => ({
  ...(await orig<typeof import("@/lib/idb")>()),
  getMeta: async (k: string) => meta.get(k) ?? null,
  setMeta: async (k: string, v: unknown) => void meta.set(k, v),
  clearAll: async () => {
    cleared();
    meta.clear();
  },
}));
vi.mock("@/lib/frappe", () => ({
  call: async () => {
    calls += 1;
    if (serverEpoch instanceof Error) throw serverEpoch;
    return serverEpoch;
  },
}));

import { ensureDataEpoch, resetDataEpochCheck } from "@/lib/scouting-sync";

describe("ensureDataEpoch", () => {
  beforeEach(() => {
    meta.clear();
    cleared.mockClear();
    calls = 0;
    serverEpoch = "e2";
    resetDataEpochCheck();
  });

  it("drops the saved data when the server stamp changed, and remembers the new one", async () => {
    meta.set("data_epoch", "e1");
    meta.set("loaded_weeks", ["2026-W40"]);
    await ensureDataEpoch();
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(meta.get("data_epoch")).toBe("e2");
    expect(meta.has("loaded_weeks")).toBe(false);
  });

  it("drops data saved before stamps existed", async () => {
    meta.set("loaded_weeks", ["2026-W40"]);
    await ensureDataEpoch();
    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it("keeps the saved data when the stamp matches, and asks the server once per load", async () => {
    meta.set("data_epoch", "e2");
    await Promise.all([ensureDataEpoch(), ensureDataEpoch()]);
    await ensureDataEpoch();
    expect(cleared).not.toHaveBeenCalled();
    expect(calls).toBe(1);
  });

  it("leaves the cache alone when the server cannot be reached or answers oddly", async () => {
    meta.set("data_epoch", "e1");
    serverEpoch = new Error("offline");
    await ensureDataEpoch();
    resetDataEpochCheck();
    serverEpoch = { entries: [] };
    await ensureDataEpoch();
    expect(cleared).not.toHaveBeenCalled();
    expect(meta.get("data_epoch")).toBe("e1");
  });
});
