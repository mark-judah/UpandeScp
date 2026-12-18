/**
 * The general store keeper runs only the distribution: the Allocation view and the
 * Transfer button. Requirements, review and the GM's stage actions are not theirs.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/Confirm";

window.SCP = { bootstrap: { roles: ["SCP Chemical Store Keeper"] } } as typeof window.SCP;

const STEPS = ["collecting", "consolidation", "ordered", "received", "allocated", "transferred", "closed"];
vi.mock("@/lib/procurement-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/procurement-api")>()),
  getSetup: async () => ({ companies: [], can_edit: false, allow_multiple_items: true }),
  companiesForCycle: async () => [],
  listCycles: async () => [{ name: "CPC-1", cycle_name: "December", status: "Allocated", is_practice: 0 }],
  getCycle: async () => ({
    name: "CPC-1", cycle_name: "December", company: "Karen Roses", status: "Allocated",
    is_practice: 0, single_general_store: 1, material_request: "MR-1", lines: [], allocations: [],
    can_transfer: 1, keeps_store: 1,
    stage: {
      status: "Allocated",
      steps: STEPS.map((k, i) => ({ key: k, label: k, state: i < 4 ? "done" : i === 4 ? "current" : "todo" })),
      waiting_on: "the general store keeper (or the General Manager)",
      next_action: "Transfer the allocation to the farm stores.",
      blockers: [],
    },
  }),
  procurementFarms: async () => [],
  previewAllocation: async () => ({ lines: [], mode: "Proportional" }),
  listPoolRequests: async () => [],
}));

const { Procurement } = await import("@/pages/Procurement");

describe("Procurement for the store keeper", () => {
  it("shows Allocation with Transfer, and none of the GM's steps or the planners' tabs", async () => {
    render(<ConfirmProvider><Procurement /></ConfirmProvider>);
    expect(await screen.findByRole("button", { name: /Transfer to farm stores/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Allocation" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Requirements" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Review" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Consolidation" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Publish again/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /New cycle/ })).toBeNull();
  });
});
