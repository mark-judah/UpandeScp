/**
 * A saved draft, back in the plan form, and out again as an update.
 *
 * A draft stores each chemical's total quantity, not its rate (see the
 * required_qty note in ApplicationPlan): the rate is worked back from it. The
 * quantity is linear in the rate, so rate = quantity / (the quantity at rate 1),
 * on the line's own basis and unit. Fields the form does not show (a greenhouse's
 * spray type, scope and beds; joined blocks) are left out of the update, and the
 * server keeps them; the cost centre and weather snapshot are sent back as they
 * were, since the server would otherwise re-derive or clear them.
 */
import type { DraftPayload, DraftPlanDetail } from "@/lib/spray-plan-creator-api";
import { chemicalQty, DEFAULT_METHOD, emptyPlan, typedWater, withRateRows, type BlockChemical, type BlockPlan } from "@/lib/open-field";
import type { RateBasis, RateRow } from "@/lib/spray-rates";
import { greenhouseQty, greenhouseWater, type PlaceKind } from "@/components/spray-plan/plan-form/useSprayPlanForm";

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function placeKindOf(d: Pick<DraftPlanDetail, "place_kind">): PlaceKind {
  return d.place_kind === "block" ? "block" : "greenhouse";
}

/** The quantity a line comes to on this place, at the line's rate. */
export function lineQty(kind: PlaceKind, c: BlockChemical, areaHa: number, waterL: number): number {
  return kind === "block" ? chemicalQty(c, areaHa, waterL) : greenhouseQty(c, areaHa, waterL);
}

/** The draft as the plan form holds it. `rates` are the products' rate rows on the crop. */
export function draftToPlan(d: DraftPlanDetail, rates: Record<string, RateRow[]>): BlockPlan {
  const kind = placeKindOf(d);
  const areaHa = Number(d.custom_area) || 0;
  const waterL = Number(d.custom_water_volume) || 0;
  const chemicals = d.chemicals.map((c, i): BlockChemical => {
    const basis: RateBasis = c.rate_basis === "Hectarage" ? "Hectarage" : c.rate_basis === "Water" ? "Water" : kind === "block" ? "Hectarage" : "Water";
    const qty = Number(c.application_rate) || 0;
    let row = withRateRows(
      {
        item_code: c.item_code,
        item_name: c.item_name,
        stock_uom: c.stock_uom,
        source: c.source_warehouse || "",
        batch_no: c.batch_no || undefined,
        basis,
        rate: 0,
        rowId: `${c.item_code}-${i}`,
      },
      rates[c.item_code],
      basis,
    );
    // A product with no row on the saved basis must still read on it.
    row = { ...row, basis };
    if (kind === "greenhouse") row = greenhouseWater(row, 0);
    const perUnit = lineQty(kind, { ...row, rate: 1 }, areaHa, waterL);
    const rate = perUnit > 0 ? round(qty / perUnit) : 0;
    return { ...row, rate, ...(kind === "greenhouse" ? { stock_qty: qty } : {}) } as BlockChemical;
  });
  const classification = d.custom_classification === "Curative" || d.custom_classification === "Preventive" ? d.custom_classification : "";
  return {
    ...emptyPlan(),
    classification,
    reason: d.custom_preventive_reason || "",
    team: d.custom_spray_team || "",
    kit: d.custom_kit || "",
    method: d.custom_method_of_application || DEFAULT_METHOD,
    bom: d.bom_no || "",
    targets: [...d.custom_targets],
    area: areaHa ? String(areaHa) : "",
    water: waterL ? String(waterL) : "",
    chemicals,
    scheduledAt: d.custom_scheduled_application_time || undefined,
    members: d.custom_spray_plan_team_members.map((m) => ({ employee: m.employee, employee_name: m.employee_name, role: m.role })),
    waterPh: d.custom_water_ph != null ? String(d.custom_water_ph) : "",
    waterHardness: d.custom_water_hardness != null ? String(d.custom_water_hardness) : "",
  };
}

/** The edited plan as `update_draft_plan` takes it. */
export function planToUpdate(d: DraftPlanDetail, plan: BlockPlan): DraftPayload {
  const kind = placeKindOf(d);
  const typedArea = parseFloat(plan.area);
  const areaHa = Number.isFinite(typedArea) && typedArea > 0 ? typedArea : Number(d.custom_area) || 0;
  const waterL = typedWater(plan);
  return {
    custom_greenhouse: d.custom_greenhouse,
    custom_cost_center: d.custom_cost_center || "",
    custom_classification: plan.classification as "Curative" | "Preventive",
    custom_preventive_reason: plan.classification === "Preventive" ? plan.reason.trim() : "",
    custom_spray_type: d.custom_spray_type,
    custom_scope: d.custom_scope,
    custom_scope_details: d.custom_scope_details || "",
    custom_kit: plan.kit || null,
    custom_method_of_application: plan.method || DEFAULT_METHOD,
    custom_spray_team: plan.team || null,
    custom_spray_plan_team_members: (plan.members || []).map((m) => ({ employee: m.employee, role: m.role })),
    custom_water_ph: kind === "greenhouse" ? parseFloat(plan.waterPh || "") || 0 : Number(d.custom_water_ph) || 0,
    custom_water_hardness: kind === "greenhouse" ? parseFloat(plan.waterHardness || "") || 0 : Number(d.custom_water_hardness) || 0,
    custom_water_volume: waterL,
    custom_area: areaHa,
    custom_targets: plan.targets,
    production_item: plan.bom,
    custom_scheduled_application_time: plan.scheduledAt || d.custom_scheduled_application_time || null,
    custom_weather_snapshot: d.custom_weather_snapshot ?? null,
    chemicals: plan.chemicals
      .filter((c) => c.item_code && c.rate > 0)
      .map((c) => ({
        item_code: c.item_code,
        item_name: c.item_name,
        uom: c.stock_uom,
        source_warehouse: c.source || undefined,
        batch_no: c.batch_no || null,
        rate_basis: c.basis,
        application_rate: round(lineQty(kind, c, areaHa, waterL)),
      })),
  };
}
