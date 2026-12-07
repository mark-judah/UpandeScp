/**
 * Biological planning endpoints: requests on the application plan, hot-spot suggestions, the
 * approval, applicators and their duties, and a predator's stages and kill rates.
 * Backend: upande_scp.serverscripts.biologicals.bio_request / .duties / .predator_profile.
 * Lists travel as JSON strings, like the spray-compliance calls.
 */
import { call } from "./frappe";

const REQ = "upande_scp.serverscripts.biologicals.bio_request";
const DUT = "upande_scp.serverscripts.biologicals.duties";
const PRO = "upande_scp.serverscripts.biologicals.predator_profile";

export interface BioItem {
  item_code: string;
  item_name: string;
  stock_uom: string;
  item_group: string;
  predator: string | null;
  stages: string[];
  uoms: { uom: string; conversion_factor: number }[];
  /** Stock in the farm's store, when a store was asked for. */
  balance: number | null;
}

export interface RequestConfig {
  greenhouses: { name: string; farm: string; store: string | null; can_create: boolean; can_approve: boolean }[];
  can_create: boolean;
  can_approve: boolean;
  today: string;
}

export interface Applicator {
  employee: string;
  employee_name: string;
  designation?: string | null;
  image?: string | null;
  is_scout?: boolean;
}

export interface SuggestionPredator {
  predator: string;
  item: string;
  item_name: string;
  uom: string | null;
  efficacy: string;
  prey_stage: string;
}

export interface BioSuggestion {
  alert: string;
  greenhouse: string;
  farm: string | null;
  observation: string;
  stage: string;
  alert_type: string;
  section_label: string;
  action: string | null;
  band: string | null;
  value: number | null;
  unit: string | null;
  predators: SuggestionPredator[];
  /** Planned date of a request for this pest's predator in the last 14 days, if any. */
  requested_on: string | null;
}

export interface RequestItemInput {
  item_code: string;
  quantity: number;
  uom?: string;
  stage?: string | null;
}

export type RequestStatus = "Pending Approval" | "Approved" | "Transferred" | "Issued" | "Rejected" | "Cancelled";

export interface BioRequestRow {
  name: string;
  greenhouse: string;
  warehouse: string;
  farm: string;
  status: RequestStatus;
  planned_date: string;
  requested_by: string | null;
  reason: string | null;
  alert: string | null;
  source_store: string | null;
  approved_by: string | null;
  transfer_entry: string | null;
  rejected_reason: string | null;
  items: {
    predator: string; stage: string | null; item: string; item_name: string;
    quantity: number; uom: string; batch_no: string | null;
  }[];
  applicators: { employee: string; employee_name: string }[];
  duties: number;
  duties_issued: number;
  can_approve: boolean;
  can_cancel: boolean;
  warnings?: string[];
}

export const fetchBioItems = (q: string, store?: string) =>
  call<BioItem[]>(`${REQ}.list_biological_items`, { q: q || undefined, store: store || undefined });

export const fetchRequestConfig = (crop = "Rose") => call<RequestConfig>(`${REQ}.get_request_config`, { crop });

export const searchApplicators = (q: string, greenhouse?: string) =>
  call<Applicator[]>(`${REQ}.search_applicators`, { q: q || undefined, greenhouse: greenhouse || undefined });

export const fetchSuggestions = (crop = "Rose", farm?: string, greenhouse?: string) =>
  call<BioSuggestion[]>(`${REQ}.suggestions`, { crop, farm: farm || undefined, greenhouse: greenhouse || undefined });

export const checkBioRequest = (greenhouse: string, items: RequestItemInput[], plannedDate: string) =>
  call<{ warnings: string[] }>(`${REQ}.check_request`, {
    greenhouse, items: JSON.stringify(items), planned_date: plannedDate,
  });

export const createBioRequest = (a: {
  greenhouse: string;
  plannedDate: string;
  items: RequestItemInput[];
  applicators: string[];
  reason?: string;
  alert?: string | null;
}) =>
  call<{ name: string; warnings: string[] }>(`${REQ}.create_request`, {
    greenhouse: a.greenhouse,
    planned_date: a.plannedDate,
    items: JSON.stringify(a.items),
    applicators: JSON.stringify(a.applicators),
    reason: a.reason || undefined,
    alert: a.alert || undefined,
  });

export const fetchBioRequests = (a: { crop?: string; status?: string; farm?: string; withWarnings?: boolean } = {}) =>
  call<BioRequestRow[]>(`${REQ}.list_requests`, {
    crop: a.crop ?? "Rose",
    status: a.status || undefined,
    farm: a.farm || undefined,
    with_warnings: a.withWarnings ? 1 : 0,
  });

export const approveBioRequest = (name: string) =>
  call<{ name: string; status: string }>(`${REQ}.approve_request`, { name });
export const rejectBioRequest = (name: string, reason?: string) =>
  call<{ name: string; status: string }>(`${REQ}.reject_request`, { name, reason: reason || undefined });
export const cancelBioRequest = (name: string) =>
  call<{ name: string; status: string }>(`${REQ}.cancel_request`, { name });

export interface ApplicatorPlace {
  place: string;
  issued: number;
  quantity: number;
}

export interface ApplicatorRow {
  employee: string;
  employee_name: string;
  image: string;
  rank: number | null;
  assigned: number;
  issued: number;
  pending: number;
  on_time: number;
  on_time_pct: number | null;
  overdue: number;
  quantity: number;
  /** places (greenhouse, or block for tree and hexa crops) with an issued duty */
  places: number;
  place_list: ApplicatorPlace[];
  farms: string[];
  last_activity: string | null;
}

export interface ApplicatorDuty {
  duty: string;
  request: string;
  greenhouse: string;
  farm?: string | null;
  applicator: string;
  applicator_name: string | null;
  predator: string;
  stage: string | null;
  item_name: string;
  quantity: number;
  uom: string;
  planned_date: string;
  status: "Scheduled" | "Issued" | "Cancelled";
  issued_at: string | null;
  on_time: boolean;
}

export interface ApplicatorKpis {
  assigned: number;
  issued: number;
  pending: number;
  overdue: number;
  on_time: number;
  on_time_pct: number | null;
  quantity: number;
  places: number;
  applicators: number;
  last_activity: string | null;
}

export interface ApplicatorsPayload {
  from_date: string;
  to_date: string;
  kpis: ApplicatorKpis;
  rows: ApplicatorRow[];
  duties: ApplicatorDuty[];
  farms: string[] | null;
}

export const fetchApplicators = (a: { crop?: string; farm?: string; from_date?: string; to_date?: string }) =>
  call<ApplicatorsPayload>(`${DUT}.get_applicators`, {
    crop: a.crop ?? "Rose", farm: a.farm || undefined, from_date: a.from_date, to_date: a.to_date,
  });

export interface PredatorImpact {
  ingredient: string;
  ingredient_kind: string | null;
  stage: string | null;
  impact_class: string;
  cls: number;
  effect: "kills" | "friendly" | "unknown";
  mortality_pct: number;
  persistence_days: number;
  exposure: string | null;
  verified: boolean;
  source: string | null;
}

export interface PredatorProfile {
  predator: string;
  scientific_name: string | null;
  item: string | null;
  stages: { stage: string; reading_type: string }[];
  targets: { pest: string; efficacy: string; prey_stage: string }[];
  impacts: PredatorImpact[];
  no_data: string[];
  classes: string[];
  exposures: string[];
  stage_options: string[];
  can_edit: boolean;
}

export const fetchPredatorProfile = (predator: string) =>
  call<PredatorProfile>(`${PRO}.get_predator_profile`, { predator });

export const savePredatorImpact = (a: {
  predator: string;
  ingredient: string;
  impact_class: string;
  stage?: string | null;
  mortality_pct?: number | null;
  persistence_days?: number | null;
  exposure?: string | null;
  source?: string | null;
  verified?: boolean;
}) =>
  call(`${PRO}.save_predator_impact`, {
    predator: a.predator,
    ingredient: a.ingredient,
    impact_class: a.impact_class,
    stage: a.stage || undefined,
    mortality_pct: a.mortality_pct ?? undefined,
    persistence_days: a.persistence_days ?? undefined,
    exposure: a.exposure || undefined,
    source: a.source || undefined,
    verified: a.verified ? 1 : 0,
  });

export const deletePredatorImpact = (predator: string, ingredient: string, stage?: string | null) =>
  call(`${PRO}.delete_predator_impact`, { predator, ingredient, stage: stage || undefined });

export const setPredatorStages = (predator: string, stages: string[]) =>
  call(`${PRO}.set_predator_stages`, { predator, stages: JSON.stringify(stages) });

/** Settings > Biologicals: whether this site uses predators and which Item Groups hold them. */
export interface BiologicalSetup {
  uses_predators: boolean;
  groups: string[];
  item_groups: string[];
  predators: number;
  predators_linked: number;
  crops: string[];
  setup: boolean;
}

const AVAIL = "upande_scp.serverscripts.biologicals.availability";

export const fetchBiologicalSetup = () => call<BiologicalSetup>(`${AVAIL}.get_biological_setup`);

export const saveBiologicalSetup = (usesPredators: boolean, groups: string[]) =>
  call<BiologicalSetup>(`${AVAIL}.save_biological_setup`, {
    uses_predators: usesPredators ? 1 : 0,
    groups: JSON.stringify(groups),
  });
