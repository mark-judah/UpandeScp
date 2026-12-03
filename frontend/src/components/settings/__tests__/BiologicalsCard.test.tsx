import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { BiologicalSetup } from "@/lib/biologicals-planning-api";

const SETUP: BiologicalSetup = {
  uses_predators: true, groups: [], item_groups: ["Biologicals", "Chemicals", "Seeds"], predators: 2,
  predators_linked: 0, crops: [], setup: false,
};

const fetchBiologicalSetup = vi.fn(async () => SETUP);
const saveBiologicalSetup = vi.fn(async (uses: boolean, groups: string[]) => ({
  ...SETUP, uses_predators: uses, groups, predators_linked: 2, crops: ["Avocado"], setup: true,
}));
vi.mock("@/lib/biologicals-planning-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/biologicals-planning-api")>()),
  fetchBiologicalSetup: () => fetchBiologicalSetup(),
  saveBiologicalSetup: (u: boolean, g: string[]) => saveBiologicalSetup(u, g),
}));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ show: vi.fn() }) }));

const { BiologicalsCard, setupStatus } = await import("@/components/settings/BiologicalsCard");

describe("Settings ▸ Biologicals card", () => {
  it("says where the setup stands", () => {
    const base = { uses_predators: true, groups: ["G"], predators_linked: 1, crops: ["Rose"] };
    expect(setupStatus({ ...base, uses_predators: false })).toMatch(/switched off/);
    expect(setupStatus({ ...base, groups: [] })).toMatch(/Link an Item Group/);
    expect(setupStatus({ ...base, predators_linked: 0 })).toMatch(/No predator has a stock item/);
    expect(setupStatus({ ...base, crops: [] })).toMatch(/once it has a request/);
    expect(setupStatus(base)).toMatch(/listed for Rose/);
  });

  it("links an Item Group and saves it with the switch", async () => {
    render(<BiologicalsCard />);
    const user = userEvent.setup();
    const save = await screen.findByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Biologicals" }));
    expect(screen.getByRole("button", { name: "Biologicals" })).toHaveAttribute("aria-pressed", "true");
    await user.click(save);
    await waitFor(() => expect(saveBiologicalSetup).toHaveBeenCalledWith(true, ["Biologicals"]));
    expect(await screen.findByText(/listed for Avocado/)).toBeInTheDocument();
  });
});
