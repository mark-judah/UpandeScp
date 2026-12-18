import type { View } from "@/lib/router";
import type { CapabilityName } from "@/lib/frappe";

/** The capability that owns each view. A view not listed (dashboards, trends, scouting
 *  pages, settings...) belongs to no capability and is always on. Kept in step with
 *  `VIEW_CAPABILITY` in serverscripts/common/site_capabilities.py. */
export const VIEW_CAPABILITY: Partial<Record<View, CapabilityName>> = {
  traps: "traps",
  structure: "field_structure",
  "application-plan": "spraying",
  approvals: "spraying",
  spraying: "spraying",
  reentry: "spraying",
  postponements: "spraying",
  "tank-mixes": "spraying",
  historical: "spraying",
  "spray-plan-transfers": "spraying",
  "chemical-dashboard": "spraying",
  "chemical-progress": "spraying",
  labels: "spraying",
  "creator-stock": "spraying",
  "spray-plan-access": "spraying",
  "chemical-loaning": "procurement",
  procurement: "procurement",
  finances: "finances",
  schedule: "schedule",
  scouts: "personnel",
  "scouting-evaluation": "personnel",
  sprayers: "personnel",
  supervisors: "personnel",
  teams: "personnel",
  chemicals: "spraying",
  biologicals: "biologicals",
  "biological-applicators": "biologicals",
};
