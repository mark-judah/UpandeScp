/**
 * The hexa 3D view's data, pure: ground relief per loaded block, pressure columns (one hexagon
 * per hexa with matching findings), one pin per walked or extruded hexa, and the scouts' walks as
 * strings. Built from the entries the map already holds; nothing here touches the map.
 *
 * Unscouted hexas get no column and no pin, and never go below their ground: no record is not
 * evidence of absence.
 */
import type { ScoutingEntry } from "@/lib/scouting-types";
import { type FarmLattice, type HeldLattice, latticeToLngLat } from "@/lib/field-geo";
import { buildWalks, columnHeightM, hexaKeyOf, hexaPressure, pinVisits } from "@/lib/scout-walks";
import type { PinDatum, StringDatum } from "../maps/pins-geometry";

export const EXAGGERATIONS = [1, 3, 5] as const;
/** ×1 by default: within a block (measured from its own lowest Hexa) that is a few metres to a few
 *  tens; ×3 / ×5 are for reading gentle slopes. */
export const DEFAULT_EXAGGERATION = 1;

export type ObsKind = "pest" | "disease";
export interface Finding {
  kind: ObsKind;
  name: string;
  count: number;
}
/** Which findings count towards a column (the view's pest / disease filter); all when absent. */
export type FindingFilter = (o: { kind: ObsKind; name: string }) => boolean;

type Entry = Partial<Pick<ScoutingEntry, "scouts_name" | "triad" | "date_of_capture" | "time_of_capture" | "greenhouse" | "pests_scouting_entry" | "diseases_scouting_entry">> & {
  block?: string;
};

/** One entry's findings that pass the filter: a pest by its count (1 when blank), a disease as 1. */
export function entryFindings(e: Entry, filter?: FindingFilter): Finding[] {
  const out: Finding[] = [];
  for (const p of e.pests_scouting_entry || [])
    if (p.pest && (!filter || filter({ kind: "pest", name: p.pest }))) out.push({ kind: "pest", name: p.pest, count: p.count || 1 });
  for (const d of e.diseases_scouting_entry || [])
    if (d.disease && (!filter || filter({ kind: "disease", name: d.disease }))) out.push({ kind: "disease", name: d.disease, count: 1 });
  return out;
}

export interface HexaColumn {
  count: number;
  /** findings by observation ("pest|Name" → count), for the tooltip */
  byObs: Map<string, Finding>;
  /** the colour of its dominant observation */
  color: string;
}

/** Per hexa key, the filtered findings: total (columns), per observation (tooltip), colour. */
export function hexaColumns(entries: Entry[], filter: FindingFilter | undefined, colorOf: (o: Finding) => string): Map<string, HexaColumn> {
  const counts = hexaPressure(entries, (e) => entryFindings(e, filter).reduce((n, f) => n + f.count, 0));
  const byObs = new Map<string, Map<string, Finding>>();
  for (const e of entries) {
    const k = hexaKeyOf(e.triad || "");
    if (!k || !counts.has(k.key)) continue;
    let m = byObs.get(k.key);
    if (!m) byObs.set(k.key, (m = new Map()));
    for (const f of entryFindings(e, filter)) {
      const id = `${f.kind}|${f.name}`;
      const had = m.get(id);
      m.set(id, { ...f, count: (had?.count ?? 0) + f.count });
    }
  }
  const out = new Map<string, HexaColumn>();
  for (const [key, count] of counts) {
    const obs = byObs.get(key) ?? new Map();
    let top: Finding | null = null;
    for (const f of obs.values()) if (!top || f.count > top.count || (f.count === top.count && f.name < top.name)) top = f;
    out.set(key, { count, byObs: obs, color: top ? colorOf(top) : "#9ca3af" });
  }
  return out;
}

/** A Hexa's six outer corners as a closed [lng, lat] ring (the lattice's own orientation). */
export function hexaRing(held: HeldLattice, cell: number): [number, number][] {
  const side = held.enc.side ?? 5;
  const cx = held.cells.x[cell];
  const cy = held.cells.y[cell];
  const ring: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const a = ((30 + 60 * k) * Math.PI) / 180;
    ring.push(latticeToLngLat(held.enc, cx + side * Math.cos(a), cy + side * Math.sin(a)));
  }
  ring.push(ring[0]);
  return ring;
}

export interface Hexa3d {
  columns: { type: "FeatureCollection"; features: unknown[] };
  pins: PinDatum[];
  strings: StringDatum[];
  /** per pin key: the visits in range and the column's findings, for the tooltip */
  info: Map<string, { block: string; hexa: number; visits: { scout: string; stamp: string }[]; column: HexaColumn | null }>;
}

/**
 * Columns, pins and strings for the loaded blocks. Strings use every entry (the route walked);
 * columns use the filter. A walked hexa with no matching finding gets a pin at ground level.
 */
export function buildHexa3d(args: {
  entries: Entry[];
  field: FarmLattice;
  /** drawn ground height (absolute metres × exaggeration) at a LngLat; absent = flat (0) */
  groundAt?: (lng: number, lat: number) => number;
  filter?: FindingFilter;
  colorOf: (o: Finding) => string;
  scoutColor: (scout: string) => string;
}): Hexa3d {
  const { entries, field, groundAt, filter, colorOf, scoutColor } = args;
  const cols = hexaColumns(entries, filter, colorOf);
  const visits = pinVisits(entries);
  const where = (key: string) => {
    const bar = key.lastIndexOf("|");
    const block = key.slice(0, bar);
    const hexa = Number(key.slice(bar + 1));
    const held = field.get(block);
    const cell = held?.byNo.get(hexa);
    return held && cell !== undefined && held.enc.aff ? { block, hexa, held, cell } : null;
  };
  const features: unknown[] = [];
  const pins: PinDatum[] = [];
  const info: Hexa3d["info"] = new Map();
  for (const key of new Set([...visits.keys(), ...cols.keys()])) {
    const w = where(key);
    if (!w) continue; // block not loaded / no such Hexa: skipped, never thrown
    const col = cols.get(key) ?? null;
    const h = col ? columnHeightM(col.count) : 0;
    // fill-extrusion heights are above MapLibre's terrain: the column stands on the ground there
    if (col && h > 0)
      features.push({
        type: "Feature",
        properties: { key, base: 0, top: h, color: col.color, count: col.count },
        geometry: { type: "Polygon", coordinates: [hexaRing(w.held, w.cell)] },
      });
    const c = latticeToLngLat(w.held.enc, w.held.cells.x[w.cell], w.held.cells.y[w.cell]);
    pins.push({ key, lngLat: c, topM: (groundAt ? groundAt(c[0], c[1]) : 0) + h });
    info.set(key, { block: w.block, hexa: w.hexa, visits: visits.get(key) ?? [], column: col });
  }
  const pinned = new Set(pins.map((p) => p.key));
  const strings: StringDatum[] = buildWalks(entries)
    .map((w) => ({ color: scoutColor(w.scout), keys: w.keys.filter((k) => pinned.has(k)) }))
    .filter((s) => s.keys.length >= 2);
  return { columns: { type: "FeatureCollection", features }, pins, strings, info };
}

