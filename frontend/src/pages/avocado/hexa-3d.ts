/**
 * The hexa 3D view's data, pure: the scouted area as raised triangles (each triad scouted in range,
 * raised above the terrain by its finding count, in ONE colour), a pin on each scouted triad, and
 * each scout's walks as strings through those pins in capture-time order. Built from the entries the
 * map already holds; nothing here touches the map.
 *
 * Unscouted triads are never raised or lowered: no record is not evidence of absence.
 */
import type { ScoutingEntry } from "@/lib/scouting-types";
import { type FarmLattice, triadRing } from "@/lib/field-geo";
import { buildWalks, columnHeightM, hexaKeyOf, pinVisits, triadKeyOf } from "@/lib/scout-walks";
import type { PinDatum, StringDatum } from "../maps/pins-geometry";

export const EXAGGERATIONS = [1, 3, 5] as const;
/** ×1 by default (real ground); ×3 / ×5 are for reading gentle slopes. */
export const DEFAULT_EXAGGERATION = 1;
/** A scouted triad with no matching finding still stands this far above the ground (metres). */
export const RAISE_BASE_M = 0.6;
/** The one colour of raised (scouted) triads when no scout is picked. */
export const RAISED_COLOR = "#C8553D";

export type ObsKind = "pest" | "disease";
export interface Finding {
  kind: ObsKind;
  name: string;
  count: number;
}
/** Which findings raise a triad (the view's pest / disease filter); all when absent. */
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

/** A shade of a scout's colour for its raised triads: a little lighter, so its string (full colour)
 *  still reads on top. */
export function scoutShade(hex: string, toward = 0.25): string {
  const h = hex.replace("#", "");
  const v = parseInt(h.length === 3 ? h.replace(/(.)/g, "$1$1") : h.slice(0, 6), 16);
  const ch = (c: number) => Math.round(c + (255 - c) * toward).toString(16).padStart(2, "0");
  return `#${ch((v >> 16) & 255)}${ch((v >> 8) & 255)}${ch(v & 255)}`;
}

/** How high a scouted triad stands (metres above the terrain): a base, plus the findings on a
 *  square-root scale, capped. */
export const raiseM = (count: number) => RAISE_BASE_M + columnHeightM(count);

export interface ScoutedTriad {
  block: string;
  hexa: number;
  t: number;
  visits: { scout: string; stamp: string }[];
  count: number;
  /** findings by observation ("pest|Name" → finding), for the tooltip */
  byObs: Map<string, Finding>;
}

export interface Hexa3d {
  /** raised triads, as fill-extrusion features (heights above the terrain) */
  triads: { type: "FeatureCollection"; features: unknown[] };
  pins: PinDatum[];
  strings: StringDatum[];
  /** per pin (triad name): its visits and findings, for the tooltip */
  info: Map<string, ScoutedTriad>;
}

/**
 * Raised triads, pins and strings for the loaded blocks. ``scout`` (a picked scout) keeps only
 * that scout's entries and shades the triads in its colour; otherwise every triad takes the one
 * raised colour. Strings join a walk's pins strictly in capture-time order (30-minute break rule),
 * consecutive repeats of a triad collapsed. Heights use the filter; the route uses every entry.
 */
export function buildHexa3d(args: {
  entries: Entry[];
  field: FarmLattice;
  /** drawn ground height (absolute metres × exaggeration) at a LngLat; absent = flat (0) */
  groundAt?: (lng: number, lat: number) => number;
  filter?: FindingFilter;
  scout?: string | null;
  scoutColor: (scout: string) => string;
}): Hexa3d {
  const { field, groundAt, filter, scout, scoutColor } = args;
  const entries = scout ? args.entries.filter((e) => e.scouts_name === scout) : args.entries;
  const color = scout ? scoutShade(scoutColor(scout)) : RAISED_COLOR;
  const visits = pinVisits(entries, triadKeyOf);
  const found = new Map<string, Map<string, Finding>>();
  for (const e of entries) {
    if (!e.triad || !visits.has(e.triad)) continue;
    let m = found.get(e.triad);
    if (!m) found.set(e.triad, (m = new Map()));
    for (const f of entryFindings(e, filter)) {
      const id = `${f.kind}|${f.name}`;
      m.set(id, { ...f, count: (m.get(id)?.count ?? 0) + f.count });
    }
  }
  const features: unknown[] = [];
  const pins: PinDatum[] = [];
  const info: Hexa3d["info"] = new Map();
  for (const [name, v] of visits) {
    const ring = triadRing(field, name);
    const k = hexaKeyOf(name);
    if (!ring || ring.length < 3 || !k) continue; // block not loaded / no such triad: skipped, never thrown
    const byObs = found.get(name) ?? new Map<string, Finding>();
    const count = [...byObs.values()].reduce((n, f) => n + f.count, 0);
    const raise = raiseM(count);
    features.push({
      type: "Feature",
      properties: { key: name, base: 0, top: raise, color, count },
      geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] },
    });
    const c: [number, number] = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
    pins.push({ key: name, lngLat: c, topM: (groundAt ? groundAt(c[0], c[1]) : 0) + raise });
    info.set(name, { block: k.block, hexa: k.hexa, t: Number(name.slice(name.lastIndexOf(" ") + 1)), visits: v, count, byObs });
  }
  const pinned = new Set(pins.map((p) => p.key));
  const strings: StringDatum[] = buildWalks(entries, undefined, triadKeyOf)
    .map((w) => ({ color: scoutColor(w.scout), keys: w.keys.filter((key) => pinned.has(key)) }))
    .filter((s) => s.keys.length >= 2);
  return { triads: { type: "FeatureCollection", features }, pins, strings, info };
}
