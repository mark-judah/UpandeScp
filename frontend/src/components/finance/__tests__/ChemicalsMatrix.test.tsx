import { createContext, useContext, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemicalMatrix, StockEntryDetail, UnaccountedTransfers } from "@/lib/finance-api";

const MATRIX: ChemicalMatrix = {
  currency: "KES",
  grand_total: 700,
  report_grand_total: 700,
  unaccounted_total: 100,
  total_rows: 30,
  page: 1,
  page_size: 25,
  farm_options: ["Chepsito", "Kapkolia"],
  columns: [
    { key: "GH 1", label: "GH 1", farm: "Chepsito", value: 400, qty: 6 },
    { key: "GH 2", label: "GH 2", farm: "Chepsito", value: 200, qty: 2 },
    { key: "__unaccounted__", label: "Unaccounted", farm: null, value: 100, qty: 1 },
  ],
  rows: [
    {
      item_code: "CHEM-A", item_name: "Impulse", kind: "chemical", uom: "Litre", value: 500, qty: 7,
      cells: { "GH 1": { value: 400, qty: 6 }, "__unaccounted__": { value: 100, qty: 1 } },
    },
    {
      item_code: "FOL-A", item_name: "Amisil", kind: "foliar", uom: "Kg", value: 200, qty: 2,
      cells: { "GH 2": { value: 200, qty: 2 } },
    },
  ],
};

const TRANSFERS: UnaccountedTransfers = {
  rows: [{
    stock_entry: "MAT-STE-1", posting_date: "2026-09-02", from_warehouse: "Store A", farm: "Chepsito",
    material_request: "MR-9", issued_by: "k@x", issued_by_name: "Kim Keeper", value: 100, items: 1,
  }],
  total: 41, total_value: 100, page: 1, page_size: 20,
};

const DETAIL: StockEntryDetail = {
  name: "MAT-STE-1", posting_date: "2026-09-02", posting_time: "14:32:10.000000", created: "",
  stock_entry_type: "Material Issue", purpose: "Material Issue", from_warehouse: "Store A", to_warehouse: null,
  work_order: null, remarks: null, made_by: "k@x", made_by_name: "Kim Keeper", material_requests: ["MR-9"],
  currency: "KES", total: 100,
  items: [{ item_code: "CHEM-A", item_name: "Impulse", qty: 1, uom: "Litre", rate: 100, amount: 100, from_warehouse: "Store A", to_warehouse: null }],
};

const fetchMatrix = vi.fn(async (..._a: unknown[]) => MATRIX);
const fetchTransfers = vi.fn(async (..._a: unknown[]) => TRANSFERS);
const fetchDetail = vi.fn(async (..._a: unknown[]) => DETAIL);
vi.mock("@/lib/finance-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/finance-api")>()),
  fetchChemicalMatrix: (...a: unknown[]) => fetchMatrix(...a),
  fetchUnaccountedTransfers: (...a: unknown[]) => fetchTransfers(...a),
  fetchStockEntryDetail: (...a: unknown[]) => fetchDetail(...a),
}));

// Radix Select does not drive in jsdom: a plain input stands in for the trigger.
const Sel = createContext<{ value: string; onValueChange: (v: string) => void } | null>(null);
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <Sel.Provider value={{ value, onValueChange }}>{children}</Sel.Provider>
  ),
  SelectTrigger: ({ "aria-label": label }: { "aria-label": string }) => {
    const c = useContext(Sel)!;
    return <input aria-label={label} value={c.value ?? ""} onChange={(e) => c.onValueChange(e.target.value)} />;
  },
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <div hidden>{children}</div>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <span data-value={value}>{children}</span>,
}));

const { ChemicalsMatrix, placeNoun } = await import("@/components/finance/ChemicalsMatrix");
const { movedOutAt } = await import("@/components/finance/StockEntryModal");

beforeEach(() => {
  fetchMatrix.mockClear();
  fetchTransfers.mockClear();
  fetchDetail.mockClear();
});

describe("Finance chemicals matrix", () => {
  it("shows a row per product, a column per greenhouse, an Unaccounted column and the totals", async () => {
    render(<ChemicalsMatrix from="2026-09-01" to="2026-09-30" crop="Rose" />);
    const table = await screen.findByRole("table", { name: "Chemicals matrix" });
    for (const h of ["GH 1", "GH 2", "Unaccounted", "Total"]) {
      expect(within(table).getByRole("columnheader", { name: h })).toBeInTheDocument();
    }
    expect(within(table).getByText("Impulse")).toBeInTheDocument();
    expect(within(table).getByText("Amisil")).toBeInTheDocument();
    const foot = table.querySelector("tfoot")!;
    expect(foot.textContent).toContain("KES 400");
    expect(foot.textContent).toContain("KES 700");
    expect(screen.getByText(/Unaccounted:/)).toBeInTheDocument();
    expect(fetchMatrix.mock.calls[0][2]).toMatchObject({ crop: "Rose", page: 1, pageSize: 25 });
  });

  it("pages the products on the server", async () => {
    render(<ChemicalsMatrix from="2026-09-01" to="2026-09-30" crop="Rose" />);
    await screen.findByRole("table", { name: "Chemicals matrix" });
    // the matrix has 30 products over 25 a page, so there is a pager; the transfers' has 41 over 20
    const next = screen.getAllByRole("button", { name: /Next/ })[0];
    fireEvent.click(next);
    await waitFor(() =>
      expect(fetchMatrix.mock.calls.some((c) => (c[2] as { page: number }).page === 2)).toBe(true),
    );
  });

  it("narrows to a farm", async () => {
    render(<ChemicalsMatrix from="2026-09-01" to="2026-09-30" crop="Rose" />);
    await screen.findByRole("table", { name: "Chemicals matrix" });
    fireEvent.change(screen.getByLabelText("Farm"), { target: { value: "Kapkolia" } });
    await waitFor(() =>
      expect(fetchMatrix.mock.calls.some((c) => (c[2] as { farm: string }).farm === "Kapkolia")).toBe(true),
    );
    // transfers follow the same farm
    await waitFor(() =>
      expect(fetchTransfers.mock.calls.some((c) => (c[2] as { farm: string }).farm === "Kapkolia")).toBe(true),
    );
  });

  it("calls the columns blocks for crops without greenhouses", () => {
    expect(placeNoun("Rose")).toBe("Greenhouse");
    expect(placeNoun(undefined)).toBe("Greenhouse");
    expect(placeNoun("Avocado")).toBe("Block");
  });

  it("opens the stock entry when an unaccounted transfer is clicked", async () => {
    render(<ChemicalsMatrix from="2026-09-01" to="2026-09-30" crop="Rose" />);
    const row = (await screen.findByText("MAT-STE-1")).closest("tr")!;
    fireEvent.click(row);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByText("Kim Keeper")).toBeInTheDocument());
    expect(fetchDetail).toHaveBeenCalledWith("MAT-STE-1");
    expect(within(dialog).getByText("2026-09-02 14:32")).toBeInTheDocument();
    expect(within(dialog).getByText("Store A")).toBeInTheDocument();
    expect(within(dialog).getByText("MR-9")).toBeInTheDocument();
    const items = within(dialog).getByRole("table", { name: "Items moved" });
    expect(within(items).getByText("Impulse")).toBeInTheDocument();
    expect(within(items).getByText("Litre")).toBeInTheDocument();
  });
});

describe("movedOutAt", () => {
  it("joins date and time, dropping seconds and fractions", () => {
    expect(movedOutAt("2026-09-02", "14:32:10.000000")).toBe("2026-09-02 14:32");
    expect(movedOutAt("2026-09-02", "")).toBe("2026-09-02");
  });
});
