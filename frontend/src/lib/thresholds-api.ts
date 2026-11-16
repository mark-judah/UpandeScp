import { call } from "./frappe";

export interface ThresholdStageRow {
  row: string;        // Frappe doc name of the Pests Stages / Disease Stages row
  stage: string;
  /** Count / Checkbox / Range — how scouts record this stage */
  reading_type: string;
  low: number;
  moderate: number;
  high: number;
  invalid?: boolean;
  /** pests only: Life stage / Form count as the live pest; a Sign is reported beside it (set on the Stage master) */
  role?: "Life stage" | "Form" | "Sign";
  /** pests only: this crop's weight for the stage in a Count; 0 = the Stage's own weight */
  weight?: number;
  /** pests only: the Stage master's weight */
  master_weight?: number;
}

export interface ThresholdPestRow {
  row: string;        // Frappe doc name of the Pest Filter row
  pest: string;
  measure: "Percentage" | "Count";
  /** a stage scouts record as a number exists (spec D1) */
  count_allowed: boolean;
  /** bands on the row or a stage do not rise */
  invalid?: boolean;
  low: number;
  moderate: number;
  high: number;
  /** Band switches: false skips that band when judging (its value is kept). Absent = on. */
  low_on?: boolean;
  moderate_on?: boolean;
  high_on?: boolean;
  /** block-grown crops only: alert when a block's count per hectare this ISO week passes this; 0 = none */
  cumulative_per_ha?: number;
  /** per-ha Low / Moderate bands (High is cumulative_per_ha) and the three per-ha switches (Low / Moderate default off, High on) */
  per_ha_low?: number;
  per_ha_moderate?: number;
  per_ha_low_on?: boolean;
  per_ha_moderate_on?: boolean;
  per_ha_high_on?: boolean;
  /** block-grown crops only: the worst block's per-ha figure this week (null = not recorded) */
  week_per_ha?: number | null;
  stages: ThresholdStageRow[];
}

export interface ThresholdDiseaseRow {
  row: string;
  disease: string;
  measure: "Percentage" | "Count";
  count_allowed: boolean;
  invalid?: boolean;
  low: number;
  moderate: number;
  high: number;
  /** Band switches: false skips that band when judging (its value is kept). Absent = on. */
  low_on?: boolean;
  moderate_on?: boolean;
  high_on?: boolean;
  /** block-grown crops only: alert when a block's count per hectare this ISO week passes this; 0 = none */
  cumulative_per_ha?: number;
  /** per-ha Low / Moderate bands (High is cumulative_per_ha) and the three per-ha switches (Low / Moderate default off, High on) */
  per_ha_low?: number;
  per_ha_moderate?: number;
  per_ha_low_on?: boolean;
  per_ha_moderate_on?: boolean;
  per_ha_high_on?: boolean;
  /** block-grown crops only: the worst block's per-ha figure this week (null = not recorded) */
  week_per_ha?: number | null;
  stages: ThresholdStageRow[];
}

export interface ThresholdsBundle {
  crop: string;
  /** what a Count is "per": "zone" or "tree" */
  station?: string;
  /** block-grown crop: rows carry a cumulative-per-ha line */
  per_ha?: boolean;
  /** block crop whose blocks have mapped trees: the bands find hot spots by tree */
  tree_hot_spots?: boolean;
  pests: ThresholdPestRow[];
  diseases: ThresholdDiseaseRow[];
}

export async function listCrops(): Promise<string[]> {
  const r = await call<{ message?: string[] } | string[]>(
    "upande_scp.serverscripts.store.thresholds_api.list_crops",
  );
  return ((r as { message?: string[] })?.message ?? (r as string[])) || [];
}

export async function getThresholds(crop: string): Promise<ThresholdsBundle> {
  const r = await call<{ message?: ThresholdsBundle } | ThresholdsBundle>(
    "upande_scp.serverscripts.store.thresholds_api.get_thresholds",
    { crop },
  );
  return (
    ((r as { message?: ThresholdsBundle })?.message ?? (r as ThresholdsBundle)) || {
      crop,
      station: "zone",
      pests: [],
      diseases: [],
    }
  );
}

export async function saveThresholds(
  crop: string,
  payload: ThresholdsBundle,
): Promise<{ ok: boolean; updated: Record<string, number> }> {
  const r = await call<{ message?: any } | any>(
    "upande_scp.serverscripts.store.thresholds_api.save_thresholds",
    { crop, payload: JSON.stringify(payload) },
  );
  return (r as { message?: any })?.message ?? r;
}
