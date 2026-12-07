/**
 * Crop-protection finances endpoint (ported from mona).
 * Backend: upande_scp.serverscripts.reports.finances.chemical_cost_by_target
 * Gated to SCP General Manager / System Manager server-side.
 */
import { call } from "./frappe";

export type ProductKind = "chemical" | "foliar";

/**
 * One greenhouse x target figure, carrying its own provenance.
 *
 * `attributed` is pinned down by the product's own targets. `split` was divided
 * equally across the plan's targets because the product's targets do not match
 * them — a convention, not a measurement. The two always sum to `value`.
 */
export interface CostCell {
  value: number;
  attributed: number;
  split: number;
  /** item codes whose targets did not match the plan, behind `split` */
  split_items: string[];
}

export interface FinanceGreenhouseRow {
  greenhouse: string;
  kind: ProductKind;
  /** target name -> cell */
  costs: Record<string, CostCell>;
  total: number;
}

export interface FinanceFarm {
  farm: string;
  /** column order: pests and diseases, then "Nutrition" for foliars */
  targets: string[];
  rows: FinanceGreenhouseRow[];
  target_totals: Record<string, number>;
  total: number;
}

/** What treating one pest or disease cost over the period, across farms. */
export interface TargetCost {
  target: string;
  kind: "pest" | "disease";
  value: number;
  attributed: number;
  split: number;
  /** fraction (0..1) of all pest/disease spend */
  share: number;
  /** distinct greenhouses it was spent in */
  houses: number;
}

/** Spend with no work order targets — so no greenhouse and no target. */
export interface UnattributedEntry {
  farm: string;
  cost_center: string;
  kind: ProductKind;
  value: number;
  /** the Material Request it was issued against, if any */
  material_request?: string | null;
  /** who raised that request (the request's employee) */
  requested_by?: string | null;
  /** who issued it out of the store (the stock entry's creator) */
  issued_by?: string | null;
  issued_by_name?: string | null;
  stock_entries?: string[];
}

/** Unattributed spend rolled up by Material Request. */
export interface UnattributedByRequest {
  material_request: string | null;
  requested_by?: string | null;
  value: number;
  /** how many stock entries */
  stock_entries: number;
}

/** Unattributed spend rolled up by who issued it. */
export interface UnattributedByIssuer {
  issued_by: string | null;
  issued_by_name?: string | null;
  value: number;
  stock_entries: number;
}

/** Foliar products that reached one greenhouse over the period. */
export interface FoliarByGreenhouse {
  farm: string;
  greenhouse: string;
  value: number;
  items: { item_code: string; item_name: string; value: number; qty: number; uom: string | null }[];
}

/** A product with no targets recorded; its cost can only ever be split. */
export interface UntargetedItem {
  item_code: string;
  item_name: string;
  kind: ProductKind;
  value: number;
}

/** A consumed line valued at zero — counted as 0, listed so it is not missed. */
export interface NoValuationLine {
  stock_entry: string;
  posting_date: string;
  item_code: string;
  item_name: string;
  kind: ProductKind;
  qty: number;
  uom: string | null;
  greenhouse: string | null;
  farm: string;
}

export interface ChemicalCostReport {
  as_of: string;
  currency: string;
  /** item_code -> item_name, so codes can be shown as readable names */
  item_names: Record<string, string>;
  farms: FinanceFarm[];
  cost_per_target: TargetCost[];
  unattributed: UnattributedEntry[];
  /** absent on an older server */
  unattributed_by_mr?: UnattributedByRequest[];
  unattributed_by_issuer?: UnattributedByIssuer[];
  foliar_by_greenhouse?: FoliarByGreenhouse[];
  untargeted_items: UntargetedItem[];
  no_valuation: NoValuationLine[];
  totals_by_kind: Record<ProductKind, number>;
  grand_total: number;
}

export async function fetchChemicalCostByTarget(
  fromDate: string,
  toDate: string,
  opts: { farm?: string; crop?: string } = {},
): Promise<ChemicalCostReport> {
  return call<ChemicalCostReport>(
    "upande_scp.serverscripts.reports.finances.chemical_cost_by_target",
    {
      from_date: fromDate,
      to_date: toDate,
      ...(opts.farm ? { farm: opts.farm } : {}),
      ...(opts.crop ? { crop: opts.crop } : {}),
    },
  );
}

// ── Budget view (B7) ─────────────────────────────────────────────────────

export interface BudgetFigures {
  /** GL Entry on the farm's cost-centre subtree; null when the farm has no cost centre. */
  actual: number | null;
  /** Submitted ERPNext Budgets (annual amounts) for the fiscal years in the period. */
  budget: number;
  /** SCP-drafted Budgets awaiting the GM's submit. */
  draft_budget: number;
  /** Value of procurement cycles approved for periods overlapping this one. */
  approved: number;
  /** The target report's figure: product valued as it leaves the store for use. */
  stock_based: number;
  /** stock_based minus actual — mostly product moved into a CSU but not yet sprayed. */
  reconciling: number | null;
}

export interface BudgetFarm extends BudgetFigures {
  farm: string;
  company: string | null;
  cost_center: string | null;
  mapped: boolean;
  kinds: Record<ProductKind, BudgetFigures>;
}

export interface OutsideSpend {
  company: string;
  cost_center: string;
  kind: ProductKind;
  amount: number;
}

export interface BudgetReport {
  as_of: string;
  currency: string;
  from_date: string;
  to_date: string;
  fiscal_years: Record<string, string[]>;
  farms: BudgetFarm[];
  /** Same accounts, booked on cost centres under no mapped farm (e.g. Main - KR). */
  outside: OutsideSpend[];
  outside_total: number;
  stock_unassigned: number;
  totals: Omit<BudgetFigures, "actual" | "reconciling"> & { actual: number; reconciling: number };
  notes: string[];
}

export async function fetchBudgetVsActual(
  fromDate: string,
  toDate: string,
  opts: { crop?: string } = {},
): Promise<BudgetReport> {
  return call<BudgetReport>(
    "upande_scp.serverscripts.reports.finance_budget.budget_vs_actual",
    {
      from_date: fromDate,
      to_date: toDate,
      ...(opts.crop ? { crop: opts.crop } : {}),
    },
  );
}

const FIN = "upande_scp.serverscripts.reports.finances";

/** The key of the matrix column holding stock that cannot be pinned to a greenhouse. */
export const UNACCOUNTED_KEY = "__unaccounted__";
/** Filter value meaning "no material request / no issuer recorded". */
export const NONE_KEY = "__none__";

export interface MatrixCell {
  value: number;
  qty: number;
}

export interface MatrixColumn extends MatrixCell {
  key: string;
  label: string;
  farm: string | null;
}

export interface MatrixRow extends MatrixCell {
  item_code: string;
  item_name: string;
  kind: ProductKind;
  uom: string | null;
  /** column key -> cell */
  cells: Record<string, MatrixCell>;
}

/** Chemicals and foliars by greenhouse. Totals cover every row, not just the page. */
export interface ChemicalMatrix {
  columns: MatrixColumn[];
  rows: MatrixRow[];
  grand_total: number;
  unaccounted_total: number;
  total_rows: number;
  page: number;
  page_size: number;
  currency: string;
  /** every farm in scope, before the farm filter, to fill the picker */
  farm_options: string[];
  report_grand_total: number;
}

export async function fetchChemicalMatrix(
  fromDate: string,
  toDate: string,
  opts: { farm?: string; crop?: string; page?: number; pageSize?: number; query?: string } = {},
): Promise<ChemicalMatrix> {
  return call<ChemicalMatrix>(`${FIN}.chemical_matrix`, {
    from_date: fromDate,
    to_date: toDate,
    page: opts.page ?? 1,
    page_size: opts.pageSize ?? 25,
    ...(opts.farm ? { farm: opts.farm } : {}),
    ...(opts.crop ? { crop: opts.crop } : {}),
    ...(opts.query ? { query: opts.query } : {}),
  });
}

/** One unaccounted stock entry. */
export interface UnaccountedTransfer {
  stock_entry: string;
  posting_date: string;
  from_warehouse: string | null;
  farm: string;
  material_request: string | null;
  issued_by: string | null;
  issued_by_name: string | null;
  value: number;
  items: number;
}

export interface UnaccountedTransfers {
  rows: UnaccountedTransfer[];
  total: number;
  total_value: number;
  page: number;
  page_size: number;
}

export async function fetchUnaccountedTransfers(
  fromDate: string,
  toDate: string,
  opts: {
    farm?: string;
    crop?: string;
    materialRequest?: string;
    issuedBy?: string;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<UnaccountedTransfers> {
  return call<UnaccountedTransfers>(`${FIN}.unattributed_transfers`, {
    from_date: fromDate,
    to_date: toDate,
    page: opts.page ?? 1,
    page_size: opts.pageSize ?? 25,
    ...(opts.farm ? { farm: opts.farm } : {}),
    ...(opts.crop ? { crop: opts.crop } : {}),
    ...(opts.materialRequest ? { material_request: opts.materialRequest } : {}),
    ...(opts.issuedBy ? { issued_by: opts.issuedBy } : {}),
  });
}

export interface StockEntryDetail {
  name: string;
  posting_date: string;
  posting_time: string;
  created: string;
  stock_entry_type: string | null;
  purpose: string | null;
  from_warehouse: string | null;
  to_warehouse: string | null;
  work_order: string | null;
  remarks: string | null;
  made_by: string;
  made_by_name: string;
  material_requests: string[];
  currency: string;
  total: number;
  items: {
    item_code: string;
    item_name: string;
    qty: number;
    uom: string | null;
    rate: number;
    amount: number;
    from_warehouse: string | null;
    to_warehouse: string | null;
  }[];
}

export async function fetchStockEntryDetail(name: string): Promise<StockEntryDetail> {
  return call<StockEntryDetail>(`${FIN}.stock_entry_detail`, { name });
}
