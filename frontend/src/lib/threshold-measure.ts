/**
 * Measures and bands for the Thresholds editor and the Trends reference lines.
 * Mirrors serverscripts/common/threshold_bands.py (thresholds spec D1, D3);
 * the server re-checks everything on save, this only spares a round trip.
 */
import type { ThresholdsBundle } from "./thresholds-api";

export type Measure = "Percentage" | "Count";

/** The bands that are set must rise strictly; all-zero is unconfigured. */
export function bandsAscending(low: number, moderate: number, high: number): boolean {
  const values = [low, moderate, high].map((v) => Number(v) || 0);
  if (values.some((v) => v < 0)) return false;
  const set = values.filter((v) => v > 0);
  return set.every((v, i) => i === 0 || set[i - 1] < v);
}

/** Why bands that are on do not rise, said with the numbers ("Low 1.4 is not below
 *  High 1"); "" when they rise. Zero / off bands are skipped, as when judging. */
export function bandProblem(low: number, moderate: number, high: number): string {
  const named = ([["Low", low], ["Moderate", moderate], ["High", high]] as const).map(
    ([n, v]) => [n, Number(v) || 0] as const,
  );
  const neg = named.find(([, v]) => v < 0);
  if (neg) return `${neg[0]} cannot be negative`;
  const set = named.filter(([, v]) => v > 0);
  for (let i = 1; i < set.length; i++)
    if (set[i - 1][1] >= set[i][1])
      return `${set[i - 1][0]} ${set[i - 1][1]} is not below ${set[i][0]} ${set[i][1]}`;
  return "";
}

/** A band switch as the server reads it: absent = `dflt` (on, for the row's bands). */
export function isOn(flag: boolean | null | undefined, dflt = true): boolean {
  return flag == null ? dflt : !!flag;
}

export interface SwitchedBands {
  low: number;
  moderate: number;
  high: number;
  low_on?: boolean;
  moderate_on?: boolean;
  high_on?: boolean;
}

/** The bands in force: a switched-off band is zero, i.e. skipped when judging
 *  (mirrors `threshold_bands.effective_bands`). All three off = measure off. */
export function effectiveBands(b: SwitchedBands): { low: number; moderate: number; high: number } {
  return {
    low: isOn(b.low_on) ? Number(b.low) || 0 : 0,
    moderate: isOn(b.moderate_on) ? Number(b.moderate) || 0 : 0,
    high: isOn(b.high_on) ? Number(b.high) || 0 : 0,
  };
}

/** The per-hectare bands of a row: High is the cumulative alert line; Low and
 *  Moderate are opt-in (off unless switched on). */
export function perHaBands(row: {
  cumulative_per_ha?: number;
  per_ha_low?: number;
  per_ha_moderate?: number;
  per_ha_low_on?: boolean;
  per_ha_moderate_on?: boolean;
  per_ha_high_on?: boolean;
}): { low: number; moderate: number; high: number } {
  return effectiveBands({
    low: row.per_ha_low ?? 0,
    moderate: row.per_ha_moderate ?? 0,
    high: row.cumulative_per_ha ?? 0,
    low_on: isOn(row.per_ha_low_on, false),
    moderate_on: isOn(row.per_ha_moderate_on, false),
    high_on: isOn(row.per_ha_high_on),
  });
}

/** `readingType` omitted = the row's own figure. Under a Count row a tick-box
 *  (or range) stage is judged as a share: a tick is not a count. */
export function effectiveMeasure(rowMeasure: Measure, readingType?: string | null): Measure {
  if (rowMeasure !== "Count") return "Percentage";
  if (readingType == null) return "Count";
  return readingType === "Count" ? "Count" : "Percentage";
}

/** "%" for a Percentage; "per zone" / "per tree" for a Count. */
export function unitFor(measure: Measure, station: string = "zone"): string {
  return measure === "Count" ? `per ${station || "zone"}` : "%";
}

/** "30%" / "5 per zone" */
export function formatBandValue(value: number, unit: string): string {
  return unit === "%" ? `${value}%` : `${value} ${unit}`;
}

export interface MeasuredBand {
  low?: number;
  moderate?: number;
  high?: number;
  measure: Measure;
  unit: string;
}

function usable(b: { low: number; moderate: number; high: number }): boolean {
  const set = (b.low || 0) > 0 || (b.moderate || 0) > 0 || (b.high || 0) > 0;
  return set && bandsAscending(b.low, b.moderate, b.high);
}

/** `${kind}::${name}::${stage}` (stage "" = the row) → its band, measure and
 *  unit. Unset and misordered bands are left out, as the server leaves them out. */
export function thresholdMapFromBundle(bundle: ThresholdsBundle | null): Map<string, MeasuredBand> {
  const m = new Map<string, MeasuredBand>();
  if (!bundle) return m;
  const station = bundle.station || "zone";
  const add = (key: string, b: { low: number; moderate: number; high: number }, measure: Measure) => {
    if (!usable(b)) return;
    m.set(key, { low: b.low, moderate: b.moderate, high: b.high, measure, unit: unitFor(measure, station) });
  };
  for (const p of bundle.pests) {
    const rowMeasure: Measure = p.measure === "Count" ? "Count" : "Percentage";
    add(`pest::${p.pest}::`, effectiveBands(p), rowMeasure);
    for (const s of p.stages) add(`pest::${p.pest}::${s.stage}`, s, effectiveMeasure(rowMeasure, s.reading_type));
  }
  for (const d of bundle.diseases) {
    add(`disease::${d.disease}::`, effectiveBands(d), "Percentage");
    for (const s of d.stages) add(`disease::${d.disease}::${s.stage}`, s, "Percentage");
  }
  return m;
}

/** One line for a Count band on a chart whose axis is a share. */
export function countBandNote(b: MeasuredBand): string {
  const parts = (
    [["Low", b.low], ["Mod", b.moderate], ["High", b.high]] as Array<[string, number | undefined]>
  )
    .filter(([, v]) => Number(v) > 0)
    .map(([label, v]) => `${label} ${v}`);
  return `Count thresholds (${b.unit}): ${parts.join(" · ")} — Trends plots the share of stations, so they are not drawn here`;
}
