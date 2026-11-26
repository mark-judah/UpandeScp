/** Week-by-week playback of the Application Floor Plan heat field.
 *
 *  The window's scouting is cut into ISO weeks (Monday start, by date of capture).
 *  Each week gets its own field, all laid on ONE grid (the whole window's), so a
 *  frame can be blended into the next cell by cell and the patches appear to move. */
import type { ScoutingEntry } from "./scouting-types";

export interface WeekSlice {
  /** Monday, yyyy-mm-dd */
  start: string;
  entries: ScoutingEntry[];
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** The Monday of the date's ISO week (yyyy-mm-dd), or null for a missing/garbled date. */
export function weekStartOf(date: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || "");
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return ymd(d);
}

/** ISO week number of a Monday (yyyy-mm-dd). */
export function isoWeekNo(monday: string): number {
  const [y, mo, da] = monday.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1, da + 3)); // that week's Thursday
  const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - jan1) / 86_400_000 + 1) / 7);
}

/** The weeks that have scouting, oldest first. Weeks with none are left out
 *  (the label's dates show the gap) rather than flashing an all-unscouted frame. */
export function sliceByWeek(entries: ScoutingEntry[]): WeekSlice[] {
  const m = new Map<string, ScoutingEntry[]>();
  for (const e of entries) {
    const w = weekStartOf(e.date_of_capture);
    if (!w) continue;
    const a = m.get(w);
    if (a) a.push(e);
    else m.set(w, [e]);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([start, entries]) => ({ start, entries }));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Wk 44 · 27 Oct – 2 Nov" */
export function weekLabel(monday: string): string {
  const [y, mo, da] = monday.split("-").map(Number);
  const a = new Date(Date.UTC(y, mo - 1, da));
  const b = new Date(Date.UTC(y, mo - 1, da + 6));
  const f = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return `Wk ${isoWeekNo(monday)} · ${f(a)} – ${f(b)}`;
}

/** Ease in and out (cubic). */
export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Blend two same-size RGBA frames into `out` at t (0 = a, 1 = b). A cell that is
 *  clear in one frame keeps the other's colour and only fades its opacity, so a
 *  patch appearing or leaving fades in place instead of darkening at the edges. */
export function blendFrames(a: Uint8ClampedArray, b: Uint8ClampedArray, t: number, out: Uint8ClampedArray): void {
  const u = 1 - t;
  for (let i = 0; i < out.length; i += 4) {
    const aa = a[i + 3], ba = b[i + 3];
    if (aa === 0 && ba === 0) {
      out[i + 3] = 0;
      continue;
    }
    if (aa === 0) {
      out[i] = b[i]; out[i + 1] = b[i + 1]; out[i + 2] = b[i + 2];
    } else if (ba === 0) {
      out[i] = a[i]; out[i + 1] = a[i + 1]; out[i + 2] = a[i + 2];
    } else {
      out[i] = a[i] * u + b[i] * t;
      out[i + 1] = a[i + 1] * u + b[i + 1] * t;
      out[i + 2] = a[i + 2] * u + b[i + 2] * t;
    }
    out[i + 3] = aa * u + ba * t;
  }
}
