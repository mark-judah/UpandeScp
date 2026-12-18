/**
 * Whitelisted endpoints for the unified Spray Plan Settings page.
 *
 * Backend: upande_scp.serverscripts.spray_plan_creator.settings.*
 * Permission: General Manager / System Manager only (gated server-side).
 */

import { call } from "./frappe";

const PREFIX = "upande_scp.serverscripts.spray_plan_creator.settings";

// ───────── Spray Plan Settings ─────────

export interface SprayPlanSettings {
  intro_note: string;
  irac_rotation_window_days: number;
  frac_rotation_window_days: number;
  weather_wind_green_max_kmh: number;
  weather_wind_red_min_kmh: number;
  weather_rain_green_max_pct: number;
  weather_rain_red_min_pct: number;
  weather_temp_green_min_c: number;
  weather_temp_green_max_c: number;
  weather_temp_red_max_c: number;
  weather_temp_red_min_c: number;
  default_chemical_expense_account: string;
  default_chemical_difference_account: string;
  /** Overrides the raw-consumption credit on Chemical Mixing. Blank = source warehouse account. */
  spray_raw_chemical_account: string;
  /** Tank-mix value in on Mixing, out on Spray. Blank = CSU/WIP warehouse account. */
  spray_tank_mix_account: string;
  /** P&L expense debited on Chemical Spray. Blank = the default chemical expense account. */
  spray_expense_account: string;
  /**
   * Stamp the plan's own cost centre on every CSU Chemical Transfer row, the
   * way Chemical Mixing and Chemical Spray already do. Off hands the transfer
   * back to ERPNext's chain (Item Default buying cost centre, then the Company
   * default) — which throws outright when both are blank.
   */
  stamp_transfer_cost_center: number;
  bypass_owner_check: number;
  allow_submit_without_biometric: number;
  auto_cancel_enabled: number;
  auto_cancel_apply_to_backlog: number;
  auto_cancel_dormant_days: number;
  /** A plan holds its chemicals this many days after it is planned (also the planning window). */
  reservation_window_days: number;
  /** Read-only — stamped server-side when auto-cancel is first enabled. */
  auto_cancel_activated_on: string;
  /**
   * On a plan's own spray date, the deadline after which it can no longer be
   * postponed and the spray can no longer be started.
   */
  spray_cutoff_time: string;
  postponement_max_days: number;
  /** Extra minutes for declaring only — never for starting a late spray. */
  postponement_grace_minutes: number;
  /**
   * Crew availability on the spray date. Off: no check. Warn: the crew is saved,
   * the plan gets a comment and the supervisor a warning. Block: a member on
   * approved leave (or not clocked in, when required) cannot be confirmed.
   * Offline syncs and planning only ever warn. Blank reads back as Warn.
   */
  crew_leave_check: "Off" | "Warn" | "Block";
  /** 1 = a crew member also needs an IN check-in on the spray date. */
  crew_require_checkin: number;
  /**
   * Does each spray supervisor on a plan hold the SCP Spray Supervisor role on their
   * user? Off: no check. Warn (blank reads as Warn): saved with a message. Block: refused.
   */
  spray_supervisor_role_check: "Off" | "Warn" | "Block";
  /** Plans saved with no spray team at all. Blank reads as Block. */
  spray_plan_requires_team: "Off" | "Warn" | "Block";
  /** A spray cannot start while a member has no check-in today. Blank reads as Off. */
  spray_checkin_check: "Off" | "Warn" | "Block";
  loaning_enabled: number;
  /**
   * OFF (default): each farm's proportional share of a chemical purchase is
   * rounded DOWN to a measurable step and the indivisible remainder stays in the
   * general store. ON: the leftover steps go to the largest fractions and each
   * farm's shortfall is carried as a credit against its next request.
   */
  allocation_balancing_enabled: number;
  loaning_depletion_pct: number;
  loaning_timeout_hours: number;
  progress_email_enabled: number;
  progress_email_hour: number;
  /** Email Account every SCP report, digest and notification email is sent from. "" = the site's default outgoing account. */
  report_email_account: string;
  /** Weekly emails: on/off and the weekday each goes out (Monday..Sunday). */
  spray_records_email_enabled?: number;
  spray_records_email_day?: string;
  avocado_scout_email_enabled?: number;
  avocado_scout_email_day?: string;
  /** Every report email's schedule (farm clock, EAT). The server fills defaults = the old crons. */
  report_email_schedule?: Record<string, ReportSchedule>;
  /** ISO local time each report last went out / is next due. Read-only. */
  report_email_last_sent?: Record<string, string>;
  report_email_next?: Record<string, string | null>;
  /** One sending account per company; a company with no row uses report_email_account. */
  report_sender_accounts?: ReportSenderRow[];
  /**
   * Scouting capture (pieces 5–6), read by the scout app with its
   * observations. 1 = the app draws the camera / the Comments tab; 0 = it does
   * not offer them at all. The server reads an unset switch as 1.
   */
  allow_scout_photos: number;
  allow_scout_comments: number;
  /** Scout app greeting card (birthday / milestone / encouragement). Unset reads as 1. */
  scout_greetings_enabled?: number;
  /** Highest count one observation or trap pest may carry on the handset (1–10000). */
  max_count_per_observation: number;
  /** Per trap pest: must a catch carry a photo (Traps section). A pest with no row is not required. */
  trap_photo_rules: { pest: string; photo_required: number }[];
  /** Pests a trap has caught — the rows the Traps section offers. Read-only. */
  trap_pests?: string[];
  /**
   * How a sprayer confirms each chemical taken from the CSU.
   * "labels" requires scanning the printed QR; "tick" lets them tick to
   * confirm instead. The server reads anything unset or unknown as "labels",
   * so the scan check is never dropped by accident.
   */
  csu_scan_verification: "labels" | "tick";
  allowed_farms: { farm: string }[];
  exclude_keywords: { keyword: string }[];
}

export type ReportFrequency = "Daily" | "Weekly" | "Every N days" | "Monthly";

export interface ReportSchedule {
  enabled: number;
  frequency: ReportFrequency;
  weekdays: string[];
  /** HH:MM on the farm clock (EAT). */
  time: string;
  interval_days: number;
  month_day: number;
}

export interface FarmCoord {
  farm: string;
  lat: number;
  lon: number;
  default_zoom: number;
}

export interface MapSettings {
  lat: number;
  lon: number;
  default_zoom: number;
  farm_coordinates: FarmCoord[];
}

export interface SettingsBundle {
  spray_plan: SprayPlanSettings;
  map_settings: MapSettings;
  farms: string[];
}

export async function fetchSettingsBundle(): Promise<SettingsBundle> {
  return call<SettingsBundle>(`${PREFIX}.get_settings_bundle`);
}

export async function saveSprayPlanSettings(
  payload: SprayPlanSettings,
): Promise<{ ok: true }> {
  return call(`${PREFIX}.save_spray_plan_settings`, {
    payload: JSON.stringify(payload),
  });
}

/** Save only the trap photo rules (the Zero tolerance tab owns them; the server leaves every other setting alone). */
export async function saveTrapPhotoRules(
  rules: SprayPlanSettings["trap_photo_rules"],
): Promise<{ ok: true }> {
  return call(`${PREFIX}.save_spray_plan_settings`, {
    payload: JSON.stringify({ trap_photo_rules: rules }),
  });
}

export interface ReportEmailAccount {
  name: string;
  email_id: string;
  is_default: number;
  server: string;
  /** Emails this account sent in the last 60 minutes — how busy it is. */
  last_hour: number;
  /** Waiting to send on it right now. */
  queued: number;
  /** Errored in the last 24 hours — the account may not deliver. */
  failed: number;
}

export interface ReportSenderRow {
  company: string;
  email_account: string;
}

export interface ReportEmailAccounts {
  /** Every Company, for the Add company picker. */
  companies?: string[];
  chosen: string | null;
  /** False when the saved account was deleted or lost outgoing — reports fall back to the default. */
  chosen_valid: boolean;
  default: string | null;
  /** Not failing, then least busy (sent last hour + queued). */
  suggested: string | null;
  as_of: string;
  accounts: ReportEmailAccount[];
}

export async function fetchReportEmailAccounts(): Promise<ReportEmailAccounts> {
  return call<ReportEmailAccounts>(`${PREFIX}.get_report_email_accounts`);
}

export async function saveFarmCoordinates(
  payload: MapSettings,
): Promise<{ ok: true }> {
  return call(`${PREFIX}.save_farm_coordinates`, {
    payload: JSON.stringify(payload),
  });
}

// ───────── Targets (pests + diseases) ─────────

export interface TargetRow {
  /** Frappe primary key — also what we send when linking on a chemical. */
  name: string;
  common_name?: string | null;
  scientific_name?: string | null;
  /** Hex color when defined on the doctype (Pest / Plant Disease). */
  pests_legend_color?: string | null;
  disease_legend_color?: string | null;
}

export interface TargetsResponse {
  pests: TargetRow[];
  diseases: TargetRow[];
}

export async function fetchTargets(): Promise<TargetsResponse> {
  return call<TargetsResponse>(`${PREFIX}.list_targets`);
}

// ───────── Codes (IRAC / FRAC / GHS) ─────────

export interface CodesResponse {
  irac: { name: string }[];
  frac: { name: string }[];
  ghs: { name: string }[];
}

export async function fetchCodes(): Promise<CodesResponse> {
  return call<CodesResponse>(`${PREFIX}.list_codes`);
}

// ───────── Chemicals ─────────

export interface ChemicalTarget {
  pest: string;
  disease: string;
}

/** Item.custom_type — drives the chemical class badge in the UI. */
/** A Spray Product Type name (a list on the site, not a fixed set); "" = unclassified. */
export type ChemicalType = string;

/** Item.custom_toxicity — WHO hazard classification (I most toxic, IV least). */
export type ToxicityClass = "" | "I" | "II" | "III" | "IV";

/** Distinguishes "treats pests/diseases" items from "feeds the plant"
 *  items. Fertilizers don't get a target picker; chemicals do. */
export type ChemicalKind = "chemical" | "fertilizer";

/** One row of a Spray Product's crop_rates table. `crop` "" = every crop. */
export interface CropRateRow {
  crop: string;
  basis: "Water" | "Hectarage";
  lower_rate_limit: number;
  upper_rate_limit: number;
  /** the denominator: per `per_qty` of `per_uom`; blank reads as 1000 Litre / 1 Hectare */
  per_qty?: number;
  per_uom?: string;
  rate_line?: string;
}

/** The UOMs each determinant offers (ERPNext Volume / Area units that convert to Litre / m²). */
export type RateUoms = { Water: string[]; Hectarage: string[] };

export function fetchRateUoms(): Promise<RateUoms> {
  return call<RateUoms>("upande_scp.serverscripts.common.spray_rates.get_rate_uoms");
}

/** The enabled Spray Product Types, for the class picker. */
export async function fetchProductTypes(): Promise<string[]> {
  const rows = await call<Array<{ name: string }>>("frappe.client.get_list", {
    doctype: "Spray Product Type",
    fields: ["name"],
    filters: { disabled: 0 },
    order_by: "name asc",
    limit_page_length: 0,
  });
  return (rows || []).map((r) => r.name);
}

export interface ChemicalRow {
  item_code: string;
  item_name: string;
  item_group: string;
  stock_uom: string;
  disabled: number;
  enabled: boolean;
  /** Moved out of the spray products (unused on every farm); restorable from the Chemicals page. */
  retired?: number;
  kind: ChemicalKind;
  custom_lower_rate_limit: number | null;
  custom_upper_rate_limit: number | null;
  crop_rates?: CropRateRow[];
  custom_low_stock_threshold: number | null;
  custom_type: ChemicalType | null;
  custom_toxicity: ToxicityClass | null;
  custom_reentry_interval_hrs: number | null;
  custom_frac_moa?: string | null;
  custom_irac_moa?: string | null;
  custom_ghs_description?: string | null;
  irac: string[];
  frac: string[];
  ghs: string[];
  targets: ChemicalTarget[];
  active_ingredients: string[];
  /** Per-ingredient concentration (drives the logsheet's % a.i and total a.i). */
  active_ingredient_rows?: { ingredient: string; concentration: number; unit: string }[];
  /** Fairtrade Hazardous Materials List category. */
  custom_fairtrade_hml?: string | null;
  custom_phi_days?: number | null;
}

export interface ChemicalsResponse {
  items: ChemicalRow[];
  total: number;
  page: number;
  page_size: number;
}

export async function fetchChemicals(args: {
  query?: string;
  page?: number;
  page_size?: number;
  only_enabled?: boolean;
  kind?: ChemicalKind | "";
}): Promise<ChemicalsResponse> {
  return call<ChemicalsResponse>(`${PREFIX}.list_chemicals`, {
    query: args.query || "",
    page: args.page || 1,
    page_size: args.page_size || 50,
    only_enabled: args.only_enabled ? 1 : 0,
    kind: args.kind || "",
  });
}

export interface SaveChemicalPayload {
  enabled?: boolean;
  lower_rate_limit?: number;
  upper_rate_limit?: number;
  crop_rates?: CropRateRow[];
  low_stock_threshold?: number;
  type?: ChemicalType;
  toxicity?: ToxicityClass;
  reentry_interval_hrs?: number;
  irac?: string[];
  frac?: string[];
  ghs?: string[];
  frac_moa?: string;
  irac_moa?: string;
  ghs_description?: string;
  targets?: ChemicalTarget[];
  active_ingredients?: (string | { ingredient: string; concentration?: number | string; unit?: string })[];
  fairtrade_hml?: string;
  phi_days?: number;
}

export async function saveChemical(
  itemCode: string,
  payload: SaveChemicalPayload,
): Promise<{ ok: true; item_code: string }> {
  return call(`${PREFIX}.save_chemical`, {
    item_code: itemCode,
    payload: JSON.stringify(payload),
  });
}

// ── Timezone ──────────────────────────────────────────────────────────────
// ERPNext's System Settings → Time Zone governs every timestamp, notification and
// scheduled job; there is no second clock. So this is read-only here, alongside what
// the farms' own coordinates say it should be — a mismatch is how the original bug
// went unnoticed for the site's whole life.

const TZ_NS = "upande_scp.serverscripts.common.timezone";

export interface TimezoneReport {
  erp_timezone: string;
  erp_offset: string;
  app_timezone: string;
  app_offset: string;
  follows_erp: boolean;
  /** Inferred from farm coordinates. Null when there is nothing to infer from. */
  expected_timezone: string | null;
  expected_offset: string | null;
  locked: boolean;
  warnings: string[];
  now_erp: string;
  now_utc: string;
  now_app: string | null;
  affected: string[];
}

export async function fetchTimezoneReport(): Promise<TimezoneReport | null> {
  try {
    return await call<TimezoneReport>(`${TZ_NS}.timezone_report`);
  } catch {
    return null;
  }
}

export async function fetchAvailableTimezones(): Promise<string[]> {
  try {
    return (await call<string[]>(`${TZ_NS}.available_timezones`)) || [];
  } catch {
    return [];
  }
}

export function setTimezoneLock(locked: boolean): Promise<TimezoneReport> {
  return call<TimezoneReport>(`${TZ_NS}.set_lock`, { locked: locked ? 1 : 0 });
}

/** Blank means "follow ERPNext", which is almost always what you want. */
export function setAppTimezone(name: string): Promise<TimezoneReport> {
  return call<TimezoneReport>(`${TZ_NS}.set_app_timezone`, { name });
}

// ───────── Per-crop spray-plan overrides ─────────

export interface CropSettings {
  crop: string;
  /** What the site default is, for every overridable key. */
  defaults: Record<string, string | number>;
  /** What is actually in force for this crop — the default, or its override. */
  effective: Record<string, string | number>;
  /** Which keys this crop overrides. Everything else inherits. */
  overridden: string[];
  /** fieldname → why a crop may differ. Rendered as the field's help text, so
   *  the reason a knob is per-crop is visible where it is being changed. */
  overridable: Record<string, string>;
  /** The farms this crop is grown on — used to scope the per-farm tabs. */
  farms: string[];
}

export async function fetchCropSettings(crop: string): Promise<CropSettings> {
  return call<CropSettings>(`${PREFIX}.get_crop_settings`, { crop });
}

/** Replaces this crop's overrides with exactly `values`. A key left out, or set
 *  to "", goes back to inheriting the site default. */
export async function saveCropSettings(
  crop: string,
  values: Record<string, string>,
): Promise<{ crop: string; overridden: string[] }> {
  return call(`${PREFIX}.save_crop_settings`, {
    crop,
    payload: JSON.stringify(values),
  });
}

// ── Chemical setup worklist ───────────────────────────────────────────────
// Chemicals actually sprayed lately whose master data is incomplete.

export interface ChemicalSetupRow {
  item_code: string;
  item_name: string;
  product: string | null;
  type?: string | null;
  times_sprayed: number;
  gaps: string[];
  no_product: number;
}

export interface ChemicalSetupResponse {
  days: number;
  chemicals_used: number;
  with_gaps: number;
  counts: Record<string, number>;
  labels: Record<string, string>;
  rows: ChemicalSetupRow[];
}

export async function fetchChemicalSetup(days = 90): Promise<ChemicalSetupResponse> {
  return call<ChemicalSetupResponse>(
    "upande_scp.serverscripts.spray_plan_creator.chemical_setup.get_chemical_setup",
    { days },
  );
}

// ───────── Retiring unused spray products ─────────
// Backend: upande_scp.serverscripts.spray_plan_creator.product_retirement.*

const RETIRE = "upande_scp.serverscripts.spray_plan_creator.product_retirement";

export interface UnusedProductRow {
  item: string;
  item_name: string;
  type: "Chemical" | "Foliar";
  last_used: string | null;
  last_used_farm: string | null;
  farms_used: Record<string, string>;
  plans: number;
  stock: number;
  reason: string;
}

export interface UnusedProductsReview {
  days: number;
  cutoff: string;
  dry_run: boolean;
  total_active: number;
  to_retire: number;
  retired: number;
  by_type: Record<string, number>;
  kept: { used: number; open_plan: number; recent: number; in_stock: number };
  items: UnusedProductRow[];
}

export interface RetiredProductRow {
  item: string;
  item_name: string;
  type: "Chemical" | "Foliar";
  retired_on: string | null;
  reason: string | null;
}

/** What would be retired (dry run). Nothing changes. */
export function reviewUnusedProducts(days = 365, skipInStock = true): Promise<UnusedProductsReview> {
  return call<UnusedProductsReview>(`${RETIRE}.retire_unused_products`, {
    dry_run: 1,
    days,
    skip_in_stock: skipInStock ? 1 : 0,
  });
}

/** Retire the reviewed products (or the ticked subset). */
export function applyRetireUnusedProducts(
  days = 365,
  skipInStock = true,
  items?: string[],
): Promise<UnusedProductsReview> {
  return call<UnusedProductsReview>(`${RETIRE}.retire_unused_products`, {
    dry_run: 0,
    days,
    skip_in_stock: skipInStock ? 1 : 0,
    ...(items ? { items: JSON.stringify(items) } : {}),
  });
}

export function fetchRetiredProducts(query = ""): Promise<RetiredProductRow[]> {
  return call<RetiredProductRow[]>(`${RETIRE}.list_retired_products`, { query });
}

export function restoreProducts(items: string[]): Promise<{ restored: number }> {
  return call<{ restored: number }>(`${RETIRE}.restore_product`, { items: JSON.stringify(items) });
}
