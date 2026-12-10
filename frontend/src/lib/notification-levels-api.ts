/**
 * Notification levels per crop (Settings, Notifications tab).
 *
 * Backend: upande_scp.serverscripts.notify.settings_api.*
 * Permission: SCP General Manager / System Manager (gated server-side).
 */

import { call } from "./frappe";

const PREFIX = "upande_scp.serverscripts.notify.settings_api";

export const LEVEL_KEYS = ["instant", "hourly", "daily", "weekly", "monthly"] as const;
export type LevelKey = (typeof LEVEL_KEYS)[number];
export const CHANNEL_KEYS = ["email", "text", "whatsapp"] as const;
export type ChannelKey = (typeof CHANNEL_KEYS)[number];

export const WEEKDAYS = [
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
] as const;

/** One notification type for one crop, as the server sends and takes it. */
export interface LevelRow {
  crop: string;
  notification_type: string;
  /** what the grid shows; the server fills it on read and ignores it on save */
  label?: string;
  instant: number;
  hourly: number;
  daily: number;
  daily_time: string;
  weekly: number;
  weekly_day: string;
  weekly_time: string;
  monthly: number;
  monthly_day: string;
  monthly_time: string;
  email: number;
  text: number;
  whatsapp: number;
}

export function fetchNotificationLevels(crop: string): Promise<LevelRow[]> {
  return call<LevelRow[]>(`${PREFIX}.get_levels`, { crop });
}

export function saveNotificationLevels(crop: string, rows: LevelRow[]): Promise<LevelRow[]> {
  return call<LevelRow[]>(`${PREFIX}.save_levels`, { crop, rows: JSON.stringify(rows) });
}
