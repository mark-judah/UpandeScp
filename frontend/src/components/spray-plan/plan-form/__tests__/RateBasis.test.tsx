/**
 * Rate basis per chemical: each line starts on its crop group's default (Area or Water), a
 * product with rate rows on both bases can be switched, one with a single basis cannot, and
 * the basis travels in the draft payload. Same form on the greenhouse and block pages.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useEffect } from "react";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
  fetchSprayProductRates: vi.fn(),
  fetchRateBasisDefault: vi.fn(),
}));
vi.mock("@/lib/scouting-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/scouting-api")>()),
  fetchBomDetails: api.fetchBomDetails,
  getItemAvailability: api.getItemAvailability,
  fetchChemicalBalances: api.fetchChemicalBalances,
}));
vi.mock("@/lib/spray-rates", async (orig) => ({
  ...(await orig<typeof import("@/lib/spray-rates")>()),
  fetchSprayProductRates: api.fetchSprayProductRates,
  fetchRateBasisDefault: api.fetchRateBasisDefault,
}));

import { ChemicalTable } from "@/components/spray-plan/plan-form/ChemicalTable";
import { useSprayPlanForm, type PlaceKind, type PlanFormState } from "@/components/spray-plan/plan-form/useSprayPlanForm";
import { toDraftPayload, type OpenFieldBlock } from "@/lib/open-field";
import type { RateRow } from "@/lib/spray-rates";

const WATER_ROW: RateRow = { basis: "Water", lower: 1, upper: 2, crop: "Potato", source: "crop", per_qty: 1000, per_uom: "Litre", per_base: 1000 };
const AREA_ROW: RateRow = { basis: "Hectarage", lower: 1, upper: 3, crop: "Potato", source: "crop", per_qty: 1, per_uom: "Hectare", per_base: 10000 };

const bomWith = (chem: Record<string, unknown>) => ({
  name: "BOM-1",
  chemicals: [{ item_code: "X", item_name: "Xchem", stock_qty: 1.3, stock_uom: "Kg", balances: { "Store - K": 100 }, ...chem }],
  chemical_warehouses: ["Store - K"],
  fertilizer_warehouses: [],
});

let latest: PlanFormState | null = null;

function Harness({ placeKind, areaHa }: { placeKind: PlaceKind; areaHa: number }) {
  const state = useSprayPlanForm({
    place: placeKind === "block" ? "P1-B1 - MUT" : "Karen GH1",
    placeKind,
    crop: "Potato",
    farm: "Karen",
    areaHa,
    stores: { chemical_store: "Store - K", fertilizer_store: null },
  });
  latest = state;
  useEffect(() => {
    state.setWater("1000");
    state.setBom("BOM-1");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <ChemicalTable state={state} />;
}

const qty = () => within(screen.getByTestId("chemical-table")).getByTestId("qty-X");

beforeEach(() => {
  latest = null;
  api.fetchBomDetails.mockReset().mockResolvedValue(bomWith({}));
  api.getItemAvailability.mockReset().mockResolvedValue({});
  api.fetchChemicalBalances.mockReset().mockResolvedValue({});
  api.fetchSprayProductRates.mockReset().mockResolvedValue({ X: [WATER_ROW, AREA_ROW] });
  api.fetchRateBasisDefault.mockReset().mockResolvedValue({ basis: "Water", source: "crop_group", place_kind: "block" });
});

describe("rate basis per chemical", () => {
  it("starts each chemical on the crop group default", async () => {
    render(<Harness placeKind="block" areaHa={10} />);
    const select = await screen.findByRole("combobox", { name: "Rate basis of Xchem" });
    expect(select).toHaveTextContent("Water");
    expect(latest?.chemicals[0].basis).toBe("Water");
    expect(api.fetchRateBasisDefault).toHaveBeenCalledWith("Potato", "P1-B1 - MUT");
    await waitFor(() => expect(qty()).toHaveTextContent("1.30 Kg"));
  });

  it("switching to Area recomputes the quantity", async () => {
    const user = userEvent.setup();
    render(<Harness placeKind="block" areaHa={10} />);
    await user.click(await screen.findByRole("combobox", { name: "Rate basis of Xchem" }));
    await user.click(await screen.findByRole("option", { name: "Area" }));
    await waitFor(() => expect(qty()).toHaveTextContent("13.00 Kg"));
    expect(latest?.chemicals[0].basis).toBe("Hectarage");
    expect(latest?.chemicals[0].rate).toBe(1.3);
  });

  it("locks the dropdown when one basis", async () => {
    api.fetchSprayProductRates.mockResolvedValue({ X: [AREA_ROW] });
    render(<Harness placeKind="block" areaHa={10} />);
    await waitFor(() => expect(latest?.chemicals[0]?.basis).toBe("Hectarage"));
    expect(screen.queryByRole("combobox", { name: "Rate basis of Xchem" })).toBeNull();
    expect(screen.getByTestId("rate-basis")).toHaveTextContent(/^Area/);
  });

  it("greenhouse Area line uses the area", async () => {
    api.fetchRateBasisDefault.mockResolvedValue({ basis: "Hectarage", source: "crop_group", place_kind: "greenhouse" });
    render(<Harness placeKind="greenhouse" areaHa={0.5} />);
    const select = await screen.findByRole("combobox", { name: "Rate basis of Xchem" });
    expect(select).toHaveTextContent("Area");
    // Area row 1-3 per ha opens at 2; 0.5 ha -> 1 Kg
    await waitFor(() => expect(latest?.chemicals[0].stock_qty).toBe(1));
    expect(qty()).toHaveTextContent("1.00");
    expect(api.fetchRateBasisDefault).toHaveBeenCalledWith("Potato", "Karen GH1");
  });

  it("a greenhouse Water line keeps its per-1000 L rate and total", async () => {
    // A Water row set per 100 L must not rescale the tank mix's per-1000 L rate here.
    api.fetchSprayProductRates.mockResolvedValue({ X: [{ ...WATER_ROW, per_qty: 100, per_base: 100 }, AREA_ROW] });
    api.fetchRateBasisDefault.mockResolvedValue({ basis: "Water", source: "rule", place_kind: "greenhouse" });
    render(<Harness placeKind="greenhouse" areaHa={0.5} />);
    await screen.findByRole("combobox", { name: "Rate basis of Xchem" });
    await waitFor(() => expect(latest?.chemicals[0].stock_qty).toBe(1.3));
    expect(latest?.chemicals[0].rate).toBe(1.3);
    expect(qty()).toHaveTextContent("1.30");
  });

  it("greenhouse switching between Area and Water recomputes the total", async () => {
    const user = userEvent.setup();
    api.fetchRateBasisDefault.mockResolvedValue({ basis: "Water", source: "rule", place_kind: "greenhouse" });
    render(<Harness placeKind="greenhouse" areaHa={0.5} />);
    await user.click(await screen.findByRole("combobox", { name: "Rate basis of Xchem" }));
    await user.click(await screen.findByRole("option", { name: "Area" }));
    // 1.3 per ha x 0.5 ha
    await waitFor(() => expect(latest?.chemicals[0].stock_qty).toBe(0.65));
    await user.click(screen.getByRole("combobox", { name: "Rate basis of Xchem" }));
    await user.click(await screen.findByRole("option", { name: "Water" }));
    await waitFor(() => expect(latest?.chemicals[0].stock_qty).toBe(1.3));
  });

  it("a greenhouse row without rate rows stays on Water with no basis control", async () => {
    api.fetchSprayProductRates.mockResolvedValue({});
    render(<Harness placeKind="greenhouse" areaHa={0.5} />);
    await waitFor(() => expect(latest?.chemicals[0]?.stock_qty).toBe(1.3));
    expect(latest?.chemicals[0].basis).toBe("Water");
    expect(screen.queryByRole("combobox", { name: "Rate basis of Xchem" })).toBeNull();
  });

  it("a line that arrives with a rate_basis starts on it", async () => {
    api.fetchBomDetails.mockResolvedValue(bomWith({ rate_basis: "Hectarage" }));
    render(<Harness placeKind="block" areaHa={10} />);
    const select = await screen.findByRole("combobox", { name: "Rate basis of Xchem" });
    expect(select).toHaveTextContent("Area");
  });

  it("fetches the default once per place and crop", async () => {
    render(<Harness placeKind="block" areaHa={10} />);
    await screen.findByRole("combobox", { name: "Rate basis of Xchem" });
    await latest!.addChemical({ item_code: "Y", item_name: "Ychem", stock_uom: "Kg" } as never);
    await waitFor(() => expect(latest?.chemicals.map((c) => c.item_code)).toEqual(["X", "Y"]));
    expect(api.fetchRateBasisDefault).toHaveBeenCalledTimes(1);
  });
});

describe("rate basis: loads in flight", () => {
  it("an area change while the rates load is used for the Area row's total", async () => {
    let resolve!: (v: Record<string, RateRow[]>) => void;
    api.fetchSprayProductRates.mockReturnValue(new Promise((r) => (resolve = r)));
    api.fetchRateBasisDefault.mockResolvedValue({ basis: "Hectarage", source: "crop_group", place_kind: "greenhouse" });
    const { rerender } = render(<Harness placeKind="greenhouse" areaHa={0.5} />);
    await waitFor(() => expect(api.fetchSprayProductRates).toHaveBeenCalled());
    rerender(<Harness placeKind="greenhouse" areaHa={1} />);
    resolve({ X: [WATER_ROW, AREA_ROW] });
    // Area row opens at 2 per ha; 1 ha -> 2 Kg (not 0.5 ha -> 1)
    await waitFor(() => expect(latest?.chemicals[0]?.basis).toBe("Hectarage"));
    expect(latest?.chemicals[0].stock_qty).toBe(2);
  });

  it("a failed default is not kept: the next load asks again", async () => {
    api.fetchRateBasisDefault.mockRejectedValueOnce(new Error("offline"));
    render(<Harness placeKind="block" areaHa={10} />);
    await waitFor(() => expect(latest?.chemicals[0]?.basis).toBe("Hectarage"));
    await latest!.addChemical({ item_code: "Y", item_name: "Ychem", stock_uom: "Kg" } as never);
    await waitFor(() => expect(latest?.chemicals.map((c) => c.item_code)).toEqual(["X", "Y"]));
    expect(api.fetchRateBasisDefault).toHaveBeenCalledTimes(2);
    expect(latest?.chemicals[1].basis).toBe("Water");
  });
});

describe("payload carries rate_basis", () => {
  it("block page: the switched basis goes in the draft", async () => {
    const user = userEvent.setup();
    render(<Harness placeKind="block" areaHa={10} />);
    await user.click(await screen.findByRole("combobox", { name: "Rate basis of Xchem" }));
    await user.click(await screen.findByRole("option", { name: "Area" }));
    await waitFor(() => expect(latest?.chemicals[0].basis).toBe("Hectarage"));
    const block: OpenFieldBlock = { name: "P1-B1 - MUT", label: "P1-B1", farm: "Mutara", crop: "Potato", crop_label: "Potato", area_ha: 10, cost_center: null };
    const p = toDraftPayload(block, latest!.value, 10, "2026-12-09 06:00:00");
    expect(p.chemicals[0]).toEqual(expect.objectContaining({ rate_basis: "Hectarage", application_rate: 13 }));
  });

  it("greenhouse page: each chemical sends its basis", () => {
    const page = readFileSync(join(process.cwd(), "src/pages/ApplicationPlan.tsx"), "utf8");
    const chemicals = page.slice(page.indexOf("chemicals: chemRows.map((c) => ({"));
    expect(chemicals.slice(0, 400)).toContain("rate_basis: c.basis,");
  });
});
