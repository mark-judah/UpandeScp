/**
 * Greenhouse risk profile (a per-crop report scored on the farm's parameters) and the
 * per-company, per-crop report schedules that can send it. Server: serverscripts/risk/report.py
 * and serverscripts/reports/scheduled_reports.py.
 */
import { call } from "./frappe";

const RISK = "upande_scp.serverscripts.risk.report";
const SCHED = "upande_scp.serverscripts.reports.scheduled_reports";

export interface RiskProfile {
  name: string;
  crop: string;
  title: string;
  manual: { code: string; label: string; weight: number }[];
}

export interface RiskOptions {
  farms: { farm: string; company: string }[];
  companies: string[];
  weeks: { year: number; week: number; value: string; label: string }[];
  default_week: string;
}

export interface ManualGrid {
  profile: string;
  farm: string;
  year: number;
  week: number;
  parameters: { code: string; label: string; weight: number; threshold: number; hint: string }[];
  greenhouses: { name: string; label: string; values: Record<string, number | null> }[];
}

export interface ManualScore {
  greenhouse: string;
  parameter: string;
  value: number | null;
}

export const riskProfiles = (crop: string) => call<RiskProfile[]>(`${RISK}.profiles`, { crop });
export const riskOptions = (crop: string) => call<RiskOptions>(`${RISK}.options`, { crop });
export const riskManualGrid = (crop: string, farm: string, week: string) =>
  call<ManualGrid>(`${RISK}.manual_grid`, { crop, farm, week });
export const saveRiskManual = (crop: string, farm: string, week: string, scores: ManualScore[]) =>
  call<{ saved: number; removed: number }>(`${RISK}.save_manual`, { crop, farm, week, scores });
export const emailRiskReport = (crop: string, farm: string, week: string) =>
  call<{ sent: boolean; to: string }>(`${RISK}.email_report`, { crop, farm, week });

/** A download link for the grid: ``format`` is the endpoint, ``farm`` one farm name. */
export function riskDownloadUrl(format: "xlsx" | "pdf", crop: string, farm: string, week: string): string {
  const q = new URLSearchParams({ crop, farm, week });
  return `/api/method/${RISK}.download_${format}?${q.toString()}`;
}

// ── schedules ───────────────────────────────────────────────────────────────

export type Frequency = "Daily" | "Weekly" | "Every N days" | "Monthly";

export interface ScheduleRow {
  name: string;
  company: string;
  crop: string;
  report: string;
  report_label: string;
  enabled: number;
  frequency: Frequency;
  weekdays: string[];
  time: string;
  interval_days: number;
  month_day: number;
  roles: string[];
  farms: string[];
  include_farm_rosters: number;
  extra_users: string[];
  last_sent: string | null;
  next_send: string | null;
}

export interface ScheduleOptions {
  companies: string[];
  crops: string[];
  /** company -> crop -> farms of that company that grow it */
  farms: Record<string, Record<string, string[]>>;
  reports: { key: string; label: string; description: string; crops: string[] }[];
  roles: string[];
}

export type ScheduleDraft = Partial<ScheduleRow> & Pick<ScheduleRow, "company" | "crop" | "report">;

export const scheduleOptions = () => call<ScheduleOptions>(`${SCHED}.schedule_options`, {});
export const listSchedules = () => call<ScheduleRow[]>(`${SCHED}.list_schedules`, {});
export const saveSchedule = (data: ScheduleDraft) => call<ScheduleRow>(`${SCHED}.save_schedule`, { data });
export const deleteSchedule = (name: string) => call<boolean>(`${SCHED}.delete_schedule`, { name });
export const sendScheduleTest = (name: string) =>
  call<{ sent: boolean; to?: string; reason?: string }>(`${SCHED}.send_schedule_test`, { name });
export const previewRecipients = (d: {
  company: string; crop: string; roles: string[]; farms: string[]; include_farm_rosters: number; extra_users: string[];
}) => call<{ farms: string[]; recipients: string[] }>(`${SCHED}.preview_recipients`, d);
