import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SetupCompany } from "@/lib/procurement-api";

const api = vi.hoisted(() => ({
  setupOptions: vi.fn(async () => ({
    warehouses: [{ name: "Chem Store - KR" }, { name: "Fert Store - KR" }],
    cost_centers: [{ name: "Main - KR" }],
  })),
  saveSetup: vi.fn(async (p: unknown) => p),
}));
vi.mock("@/lib/procurement-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/procurement-api")>()),
  ...api,
}));

const { SetupCard, setupProblems, setupPayload } = await import("../SetupCard");

const blank: SetupCompany = {
  company: "Karen Roses", configured: false, single_general_store: 0,
  chemical_general_store: null, fertilizer_general_store: null, cost_center: null,
};

function draw(allowMultiple = true) {
  const onSaved = vi.fn();
  render(
    <SetupCard
      companies={[blank]}
      company="Karen Roses"
      onCompanyChange={() => {}}
      allowMultipleItems={allowMultiple}
      onSaved={onSaved}
    />,
  );
  return { onSaved, user: userEvent.setup() };
}

beforeEach(() => vi.clearAllMocks());

describe("setup rules", () => {
  it("needs a chemical store and a cost centre only when there is one general store", () => {
    expect(setupProblems({ single: true, chemical: "", fertilizer: "", costCenter: "" })).toHaveLength(2);
    expect(setupProblems({ single: true, chemical: "A", fertilizer: "", costCenter: "CC" })).toEqual([]);
    expect(setupProblems({ single: false, chemical: "", fertilizer: "", costCenter: "" })).toEqual([]);
  });

  it("sends the fertilizer store as the chemical one when left the same", () => {
    expect(setupPayload("K", { single: true, chemical: "A", fertilizer: "", costCenter: "CC" })).toEqual({
      company: "K", single_general_store: true, chemical_general_store: "A",
      fertilizer_general_store: "A", cost_center: "CC",
    });
    expect(setupPayload("K", { single: false, chemical: "A", fertilizer: "", costCenter: "CC" })).toEqual({
      company: "K", single_general_store: false,
    });
  });
});

describe("SetupCard", () => {
  it("asks the question and cannot save until the stores and cost centre are chosen", async () => {
    draw();
    expect(screen.getByText("Do you receive all chemicals into one general store?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Yes" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByLabelText("Fertilizer general store")).toBeInTheDocument();
    expect(screen.getByLabelText("Cost centre")).toBeInTheDocument();
    await waitFor(() => expect(api.setupOptions).toHaveBeenCalledWith("Karen Roses"));
  });

  it("explains No: stock goes to farm stores, and warns when Buying Settings forbid repeated items", async () => {
    const { user } = draw(false);
    await user.click(screen.getByRole("button", { name: "No" }));
    expect(screen.getByText(/straight to each farm's own store/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Buying Settings must allow the same item more than once/);
    expect(screen.queryByLabelText("Cost centre")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("does not warn about Buying Settings when repeated items are allowed", async () => {
    const { user } = draw(true);
    await user.click(screen.getByRole("button", { name: "No" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("saves the No answer", async () => {
    const { user, onSaved } = draw();
    await user.click(screen.getByRole("button", { name: "No" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.saveSetup).toHaveBeenCalledWith({ company: "Karen Roses", single_general_store: false });
  });
});
