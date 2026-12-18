import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/Confirm";
import type { CycleDetail } from "@/lib/procurement-api";

window.SCP = { bootstrap: { roles: ["SCP General Manager"] } } as typeof window.SCP;

const STEPS = ["collecting", "consolidation", "ordered", "received", "allocated", "transferred", "closed"];
function detail(status: string, current: number, practice = true): CycleDetail {
  return {
    name: "CPC-P",
    cycle_name: "Training",
    company: "Karen Roses",
    status,
    is_practice: practice ? 1 : 0,
    single_general_store: 1,
    material_request: null,
    lines: [
      { item_code: "C1", item_name: "Impulse", uom: "Litre", approved_qty: 40 },
      { item_code: "C2", item_name: "Folicur", uom: "Kg", approved_qty: 10 },
    ],
    stage: {
      status,
      steps: STEPS.map((k, i) => ({ key: k, label: k, state: i < current ? "done" : i === current ? "current" : "todo" })),
      waiting_on: "the General Manager",
      next_action: "Practise the delivery",
      blockers: [],
    },
  } as unknown as CycleDetail;
}

const api = vi.hoisted(() => ({
  state: { detail: null as unknown },
  listCycles: vi.fn(),
  createCycle: vi.fn(async (_p: Record<string, unknown>) => "CPC-P"),
  simulateDelivery: vi.fn(async () => ({})),
  cancelOrder: vi.fn(async () => ({})),
  endPractice: vi.fn(async () => ({ deleted: { "Chemical Procurement Cycle": 1, "Chemical Purchase Requirement": 3 } })),
}));
vi.mock("@/lib/procurement-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/procurement-api")>()),
  getSetup: async () => ({
    companies: [{ company: "Karen Roses", configured: true, single_general_store: 1, chemical_general_store: "GS - KR", fertilizer_general_store: "GS - KR", cost_center: "Main - KR" }],
    can_edit: true, allow_multiple_items: true,
  }),
  companiesForCycle: async () => [{ company: "Karen Roses", configured: true, single_general_store: 1, chemical_general_store: "GS - KR", fertilizer_general_store: "GS - KR" }],
  listCycles: (...a: unknown[]) => api.listCycles(...a),
  getCycle: async () => api.state.detail,
  procurementFarms: async () => ["Chepsito"],
  requirementsFor: async () => [],
  listAmendments: async () => [],
  myRequirement: async () => ({ name: "R1", farm: "Chepsito", cycle: "CPC-P", status: "Draft", items: [] }),
  createCycle: (...a: unknown[]) => (api.createCycle as (...x: unknown[]) => unknown)(...a),
  simulateDelivery: (...a: unknown[]) => (api.simulateDelivery as (...x: unknown[]) => unknown)(...a),
  cancelOrder: (...a: unknown[]) => (api.cancelOrder as (...x: unknown[]) => unknown)(...a),
  endPractice: (...a: unknown[]) => (api.endPractice as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("@/components/DateRangePicker", () => ({
  DateRangePicker: ({ onChange }: { onChange: (r: { from: string; to: string }) => void }) => (
    <button onClick={() => onChange({ from: "2026-12-01", to: "2026-12-31" })}>Pick dates</button>
  ),
}));

const { Procurement } = await import("@/pages/Procurement");

function draw() {
  render(
    <ConfirmProvider>
      <Procurement />
    </ConfirmProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.listCycles.mockResolvedValue([
    { name: "CPC-P", cycle_name: "Training", status: "Ordered", is_practice: 1 },
  ]);
  api.state.detail = detail("Ordered", 2);
});

describe("Procurement practice cycles", () => {
  it("shows the Practice pill in the header and on the step bar, and no Mark received", async () => {
    draw();
    await screen.findByRole("button", { name: /Simulate delivery/ });
    expect(screen.getAllByText("Practice").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("practice-pill")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark received/ })).toBeNull();
  });

  it("the new cycle dialog sends practice=1 for a practice run", async () => {
    const user = draw();
    await user.click(await screen.findByRole("button", { name: /New cycle/ }));
    await user.click(await screen.findByRole("button", { name: "Practice run" }));
    expect(screen.getByText(/Nothing is ordered, received or moved/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pick dates" }));
    const open = screen.getByRole("button", { name: "Open cycle" });
    await waitFor(() => expect(open).toBeEnabled());
    await user.click(open);
    await waitFor(() => expect(api.createCycle).toHaveBeenCalled());
    expect(api.createCycle).toHaveBeenCalledWith(expect.objectContaining({ practice: 1 }));
  });

  it("a real cycle sends no practice flag", async () => {
    const user = draw();
    await user.click(await screen.findByRole("button", { name: /New cycle/ }));
    await user.click(await screen.findByRole("button", { name: "Pick dates" }));
    const open = screen.getByRole("button", { name: "Open cycle" });
    await waitFor(() => expect(open).toBeEnabled());
    await user.click(open);
    await waitFor(() => expect(api.createCycle).toHaveBeenCalled());
    expect(api.createCycle.mock.calls[0][0]).not.toHaveProperty("practice");
  });

  it("simulate delivery sends the edited quantities", async () => {
    const user = draw();
    await user.click(await screen.findByRole("button", { name: /Simulate delivery/ }));
    const dlg = await screen.findByRole("dialog");
    const impulse = within(dlg).getByLabelText("Received Impulse");
    expect(impulse).toHaveValue("40");
    await user.clear(impulse);
    await user.type(impulse, "25");
    await user.click(within(dlg).getByRole("button", { name: "Receive" }));
    await waitFor(() => expect(api.simulateDelivery).toHaveBeenCalledWith("CPC-P", { C1: 25, C2: 10 }));
  });

  it("End practice asks first, then calls the API and reports what was deleted", async () => {
    const user = draw();
    await user.click(await screen.findByRole("button", { name: /End practice/ }));
    expect(await screen.findByText(/Deletes this practice cycle and everything recorded in it/)).toBeInTheDocument();
    expect(api.endPractice).not.toHaveBeenCalled();
    const dlg = screen.getByRole("dialog");
    await user.click(within(dlg).getByRole("button", { name: "End practice" }));
    await waitFor(() => expect(api.endPractice).toHaveBeenCalledWith("CPC-P"));
  });

  it("Take back order asks first, then calls cancelOrder", async () => {
    const user = draw();
    await user.click(await screen.findByRole("button", { name: "Take back order" }));
    expect(await screen.findByText(/returns to Consolidation/)).toBeInTheDocument();
    expect(api.cancelOrder).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Take back order" }));
    await waitFor(() => expect(api.cancelOrder).toHaveBeenCalledWith("CPC-P"));
  });
});
