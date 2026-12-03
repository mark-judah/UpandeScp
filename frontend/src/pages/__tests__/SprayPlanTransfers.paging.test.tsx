/**
 * Spray plan transfers: the draft list is paged for display (25 a page) while
 * selection and select-all still reach every draft.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TransferRow } from "@/lib/store-keeper-api";

const rows: TransferRow[] = Array.from({ length: 60 }, (_, i) => ({
  name: `MAT-STE-${String(i).padStart(3, "0")}`,
  posting_date: "2026-09-01",
  work_order: `WO-${i}`,
  from_warehouse: "Store",
  to_warehouse: "CSU",
  farm: "Chepsito",
  total_qty: 1,
  item_count: 1,
  employees: [],
  expired_batches: 0,
  blocked: false,
}));

vi.mock("@/lib/store-keeper-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/store-keeper-api")>()),
  fetchDraftTransfers: async () => ({ rows, farms: ["Chepsito"], allow_submit_without_biometric: false }),
  fetchTransferStockGate: async () => ({}),
  fetchSubmissionGating: async () => ({ allow_submit_without_biometric: false }),
}));
vi.mock("@/components/PlannedChemicalsPanel", () => ({ PlannedChemicalsPanel: () => null }));
vi.mock("@/components/PlaceMultiPicker", () => ({ PlaceMultiPicker: () => null }));
vi.mock("@/hooks/use-crop-farm-names", () => ({ useCropFarmNames: () => null }));
vi.mock("@/components/ui/sidebar", () => ({
  SidebarTrigger: () => <button type="button">menu</button>,
}));

const { SprayPlanTransfers } = await import("@/pages/SprayPlanTransfers");

describe("Spray plan transfers paging", () => {
  it("shows one page of drafts, turns pages, and keeps the full count", async () => {
    render(<SprayPlanTransfers />);
    await waitFor(() => expect(screen.getByText("MAT-STE-000")).toBeInTheDocument());
    expect(screen.queryByText("MAT-STE-025")).not.toBeInTheDocument();
    expect(screen.getByText(/1-25 of 60 drafts/)).toBeInTheDocument();
    // the card still counts every draft
    expect(screen.getByText(/^60 drafts/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(screen.getByText("MAT-STE-025")).toBeInTheDocument();
    expect(screen.queryByText("MAT-STE-000")).not.toBeInTheDocument();
  });
});
