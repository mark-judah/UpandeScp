/**
 * Client for the chemical procurement cycle
 * (``upande_scp.serverscripts.store.procurement``).
 *
 * Three audiences share this module because they share the documents: a planner
 * states and amends their farm's requirement, the GM consolidates and reduces,
 * and the general store keeper decides who draws on the leftover pool.
 */
import { call } from "./frappe";

const NS = "upande_scp.serverscripts.store.procurement";

export type CycleStatus =
  | "Collecting"
  | "Consolidation"
  | "Ordered"
  | "Received"
  | "Allocated"
  | "Transferred"
  | "Closed";

export type RequirementStatus =
  | "Draft"
  | "Submitted"
  | "Planner Approved"
  | "Rejected"
  | "Amendment Requested"
  | "Superseded";

/** How a line is adjusted: leave it, set a new total, or change it by a signed percent. */
export type ReductionMode = "None" | "Absolute" | "Percentage";

export type StepState = "done" | "current" | "todo";

export interface StageStep {
  key: string;
  label: string;
  state: StepState;
}

/** Where the cycle stands, computed by the server (`get_cycle().stage`). */
export interface CycleStage {
  status: CycleStatus;
  steps: StageStep[];
  waiting_on: string;
  next_action: string;
  blockers: string[];
}

export interface Cycle {
  name: string;
  cycle_name: string;
  company: string;
  period_start: string | null;
  period_end: string | null;
  status: CycleStatus;
  general_store: string | null;
  chemical_general_store?: string | null;
  fertilizer_general_store?: string | null;
  /** 1 = everything is received into a general store; 0 = straight to the farms. */
  single_general_store?: number | boolean;
  cost_center?: string | null;
  material_request: string | null;
  /** A training run: nothing is ordered, received or moved. */
  is_practice?: number | boolean;
}

export interface CycleLine {
  item_code: string;
  item_name: string;
  uom: string;
  total_requested: number;
  reduction_mode: ReductionMode;
  reduction_value: number;
  approved_qty: number;
  allocation_step: number;
  allocated_total: number;
  remainder: number;
  /** Locked: the figure the GM settled on. Changing it needs an amendment. */
  final_approved: boolean;
  /** What came in: Purchase Receipts on a real cycle, the simulated delivery on practice. */
  received_qty?: number;
}

export interface CycleAllocation {
  item_code: string;
  farm: string;
  uom: string;
  requested_qty: number;
  credit_in: number;
  basis_qty: number;
  allocated_qty: number;
  steps: number;
  credit_out: number;
  target_warehouse: string | null;
  stock_entry: string | null;
  transferred: boolean;
}

export interface CycleDetail extends Cycle {
  /** 1 when this user may press Transfer: the GM, or the keeper of the cycle's general store. */
  can_transfer?: number;
  /** 1 when this user keeps the cycle's general store (the distribution step is theirs). */
  keeps_store?: number;
  stage?: CycleStage;
  notes: string | null;
  lines: CycleLine[];
  allocations: CycleAllocation[];
}

export interface RequirementItem {
  item_code: string;
  item_name?: string;
  uom?: string;
  requested_qty: number;
  suggested_qty?: number;
  kind?: "chemical" | "foliar";
  note?: string | null;
}

export interface Requirement {
  name: string;
  farm: string;
  cycle: string;
  status: RequirementStatus;
  reviewed_by?: string | null;
  reviewed_on?: string | null;
  rejection_reason?: string | null;
  notes?: string | null;
  items: RequirementItem[];
}

export interface AmendmentItem {
  item_code: string;
  item_name?: string;
  current_qty: number;
  proposed_qty: number;
  uom?: string;
  reason?: string | null;
}

export interface Amendment {
  name: string;
  requirement: string;
  farm: string;
  cycle: string;
  status: "Pending" | "Granted" | "Declined";
  reason: string;
  requested_by: string;
  requested_on: string;
  decided_by?: string | null;
  decision_note?: string | null;
  items: AmendmentItem[];
}

export interface AllocationPreviewRow {
  farm: string;
  requested: number;
  credit_in: number;
  basis: number;
  allocated: number;
  steps: number;
  credit_out: number;
}

/** Which split produced the figures. "simple" is the default: shares rounded down,
 *  remainder to the general store. "balanced" adds largest-remainder redistribution
 *  and carry-forward credits, and is the GM's opt-in. */
export type AllocationMode = "simple" | "balanced";

export interface AllocationPreviewLine {
  item_code: string;
  item_name: string;
  uom: string;
  received: number;
  step: number;
  distributed: number;
  remainder: number;
  allocations: AllocationPreviewRow[];
  carried_forward: Record<string, number>;
}

export interface PoolCredit {
  farm: string;
  item_code: string;
  item_name?: string;
  uom?: string;
  credit_qty: number;
  last_cycle?: string | null;
}

export interface PoolStatus {
  store: string | null;
  on_hand: { item_code: string; actual_qty: number; stock_uom: string }[];
  credits: PoolCredit[];
  owed_by_item: Record<string, number>;
  /** Whether those credits are actually applied, or on hold. */
  mode: AllocationMode;
}

export interface PoolRequestItem {
  item_code: string;
  item_name?: string;
  uom?: string;
  requested_qty: number;
  status: "Pending" | "Approved" | "Rejected";
  approved_qty?: number;
  /** What was free in the pool when the request was raised. */
  lender_on_hand?: number;
  stock_entry?: string | null;
}

export interface PoolRequest {
  name: string;
  requesting_farm: string;
  lender_warehouse: string;
  workflow_state: string;
  reason?: string | null;
  rejected_reason?: string | null;
  creation: string;
  owner: string;
  items: PoolRequestItem[];
}

// ── cycles ────────────────────────────────────────────────────────────────

/** `crop` is the page's route crop: the server returns only the cycles of the
 *  companies the user may see for it (a Roses user never gets Kaitet Ltd.'s). */
export async function listCycles(status?: CycleStatus, crop?: string): Promise<Cycle[]> {
  // A failed read must surface as a failure, not as "no cycles".
  return (
    (await call<Cycle[]>(`${NS}.list_cycles`, {
      ...(status ? { status } : {}),
      ...(crop ? { crop } : {}),
    })) || []
  );
}

/** The farms the picker offers: the user's own (a planner: rostered; the GM: their
 *  company's) within the crop, and — given a cycle — only that cycle's company's. */
export async function procurementFarms(crop?: string, cycle?: string): Promise<string[]> {
  const r = await call<{ farms: string[] }>(`${NS}.my_farms`, {
    ...(crop ? { crop } : {}),
    ...(cycle ? { cycle } : {}),
  });
  return r?.farms || [];
}

export interface CycleCompany {
  company: string;
  configured: boolean;
  single_general_store: number | boolean;
  chemical_general_store: string | null;
  fertilizer_general_store: string | null;
  general_store?: string | null;
}

export async function companiesForCycle(crop?: string): Promise<CycleCompany[]> {
  return (await call<CycleCompany[]>(`${NS}.companies_for_cycle`, crop ? { crop } : {})) || [];
}

export function createCycle(payload: {
  cycle_name: string;
  period_start: string;
  period_end: string;
  company?: string;
  /** 1 = a practice run: skips the overlap rule and posts nothing. */
  practice?: number;
}): Promise<string> {
  return call<string>(`${NS}.create_cycle`, payload);
}

// ── stage actions ─────────────────────────────────────────────────────────

export function closeCollecting(cycle: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.close_collecting`, { cycle });
}

export function reopenCollecting(cycle: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.reopen_collecting`, { cycle });
}

export function markReceived(cycle: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.mark_received`, { cycle });
}

export function closeCycle(cycle: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.close_cycle`, { cycle });
}

/** Ordered back to Consolidation. A real cycle's draft Material Request is deleted;
 *  the server refuses once it is submitted or stock has arrived. */
export function cancelOrder(cycle: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.cancel_order`, { cycle });
}

// ── practice cycles ───────────────────────────────────────────────────────

/** Practice only: Ordered to Received. `received` is {item_code: qty}; an item
 *  left out receives what was ordered. */
export function simulateDelivery(
  cycle: string,
  received?: Record<string, number>,
): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.simulate_delivery`, {
    cycle,
    ...(received ? { received: JSON.stringify(received) } : {}),
  });
}

export interface EndPracticeResult {
  deleted: Record<string, number>;
}

/** Deletes a practice cycle and everything recorded in it. */
export function endPractice(cycle: string): Promise<EndPracticeResult> {
  return call<EndPracticeResult>(`${NS}.end_practice`, { cycle });
}

export function isPractice(c: { is_practice?: number | boolean } | null | undefined): boolean {
  return !!c?.is_practice;
}

/** "3 Chemical Purchase Requirement, 1 Chemical Procurement Cycle" */
export function describeDeleted(deleted: Record<string, number>): string {
  const parts = Object.entries(deleted || {})
    .filter(([, n]) => n > 0)
    .map(([d, n]) => `${n} ${d}`);
  return parts.length ? parts.join(", ") : "nothing";
}

// ── general-store setup (procurement_setup) ───────────────────────────────

const SETUP = "upande_scp.serverscripts.store.procurement_setup";

export interface SetupCompany {
  company: string;
  configured: boolean;
  single_general_store: number | boolean;
  chemical_general_store: string | null;
  fertilizer_general_store: string | null;
  cost_center: string | null;
}

export interface ProcurementSetup {
  companies: SetupCompany[];
  can_edit: boolean;
  /** Buying Settings: the same item may be on more than one row. */
  allow_multiple_items: boolean;
}

export interface SetupOptions {
  warehouses: { name: string; farm?: string | null }[];
  cost_centers: { name: string }[];
}

export function getSetup(company?: string): Promise<ProcurementSetup> {
  return call<ProcurementSetup>(`${SETUP}.get_setup`, company ? { company } : {});
}

export function setupOptions(company: string): Promise<SetupOptions> {
  return call<SetupOptions>(`${SETUP}.setup_options`, { company });
}

export function saveSetup(payload: {
  company: string;
  single_general_store: boolean;
  chemical_general_store?: string;
  fertilizer_general_store?: string;
  cost_center?: string;
}): Promise<SetupCompany> {
  return call<SetupCompany>(`${SETUP}.save_setup`, {
    ...payload,
    single_general_store: payload.single_general_store ? 1 : 0,
  });
}

export function getCycle(cycle: string, crop?: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.get_cycle`, crop ? { cycle, crop } : { cycle });
}

export function consolidateCycle(cycle: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.consolidate`, { cycle });
}

export function setReduction(
  cycle: string,
  itemCode: string,
  mode: ReductionMode,
  value: number | null,
  reason?: string,
): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.set_reduction`, {
    cycle,
    item_code: itemCode,
    mode,
    value,
    reason,
  });
}

export function finaliseLine(cycle: string, itemCode: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.finalise_line`, { cycle, item_code: itemCode });
}

/** What a practice "Raise order" returns instead of a Material Request name. */
export interface MaterialRequestPreviewRow {
  item_code: string;
  item_name?: string;
  qty: number;
  uom?: string;
  farm?: string | null;
  /** The store the row delivers into: the general store, or the farm's own with no general store. */
  warehouse?: string | null;
  cost_center?: string | null;
  rate?: number;
  amount: number;
}

export interface MaterialRequestPreview {
  cycle: string;
  rows: MaterialRequestPreviewRow[];
  total: number;
  warnings?: string[];
  blocked?: string[];
  missing_cost_center?: unknown;
}

export interface SimulatedOrder {
  simulated: true;
  material_request: null;
  preview: MaterialRequestPreview;
}

export function isSimulatedOrder(x: unknown): x is SimulatedOrder {
  return !!x && typeof x === "object" && (x as { simulated?: unknown }).simulated === true && "preview" in x;
}

export function createMaterialRequest(
  cycle: string,
  scheduleDate?: string,
): Promise<string | SimulatedOrder> {
  return call<string | SimulatedOrder>(`${NS}.create_material_request`, {
    cycle,
    schedule_date: scheduleDate,
  });
}

// ── requirements ──────────────────────────────────────────────────────────

export function myRequirement(cycle: string, farm: string, crop?: string): Promise<Requirement> {
  return call<Requirement>(`${NS}.my_requirement`, crop ? { cycle, farm, crop } : { cycle, farm });
}

export function saveRequirement(
  name: string,
  items: { item_code: string; requested_qty: number; uom?: string; note?: string }[],
  notes?: string,
): Promise<Requirement> {
  return call<Requirement>(`${NS}.save_requirement`, {
    name,
    items: JSON.stringify(items),
    notes,
  });
}

export function submitRequirement(name: string): Promise<Requirement> {
  return call<Requirement>(`${NS}.submit_requirement`, { name });
}

export function reviewRequirement(
  name: string,
  decision: "approve" | "reject",
  reason?: string,
): Promise<Requirement> {
  return call<Requirement>(`${NS}.review_requirement`, { name, decision, reason });
}

export async function requirementsFor(cycle: string, crop?: string): Promise<
  (Requirement & { total_lines: number })[]
> {
  return (
    (await call<(Requirement & { total_lines: number })[]>(
      `${NS}.requirements_for`,
      crop ? { cycle, crop } : { cycle },
    )) || []
  );
}

// ── amendments ────────────────────────────────────────────────────────────

export function requestAmendment(
  requirement: string,
  items: { item_code: string; proposed_qty: number; uom?: string; reason?: string }[],
  reason: string,
): Promise<string> {
  return call<string>(`${NS}.request_amendment`, {
    requirement,
    items: JSON.stringify(items),
    reason,
  });
}

export function decideAmendment(
  name: string,
  decision: "grant" | "decline",
  note?: string,
): Promise<{ name: string; status: string; requirement: string }> {
  return call(`${NS}.decide_amendment`, { name, decision, note });
}

export async function listAmendments(
  cycle?: string,
  status?: string,
  crop?: string,
): Promise<Amendment[]> {
  return (await call<Amendment[]>(`${NS}.list_amendments`, { cycle, status, crop })) || [];
}

// ── allocation ────────────────────────────────────────────────────────────

/** Received quantities now come from submitted Purchase Receipts, not from the caller. */
export function previewAllocation(
  cycle: string,
  crop?: string,
): Promise<{ cycle: string; mode: AllocationMode; lines: AllocationPreviewLine[] }> {
  return call(`${NS}.preview_allocation`, { cycle, ...(crop ? { crop } : {}) });
}

export function publishAllocation(cycle: string): Promise<CycleDetail> {
  return call<CycleDetail>(`${NS}.publish_allocation`, { cycle });
}

export interface SimulatedTransferEntry {
  farm: string;
  from_warehouse: string;
  to_warehouse: string;
  items: { item_code: string; qty: number; uom?: string }[];
}

export interface TransferResult {
  cycle: string;
  simulated?: boolean;
  entries: (
    | { farm: string; stock_entry: string; lines: number }
    | SimulatedTransferEntry
  )[];
  skipped: { farm: string; item_code: string; why: string }[];
  status?: CycleStatus;
}

export function isSimulatedTransfer(
  x: unknown,
): x is TransferResult & { simulated: true; entries: SimulatedTransferEntry[] } {
  return !!x && typeof x === "object" && (x as { simulated?: unknown }).simulated === true;
}

export function transferAllocation(cycle: string): Promise<TransferResult> {
  return call(`${NS}.transfer_allocation`, { cycle });
}

// ── the pool ──────────────────────────────────────────────────────────────

export function poolStatus(company?: string, crop?: string): Promise<PoolStatus> {
  return call<PoolStatus>(`${NS}.pool_status`, { company, crop });
}

export function poolAvailability(
  company: string | undefined,
  itemCodes: string[],
): Promise<{
  store: string | null;
  items: Record<
    string,
    { on_hand: number; reserved: number; available: number; uom: string }
  >;
}> {
  return call(`${NS}.pool_availability`, {
    company,
    item_codes: JSON.stringify(itemCodes),
  });
}

export function requestFromPool(
  requestingFarm: string,
  items: { item_code: string; requested_qty: number; uom?: string }[],
  reason?: string,
): Promise<{ name: string; over_available: string[]; credits: Record<string, number> }> {
  return call(`${NS}.request_from_pool`, {
    requesting_farm: requestingFarm,
    items: JSON.stringify(items),
    reason,
  });
}

export async function listPoolRequests(
  box: "incoming" | "outgoing",
  crop?: string,
): Promise<PoolRequest[]> {
  return (await call<PoolRequest[]>(`${NS}.list_pool_requests`, { box, crop })) || [];
}

export function decidePoolRequest(
  request: string,
  decisions: {
    item_code: string;
    status: "Approved" | "Rejected";
    approved_qty?: number;
  }[],
  reason?: string,
): Promise<{ name: string; state: string }> {
  return call(`${NS}.decide_pool_request`, {
    request,
    decisions: JSON.stringify(decisions),
    reason,
  });
}

export function consumptionVsAllocation(cycle: string, crop?: string): Promise<
  { farm: string; item_code: string; allocated: number; consumed: number; over: number }[]
> {
  return call(`${NS}.consumption_vs_allocation`, crop ? { cycle, crop } : { cycle });
}

// ── per-farm quantities by item (Review) ─────────────────────────────────

export interface BreakdownCell {
  requested: number;
  /** The farm's share of the approved figure, once consolidated; null before. */
  approved: number | null;
  status: RequirementStatus;
  /** Only a Planner Approved requirement counts towards the cycle. */
  counted: boolean;
}

export interface BreakdownItem {
  item_code: string;
  item_name: string;
  uom?: string;
  rate: number;
  rate_source?: string | null;
  by_farm: Record<string, BreakdownCell>;
  total_requested: number;
  total_approved: number | null;
  requested_value: number;
  approved_value: number | null;
}

export interface ItemBreakdown {
  cycle: string;
  currency: string;
  farms: { farm: string; status: RequirementStatus; requirement: string }[];
  items: BreakdownItem[];
}

export function itemBreakdown(cycle: string, crop?: string): Promise<ItemBreakdown> {
  return call<ItemBreakdown>(`${NS}.item_breakdown`, crop ? { cycle, crop } : { cycle });
}

// ── insights when a chemical is added ─────────────────────────────────────

export interface ItemInsight {
  on_hand: number;
  consumed: number;
  last_approved: number | null;
  last_cycle: string | null;
  credit: number;
  /** Per the item's stock UOM. */
  rate: number;
  rate_source?: string | null;
  uom?: string;
}

export interface FarmInsights {
  farm: string;
  weeks: number;
  currency: string | null;
  items: Record<string, ItemInsight>;
}

export function fetchInsights(
  farm: string,
  itemCodes: string[],
  cycle?: string,
): Promise<FarmInsights> {
  return call<FarmInsights>(`${NS}.insights`, {
    farm,
    item_codes: JSON.stringify(itemCodes),
    ...(cycle ? { cycle } : {}),
  });
}

// ── presentation helpers (pure, unit-tested) ──────────────────────────────

/** What an adjustment resolves to. Mirrors the server (`apportion.resolve_adjustment`)
 *  so the GM sees the number, or the reason it is refused, before committing — the
 *  server stays the authority. Throws an Error with the reason, as the server raises. */
export function resolveAdjustment(
  total: number,
  mode: ReductionMode,
  value: number | null | undefined,
): number {
  if (mode === "None" || !mode) return total;
  const blank = value === null || value === undefined || Number.isNaN(value);
  let result: number;
  if (mode === "Absolute") {
    if (blank) throw new Error("Enter the new total.");
    if ((value as number) < 0) throw new Error("A new total cannot be negative.");
    result = value as number;
  } else {
    if (blank) throw new Error("Enter the percentage change, for example +20 or -15.");
    if ((value as number) < -100) throw new Error("A cut cannot be more than 100%.");
    result = Math.round(total * (1 + (value as number) / 100) * 1e9) / 1e9;
  }
  if (total === 0 && result > 0) {
    throw new Error("Nothing was requested, so there is no ratio to split an increase by.");
  }
  return result;
}

/** The same, as data: the figure or the error, for showing inline without try/catch. */
export function adjustmentPreview(
  total: number,
  mode: ReductionMode,
  value: number | null | undefined,
): { value: number | null; error: string | null } {
  try {
    return { value: resolveAdjustment(total, mode, value), error: null };
  } catch (e) {
    return { value: null, error: (e as Error).message };
  }
}

/** The text in an Adjust input -> the number the server is sent (blank stays blank). */
export function parseAdjustInput(text: string): number | null {
  const t = text.trim().replace(/\u2212/g, "-");
  if (t === "") return null;
  const n = Number(t);
  return Number.isNaN(n) ? null : n;
}

/** A credit is money owed in kind; show the direction, not just the number. */
export function describeCredit(qty: number, uom?: string): string {
  const unit = uom ? ` ${uom}` : "";
  if (Math.abs(qty) < 1e-9) return "settled";
  return qty > 0
    ? `owed ${qty.toFixed(3).replace(/\.?0+$/, "")}${unit}`
    : `paid ahead ${Math.abs(qty).toFixed(3).replace(/\.?0+$/, "")}${unit}`;
}

/** Whether a requirement can still be edited in place, or needs an amendment. */
export function isEditable(status: RequirementStatus): boolean {
  return status === "Draft";
}

/** One line of the story a planner needs: where their requirement stands. */
export function describeRequirement(req: Requirement): string {
  switch (req.status) {
    case "Draft":
      return req.items.length
        ? `${req.items.length} chemical${req.items.length === 1 ? "" : "s"} — not submitted yet`
        : "nothing added yet";
    case "Submitted":
      return "waiting for review";
    case "Planner Approved":
      return "approved — counted in the cycle total";
    case "Rejected":
      return req.rejection_reason
        ? `rejected: ${req.rejection_reason}`
        : "rejected — request an amendment to change it";
    case "Amendment Requested":
      return "amendment awaiting a decision";
    default:
      return req.status;
  }
}

// ── money (B2, B3, B5) ────────────────────────────────────────────────────

const FIN = "upande_scp.serverscripts.finance.budgets";

export interface FarmMoney {
  farm: string;
  /** The farm's cost-centre group, where its Budget sits. */
  cost_center: string | null;
  purchase_cost_center: string | null;
  requirement_value: number;
  approved_value: number;
  allocated_value: number;
  /** This cycle plus every other approved cycle in the fiscal year. */
  fy_committed: number;
  /** Submitted Budgets on the farm group; null when there is none. */
  budget: number | null;
  draft_budget: number | null;
  budgets: string[];
  over_budget: boolean;
}

export interface CycleMoney {
  cycle: string;
  company: string;
  fiscal_year: string | null;
  currency: string;
  farms: FarmMoney[];
  warnings: string[];
  over_budget: string[];
  totals: { requirement_value: number; approved_value: number; allocated_value: number };
}

export function cycleMoney(cycle: string): Promise<CycleMoney> {
  return call<CycleMoney>(`${FIN}.cycle_money`, { cycle });
}

export interface DraftBudgetRow {
  cost_center: string;
  account: string;
  farm: string | null;
  amount: number;
  fiscal_year: string;
  budget: string | null;
  action: "create" | "update" | "unchanged" | "left alone";
  warning: string | null;
}

export function draftBudgets(
  cycle: string,
  dryRun = false,
): Promise<{
  cycle: string;
  fiscal_year: string | null;
  rows: DraftBudgetRow[];
  skipped: { farm: string | null; item_code: string; why: string }[];
  error?: string;
}> {
  return call(`${FIN}.draft_budgets`, { cycle, dry_run: dryRun ? 1 : 0 });
}

/** "December 2026": what a new cycle is called unless the GM says otherwise. */
export function defaultCycleName(d: Date = new Date()): string {
  return `${d.toLocaleString("en", { month: "long" })} ${d.getFullYear()}`;
}

/** Why a cycle's date range cannot be sent, or null. The server checks again. */
export function dateRangeProblem(start: string, end: string): string | null {
  if (!start || !end) return "Choose the cycle's start and end dates.";
  if (end < start) return "The end date cannot be before the start date.";
  return null;
}
