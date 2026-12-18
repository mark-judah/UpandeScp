import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ProcurementSetup } from "@/lib/procurement-api";

const SETUP = (configured: boolean): ProcurementSetup => ({
  companies: [
    {
      company: "Karen Roses", configured, single_general_store: configured ? 1 : 0,
      chemical_general_store: configured ? "Chem - KR" : null, fertilizer_general_store: null,
      cost_center: configured ? "Main - KR" : null,
    },
  ],
  can_edit: true,
  allow_multiple_items: true,
});

const api = vi.hoisted(() => ({
  getSetup: vi.fn(),
  setupOptions: vi.fn(async () => ({
    warehouses: [{ name: "Chem - KR" }],
    cost_centers: [{ name: "Main - KR" }],
  })),
  saveSetup: vi.fn(async (p: unknown) => p),
}));
vi.mock("@/lib/procurement-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/procurement-api")>()),
  ...api,
}));
const show = vi.fn();
vi.mock("@/components/Toast", () => ({ useToast: () => ({ show }) }));

import { ProcurementTab } from "@/components/settings/ProcurementTab";

beforeEach(() => {
  vi.clearAllMocks();
  api.getSetup.mockResolvedValue(SETUP(false));
});

describe("ProcurementTab", () => {
  it("holds the general stores setup, drawn as a frame first", async () => {
    render(<ProcurementTab />);
    expect(screen.getByText("General stores")).toBeInTheDocument();
    expect(document.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(await screen.findByText(/Do you receive all chemicals into one general store/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("saves through the procurement setup endpoint and reloads", async () => {
    const user = userEvent.setup();
    api.getSetup.mockResolvedValueOnce(SETUP(false)).mockResolvedValue(SETUP(true));
    render(<ProcurementTab />);
    await user.click(await screen.findByRole("button", { name: "No" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.saveSetup).toHaveBeenCalledWith({ company: "Karen Roses", single_general_store: false }),
    );
    expect(show).toHaveBeenCalledWith("General stores saved", "ok");
    await waitFor(() => expect(api.getSetup).toHaveBeenCalledTimes(2));
  });

  it("says so when there is no company", async () => {
    api.getSetup.mockResolvedValue({ companies: [], can_edit: true, allow_multiple_items: true });
    render(<ProcurementTab />);
    expect(await screen.findByText(/No company has procurement yet/)).toBeInTheDocument();
  });

  it("offers a retry when the setup cannot be read", async () => {
    api.getSetup.mockRejectedValueOnce(new Error("down"));
    const user = userEvent.setup();
    render(<ProcurementTab />);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/Do you receive all chemicals/)).toBeInTheDocument();
  });
});
