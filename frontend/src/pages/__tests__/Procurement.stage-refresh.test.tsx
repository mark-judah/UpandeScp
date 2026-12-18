/**
 * The step box (blockers, Close collecting) must follow a review decision at
 * once. It used to keep "1 requirement is waiting for your review" and a
 * disabled Close collecting until the page was reloaded.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/Confirm";

window.SCP = { bootstrap: { roles: ["SCP General Manager"] } } as typeof window.SCP;

const STEPS = ["collecting", "consolidation", "ordered", "received", "allocated", "transferred", "closed"];
const api = vi.hoisted(() => ({
  approved: false,
  getCycle: vi.fn(),
  reviewRequirement: vi.fn(async () => undefined),
}));
function detail() {
  return {
    name: "CPC-1", cycle_name: "December", company: "Karen Roses", status: "Collecting",
    is_practice: 0, single_general_store: 1, material_request: null, lines: [],
    stage: {
      status: "Collecting",
      steps: STEPS.map((k, i) => ({ key: k, label: k, state: i === 0 ? "current" : "todo" })),
      waiting_on: "Planners, then the General Manager",
      next_action: "Review each farm's requirement, then close collecting.",
      blockers: api.approved ? [] : ["1 requirement is waiting for your review"],
    },
  };
}
vi.mock("@/lib/procurement-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/procurement-api")>()),
  getSetup: async () => ({
    companies: [{ company: "Karen Roses", configured: true, single_general_store: 1, chemical_general_store: "GS - KR", fertilizer_general_store: "GS - KR", cost_center: "Main - KR" }],
    can_edit: true, allow_multiple_items: true,
  }),
  companiesForCycle: async () => [],
  listCycles: async () => [{ name: "CPC-1", cycle_name: "December", status: "Collecting", is_practice: 0 }],
  getCycle: (...a: unknown[]) => api.getCycle(...a),
  procurementFarms: async () => ["Kapkolia"],
  myRequirement: async () => ({ name: "R1", farm: "Kapkolia", cycle: "CPC-1", status: "Submitted", items: [] }),
  requirementsFor: async () => [
    { name: "R1", farm: "Kapkolia", cycle: "CPC-1", status: api.approved ? "Planner Approved" : "Submitted", items: [], total_lines: 2 },
  ],
  listAmendments: async () => [],
  itemBreakdown: async () => ({ farms: ["Kapkolia"], items: [], counted_farms: [], totals: {} }),
  reviewRequirement: async (...a: unknown[]) => {
    await (api.reviewRequirement as (...x: unknown[]) => Promise<unknown>)(...a);
    api.approved = true;
  },
}));

const { Procurement } = await import("@/pages/Procurement");

beforeEach(() => {
  api.approved = false;
  api.getCycle.mockReset();
  api.getCycle.mockImplementation(async () => detail());
});

describe("Procurement step box after a review", () => {
  it("re-reads the stage when the GM approves, so the blocker clears without a reload", async () => {
    render(<ConfirmProvider><Procurement /></ConfirmProvider>);
    const user = userEvent.setup();
    expect(await screen.findAllByText("1 requirement is waiting for your review")).not.toHaveLength(0);
    await user.click(screen.getByRole("tab", { name: "Review" }));
    await user.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.reviewRequirement).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("1 requirement is waiting for your review")).toBeNull());
  });
});
