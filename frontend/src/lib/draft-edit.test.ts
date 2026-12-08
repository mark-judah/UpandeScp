import { describe, expect, it } from "vitest";
import { draftToPlan, planToUpdate } from "@/lib/draft-edit";
import type { DraftPlanDetail } from "@/lib/spray-plan-creator-api";
import type { RateRow } from "@/lib/spray-rates";

const AREA: RateRow = { basis: "Hectarage", lower: 1, upper: 3, crop: null, source: "crop", per_qty: 1, per_uom: "Hectare", per_base: 10000 };
const WATER: RateRow = { basis: "Water", lower: 0.5, upper: 1, crop: null, source: "crop", per_qty: 100, per_uom: "Litre", per_base: 100 };

const draft = (over: Partial<DraftPlanDetail> = {}): DraftPlanDetail => ({
  name: "WO-1",
  place_kind: "block",
  crop: "Avocado",
  farm: "Farm A",
  bom_no: "BOM-PLAN-1",
  custom_greenhouse: "PH2-AV19B1",
  custom_classification: "Curative",
  custom_preventive_reason: "",
  custom_spray_type: "Full",
  custom_scope: "Whole Block",
  custom_kit: "KIT-1",
  custom_method_of_application: "Spraying (foliar)",
  custom_spray_team: "Team A",
  custom_water_ph: 6.5,
  custom_water_hardness: 0,
  custom_water_volume: 500,
  custom_area: 3,
  custom_targets: ["Thrips"],
  custom_cost_center: "CC-OVERRIDE",
  custom_scheduled_application_time: "2026-12-20 07:00:00",
  custom_weather_snapshot: { wind: 3 },
  chemicals: [
    // 2 L per ha over 3 ha = 6 L
    { item_code: "AREA-1", item_name: "Area product", stock_uom: "Litre", source_warehouse: "Store", application_rate: 6, rate_basis: "Hectarage", batch_no: "B1" },
    // 0.8 L per 100 L of water over 500 L = 4 L
    { item_code: "WATER-1", item_name: "Water product", stock_uom: "Litre", source_warehouse: "Store", application_rate: 4, rate_basis: "Water" },
  ],
  custom_spray_plan_team_members: [{ employee: "EMP-1", employee_name: "Jane", role: "Supervisor" }],
  ...over,
});

describe("draft edit round trip", () => {
  it("works each rate back from its saved quantity, in the line's own unit", () => {
    const plan = draftToPlan(draft(), { "AREA-1": [AREA], "WATER-1": [WATER] });
    const [a, w] = plan.chemicals;
    expect(a).toMatchObject({ basis: "Hectarage", rate: 2, per_base: 10000, source: "Store", batch_no: "B1" });
    expect(w).toMatchObject({ basis: "Water", rate: 0.8, per_base: 100 });
    expect(plan).toMatchObject({ bom: "BOM-PLAN-1", area: "3", water: "500", team: "Team A", kit: "KIT-1", targets: ["Thrips"] });
    expect(plan.members).toEqual([{ employee: "EMP-1", employee_name: "Jane", role: "Supervisor" }]);
  });

  it("saves back the same quantities when nothing changed, keeping what the form does not show", () => {
    const d = draft();
    const p = planToUpdate(d, draftToPlan(d, { "AREA-1": [AREA], "WATER-1": [WATER] }));
    expect(p.chemicals.map((c) => [c.item_code, c.application_rate, c.rate_basis])).toEqual([
      ["AREA-1", 6, "Hectarage"],
      ["WATER-1", 4, "Water"],
    ]);
    expect(p).toMatchObject({
      custom_greenhouse: "PH2-AV19B1",
      custom_cost_center: "CC-OVERRIDE",
      custom_spray_type: "Full",
      custom_scope: "Whole Block",
      custom_weather_snapshot: { wind: 3 },
      production_item: "BOM-PLAN-1",
      custom_water_ph: 6.5,
    });
  });

  it("a changed rate or water changes the quantity", () => {
    const d = draft();
    const plan = draftToPlan(d, { "AREA-1": [AREA], "WATER-1": [WATER] });
    plan.chemicals[0] = { ...plan.chemicals[0], rate: 2.5 };
    plan.water = "1000";
    const p = planToUpdate(d, plan);
    expect(p.chemicals.map((c) => c.application_rate)).toEqual([7.5, 8]);
    expect(p.custom_water_volume).toBe(1000);
  });

  it("a greenhouse Water line reads per 1000 L, whatever its rate row's unit", () => {
    const d = draft({
      place_kind: "greenhouse",
      custom_water_volume: 2000,
      chemicals: [{ item_code: "WATER-1", stock_uom: "Litre", application_rate: 3, rate_basis: "Water" }],
    });
    const plan = draftToPlan(d, { "WATER-1": [WATER] });
    expect(plan.chemicals[0]).toMatchObject({ basis: "Water", rate: 1.5 });
    expect(planToUpdate(d, plan).chemicals[0].application_rate).toBe(3);
  });

  it("a line with no rate rows still reads on its saved basis", () => {
    const d = draft({ chemicals: [{ item_code: "X", application_rate: 9, rate_basis: "Hectarage" }] });
    expect(draftToPlan(d, {}).chemicals[0]).toMatchObject({ basis: "Hectarage", rate: 3 });
  });
});
