import { call } from "@/lib/frappe";

/** Pest confirmations awaiting a manager's verdict (server: scouting/confirmation.py). */
export type ConfirmationStatus = "Pending" | "Awaiting Verification" | "Verified" | "Rejected";

export interface ConfirmationFeature {
  feature: string;
  description: string | null;
  present: boolean;
}

export interface ConfirmationRow {
  name: string;
  scouting_entry: string;
  pest: string;
  stage: string | null;
  greenhouse: string | null;
  bed: string | null;
  block: string | null;
  captured_on: string;
  photo_required: boolean;
  lab_required: boolean;
  features: ConfirmationFeature[];
  status: ConfirmationStatus;
  photos: string[];
  scout: string | null;
  lab_notes: string | null;
  checked_on: string;
  verified_by: string | null;
  verdict_note: string | null;
}

const BASE = "upande_scp.serverscripts.scouting.confirmation";

export async function fetchConfirmations(status: ConfirmationStatus): Promise<ConfirmationRow[]> {
  const r = await call<ConfirmationRow[] | null>(`${BASE}.get_confirmations_for_review`, { status });
  return r ?? [];
}

export function verifyConfirmation(name: string, verdict: "Verified" | "Rejected", note: string) {
  return call<{ name: string; status: string; entry_submitted: boolean }>(`${BASE}.verify_confirmation`, {
    name,
    verdict,
    note,
  });
}

/** Where a find was made, in words. */
export function placeOf(r: Pick<ConfirmationRow, "greenhouse" | "bed" | "block">): string {
  return [r.greenhouse || r.block, r.bed].filter(Boolean).join(", ");
}
