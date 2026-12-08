/** Editing a draft: it opens with the approver's note, saves through update_draft_plan
 *  with the plan as the form holds it, and will not save while the form has problems. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const updateDraftPlan = vi.fn();
let problems: string[] = [];

vi.mock("@/lib/spray-plan-creator-api", () => ({
  fetchDraftPlan: vi.fn(async () => ({
    name: "WO-1", place_kind: "block", crop: "Avocado", farm: "Farm A", bom_no: "BOM-PLAN-1",
    custom_greenhouse: "PH2-AV19B1", custom_classification: "Curative", custom_spray_type: "Full",
    custom_scope: "Whole Block", custom_area: 3, custom_water_volume: 0, custom_targets: ["Thrips"],
    custom_scheduled_application_time: "2026-12-20 07:00:00",
    chemicals: [{ item_code: "AREA-1", application_rate: 6, rate_basis: "Hectarage", source_warehouse: "Store" }],
    custom_spray_plan_team_members: [],
  })),
  fetchCreatorBootstrap: vi.fn(async () => ({
    spray_teams: [], kits: [], tank_mixes: [], pest_catalog: [{ name: "Mites" }], disease_catalog: [],
    farm_stores: {}, rate_limits: {}, scope: { farms: ["Farm A"] },
  })),
  updateDraftPlan: (...a: unknown[]) => updateDraftPlan(...a),
}));
vi.mock("@/lib/spray-rates", async (orig) => ({
  ...(await orig<object>()),
  fetchSprayProductRates: vi.fn(async () => ({})),
}));
vi.mock("@/components/spray-plan/plan-form/SprayPlanForm", () => ({
  SprayPlanForm: (p: { targetsSlot?: React.ReactNode; boms: { name: string }[] }) => (
    <div data-testid="plan-form">
      {p.boms.map((b) => <span key={b.name}>{b.name}</span>)}
      {p.targetsSlot}
    </div>
  ),
}));
vi.mock("@/components/spray-plan/plan-form/useSprayPlanForm", async (orig) => ({
  ...(await orig<object>()),
  useSprayPlanForm: () => ({ problems, setTargets: vi.fn() }),
}));

const { EditDraftDialog } = await import("@/components/spray-plan/EditDraftDialog");

const sentBack = { note: "Use the lower rate.", by: "fm@x.com", by_name: "Farm Manager", on: "2026-12-08 10:15:00" };

describe("EditDraftDialog", () => {
  beforeEach(() => {
    problems = [];
    updateDraftPlan.mockReset().mockResolvedValue({ work_order: "WO-1", warnings: ["Crew member on leave."] });
  });

  it("shows the note, opens on the plan's own mix, and saves the plan back", async () => {
    const onSaved = vi.fn();
    const onToast = vi.fn(() => 0);
    const added = vi.fn();
    window.addEventListener("spray-plan:draft-added", added);
    render(<EditDraftDialog name="WO-1" sentBack={sentBack} onClose={() => {}} onSaved={onSaved} onToast={onToast} />);

    expect(screen.getByTestId("edit-sent-back-note")).toHaveTextContent("Use the lower rate.");
    expect(await screen.findByText("BOM-PLAN-1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Thrips" })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [name, payload] = updateDraftPlan.mock.calls[0];
    expect(name).toBe("WO-1");
    expect(payload.chemicals[0]).toMatchObject({ item_code: "AREA-1", application_rate: 6, rate_basis: "Hectarage" });
    expect(payload.production_item).toBe("BOM-PLAN-1");
    expect(onToast).toHaveBeenCalledWith("warn", "Crew member on leave.", 8000);
    expect(added).toHaveBeenCalled();
  });

  it("does not save while the form has problems, and lists them", async () => {
    problems = ["Pick a spray team."];
    render(<EditDraftDialog name="WO-1" onClose={() => {}} onSaved={() => {}} onToast={() => 0} />);
    await userEvent.click(await screen.findByTestId("save-draft"));
    expect(screen.getByTestId("edit-problems")).toHaveTextContent("Pick a spray team.");
    expect(updateDraftPlan).not.toHaveBeenCalled();
  });
});
