import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ZeroToleranceSettings } from "@/lib/zero-tolerance-api";

const SETTINGS = (): ZeroToleranceSettings => ({
  crops: [
    {
      crop: "Avocado",
      pests: [
        { row: "pf1", name: "FCM", zero_tolerance: 1 },
        { row: "pf2", name: "Thrips", zero_tolerance: 0 },
      ],
      diseases: [{ row: "df1", name: "Anthracnose", zero_tolerance: 0 }],
    },
  ],
  confirmation_rules: [{ pest: "Mealybugs", enabled: 1, photo_required: 1, lab_required: 1 }],
});

const fetchZT = vi.fn();
const saveZT = vi.fn();
const saveRules = vi.fn();
vi.mock("@/lib/zero-tolerance-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/zero-tolerance-api")>()),
  fetchZeroTolerance: (c?: string) => fetchZT(c),
  saveZeroTolerance: (c: unknown) => saveZT(c),
}));
vi.mock("@/lib/settings-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/settings-api")>()),
  saveTrapPhotoRules: (r: unknown) => saveRules(r),
}));
const show = vi.fn();
vi.mock("@/components/Toast", () => ({ useToast: () => ({ show }) }));

import { ZeroToleranceTab, withFlag } from "@/components/settings/ZeroToleranceTab";
import { changesBetween } from "@/lib/zero-tolerance-api";

beforeEach(() => {
  vi.clearAllMocks();
  fetchZT.mockResolvedValue(SETTINGS());
  saveZT.mockResolvedValue({ ok: true, updated: 1 });
  saveRules.mockResolvedValue({ ok: true });
});

describe("zero tolerance rules", () => {
  it("withFlag switches one row of one crop and nothing else", () => {
    const next = withFlag(SETTINGS().crops, "Avocado", "pest", "pf2", true);
    expect(next[0].pests.map((p) => p.zero_tolerance)).toEqual([1, 1]);
    expect(next[0].diseases[0].zero_tolerance).toBe(0);
  });

  it("changesBetween lists only the rows that differ", () => {
    const saved = SETTINGS().crops;
    expect(changesBetween(saved, saved)).toEqual([]);
    const draft = withFlag(withFlag(saved, "Avocado", "pest", "pf1", false), "Avocado", "disease", "df1", true);
    expect(changesBetween(saved, draft)).toEqual([
      { kind: "pest", row: "pf1", zero_tolerance: 0 },
      { kind: "disease", row: "df1", zero_tolerance: 1 },
    ]);
  });
});

describe("ZeroToleranceTab", () => {
  it("draws the frame at once, then the crop's pests and diseases with their state", async () => {
    render(<ZeroToleranceTab crop="Avocado" trapPests={[]} trapRules={[]} />);
    expect(screen.getByText("Zero tolerance")).toBeInTheDocument();
    expect(document.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(await screen.findByRole("checkbox", { name: "FCM" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Thrips" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Anthracnose" })).not.toBeChecked();
    expect(fetchZT).toHaveBeenCalledWith("Avocado");
  });

  it("saves only what changed", async () => {
    const user = userEvent.setup();
    render(<ZeroToleranceTab crop="Avocado" trapPests={[]} trapRules={[]} />);
    const save = await screen.findByRole("button", { name: /Save zero tolerance/ });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Thrips" }));
    await user.click(save);
    await waitFor(() => expect(saveZT).toHaveBeenCalledWith([{ kind: "pest", row: "pf2", zero_tolerance: 1 }]));
    expect(show).toHaveBeenCalledWith("Zero tolerance saved", "ok");
  });

  it("owns the trap photo rules (moved off General) and saves them on their own", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<ZeroToleranceTab crop="Avocado" trapPests={["FCM"]} trapRules={[]} onTrapRulesSaved={onSaved} />);
    await screen.findByRole("checkbox", { name: "Thrips" });
    // FCM is both a zero-tolerance pest and a trap pest: the trap card's switch is the last.
    await user.click(screen.getAllByRole("checkbox", { name: "FCM" }).at(-1)!);
    await user.click(screen.getByRole("button", { name: /Save trap photo rules/ }));
    await waitFor(() => expect(saveRules).toHaveBeenCalledWith([{ pest: "FCM", photo_required: 1 }]));
    expect(onSaved).toHaveBeenCalledWith([{ pest: "FCM", photo_required: 1 }]);
  });

  it("lists the confirmation rules read-only", async () => {
    render(<ZeroToleranceTab crop="Avocado" trapPests={[]} trapRules={[]} />);
    expect(await screen.findByText("Mealybugs")).toBeInTheDocument();
    expect(screen.getByText(/Photo \+ Lab check/)).toBeInTheDocument();
  });

  it("says so when it cannot load, and retries", async () => {
    fetchZT.mockRejectedValueOnce(new Error("nope"));
    const user = userEvent.setup();
    render(<ZeroToleranceTab crop="Avocado" trapPests={[]} trapRules={[]} />);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("checkbox", { name: "FCM" })).toBeInTheDocument();
  });
});
