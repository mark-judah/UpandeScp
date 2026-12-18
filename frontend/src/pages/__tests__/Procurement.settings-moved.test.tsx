/**
 * The general-stores settings live in Settings -> Procurement. The Procurement page
 * no longer hosts them: no settings button, no setup form, and until it is set up it
 * only points to the tab.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/Confirm";

window.SCP = { bootstrap: { roles: ["SCP General Manager"] } } as typeof window.SCP;

const setup = vi.hoisted(() => ({ configured: true }));
vi.mock("@/lib/procurement-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/procurement-api")>()),
  getSetup: async () => ({
    companies: [{
      company: "Karen Roses", configured: setup.configured, single_general_store: 1,
      chemical_general_store: "Chem - KR", fertilizer_general_store: null, cost_center: "Main - KR",
    }],
    can_edit: true, allow_multiple_items: true,
  }),
  companiesForCycle: async () => [],
  listCycles: async () => [],
  getCycle: async () => null,
  procurementFarms: async () => [],
  listPoolRequests: async () => [],
}));

const { Procurement } = await import("@/pages/Procurement");

describe("Procurement page and the store settings", () => {
  it("has no General stores settings button and no setup form once configured", async () => {
    setup.configured = true;
    render(<ConfirmProvider><Procurement initialCrop="Rose" /></ConfirmProvider>);
    await screen.findByRole("button", { name: /New cycle/ });
    expect(screen.queryByRole("button", { name: /General stores settings/ })).toBeNull();
    expect(screen.queryByText(/Do you receive all chemicals/)).toBeNull();
  });

  it("when not set up, points to Settings -> Procurement instead of hosting the form", async () => {
    setup.configured = false;
    render(<ConfirmProvider><Procurement initialCrop="Rose" /></ConfirmProvider>);
    const link = await screen.findByRole("link", { name: /Open Settings/ });
    expect(link).toHaveAttribute("href", "#/rose/settings?tab=procurement");
    expect(screen.queryByText(/Do you receive all chemicals/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Save$/ })).toBeNull();
  });
});
