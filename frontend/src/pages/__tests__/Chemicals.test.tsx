import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  reviewUnusedProducts: vi.fn(),
  applyRetireUnusedProducts: vi.fn(),
  fetchRetiredProducts: vi.fn(),
  restoreProducts: vi.fn(),
}));

vi.mock("@/lib/settings-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/settings-api")>()),
  ...api,
}));
vi.mock("@/components/settings/ChemicalsTab", () => ({
  ChemicalsTab: ({ reloadKey }: { reloadKey?: number }) => <div data-testid="tab">tab {reloadKey}</div>,
}));

import { Chemicals } from "@/pages/Chemicals";
import { redirectLegacyChemicalsTab } from "@/pages/Settings";

const review = {
  days: 365, cutoff: "2025-12-03", dry_run: true, total_active: 10, to_retire: 2, retired: 0,
  by_type: { Chemical: 1, Foliar: 1 },
  kept: { used: 6, open_plan: 1, recent: 1, in_stock: 0 },
  items: [
    { item: "C-1", item_name: "Old Chem", type: "Chemical", last_used: "2024-01-02", last_used_farm: "Karen",
      farms_used: {}, plans: 1, stock: 0, reason: "Not sprayed in 365 days (last sprayed 2024-01-02)" },
    { item: "F-1", item_name: "Lone Foliar", type: "Foliar", last_used: null, last_used_farm: null,
      farms_used: {}, plans: 0, stock: 0, reason: "Foliar never included in any plan" },
  ],
};

describe("Chemicals page", () => {
  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset());
    api.reviewUnusedProducts.mockResolvedValue(review);
    api.applyRetireUnusedProducts.mockResolvedValue({ ...review, dry_run: false, retired: 2, items: [] });
    api.fetchRetiredProducts.mockResolvedValue([
      { item: "C-9", item_name: "Gone Chem", type: "Chemical", retired_on: "2026-12-03", reason: "x" },
    ]);
    api.restoreProducts.mockResolvedValue({ restored: 1 });
  });
  afterEach(() => vi.clearAllMocks());

  it("shows the catalogue and opens the dry-run review with counts and reasons", async () => {
    render(<Chemicals initialCrop="rose" />);
    expect(screen.getByTestId("tab")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Review unused products"));
    expect(await screen.findByText("Old Chem")).toBeInTheDocument();
    expect(screen.getByText("Foliar never included in any plan")).toBeInTheDocument();
    expect(screen.getByText(/2 of 10 to retire \(1 chemicals, 1 foliars\)/)).toBeInTheDocument();
    expect(api.reviewUnusedProducts).toHaveBeenCalledWith(365);
    expect(api.applyRetireUnusedProducts).not.toHaveBeenCalled();
  });

  it("applies only on the button, then reloads the catalogue", async () => {
    render(<Chemicals initialCrop="rose" />);
    fireEvent.click(screen.getByText("Review unused products"));
    await screen.findByText("Old Chem");
    fireEvent.click(screen.getByText("Retire 2"));
    await waitFor(() => expect(api.applyRetireUnusedProducts).toHaveBeenCalledWith(365));
    await waitFor(() => expect(screen.getByTestId("tab").textContent).toContain("tab 1"));
  });

  it("restores a retired product from the Retired tab", async () => {
    render(<Chemicals initialCrop="rose" />);
    fireEvent.click(screen.getByText("Review unused products"));
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Retired" }), { button: 0 });
    expect(await screen.findByText("Gone Chem")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Restore"));
    await waitFor(() => expect(api.restoreProducts).toHaveBeenCalledWith(["C-9"]));
    await waitFor(() => expect(screen.queryByText("Gone Chem")).toBeNull());
  });
});

describe("old Settings ?tab=chemicals link", () => {
  it("is sent to the Chemicals page under the same crop", () => {
    const replace = vi.fn();
    const loc = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...loc, hash: "#/avocado/settings?tab=chemicals", replace },
    });
    expect(redirectLegacyChemicalsTab()).toBe(true);
    expect(replace).toHaveBeenCalledWith("#/avocado/chemicals");
    Object.defineProperty(window, "location", { configurable: true, value: loc });
  });

  it("leaves other tabs alone", () => {
    const loc = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...loc, hash: "#/rose/settings?tab=farms", replace: vi.fn() },
    });
    expect(redirectLegacyChemicalsTab()).toBe(false);
    Object.defineProperty(window, "location", { configurable: true, value: loc });
  });
});
