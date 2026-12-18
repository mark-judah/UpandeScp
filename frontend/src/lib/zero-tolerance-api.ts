import { call } from "./frappe";

const PREFIX = "upande_scp.serverscripts.scouting.zero_tolerance";

export interface ZeroToleranceItem {
  /** Name of the Pest Filter / Disease Filter row that carries the flag. */
  row: string;
  name: string;
  zero_tolerance: number;
}

export interface ZeroToleranceCrop {
  crop: string;
  pests: ZeroToleranceItem[];
  diseases: ZeroToleranceItem[];
}

export interface ConfirmationRuleRow {
  pest: string;
  enabled: number;
  photo_required: number;
  lab_required: number;
}

export interface ZeroToleranceSettings {
  crops: ZeroToleranceCrop[];
  confirmation_rules: ConfirmationRuleRow[];
}

export interface ZeroToleranceChange {
  kind: "pest" | "disease";
  row: string;
  zero_tolerance: number;
}

export function fetchZeroTolerance(crop?: string): Promise<ZeroToleranceSettings> {
  return call<ZeroToleranceSettings>(`${PREFIX}.get_zero_tolerance_settings`, crop ? { crop } : {});
}

export function saveZeroTolerance(changes: ZeroToleranceChange[]): Promise<{ ok: true; updated: number }> {
  return call(`${PREFIX}.save_zero_tolerance_settings`, { changes: JSON.stringify(changes) });
}

/** The changes between what the server holds and what is ticked now. */
export function changesBetween(
  saved: ZeroToleranceCrop[],
  draft: ZeroToleranceCrop[],
): ZeroToleranceChange[] {
  const was = new Map<string, number>();
  for (const c of saved) {
    for (const p of c.pests) was.set(`pest:${p.row}`, p.zero_tolerance);
    for (const d of c.diseases) was.set(`disease:${d.row}`, d.zero_tolerance);
  }
  const out: ZeroToleranceChange[] = [];
  for (const c of draft) {
    for (const [kind, items] of [["pest", c.pests], ["disease", c.diseases]] as const) {
      for (const i of items) {
        if ((was.get(`${kind}:${i.row}`) ?? 0) !== (i.zero_tolerance ? 1 : 0)) {
          out.push({ kind, row: i.row, zero_tolerance: i.zero_tolerance ? 1 : 0 });
        }
      }
    }
  }
  return out;
}
