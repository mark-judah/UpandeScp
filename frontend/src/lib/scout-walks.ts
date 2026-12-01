import { captureStamp } from "./capture-time";

export const WALK_GAP_MIN = 30;
export const COLUMN_UNIT_M = 2;
export const COLUMN_MAX_M = 12;

export type WalkEntry = {
  scouts_name?: string;
  triad?: string | null;
  date_of_capture?: string;
  time_of_capture?: string;
  greenhouse?: string;
  block?: string;
};
export type PressureEntry = WalkEntry;
/** ``secs``: each key's capture time, seconds after the walk's first (NaN when unreadable). */
export type Walk = { scout: string; block: string; day: string; keys: string[]; secs: number[] };

// Mirrors NAME_RE in field-geo.ts: "<block> - Hexa <n> - Triad <t>".
const TRIAD_RE = /^(.*) - Hexa (\d+) - Triad (\d+)$/;

export function hexaKeyOf(triad: string): { block: string; hexa: number; key: string } | null {
  const m = TRIAD_RE.exec(triad || "");
  if (!m) return null;
  const hexa = Number(m[2]);
  return { block: m[1], hexa, key: `${m[1]}|${hexa}` };
}

const toMin = (stamp: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(stamp);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000 : NaN;
};

/** A stamp ("YYYY-MM-DD HH:MM[:SS]") in seconds (UTC-naive); NaN when unreadable. */
export const toSec = (stamp: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?/.exec(stamp);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1000 : NaN;
};

type Step = { scout: string; block: string; day: string; key: string; stamp: string };

const byStamp = (a: { stamp: string }, b: { stamp: string }): number =>
  a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0;

/** What a step lands on: its block and key (a hexa, or the triad itself). */
type KeyOf = (triad: string) => { block: string; key: string } | null;
/** The triad itself (a pin per scouted triangle), when its name parses. */
export const triadKeyOf: KeyOf = (triad) => {
  const k = hexaKeyOf(triad);
  return k ? { block: k.block, key: triad } : null;
};

/** Valid entries grouped by scout+day+block, each group sorted by capture time. */
function groupSteps(entries: WalkEntry[], keyOf: KeyOf = hexaKeyOf): Step[][] {
  const groups = new Map<string, Step[]>();
  for (const e of entries) {
    const k = keyOf(e.triad || "");
    if (!k || !e.scouts_name) continue;
    const day = e.date_of_capture || "";
    const gk = `${e.scouts_name}\u0000${day}\u0000${k.block}`;
    let g = groups.get(gk);
    if (!g) groups.set(gk, (g = []));
    g.push({ scout: e.scouts_name, block: k.block, day, key: k.key, stamp: captureStamp(e) });
  }
  const gs = [...groups.values()];
  for (const g of gs) g.sort(byStamp);
  return gs;
}

/** Walks as runs of steps (collapsed repeats). */
function runs(entries: WalkEntry[], gapMin: number, keyOf: KeyOf = hexaKeyOf): Step[][] {
  const out: Step[][] = [];
  for (const g of groupSteps(entries, keyOf)) {
    let cur: Step[] = [];
    let prev: Step | null = null;
    for (const s of g) {
      if (prev && !(toMin(s.stamp) - toMin(prev.stamp) <= gapMin)) {
        out.push(cur);
        cur = [];
        prev = null;
      }
      if (!cur.length || cur[cur.length - 1].key !== s.key) cur.push(s);
      prev = s;
    }
    if (cur.length) out.push(cur);
  }
  return out;
}

export function buildWalks(entries: WalkEntry[], gapMin = WALK_GAP_MIN, keyOf: KeyOf = hexaKeyOf): Walk[] {
  return runs(entries, gapMin, keyOf).map((r) => {
    const t0 = toSec(r[0].stamp);
    return { scout: r[0].scout, block: r[0].block, day: r[0].day, keys: r.map((s) => s.key), secs: r.map((s) => toSec(s.stamp) - t0) };
  });
}

export function hexaPressure<E extends PressureEntry>(entries: E[], matches: (e: E) => number): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of entries) {
    const k = hexaKeyOf(e.triad || "");
    if (!k) continue;
    const n = matches(e);
    if (n > 0) out.set(k.key, (out.get(k.key) || 0) + n);
  }
  return out;
}

export function pinVisits(entries: WalkEntry[], keyOf: KeyOf = hexaKeyOf): Map<string, { scout: string; stamp: string }[]> {
  const out = new Map<string, { scout: string; stamp: string }[]>();
  for (const g of groupSteps(entries, keyOf)) {
    for (const s of g) {
      let l = out.get(s.key);
      if (!l) out.set(s.key, (l = []));
      l.push({ scout: s.scout, stamp: s.stamp });
    }
  }
  for (const l of out.values()) l.sort(byStamp);
  return out;
}

export function columnHeightM(count: number): number {
  if (!(count > 0)) return 0;
  return Math.min(COLUMN_MAX_M, COLUMN_UNIT_M * Math.sqrt(count));
}
