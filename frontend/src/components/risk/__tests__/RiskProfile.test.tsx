import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { RiskProfileCard } from "@/components/risk/RiskProfileCard";
import { RiskScoresDialog, changedScores, cellLabel, nextCell } from "@/components/risk/RiskScoresDialog";
import type { ManualGrid } from "@/lib/risk-api";

const api = vi.hoisted(() => ({
  riskProfiles: vi.fn(),
  riskOptions: vi.fn(),
  riskManualGrid: vi.fn(),
  saveRiskManual: vi.fn(),
  emailRiskReport: vi.fn(),
}));
vi.mock("@/lib/risk-api", async (orig) => ({ ...(await orig<typeof import("@/lib/risk-api")>()), ...api }));

const GRID: ManualGrid = {
  profile: "Rose FCM Risk Profile", farm: "Torongo", year: 2026, week: 42,
  parameters: [
    { code: "doors", label: "Doors status", weight: 7, threshold: 1, hint: "" },
    { code: "roof", label: "Roof", weight: 5, threshold: 1, hint: "" },
  ],
  greenhouses: [
    { name: "Torongo GH 01 - KR", label: "GH 01", values: { doors: null, roof: 0 } },
    { name: "Torongo GH 02 - KR", label: "GH 02", values: { doors: 1, roof: null } },
  ],
};

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.riskProfiles.mockResolvedValue([{ name: "Rose FCM Risk Profile", crop: "Rose", title: "Greenhouse FCM Risk Profiling", manual: [{ code: "doors", label: "Doors", weight: 7 }] }]);
  api.riskOptions.mockResolvedValue({
    farms: [{ farm: "Torongo", company: "Karen Roses" }, { farm: "Karen", company: "Karen Roses" }],
    companies: ["Karen Roses"],
    weeks: [{ year: 2026, week: 50, value: "2026-W50", label: "Week 50, 07 Dec to 13 Dec 2026" }],
    default_week: "2026-W50",
  });
  api.riskManualGrid.mockResolvedValue(GRID);
  api.saveRiskManual.mockResolvedValue({ saved: 1, removed: 0 });
});

describe("manual score helpers", () => {
  it("cycles blank, No, Yes, blank", () => {
    expect(nextCell(null)).toBe(0);
    expect(nextCell(0)).toBe(1);
    expect(nextCell(1)).toBeNull();
    expect([null, 0, 1].map(cellLabel)).toEqual(["\u2013", "No", "Yes"]);
  });

  it("sends only the cells that changed", () => {
    const draft = { "Torongo GH 01 - KR|doors": 1, "Torongo GH 02 - KR|doors": 1, "Torongo GH 01 - KR|roof": null };
    expect(changedScores(GRID, draft)).toEqual([
      { greenhouse: "Torongo GH 01 - KR", parameter: "doors", value: 1 },
      { greenhouse: "Torongo GH 01 - KR", parameter: "roof", value: null },
    ]);
  });
});

describe("RiskScoresDialog", () => {
  it("shows the saved values and saves a changed cell", async () => {
    render(<RiskScoresDialog open onOpenChange={vi.fn()} crop="Rose" farm="Torongo" week="2026-W50" />);
    const grid = await screen.findByTestId("risk-scores-grid");
    expect(within(grid).getByRole("button", { name: "GH 02 Doors status: Yes" })).toBeTruthy();
    expect(within(grid).getByRole("button", { name: "GH 01 Roof: No" })).toBeTruthy();
    expect(screen.getByText("7 pts")).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.click(within(grid).getByRole("button", { name: "GH 01 Doors status: \u2013" }));
    expect(screen.getByText("1 changed")).toBeTruthy();
    await userEvent.click(save);
    await waitFor(() =>
      expect(api.saveRiskManual).toHaveBeenCalledWith("Rose", "Torongo", "2026-W50", [
        { greenhouse: "Torongo GH 01 - KR", parameter: "doors", value: 0 },
      ]),
    );
  });
});

describe("RiskProfileCard", () => {
  it("draws nothing for a crop without a profile", async () => {
    api.riskProfiles.mockResolvedValue([]);
    const { container } = render(<RiskProfileCard crop="Avocado" />);
    await waitFor(() => expect(api.riskProfiles).toHaveBeenCalledWith("Avocado"));
    expect(container.textContent).toBe("");
  });

  it("offers FilterSelect pills, downloads and the scores entry", async () => {
    render(<RiskProfileCard crop="Rose" />);
    await screen.findByText("Greenhouse FCM Risk Profiling");
    // pills, not native controls
    expect(document.querySelector("select, input[type=date]")).toBeNull();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Farm" }).textContent).toContain("Torongo"));
    expect(screen.getByRole("combobox", { name: "Week" }).textContent).toContain("Week 50");
    expect(screen.queryByRole("combobox", { name: "Company" })).toBeNull(); // one company: no pill
    expect((screen.getByRole("button", { name: /Excel/ }) as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /Enter scores/ }));
    await waitFor(() => expect(api.riskManualGrid).toHaveBeenCalledWith("Rose", "Torongo", "2026-W50"));
  });

  it("emails the report to the signed-in user", async () => {
    api.emailRiskReport.mockResolvedValue({ sent: true, to: "me@x.test" });
    render(<RiskProfileCard crop="Rose" />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Farm" }).textContent).toContain("Torongo"));
    await userEvent.click(screen.getByRole("button", { name: /Email me/ }));
    await waitFor(() => expect(api.emailRiskReport).toHaveBeenCalledWith("Rose", "Torongo", "2026-W50"));
  });
});
