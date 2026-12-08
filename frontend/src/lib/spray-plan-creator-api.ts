/**
 * Whitelisted endpoints for the Spray Plan Creator React page.
 *
 * Backend modules:
 *  - upande_scp.serverscripts.spray_plan_creator.bootstrap
 *  - upande_scp.serverscripts.spray_plan_creator.drafts
 *  - upande_scp.serverscripts.spray_plan_creator.bulk
 *  - upande_scp.serverscripts.spray_plan_creator.approval_review
 *
 * Role gating is enforced server-side: every endpoint requires the
 * "SCP Spray Plan Creator" role (or General Manager / Administrator). 403
 * from the call helper means the user isn't permitted; we surface that
 * in the UI as an Access-Denied banner.
 */

import type { CreatorAlert } from "./scouting-alerts-api";
import type { CheckResult, MixIngredient, OverrideInput, ReviewCompliance } from "@/lib/spray-compliance-api";
import { call } from "./frappe";
import type { RateBasis } from "./spray-rates";

// ---------- Bootstrap ----------

export interface CreatorScope {
  farms: string[];
  allowed_warehouses: { name: string; custom_farm: string }[];
}

export interface CreatorGreenhouse {
  name: string;
  custom_farm: string;
  latitude: number | null;
  longitude: number | null;
  cost_center: string | null;
}

export interface CreatorKit {
  kit: string;
  warehouse: string;
  custom_farm: string;
}

export interface SprayTeamMember {
  /** Employee ID — equals the payroll number at Upande (e.g. "200986"). */
  employee: string;
  /** Pre-fetched display name; falls back to the ID server-side. */
  employee_name: string;
  designation?: string | null;
  role: string;
}

export interface CreatorSprayTeam {
  name: string;
  custom_farm: string;
  members: SprayTeamMember[];
}

export interface EmployeeSearchHit {
  employee: string;
  employee_name: string;
  designation: string | null;
  department: string | null;
  company: string | null;
  image: string | null;
}

export interface CreatorTankMix {
  name: string;
  item_name: string;
  custom_farm?: string;
}

export interface CreatorRateLimit {
  lower: number | null;
  upper: number | null;
}

export interface CreatorCostCenter {
  name: string;
  company: string | null;
  custom_farm: string | null;
}

/** Per-farm mapped chemical/fertilizer store, keyed by Farm name. When a
 *  farm has a mapped store, ApplicationPlan locks the source warehouse to
 *  it instead of offering the full-warehouse dropdown. Either field may be
 *  ``null`` when that store type isn't mapped for the farm. */
export interface CreatorFarmStores {
  chemical_store: string | null;
  fertilizer_store: string | null;
}

/** A block — the planning unit for avocado and coffee. Same shape as a greenhouse
 *  plus `area_ha`, because a block knows its own area where a greenhouse has to have
 *  its beds summed. On Lokitela every block carries it (213.27 ha across 78) while
 *  every one of its 1,872 rows has none, so the rose way of summing units yields zero. */
export interface CreatorBlock extends CreatorGreenhouse {
  area_ha: number;
}

export interface CreatorBootstrap {
  scope: CreatorScope;
  greenhouses: CreatorGreenhouse[];
  blocks: CreatorBlock[];
  kits: CreatorKit[];
  spray_teams: CreatorSprayTeam[];
  tank_mixes: CreatorTankMix[];
  rate_limits: Record<string, CreatorRateLimit>;
  pest_catalog: { name: string }[];
  disease_catalog: { name: string }[];
  cost_centers: CreatorCostCenter[];
  weather_settings: Record<string, number>;
  irac_window_days: number;
  frac_window_days: number;
  farm_stores: Record<string, CreatorFarmStores>;
  /** open Spray advised / Scout first alerts per greenhouse (thresholds D7) */
  alerts?: Record<string, CreatorAlert[]>;
}

const KITS = "upande_scp.serverscripts.spray_plan_creator.kits";

export interface KitWarehouseOptions {
  warehouses: string[];
  /** the warehouse the farm's existing kits use most; null when it has none */
  default: string | null;
}

/** The farm's warehouses a new spray kit can issue to. */
export const fetchKitWarehouseOptions = (farm: string, crop?: string) =>
  call<KitWarehouseOptions>(`${KITS}.kit_warehouse_options`, { farm, ...(crop ? { crop } : {}) });

/** Add a kit (name + warehouse) to the farm's spray equipment. */
export const createSprayKit = (kit_name: string, warehouse: string, farm: string, crop?: string) =>
  call<CreatorKit>(`${KITS}.create_spray_kit`, { kit_name, warehouse, farm, ...(crop ? { crop } : {}) });

/** `crop` is the route crop: the server narrows farms, greenhouses, blocks and
 *  the target catalogs to it (spec §2). Omitted → the old unscoped bootstrap. */
export async function fetchCreatorBootstrap(crop?: string): Promise<CreatorBootstrap> {
  return call<CreatorBootstrap>(
    "upande_scp.serverscripts.spray_plan_creator.bootstrap.fetch_creator_bootstrap",
    crop ? { crop } : {},
  );
}

// ---------- Draft CRUD ----------

export interface DraftPayloadChemical {
  item_code: string;
  item_name?: string;
  uom?: string;
  source_warehouse?: string;
  /** Batch reserved at planning time (optional). */
  batch_no?: string | null;
  /** what the rate is dosed against; blank/absent = the crop's default */
  rate_basis?: RateBasis;
  application_rate?: number;
}

export interface DraftPayloadTeamMember {
  employee: string;
  role: string;
}

export interface DraftPayload {
  custom_greenhouse: string;
  /** Optional cost-center override. Empty string or omitted = let the
   *  backend derive (Warehouse.custom_cost_center → exact → fuzzy chain). */
  custom_cost_center?: string;
  custom_classification: "Curative" | "Preventive";
  custom_preventive_reason?: string;
  custom_spray_type: string;
  custom_scope: string;
  custom_scope_details?: string;
  custom_kit?: string | null;
  custom_method_of_application?: string | null;
  custom_spray_team?: string | null;
  /** Per-plan team roster. Empty list = fall back to the master team's
   *  members at material-issue time. */
  custom_spray_plan_team_members?: DraftPayloadTeamMember[];
  custom_water_ph: number;
  custom_water_hardness: number;
  custom_water_volume: number;
  custom_area: number;
  /** Joined blocks for an open-field run (2+). The server validates them
   *  (same farm, each has an area), makes the largest the plan's block when
   *  custom_greenhouse is blank, sets custom_area to the sum and splits the
   *  expense by area share. Omit or send one block for a single-block plan. */
  custom_blocks?: string[];
  custom_targets: string[];
  production_item: string;
  chemicals: DraftPayloadChemical[];
  custom_scheduled_application_time?: string | null;
  /** Overrides a GM gives on save; the server ignores them from anyone else. */
  spray_rule_overrides?: OverrideInput[];
  /** the Scouting Alert this curative plan answers; saving marks it Converted */
  alert?: string;
  /** the weather at planning time; an edit sends the draft's back so it is kept */
  custom_weather_snapshot?: unknown;
}

export interface DraftSummary {
  name: string;
  greenhouse: string;
  classification: string;
  targets: string[];
  scheduled_date: string | null;
  chemical_count: number;
  total_water_volume: number;
  has_warnings: boolean;
  warning_text?: string | null;
  /** Set when an approver returned this plan; the note says what to change. */
  sent_back?: SentBack | null;
}

export interface SentBack {
  note: string;
  by: string;
  by_name?: string | null;
  on: string | null;
}

export interface CreateDraftResponse {
  work_order: string;
  summary: unknown;
  warnings: string[];
  compliance: CheckResult;
}

export async function createDraftSprayPlan(
  payload: DraftPayload,
): Promise<CreateDraftResponse> {
  return call(
    "upande_scp.serverscripts.spray_plan_creator.drafts.create_draft_spray_plan",
    { payload: JSON.stringify(payload) },
  );
}

export async function listMyDraftPlans(): Promise<DraftSummary[]> {
  return call<DraftSummary[]>(
    "upande_scp.serverscripts.spray_plan_creator.drafts.list_my_draft_plans",
  );
}

export interface DraftPlanChemical {
  item_code: string;
  item_name?: string;
  stock_uom?: string;
  source_warehouse?: string;
  batch_no?: string | null;
  rate_basis?: RateBasis | null;
  application_rate?: number;
}

export interface SprayPlanBlock {
  block: string;
  area_ha: number;
  cost_center: string;
  /** area / plan total, 0..1 */
  share: number;
}

export interface DraftPlanDetail {
  name: string;
  /** how a rate becomes a quantity here: by the block's area, or the greenhouse's rules */
  place_kind?: "block" | "greenhouse" | null;
  crop?: string | null;
  farm?: string | null;
  /** the plan's own BOM; the edit form opens on it so the saved rows stay */
  bom_no?: string | null;
  custom_weather_snapshot?: unknown;
  custom_greenhouse: string;
  custom_classification: string;
  custom_preventive_reason?: string | null;
  custom_spray_type: string;
  custom_scope: string;
  custom_scope_details?: string;
  custom_kit?: string | null;
  custom_method_of_application?: string | null;
  custom_spray_team?: string | null;
  custom_water_ph?: number;
  custom_water_hardness?: number;
  custom_water_volume?: number;
  custom_area?: number;
  /** Empty for a single-block plan. Primary (largest) block first. */
  custom_blocks?: SprayPlanBlock[];
  custom_targets: string[];
  production_item?: string;
  custom_cost_center?: string;
  custom_scheduled_application_time?: string | null;
  chemicals: DraftPlanChemical[];
  custom_spray_plan_team_members: {
    employee: string;
    employee_name?: string;
    role: string;
  }[];
}

export async function fetchDraftPlan(name: string): Promise<DraftPlanDetail> {
  return call<DraftPlanDetail>(
    "upande_scp.serverscripts.spray_plan_creator.drafts.get_draft_plan",
    { name },
  );
}

export interface UpdateDraftResponse {
  work_order: string;
  warnings: string[];
  compliance?: CheckResult;
}

/** Save an edited draft. The server re-runs every check a new plan gets. */
export async function updateDraftPlan(name: string, payload: DraftPayload): Promise<UpdateDraftResponse> {
  return call<UpdateDraftResponse>(
    "upande_scp.serverscripts.spray_plan_creator.drafts.update_draft_plan",
    { name, payload: JSON.stringify(payload) },
  );
}

export async function deleteDraftPlan(name: string): Promise<{ deleted: string }> {
  return call(
    "upande_scp.serverscripts.spray_plan_creator.drafts.delete_draft_plan",
    { name },
  );
}

// ---------- Employee search (team-member picker) ----------

export async function searchEmployees(
  query: string,
  limit: number = 20,
): Promise<EmployeeSearchHit[]> {
  return call<EmployeeSearchHit[]>(
    "upande_scp.serverscripts.spray_plan_creator.employees.search_employees",
    { query, limit },
  );
}

// ---------- Spray team rules ----------

export type SupervisorRoleStatus = "ok" | "missing_role" | "no_user";

export interface SupervisorCheckRow {
  employee: string;
  employee_name: string;
  status: SupervisorRoleStatus;
  message: string;
}

export interface SprayTeamCheck {
  mode: "Off" | "Warn" | "Block";
  ok: boolean;
  /** refuse the save (no members, no/too many supervisors, Block-mode role miss) */
  errors: string[];
  warnings: string[];
  supervisors: SupervisorCheckRow[];
}

/** Live check of the team's supervisors; called when the team or a role changes. */
export async function checkSprayTeam(
  team: string,
  members: { employee: string; role: string }[],
): Promise<SprayTeamCheck> {
  return call<SprayTeamCheck>(
    "upande_scp.serverscripts.spray_plan_creator.team_rules.check_spray_team",
    { team: team || null, members: JSON.stringify(members) },
  );
}

/** The hard rules, checked in the browser before submit (the server repeats them). */
export function teamRuleError(members: { employee: string; role: string }[]): string | null {
  const people = members.filter((m) => m.employee);
  if (!people.length)
    return "This spray team has no members. Add at least one person, including a supervisor, before submitting.";
  const sups = people.filter((m) => m.role === "Supervisor").length;
  if (!sups)
    return "This plan has no spray supervisor. Mark one team member as Supervisor so that someone is in charge.";
  if (sups > 2)
    return `A plan can have at most 2 spray supervisors, and this one has ${sups}. Change the extra people to Sprayer or Pump Operator.`;
  return null;
}

// ---------- Bulk ----------

export interface BulkSubmitResult {
  submitted: string[];
  skipped: { name: string; reason: string }[];
}

export async function submitDraftsForApproval(
  wo_names: string[],
): Promise<BulkSubmitResult> {
  return call<BulkSubmitResult>(
    "upande_scp.serverscripts.spray_plan_creator.bulk.submit_drafts_for_approval",
    { wo_names: JSON.stringify(wo_names) },
  );
}

export interface BulkApproveResult {
  approved: string[];
  skipped: { name: string; reason: string }[];
}

export async function approveDraftsBulk(
  wo_names: string[],
): Promise<BulkApproveResult> {
  return call<BulkApproveResult>(
    "upande_scp.serverscripts.spray_plan_creator.bulk.approve_drafts_bulk",
    { wo_names: JSON.stringify(wo_names) },
  );
}

// ---------- Approval review ----------

export interface ChemicalReview {
  item_code: string;
  item_name: string;
  application_rate: number;
  stock_uom: string;
  /** The line's dosing basis (Water / Hectarage). */
  rate_basis?: "Water" | "Hectarage" | null;
  /** What the rate is measured against, e.g. "per 1000 Litre of water"; null = plain tank amount. */
  rate_unit?: string | null;
  rate_limits: { lower: number | null; upper: number | null } | null;
  rate_status: "ok" | "below" | "above";
  irac_code: string | null;
  frac_code: string | null;
  irac_codes?: string[];
  frac_codes?: string[];
  /** Active ingredients, the amount this plan uses and `ytd` (used in this greenhouse this year). */
  ingredients?: MixIngredient[];
  resistance_warnings: {
    kind: "irac" | "frac";
    code: string;
    severity: "warning" | "block";
    message: string;
    prior_wo: string;
    days_ago: number;
  }[];
}

export interface ApprovalReview {
  work_order: {
    name: string;
    greenhouse: string;
    scheduled_date: string | null;
    classification: string;
    preventive_reason: string | null;
    weather_snapshot: unknown;
    team_members: { employee: string; employee_name: string; role: string }[];
    targets: string[];
  };
  chemicals: ChemicalReview[];
  plan_warnings: string[];
  compliance: ReviewCompliance;
}

export async function getApprovalReview(woName: string): Promise<ApprovalReview> {
  return call<ApprovalReview>(
    "upande_scp.serverscripts.spray_plan_creator.approval_review.get_approval_review",
    { wo_name: woName },
  );
}

// ---------- Stock dashboard ----------

/** Chemical Store items carry a low-stock signal (qty vs. threshold). */
/** One FIFO age cohort of store stock still on the shelf. */
export interface StoreCohort {
  added_on: string;
  qty: number;
  age_days: number;
}

/** A live Batch holding stock (item-wide balance) with its expiry. */
export interface StockBatch {
  batch: string;
  qty: number;
  expiry_date: string | null;
  days_to_expiry: number | null;
}

export interface ChemicalStoreItem {
  item_code: string;
  item_name: string;
  group: string;
  uom: string;
  qty: number;
  /** Bin stock value; 0 when the bin has no valuation. */
  value?: number;
  threshold: number;
  low: boolean;
  /** Age of the oldest stock still on the shelf, in days. */
  oldest_age_days?: number;
  cohorts?: StoreCohort[];
}

/** CSU items carry an aged-stock signal (sitting > csu_max_age_days),
 *  plus a FIFO cohort breakdown so the UI can show "X expired / Y fresh"
 *  even when fresh and expired stock of the same chemical sit in the
 *  same CSU. */
export interface CsuCohort {
  /** Original deposit timestamp (ISO, server-side ``now_datetime``). */
  added_on: string;
  qty: number;
  age_days: number;
  expired: boolean;
  /** Destination greenhouse this batch was staged for — null when the
   *  inward movement isn't tied to a Work Order (manual stock entry,
   *  purchase receipt, opening balance, or pre-horizon stock). */
  greenhouse: string | null;
}

export interface CsuItem {
  item_code: string;
  item_name: string;
  group: string;
  uom: string;
  qty: number;
  value?: number;
  threshold: number;
  aged: boolean;
  expired_qty: number;
  fresh_qty: number;
  oldest_age_days: number;
  cohorts: CsuCohort[];
}

export interface CreatorStockWarehouseStore {
  warehouse: string;
  farm: string;
  total_qty: number;
  items: ChemicalStoreItem[];
}

export interface CreatorStockWarehouseCsu {
  warehouse: string;
  farm: string;
  total_qty: number;
  aged_count: number;
  items: CsuItem[];
}

export interface CreatorStockOverview {
  csus: CreatorStockWarehouseCsu[];
  chemical_stores: CreatorStockWarehouseStore[];
  farms: string[];
  low_stock_count: number;
  aged_csu_count: number;
  csu_max_age_days: number;
  /** item_code -> Batches that still hold stock, nearest expiry first. */
  batches?: Record<string, StockBatch[]>;
  as_of: string;
}

export async function fetchCreatorStockOverview(): Promise<CreatorStockOverview> {
  return call<CreatorStockOverview>(
    "upande_scp.serverscripts.spray_plan_creator.stock.creator_stock_overview",
  );
}
