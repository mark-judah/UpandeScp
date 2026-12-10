/**
 * The steps of a heat-map timeline: pure helpers, so the page, the roses terrain and the tests
 * step the same way. A step is one ISO week (Monday start, by date of capture). A step with
 * nothing to show is `disabled`: it keeps its slot in the track (a gap reads as missing data, not
 * as a quiet week) but play, the arrow keys and a click skip it.
 */
import type { ScoutingEntry } from "@/lib/scouting-types";
import { weekLabel, weekStartOf } from "@/lib/heat-weeks";

export interface TimelineStep {
  key: string;
  /** "Wk 44 · 27 Oct – 2 Nov" */
  label: string;
  /** tooltip on the tick */
  title?: string;
  /** nothing to show: kept in the track, skipped by play, keys and clicks */
  disabled?: boolean;
  /** a thinner picture than the rest (drawn amber) */
  partial?: boolean;
  /** 0..1, how much there is to see: the tick's height */
  weight?: number;
  /** a marker between this step and the next (a spray, say) */
  node?: { label: string; title?: string; active?: boolean; testId?: string; onClick: () => void };
}

/** What the picture at a step shows: that week alone, or everything up to and including it. */
export type TimelineMode = "week" | "build";

const DAY = 86_400_000;
const MAX_WEEKS = 120;

const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
};

/** The Mondays of every ISO week touching [from, to], oldest first (at most MAX_WEEKS, the newest). */
export function weeksInRange(from: string, to: string): string[] {
  const a = weekStartOf(from), b = weekStartOf(to);
  if (!a || !b || a > b) return [];
  const out: string[] = [];
  for (let ms = Date.parse(a); ms <= Date.parse(b); ms += 7 * DAY) out.push(ymd(ms));
  return out.length > MAX_WEEKS ? out.slice(out.length - MAX_WEEKS) : out;
}

/** The visits by the Monday of their week. */
export function bucketByWeek(entries: ScoutingEntry[]): Map<string, ScoutingEntry[]> {
  const m = new Map<string, ScoutingEntry[]>();
  for (const e of entries) {
    const w = weekStartOf(e.date_of_capture);
    if (!w) continue;
    const l = m.get(w);
    if (l) l.push(e);
    else m.set(w, [e]);
  }
  return m;
}

/** Steps for the weeks, a week with no visits disabled; tick height follows how many visits it holds. */
export function stepsFromWeeks(weeks: string[], buckets: Map<string, ScoutingEntry[]>): TimelineStep[] {
  let peak = 0;
  for (const w of weeks) peak = Math.max(peak, buckets.get(w)?.length ?? 0);
  return weeks.map((w) => {
    const n = buckets.get(w)?.length ?? 0;
    return {
      key: w,
      label: weekLabel(w),
      title: `${weekLabel(w)}: ${n ? `${n} visit${n === 1 ? "" : "s"}` : "not scouted"}`,
      disabled: n === 0,
      weight: peak ? n / peak : 0,
    };
  });
}

/** The visits a step shows: null = the whole window. */
export function entriesAt(
  buckets: Map<string, ScoutingEntry[]>,
  weeks: string[],
  index: number | null,
  mode: TimelineMode,
  all: ScoutingEntry[],
): ScoutingEntry[] {
  if (index == null || index < 0 || index >= weeks.length) return all;
  if (mode === "week") return buckets.get(weeks[index]) ?? [];
  const out: ScoutingEntry[] = [];
  for (let i = 0; i <= index; i++) {
    const l = buckets.get(weeks[i]);
    if (l) for (const e of l) out.push(e);
  }
  return out;
}

export const firstEnabled = (steps: TimelineStep[]): number | null => {
  const i = steps.findIndex((s) => !s.disabled);
  return i < 0 ? null : i;
};
export const lastEnabled = (steps: TimelineStep[]): number | null => {
  for (let i = steps.length - 1; i >= 0; i--) if (!steps[i].disabled) return i;
  return null;
};

/** The last finished week a timeline opens on: the week before `today`'s, or (scouted later than
 *  the range ends, or not scouted that week) the latest scouted week at or before it. */
export function lastFinishedWeek(steps: TimelineStep[], weeks: string[], today: string): number | null {
  const thisWeek = weekStartOf(today);
  if (!thisWeek) return lastEnabled(steps);
  for (let i = weeks.length - 1; i >= 0; i--) if (weeks[i] < thisWeek && !steps[i]?.disabled) return i;
  return lastEnabled(steps);
}

/** The next selectable step in a direction from `index` (null = before the first), or null at the end. */
export function nextEnabled(steps: TimelineStep[], index: number | null, dir: 1 | -1): number | null {
  let i = index == null ? (dir === 1 ? -1 : steps.length) : index;
  for (;;) {
    i += dir;
    if (i < 0 || i >= steps.length) return null;
    if (!steps[i].disabled) return i;
  }
}

/** The selectable step nearest to `i` (for a click or drag that lands on a gap). */
export function nearestEnabled(steps: TimelineStep[], i: number): number | null {
  for (let d = 0; d < steps.length; d++) {
    for (const j of [i - d, i + d]) if (j >= 0 && j < steps.length && !steps[j].disabled) return j;
  }
  return null;
}

/** Where play goes from here: the next step, or the first when nothing is chosen or it is at the end. */
export function playFrom(steps: TimelineStep[], index: number | null): number | null {
  const first = firstEnabled(steps);
  if (index == null) return first;
  return nextEnabled(steps, index, 1) == null ? first : index;
}

/** Selectable steps, and the 1-based place of `index` among them. */
export function place(steps: TimelineStep[], index: number | null): { n: number; at: number } {
  let n = 0, at = 0;
  steps.forEach((s, i) => {
    if (s.disabled) return;
    n++;
    if (index != null && i <= index) at = n;
  });
  return { n, at };
}

/** The Monday of an ISO-week label ("2026-W29"), yyyy-mm-dd; null when it is not one. */
export function isoWeekMonday(label: string): string | null {
  const m = /^(\d{4})-W(\d{1,2})$/.exec(label || "");
  if (!m) return null;
  const y = Number(m[1]), w = Number(m[2]);
  const jan4 = Date.UTC(y, 0, 4);
  const week1 = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY;
  return ymd(week1 + (w - 1) * 7 * DAY);
}
