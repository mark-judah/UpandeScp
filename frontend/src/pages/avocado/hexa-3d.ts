/**
 * The hexa 3D view's data, pure: the scouted area (the triads scouts actually stood on, plus any
 * within COVER_RADIUS_M of a station when that is set), flat on the terrain, in its scout's colour), a pin on each station's triad, and each scout's walks
 * as strings through those pins in capture-time order. Built from the entries the map already
 * holds; nothing here touches the map.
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
/** What a scout is credited with around a station (metres). 0 = only the triad they stood on is
 *  lit (and counted in "Area visited"); a radius would also light the triads around it. */
export const COVER_RADIUS_M = 0;
/** Sampling step inside the circle (metres): under a triad's in-circle diameter (5 m side ≈ 2.9 m),
 *  so every triad wholly inside the circle is hit. */
export const COVER_STEP_M = 2;
/** Pins stand on the flat scouted area (lattice lift + clearance, metres above the ground). */
export const PIN_BASE_M = 0.75;

/**
 * The triads covered around each station: each station triad's centre, every lattice triad within
 * ``radiusM`` (sampled on a COVER_STEP_M grid with ``pick``). The value is the scout who covered it
 * last; a station's own triad always keeps the scout who stood there. ``stations`` are station triad name → its visits (time-ordered).
 */
export function coveredTriads(
  stations: Iterable<[string, [number, number], string]>,
  pick: (lng: number, lat: number) => string | null,
  radiusM = COVER_RADIUS_M,
  stepM = COVER_STEP_M,
): Map<string, string> {
  const out = new Map<string, string>();
  const n = Math.floor(radiusM / stepM);
  const r2 = radiusM * radiusM;
  const list = [...stations];
  for (const [, [lng, lat], scout] of list) {
    const dLat = stepM / 111320;
    const dLng = stepM / (111320 * Math.cos((lat * Math.PI) / 180));
    for (let i = -n; i <= n; i++)
      for (let j = -n; j <= n; j++) {
        if ((i * i + j * j) * stepM * stepM > r2 || (i === 0 && j === 0)) continue;
        const t = pick(lng + i * dLng, lat + j * dLat);
        if (t) out.set(t, scout);
      }
  }
  // a station's own triad is always its own scout's (where they actually stood)
  for (const [key, , scout] of list) out.set(key, scout);
  return out;
}

/** Reach that catches the ring of triads around a station: a triad's centres sit ~2.9 m from its
 *  edge neighbours and ~5 m from the ones across a corner (5 m sides). */
export const SPREAD_RADIUS_M = 5;
/** Sampling step for the spread (finer than COVER_STEP_M: a triad's in-circle diameter is ~2.9 m). */
export const SPREAD_STEP_M = 1;
/** How far a neighbour's colour is lifted toward the paper, so the triad stood on still reads. */
export const NEIGHBOUR_TOWARD = 0.5;

/** What a triad is painted with: a colour and how severe it is (overlaps keep the more severe). */
export interface TriadPaint {
  color: string;
  rank: number;
}
export interface PaintedTriad extends TriadPaint {
  /** a station's own triad (full colour), not a neighbour's lighter spill */
  own: boolean;
}

/**
 * Colour the stations' triads and, ``spreadM`` around each, their neighbours in a lighter shade of
 * the station's colour. A station's own triad always keeps its own paint; between neighbours the
 * higher rank wins (an earlier station on a tie), never "last write".
 */
export function spreadPaint(
  stations: Iterable<[string, [number, number], string]>,
  paintOf: (station: string) => TriadPaint,
  pick: (lng: number, lat: number) => string | null,
  spreadM = SPREAD_RADIUS_M,
  lighten: (hex: string) => string = (h) => scoutShade(h, NEIGHBOUR_TOWARD),
): Map<string, PaintedTriad> {
  const list = [...stations];
  const out = new Map<string, PaintedTriad>();
  if (spreadM > 0)
    for (const st of list) {
      const p = paintOf(st[0]);
      const soft = lighten(p.color);
      for (const t of coveredTriads([st], pick, spreadM, SPREAD_STEP_M).keys()) {
        const cur = out.get(t);
        if (!cur || p.rank > cur.rank) out.set(t, { color: soft, rank: p.rank, own: false });
      }
    }
  for (const [name] of list) out.set(name, { ...paintOf(name), own: true });
  return out;
}

/** Station triads (with their centres and last scout) of some entries, for ``coveredTriads``. */
export function stationsOf(entries: Entry[], field: FarmLattice): [string, [number, number], string][] {
  const out: [string, [number, number], string][] = [];
  for (const [name, v] of pinVisits(entries, triadKeyOf)) {
    const ring = triadRing(field, name);
    if (!ring || ring.length < 3) continue;
    out.push([name, centreOf(ring), v[v.length - 1]?.scout ?? ""]);
  }
  return out;
}

const centreOf = (ring: [number, number][]): [number, number] => [
  ring.reduce((s, p) => s + p[0], 0) / ring.length,
  ring.reduce((s, p) => s + p[1], 0) / ring.length,
];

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

/** A coarse piece of the scouted area: one of the six triangles of a scouted Hexa. */
export interface HexaPiece {
  key: string;
  ring: [number, number][];
  scout: string;
  block: string;
}

export interface Hexa3d {
  /** the scouted Hexas, out of focus: each as its six triangles, in its scout's colour */
  hexas: HexaPiece[];
  /** the scouted area: covered triads, flat (top 0), each with its scout */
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
  /** the inspected radius around a station (COVER_RADIUS_M) */
  radiusM?: number;
  /** Colour by what was found, not by scout (Observations): each station triad's paint, spilled
   *  ``spreadM`` onto its neighbours. A triad's ``scout`` is then its colour. */
  paint?: { of: (triad: string) => TriadPaint; spreadM: number; pinColor: string };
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
  const stations: [string, [number, number], string][] = [];
  const pins: PinDatum[] = [];
  const info: Hexa3d["info"] = new Map();
  for (const [name, v] of visits) {
    const ring = triadRing(field, name);
    const k = hexaKeyOf(name);
    if (!ring || ring.length < 3 || !k) continue; // block not loaded / no such triad: skipped, never thrown
    const byObs = found.get(name) ?? new Map<string, Finding>();
    const count = [...byObs.values()].reduce((n, f) => n + f.count, 0);
    const c = centreOf(ring);
    stations.push([name, c, v[v.length - 1]?.scout ?? ""]);
    pins.push({ key: name, lngLat: c, topM: (groundAt ? groundAt(c[0], c[1]) : 0) + PIN_BASE_M, color: args.paint ? args.paint.pinColor : scoutColor(v[v.length - 1]?.scout ?? "") });
    info.set(name, { block: k.block, hexa: k.hexa, t: Number(name.slice(name.lastIndexOf(" ") + 1)), visits: v, count, byObs });
  }
  const hexaScout = new Map<string, [string, number, string]>(); // block|no -> [block, no, scout]
  const pick = (lng: number, lat: number) => field.pick(lng, lat);
  const painted = args.paint ? spreadPaint(stations, args.paint.of, pick, args.paint.spreadM) : null;
  const covered: Iterable<[string, string]> = painted
    ? [...painted].map(([k, p]) => [k, p.color] as [string, string])
    : coveredTriads(stations, pick, args.radiusM);
  for (const [name, sc] of covered) {
    const ring = triadRing(field, name);
    const hk = hexaKeyOf(name);
    if (!ring || ring.length < 3 || !hk) continue;
    features.push({
      type: "Feature",
      properties: { key: name, base: 0, top: 0, color, scout: sc, own: painted ? painted.get(name)?.own : undefined, block: hk.block, count: info.get(name)?.count ?? 0 },
      geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] },
    });
    if (!hexaScout.has(hk.key)) hexaScout.set(hk.key, [hk.block, hk.hexa, sc]);
  }
  const hexas: HexaPiece[] = [];
  for (const [block, no, sc] of hexaScout.values())
    for (let t = 1; t <= 6; t++) {
      const key = `${block} - Hexa ${no} - Triad ${t}`;
      const ring = triadRing(field, key);
      if (ring && ring.length >= 3) hexas.push({ key, ring, scout: sc, block });
    }
  const pinned = new Set(pins.map((p) => p.key));
  const strings: StringDatum[] = buildWalks(entries, undefined, triadKeyOf)
    .map((w) => {
      const idx = w.keys.map((key, i) => (pinned.has(key) ? i : -1)).filter((i) => i >= 0);
      return { color: scoutColor(w.scout), keys: idx.map((i) => w.keys[i]), secs: idx.map((i) => w.secs[i]) };
    })
    .filter((s) => s.keys.length >= 2);
  return { triads: { type: "FeatureCollection", features }, hexas, pins, strings, info };
}
