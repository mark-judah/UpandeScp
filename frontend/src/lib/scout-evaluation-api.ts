import { call } from "@/lib/frappe";

/** Scout evaluation (server: upande_scp.serverscripts.scouting.evaluation). */
const M = "upande_scp.serverscripts.scouting.evaluation";

export type MatchLevel = "Bed" | "Zone" | "Greenhouse" | "None";
export type Outcome = "Agree" | "Count differs" | "Missed by scout" | "Not found by evaluator";

export interface EvaluationScoutBrief {
  scout: string;
  scout_name: string;
  accuracy: number | null;
}

export interface EvaluationListRow {
  name: string;
  date: string;
  crop: string;
  evaluator: string;
  evaluator_name: string;
  status: "Open" | "Finished";
  entries: number;
  overall_accuracy: number | null;
  scouts: EvaluationScoutBrief[];
}

export interface EvaluationScoutRow {
  scout: string;
  scout_name: string;
  entries_compared: number;
  items_compared: number;
  accuracy: number | null;
  avg_time_gap_minutes: number | null;
  bed_matches: number;
  zone_matches: number;
}

export interface EvaluationMatch {
  scout: string;
  scout_name: string;
  scout_entry?: string;
  evaluator_entry?: string;
  greenhouse_or_block: string;
  bed_or_row: string | null;
  zone: string | null;
  subject_type: "Pest" | "Disease";
  subject: string;
  subject_name?: string;
  stage: string | null;
  scout_count: number | null;
  evaluator_count: number | null;
  match_level: MatchLevel;
  distance_m: number | null;
  evaluator_gps_accuracy: number | null;
  scout_gps_accuracy: number | null;
  time_gap_minutes: number | null;
  stale: 0 | 1 | boolean;
  outcome: Outcome;
  score: number | null;
}

export interface EvaluationCell {
  greenhouse: string;
  cell: string;
  x: number;
  y: number;
  scout_value: number;
  evaluator_value: number;
  difference: number;
  highlight: boolean;
}

export interface EvaluationDetail {
  name: string;
  date: string;
  crop: string;
  evaluator: string;
  evaluator_name?: string;
  status: "Open" | "Finished";
  entries: number;
  overall_accuracy: number | null;
  scouts: EvaluationScoutRow[];
  matches: EvaluationMatch[];
  cells: EvaluationCell[];
  subjects: string[];
}

export interface ScoutAccuracyRow {
  scout: string;
  scout_name: string;
  evaluations: number;
  items_compared: number;
  accuracy: number | null;
}

export interface ListFilters {
  crop?: string;
  from_date?: string;
  to_date?: string;
  scout?: string;
  evaluator?: string;
}

/** `call` may hand back the Frappe envelope or the bare value. */
function unwrap<T>(resp: unknown): T {
  const r = resp as { message?: T } | null;
  return (r && typeof r === "object" && "message" in r ? (r.message as T) : (resp as T));
}

/** Drop empty filters so the server sees "not given", not "". */
function clean<T extends object>(o: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v != null));
}

export async function listEvaluations(f: ListFilters = {}): Promise<EvaluationListRow[]> {
  return unwrap<EvaluationListRow[]>(await call(`${M}.list_evaluations`, clean(f))) ?? [];
}

export async function getEvaluation(name: string, subject?: string): Promise<EvaluationDetail> {
  return unwrap<EvaluationDetail>(await call(`${M}.get_evaluation`, clean({ name, subject })));
}

export async function scoutAccuracy(f: Omit<ListFilters, "scout" | "evaluator"> = {}): Promise<ScoutAccuracyRow[]> {
  return unwrap<ScoutAccuracyRow[]>(await call(`${M}.scout_accuracy`, clean(f))) ?? [];
}

export async function myEvaluationStatus(): Promise<{
  is_evaluator: boolean;
  open: null | { name: string; date: string; crop: string; entries: number };
}> {
  return unwrap(await call(`${M}.my_evaluation_status`));
}

export async function finishEvaluation(date?: string, crop?: string) {
  return unwrap<{
    name: string;
    date: string;
    crop: string;
    status: "Finished";
    entries: number;
    overall_accuracy: number;
    scouts: { scout: string; scout_name: string; accuracy: number; items_compared: number; avg_time_gap_minutes: number | null }[];
  }>(await call(`${M}.finish_evaluation`, clean({ date, crop })));
}
