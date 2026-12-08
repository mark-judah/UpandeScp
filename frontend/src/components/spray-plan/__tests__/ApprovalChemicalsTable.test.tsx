import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const chem = (over: Record<string, unknown>) => ({
  item_code: "X",
  item_name: "X",
  application_rate: 1,
  stock_uom: "Litre",
  rate_limits: null,
  rate_status: "ok",
  irac_code: null,
  frac_code: null,
  resistance_warnings: [],
  ingredients: [],
  ...over,
});

vi.mock("@/lib/spray-plan-creator-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/spray-plan-creator-api")>()),
  getApprovalReview: async () => ({
    work_order: { name: "WO-1" },
    chemicals: [
      chem({ item_code: "DECIS", item_name: "Decis", application_rate: 0.5, rate_basis: "Hectarage", rate_unit: "per Hectare of area" }),
      chem({ item_code: "AMISIL", item_name: "Amisil", application_rate: 1.2, rate_basis: "Water", rate_unit: "per 1000 Litre of water" }),
      chem({ item_code: "RAW", item_name: "Raw", application_rate: 3, rate_unit: null }),
    ],
    plan_warnings: [],
    compliance: null,
  }),
}));

const { ApprovalChemicalsTable } = await import("@/components/spray-plan/ApprovalChemicalsTable");

describe("ApprovalChemicalsTable", () => {
  it("names what each rate is measured against", async () => {
    render(<ApprovalChemicalsTable woName="WO-1" />);
    await waitFor(() => expect(screen.getByText("Decis")).toBeTruthy());
    expect(screen.getByText("per Hectare of area")).toBeTruthy();
    expect(screen.getByText("per 1000 Litre of water")).toBeTruthy();
    // a plain tank amount has no unit line
    expect(screen.getAllByTestId("rate-unit")).toHaveLength(2);
  });
});
