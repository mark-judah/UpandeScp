import type { PrevalenceFigures } from "@/lib/prevalence";

export interface OverviewKpis {
  totalScouts: number;
  zonesScouted: number;
  greenhouseCount: number;
  blockCount: number;
  highAlerts: number;
}

export interface OverviewDailyRow {
  date: string;
  pests: number;
  diseases: number;
  traps: number;
}

export interface GhHealthRow {
  name: string;
  /** a crop group's dashboard: the crop this house's figures are */
  crop?: string;
  pests: number;
  diseases: number;
  traps: number;
  scoutCount: number;
  alerts: number;
  status: "good" | "warning" | "critical";
}

export interface TopScout    { scoutId: string; entries: number }
export interface ScoutPerf   { scoutId: string; zones: number; pests: number; diseases: number }
export interface ScoutsDay   { date: string; scouts: number }
export interface RecentRow   {
  crop?: string;
  name: string; date: string; time: string;
  greenhouse: string; zone: string; scoutId: string;
  kind: "pest" | "disease" | "trap" | "other";
}
/** One flagged (greenhouse, observation, stage) cell. The figures are the
 *  house's station prevalence in its latest scouted ISO week. */
export interface ActiveAlert extends PrevalenceFigures {
  crop?: string;
  name: string; kind: "pest" | "disease";
  severity: "high" | "moderate";
  count: number; greenhouse: string; zone: string; date: string;
}

export interface OverviewPayload {
  kpis: OverviewKpis;
  daily: OverviewDailyRow[];
  rangeTotals: { pests: number; diseases: number; traps: number };
  ghHealth: GhHealthRow[];
  topScouts: TopScout[];
  scoutsPerDay: ScoutsDay[];
  scoutPerformance: ScoutPerf[];
  recentActivity: RecentRow[];
  activeAlerts: ActiveAlert[];
  /** block-grown crops: alerts are cumulative per hectare this ISO week */
  perHa?: { round: { start: string; end: string; days: number; label: string }; overTotal: number };
}
