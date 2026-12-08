/**
 * The open-field plan form's quick-create and chemical flows: a farm with no spray team,
 * kit or tank mix is not stuck (the "+" buttons and New tank mix make them inline), and
 * chemicals can be added and removed freely — the same shared form the roses plan uses.
 */
import { useState } from "react";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});

const api = vi.hoisted(() => ({
  fetchBomDetails: vi.fn(),
  getItemAvailability: vi.fn(),
  fetchChemicalBalances: vi.fn(),
  searchChemicalItems: vi.fn(),
  createBom: vi.fn(),
  createSprayTeam: vi.fn(),
  searchEmployees: vi.fn(),
  createSprayKit: vi.fn(),
  fetchKitWarehouseOptions: vi.fn(),
}));
vi.mock("@/lib/scouting-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/scouting-api")>()),
  fetchBomDetails: api.fetchBomDetails,
  getItemAvailability: api.getItemAvailability,
  fetchChemicalBalances: api.fetchChemicalBalances,
  searchChemicalItems: api.searchChemicalItems,
  createBom: api.createBom,
}));
vi.mock("@/lib/teams-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/teams-api")>()),
  createSprayTeam: api.createSprayTeam,
  searchEmployees: api.searchEmployees,
  fetchSprayTeams: vi.fn().mockResolvedValue([]),
  fetchMemberLeave: vi.fn().mockResolvedValue({ from_date: "2026-10-30", to_date: "2026-11-13", members: {} }),
}));
vi.mock("@/lib/spray-plan-creator-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/spray-plan-creator-api")>()),
  createSprayKit: api.createSprayKit,
  fetchKitWarehouseOptions: api.fetchKitWarehouseOptions,
}));
vi.mock("@/lib/schedule-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/schedule-api")>()),
  fetchCrewAvailability: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/spray-rates", async (orig) => ({
  ...(await orig<typeof import("@/lib/spray-rates")>()),
  fetchSprayProductRates: vi.fn().mockResolvedValue({}),
  fetchRateBasisDefault: vi.fn().mockResolvedValue({ basis: "Hectarage", source: "rule", place_kind: "block" }),
}));
vi.mock("@/lib/spray-compliance-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/spray-compliance-api")>()),
  eligibleProducts: vi.fn().mockResolvedValue([]),
  suggestProducts: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/components/spray-plan/SuggestedProducts", () => ({
  SuggestedProductsCard: () => null,
  SuggestedPill: () => null,
}));
vi.mock("@/components/BomPicker", () => ({
  BomPicker: (p: { boms: { name: string; item_name?: string | null }[]; value: string; onValueChange: (v: string) => void }) => (
    <div data-testid="bom-picker">
      <span data-testid="bom-value">{p.value}</span>
      <span data-testid="bom-options">{p.boms.map((b) => b.name).join(",")}</span>
    </div>
  ),
}));

import { BlockPlanPanel } from "@/components/spray-plan/BlockPlanPanel";
import { resetCreatedResources } from "@/components/spray-plan/plan-form/created-resources";
import { emptyPlan, type BlockPlan, type OpenFieldBlock } from "@/lib/open-field";

const blk = (n: string): OpenFieldBlock => ({
  name: `${n} - MUT`, label: n, farm: "Mutara", crop: "Avocado", crop_label: "Avocado", area_ha: 2, cost_center: `${n} - MUT`,
});

const EMPTY_BOOT: any = {
  scope: { farms: ["Mutara"], allowed_warehouses: [] },
  spray_teams: [],
  kits: [],
  tank_mixes: [],
  farm_stores: { Mutara: { chemical_store: "Chemical Store - MUT", fertilizer_store: null } },
  pest_catalog: [{ name: "Thrips" }],
  disease_catalog: [],
};

const ITEMS = [
  { item_code: "X", item_name: "Xchem", stock_uom: "Litre" },
  { item_code: "Y", item_name: "Ychem", stock_uom: "Litre" },
];

let plansNow: Record<string, BlockPlan> = {};

function Live({ names, boot }: { names: string[]; boot: any }) {
  const blocks = names.map(blk);
  const [plans, setPlans] = useState<Record<string, BlockPlan>>(
    Object.fromEntries(blocks.map((b) => [b.name, { ...emptyPlan(), classification: "Curative" as const, water: "1000" }])),
  );
  plansNow = plans;
  return (
    <BlockPlanPanel
      blocks={blocks}
      plans={plans}
      onPlanChange={(b, p) => setPlans((cur) => ({ ...cur, [b]: p }))}
      boot={boot}
      findings={{}}
      when="2026-10-30 06:00:00"
    />
  );
}

const section = (i = 0) => screen.getAllByTestId("block-section")[i];
const planOf = (n: string) => plansNow[`${n} - MUT`];

beforeEach(() => {
  resetCreatedResources();
  api.fetchBomDetails.mockReset().mockResolvedValue({
    name: "BOM-NEW", chemicals: [], chemical_warehouses: [], fertilizer_warehouses: [],
  });
  api.getItemAvailability.mockReset().mockResolvedValue({});
  api.fetchChemicalBalances.mockReset().mockResolvedValue({});
  api.searchChemicalItems.mockReset().mockResolvedValue(ITEMS);
  api.createBom.mockReset().mockResolvedValue({ status: "success", bom_name: "BOM-NEW" });
  api.createSprayTeam.mockReset().mockImplementation(async (name: string, farm: string, members: { employee: string; role: string }[]) => ({
    name, team_name: name, enabled: 1, farm,
    members: members.map((m) => ({ ...m, employee_name: `Name of ${m.employee}` })),
  }));
  api.searchEmployees.mockReset().mockResolvedValue([
    { employee: "E1", employee_name: "Amina Otieno", designation: "Sprayer", company: "Mutara" },
    { employee: "E2", employee_name: "Brian Kiptoo", designation: "Sprayer", company: "Mutara" },
  ]);
  api.fetchKitWarehouseOptions.mockReset().mockResolvedValue({ warehouses: ["WIP A - MUT", "WIP B - MUT"], default: "WIP B - MUT" });
  api.createSprayKit.mockReset().mockImplementation(async (kit: string, warehouse: string, farm: string) => ({
    kit, warehouse, custom_farm: farm,
  }));
});
afterEach(() => resetCreatedResources());

describe("a farm with no spray team, kit or tank mix", () => {
  it("says so, and offers + to make a team and a kit, New tank mix and Add chemical", () => {
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    expect(screen.getByTestId("no-teams")).toBeInTheDocument();
    expect(screen.getByTestId("no-kits")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New spray team" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "New spray kit" })).toBeEnabled();
    expect(screen.getByRole("button", { name: /New tank mix/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Add chemical" })).toBeEnabled();
  });
});

describe("New spray team", () => {
  async function openDialog(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "New spray team" }));
    return screen.findByRole("dialog", { name: "New spray team" });
  }
  async function addPerson(user: ReturnType<typeof userEvent.setup>, dlg: HTMLElement, query: string, name: RegExp) {
    await user.type(within(dlg).getByLabelText("Add member"), query);
    await user.click(await within(dlg).findByRole("option", { name }));
  }

  it("starts on the plan's farm, needs a name and a supervisor, and makes the first person added the supervisor", async () => {
    const user = userEvent.setup();
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    const dlg = await openDialog(user);
    expect(within(dlg).getByRole("combobox", { name: "Farm" })).toHaveTextContent("Mutara");
    const create = within(dlg).getByRole("button", { name: "Create team" });
    expect(create).toBeDisabled();
    await user.type(within(dlg).getByLabelText("Team name"), "North crew");
    expect(create).toBeDisabled(); // no supervisor yet
    await addPerson(user, dlg, "am", /Amina/);
    expect(within(dlg).getByTestId("team-supervisor")).toHaveTextContent("Amina Otieno");
    await addPerson(user, dlg, "br", /Brian/);
    expect(within(dlg).getByRole("combobox", { name: /Role of Brian/ })).toHaveTextContent("Sprayer");
    expect(create).toBeEnabled();
    // the employee search is the farm's
    expect(api.searchEmployees).toHaveBeenCalledWith("Mutara", "am", "Avocado");
  });

  it("saves a real team through the endpoint and picks it for the block", async () => {
    const user = userEvent.setup();
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    const dlg = await openDialog(user);
    await user.type(within(dlg).getByLabelText("Team name"), "North crew");
    await addPerson(user, dlg, "am", /Amina/);
    await addPerson(user, dlg, "br", /Brian/);
    await user.click(within(dlg).getByRole("button", { name: "Create team" }));
    await waitFor(() =>
      expect(api.createSprayTeam).toHaveBeenCalledWith(
        "North crew", "Mutara",
        [{ employee: "E1", role: "Supervisor" }, { employee: "E2", role: "Sprayer" }],
        "Avocado",
      ),
    );
    await waitFor(() => expect(planOf("B1").team).toBe("North crew"));
    expect((planOf("B1").members || []).map((m) => m.employee)).toEqual(["E1", "E2"]);
    expect(screen.queryByRole("dialog", { name: "New spray team" })).toBeNull();
    expect(screen.queryByTestId("no-teams")).toBeNull();
    expect(within(section()).getByTestId("plan-crew")).toBeInTheDocument();
  });

  it("a team made on one block is offered on the other blocks of the farm", async () => {
    const user = userEvent.setup();
    render(<Live names={["B1", "B2"]} boot={EMPTY_BOOT} />);
    await user.click(within(section(0)).getByRole("button", { name: "New spray team" }));
    const dlg = await screen.findByRole("dialog", { name: "New spray team" });
    await user.type(within(dlg).getByLabelText("Team name"), "North crew");
    await addPerson(user, dlg, "am", /Amina/);
    await user.click(within(dlg).getByRole("button", { name: "Create team" }));
    await waitFor(() => expect(planOf("B1").team).toBe("North crew"));
    expect(within(section(1)).queryByTestId("no-teams")).toBeNull();
    await user.click(within(section(1)).getByRole("combobox", { name: "Spray team" }));
    expect(await screen.findByRole("option", { name: "North crew" })).toBeInTheDocument();
  });

  it("shows the server's refusal and keeps the dialog", async () => {
    api.createSprayTeam.mockRejectedValue(new Error("A spray team named North crew already exists."));
    const user = userEvent.setup();
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    const dlg = await openDialog(user);
    await user.type(within(dlg).getByLabelText("Team name"), "North crew");
    await addPerson(user, dlg, "am", /Amina/);
    await user.click(within(dlg).getByRole("button", { name: "Create team" }));
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("already exists");
    expect(planOf("B1").team).toBe("");
  });
});

describe("New spray kit", () => {
  it("starts on the farm's usual warehouse, saves the kit and picks it", async () => {
    const user = userEvent.setup();
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    await user.click(screen.getByRole("button", { name: "New spray kit" }));
    const dlg = await screen.findByRole("dialog", { name: "New spray kit" });
    await waitFor(() => expect(within(dlg).getByRole("combobox", { name: "Warehouse" })).toHaveTextContent("WIP B - MUT"));
    expect(api.fetchKitWarehouseOptions).toHaveBeenCalledWith("Mutara", "Avocado");
    const create = within(dlg).getByRole("button", { name: "Create kit" });
    expect(create).toBeDisabled();
    await user.type(within(dlg).getByLabelText("Kit name"), "Knapsack 3");
    await user.click(create);
    await waitFor(() => expect(api.createSprayKit).toHaveBeenCalledWith("Knapsack 3", "WIP B - MUT", "Mutara", "Avocado"));
    await waitFor(() => expect(planOf("B1").kit).toBe("Knapsack 3"));
    expect(screen.queryByTestId("no-kits")).toBeNull();
  });

  it("shows the server's refusal and keeps the dialog", async () => {
    api.createSprayKit.mockRejectedValue(new Error("A spray kit named Knapsack 3 already exists."));
    const user = userEvent.setup();
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    await user.click(screen.getByRole("button", { name: "New spray kit" }));
    const dlg = await screen.findByRole("dialog", { name: "New spray kit" });
    await waitFor(() => expect(within(dlg).getByRole("combobox", { name: "Warehouse" })).toBeInTheDocument());
    await user.type(within(dlg).getByLabelText("Kit name"), "Knapsack 3");
    await user.click(within(dlg).getByRole("button", { name: "Create kit" }));
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("already exists");
    expect(planOf("B1").kit).toBe("");
  });
});

describe("chemicals in a block plan", () => {
  async function addChem(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
    await user.click(screen.getByRole("button", { name: "Add chemical" }));
    const dlg = await screen.findByRole("dialog", { name: "Add chemical" });
    await user.click(await within(dlg).findByRole("button", { name }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add chemical" })).toBeNull());
  }

  it("adds any number of chemicals with no tank mix picked, and removes any row", async () => {
    const user = userEvent.setup();
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    await addChem(user, /Xchem/);
    await addChem(user, /Ychem/);
    await waitFor(() => expect(planOf("B1").chemicals.map((c) => c.item_code)).toEqual(["X", "Y"]));
    expect(within(screen.getByTestId("chemical-table")).getByText("Xchem")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove Xchem" }));
    expect(planOf("B1").chemicals.map((c) => c.item_code)).toEqual(["Y"]);
    await user.click(screen.getByRole("button", { name: "Remove Ychem" }));
    expect(planOf("B1").chemicals).toEqual([]);
    expect(screen.getByRole("button", { name: "Add chemical" })).toBeEnabled();
    expect(screen.getByText("Pick a tank mix or add a chemical.")).toBeInTheDocument();
  });

  it("New tank mix starts from the chemicals already added, and the mix made is picked", async () => {
    const user = userEvent.setup();
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    await addChem(user, /Xchem/);
    await addChem(user, /Ychem/);
    await waitFor(() => expect(planOf("B1").chemicals).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: /New tank mix/ }));
    const dlg = await screen.findByRole("dialog", { name: "Create a new tank mix" });
    expect(await within(dlg).findByLabelText(/Dose per 1000 L for Xchem/)).toBeInTheDocument();
    expect(within(dlg).getByLabelText(/Dose per 1000 L for Ychem/)).toBeInTheDocument();
    await user.type(within(dlg).getByPlaceholderText(/Botrytis Mix/), "Thrips mix");
    await user.type(within(dlg).getByLabelText(/Dose per 1000 L for Xchem/), "2");
    await user.type(within(dlg).getByLabelText(/Dose per 1000 L for Ychem/), "3");
    await user.click(within(dlg).getByRole("button", { name: "Create tank mix" }));
    await waitFor(() => expect(planOf("B1").bom).toBe("BOM-NEW"));
    expect(api.createBom).toHaveBeenCalledWith(expect.objectContaining({ item: "Thrips mix", custom_greenhouse: "B1 - MUT" }));
    // the page's list does not hold it yet, but the picker offers it
    expect(screen.getByTestId("bom-options")).toHaveTextContent("BOM-NEW");
  });

  it("an identical mix that already exists is selected instead of reported as a failure", async () => {
    api.createBom.mockResolvedValue({ status: "duplicate", bom_name: "BOM-OLD", message: "A BOM with identical rates already exists: BOM-OLD" });
    const user = userEvent.setup();
    render(<Live names={["B1"]} boot={EMPTY_BOOT} />);
    await user.click(screen.getByRole("button", { name: /New tank mix/ }));
    const dlg = await screen.findByRole("dialog", { name: "Create a new tank mix" });
    await user.type(within(dlg).getByPlaceholderText(/Botrytis Mix/), "Thrips mix");
    await user.click(await within(dlg).findByRole("button", { name: /Xchem/ }));
    await user.type(within(dlg).getByLabelText(/Dose per 1000 L for Xchem/), "2");
    await user.click(within(dlg).getByRole("button", { name: "Create tank mix" }));
    await waitFor(() => expect(planOf("B1").bom).toBe("BOM-OLD"));
  });
});
