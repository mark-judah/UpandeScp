/**
 * The Hexa farm's map, drawn by us onto our own ground: OpenStreetMap data (the same OpenFreeMap
 * vector tiles MapLibre's basemap uses) painted into a texture the ground mesh carries, and the
 * buildings raised as our own 3D shapes standing on the ground. MapLibre draws no basemap there:
 * one map, one surface, nothing underneath.
 *
 * * `loadOsmFeatures` — the tiles over a box at z14 (the deepest the tiles go; a farm plus its
 *   margin is a dozen tiles), decoded with MapLibre's own decoder libraries, as mercator features.
 * * `bakeOsm` — paints landcover, water, roads, building footprints, the block outlines and the
 *   block names into a canvas over a box, at a chosen metres per pixel. Called once for the whole
 *   farm (the overview) and again, sharper, for the area around the view (the detail).
 * * `extrudeBuildings` — walls and roofs from footprints and OSM heights (4 m when unknown).
 *
 * Every colour and width is a named token below.
 */
import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import earcut from "earcut";
import { mapIsDark } from "@/lib/map-theme";

/* ---------- tokens: the clay palette ---------- */

export const OSM_STYLE = {
  ground: "#f2efe8",
  wood: "#e4e3d8",
  grass: "#ecebe1",
  farmland: "#efece4",
  residential: "#ebe7df",
  water: "#d5dee1",
  waterLine: "#c8d4d8",
  roadCasing: "#d3cdc1",
  road: "#ffffff",
  track: "#e2dccf",
  path: "#ddd6c8",
  building: "#e1dcd2",
  blockLine: "#9a9384",
  label: "#4a463d",
  labelHalo: "#f4f3ef",
} as const;

/** The same ground for the dark map: charcoal clay, roads a notch above the land, water a cool grey. */
export const OSM_STYLE_DARK: { [K in keyof typeof OSM_STYLE]: string } = {
  ground: "#222220",
  wood: "#1f221e",
  grass: "#252722",
  farmland: "#242421",
  residential: "#2a2927",
  water: "#232b30",
  waterLine: "#2c373d",
  roadCasing: "#33322e",
  road: "#4b4a44",
  track: "#3a3934",
  path: "#3a3934",
  building: "#3a3935",
  blockLine: "#a29f94",
  label: "#d4d1c5",
  labelHalo: "#161614",
};
/** The palette for the current theme (read at bake time, so a re-bake re-themes the ground). */
export const osmStyle = (): { [K in keyof typeof OSM_STYLE]: string } => (mapIsDark() ? OSM_STYLE_DARK : OSM_STYLE);

/** Road widths (metres) by OpenMapTiles transportation class; casing adds CASING_M each side. */
export const ROAD_WIDTH_M: Record<string, number> = {
  motorway: 14, trunk: 12, primary: 11, secondary: 9, tertiary: 8, minor: 6, service: 4, track: 3, path: 1.6,
};
const CASING_M = 0.8;
const RIVER_M = 6;
const STREAM_M = 2;
const BLOCK_LINE_M = 0.9;
/** Block names, metres tall on the ground: big enough at farm scale, never huge up close. */
const LABEL_M = { overview: 30, detail: 9 };
/** Nothing linear is painted thinner than this many pixels, or it vanishes at farm scale. */
const MIN_LINE_PX = { road: 1.6, outline: 1.4 };
export const DEFAULT_BUILDING_M = 4;

export const OSM_ZOOM = 14;
const EXTENT_LAYERS = ["landcover", "landuse", "park", "water", "waterway", "transportation", "building"];

/* ---------- features ---------- */

export interface OsmFeature {
  layer: string;
  cls: string;
  kind: "poly" | "line";
  /** mercator (0..1): polygons as rings (outer first, then holes), lines as point lists */
  parts: [number, number][][];
  /** polygons only, grouped: each entry is one polygon's ring indices into ``parts`` */
  polys?: number[][];
  height?: number;
  minHeight?: number;
}

const lngLatToMerc = (lng: number, lat: number): [number, number] => [(lng + 180) / 360, (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2];

/** Tiles (x, y) at ``z`` covering a mercator box [x0, y0, x1, y1]. Pure. */
export function tilesForMercBox(box: readonly number[], z: number): [number, number][] {
  const n = 2 ** z;
  const out: [number, number][] = [];
  for (let x = Math.floor(box[0] * n); x <= Math.floor(box[2] * n); x++)
    for (let y = Math.floor(box[1] * n); y <= Math.floor(box[3] * n); y++) out.push([x, y]);
  return out;
}

/** A decoded tile's features, as mercator geometry. Pure apart from the decoder. */
export function decodeTile(buf: ArrayBuffer | Uint8Array, x: number, y: number, z: number): OsmFeature[] {
  const vt = new VectorTile(new Pbf(buf instanceof Uint8Array ? buf : new Uint8Array(buf)));
  const out: OsmFeature[] = [];
  for (const name of EXTENT_LAYERS) {
    const layer = vt.layers[name];
    if (!layer) continue;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      const gj = f.toGeoJSON(x, y, z) as { geometry: { type: string; coordinates: unknown } };
      const p = f.properties as Record<string, unknown>;
      const cls = String(p.class ?? p.subclass ?? "");
      const g = gj.geometry;
      if (g.type === "Polygon" || g.type === "MultiPolygon") {
        const polys = (g.type === "Polygon" ? [g.coordinates] : g.coordinates) as number[][][][];
        const parts: [number, number][][] = [];
        const groups: number[][] = [];
        for (const poly of polys) {
          const idx: number[] = [];
          for (const ring of poly) {
            idx.push(parts.length);
            parts.push(ring.map(([lng, lat]) => lngLatToMerc(lng, lat)));
          }
          groups.push(idx);
        }
        out.push({
          layer: name,
          cls,
          kind: "poly",
          parts,
          polys: groups,
          height: Number(p.render_height ?? p.height ?? 0) || undefined,
          minHeight: Number(p.render_min_height ?? p.min_height ?? 0) || undefined,
        });
      } else if (g.type === "LineString" || g.type === "MultiLineString") {
        const lines = (g.type === "LineString" ? [g.coordinates] : g.coordinates) as number[][][];
        out.push({ layer: name, cls, kind: "line", parts: lines.map((l) => l.map(([lng, lat]) => lngLatToMerc(lng, lat))) });
      }
    }
  }
  return out;
}

const tileCache = new Map<string, Promise<OsmFeature[]>>();

/** The OSM features over a mercator box, from the basemap's own tile template (``{z}/{x}/{y}``). */
export async function loadOsmFeatures(template: string, box: readonly number[], z = OSM_ZOOM): Promise<OsmFeature[]> {
  const tiles = tilesForMercBox(box, z);
  const parts = await Promise.all(
    tiles.map(([x, y]) => {
      const url = template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
      let p = tileCache.get(url);
      if (!p) {
        p = fetch(url, { mode: "cors", credentials: "omit" })
          .then((r) => (r.ok ? r.arrayBuffer() : null))
          .then((b) => (b ? decodeTile(b, x, y, z) : []))
          .catch(() => []);
        tileCache.set(url, p);
      }
      return p;
    }),
  );
  return parts.flat();
}

/* ---------- the bake ---------- */

export interface BakeBlock {
  name: string;
  label: string;
  /** outline rings, mercator */
  rings: [number, number][][];
}

/** Canvas size and transform for a box at ``metresPerPx`` (``mpm`` = mercator units per metre). Pure. */
export function bakeFrame(box: readonly number[], metresPerPx: number, mpm: number, max = 4096): { w: number; h: number; s: number } {
  const unitsPerPx = metresPerPx * mpm;
  const w = Math.max(1, Math.min(max, Math.ceil((box[2] - box[0]) / unitsPerPx)));
  const h = Math.max(1, Math.min(max, Math.ceil((box[3] - box[1]) / unitsPerPx)));
  // one scale for both axes (mercator is conformal): the larger of the two fits
  const s = Math.min(w / (box[2] - box[0]), h / (box[3] - box[1]));
  return { w, h, s };
}

const ROAD_CLASSES = ["path", "track", "service", "minor", "tertiary", "secondary", "primary", "trunk", "motorway"];
const roadClass = (cls: string) => (cls in ROAD_WIDTH_M ? cls : cls.endsWith("_construction") ? "minor" : "minor");

/**
 * Paint the features, the block outlines and names into a canvas covering ``box`` (mercator) at
 * ``metresPerPx``. Returns the bitmap and the exact box it covers.
 */
export function bakeOsm(
  features: OsmFeature[],
  blocks: BakeBlock[],
  box: readonly number[],
  metresPerPx: number,
  mpm: number,
  kind: "overview" | "detail",
): { bitmap: ImageBitmap; box: [number, number, number, number] } {
  const S = osmStyle();
  const { w, h, s } = bakeFrame(box, metresPerPx, mpm);
  const cv = new OffscreenCanvas(w, h);
  const ctx = cv.getContext("2d")!;
  const px = (m: number) => m * mpm * s; // metres -> pixels
  ctx.fillStyle = S.ground;
  ctx.fillRect(0, 0, w, h);
  ctx.setTransform(s, 0, 0, s, -box[0] * s, -box[1] * s);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const poly = (f: OsmFeature) => {
    ctx.beginPath();
    for (const r of f.parts) r.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  };
  const line = (pts: [number, number][]) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  };
  const fillOf = (f: OsmFeature): string | null => {
    if (f.layer === "water") return S.water;
    if (f.layer === "landcover") return f.cls === "wood" || f.cls === "forest" ? S.wood : f.cls === "farmland" ? S.farmland : S.grass;
    if (f.layer === "landuse") return f.cls === "residential" || f.cls === "suburb" || f.cls === "neighbourhood" ? S.residential : null;
    if (f.layer === "park") return S.grass;
    return null;
  };
  // 1. areas: land cover, land use, water
  for (const layer of ["landcover", "landuse", "park", "water"])
    for (const f of features)
      if (f.layer === layer && f.kind === "poly") {
        const c = fillOf(f);
        if (!c) continue;
        poly(f);
        ctx.fillStyle = c;
        ctx.fill("evenodd");
      }
  // 2. waterways
  for (const f of features)
    if (f.layer === "waterway" && f.kind === "line")
      for (const l of f.parts) {
        line(l);
        ctx.strokeStyle = S.waterLine;
        ctx.lineWidth = px(f.cls === "river" || f.cls === "canal" ? RIVER_M : STREAM_M) / s;
        ctx.stroke();
      }
  // 3. roads: casings first (widest class last), then fills
  const roads = features.filter((f) => f.layer === "transportation" && f.kind === "line");
  roads.sort((a, b) => ROAD_CLASSES.indexOf(roadClass(a.cls)) - ROAD_CLASSES.indexOf(roadClass(b.cls)));
  for (const pass of ["casing", "fill"] as const)
    for (const f of roads) {
      const c = roadClass(f.cls);
      const wM = ROAD_WIDTH_M[c];
      const soft = c === "track" || c === "path";
      if (pass === "casing" && soft) continue;
      for (const l of f.parts) {
        line(l);
        ctx.strokeStyle = pass === "casing" ? S.roadCasing : c === "track" ? S.track : c === "path" ? S.path : S.road;
        ctx.lineWidth = Math.max(px(pass === "casing" ? wM + 2 * CASING_M : wM), MIN_LINE_PX.road + (pass === "casing" ? 1 : 0)) / s;
        ctx.stroke();
      }
    }
  // 4. building footprints (the 3D shapes stand on these)
  for (const f of features)
    if (f.layer === "building" && f.kind === "poly") {
      poly(f);
      ctx.fillStyle = S.building;
      ctx.fill("evenodd");
    }
  // 5. block outlines
  ctx.strokeStyle = S.blockLine;
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = Math.max(px(BLOCK_LINE_M), MIN_LINE_PX.outline) / s;
  for (const b of blocks) {
    ctx.beginPath();
    for (const r of b.rings) {
      r.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // 6. block names, lying on the ground at each block's centre
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const size = Math.max(10, px(LABEL_M[kind]));
  ctx.font = `600 ${size}px Poppins, "Noto Sans", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  for (const b of blocks) {
    const c = ringCentre(b.rings[0] ?? []);
    if (!c) continue;
    const x = (c[0] - box[0]) * s, y = (c[1] - box[1]) * s;
    if (x < -size * 4 || y < -size || x > w + size * 4 || y > h + size) continue;
    ctx.strokeStyle = S.labelHalo;
    ctx.lineWidth = size * 0.28;
    ctx.strokeText(b.label, x, y);
    ctx.fillStyle = S.label;
    ctx.fillText(b.label, x, y);
  }
  return { bitmap: cv.transferToImageBitmap(), box: [box[0], box[1], box[0] + w / s, box[1] + h / s] };
}

/** The area-weighted centre of a ring (falls back to the mean of its points). Pure. */
export function ringCentre(ring: [number, number][]): [number, number] | null {
  if (!ring.length) return null;
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    const k = x0 * y1 - x1 * y0;
    a += k;
    cx += (x0 + x1) * k;
    cy += (y0 + y1) * k;
  }
  if (Math.abs(a) < 1e-30) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [cx / (3 * a), cy / (3 * a)];
}

/* ---------- buildings ---------- */

export interface BuildingMesh {
  /** mercator offsets from ``ref`` (x, y), metres above the ground (z), shade (0..1) — 4 per vertex */
  data: Float32Array;
  index: Uint32Array;
}

/** Light on a wall facing ``(nx, ny)`` (mercator: y south) from the same north-west sun. Pure. */
export function wallShade(nx: number, ny: number): number {
  const l = Math.hypot(nx, ny) || 1;
  const d = ((nx / l) * -0.6 + (ny / l) * -0.8 + 1) / 2; // 1 facing the sun, 0 away
  return 0.72 + 0.22 * d;
}

/** Walls and roofs of every building footprint (deduplicated by shape), relative to ``ref``. Pure. */
export function extrudeBuildings(features: OsmFeature[], ref: readonly number[]): BuildingMesh {
  const data: number[] = [];
  const index: number[] = [];
  const seen = new Set<string>();
  const vert = (x: number, y: number, z: number, shade: number) => {
    data.push(x - ref[0], y - ref[1], z, shade);
    return data.length / 4 - 1;
  };
  for (const f of features) {
    if (f.layer !== "building" || f.kind !== "poly" || !f.polys) continue;
    const top = f.height && f.height > 0 ? f.height : DEFAULT_BUILDING_M;
    const bottom = f.minHeight && f.minHeight > 0 ? Math.min(f.minHeight, top - 0.5) : 0;
    for (const group of f.polys) {
      const rings = group.map((i) => f.parts[i]).filter((r) => r.length >= 3);
      if (!rings.length) continue;
      const key = rings[0].slice(0, 4).map(([x, y]) => `${x.toFixed(9)},${y.toFixed(9)}`).join(";");
      if (seen.has(key)) continue; // the same building cut into two tiles' buffers
      seen.add(key);
      // roof
      const flat: number[] = [];
      const holes: number[] = [];
      rings.forEach((r, i) => {
        if (i) holes.push(flat.length / 2);
        const open = r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r;
        for (const [x, y] of open) flat.push(x, y);
      });
      const base = data.length / 4;
      for (let i = 0; i < flat.length; i += 2) vert(flat[i], flat[i + 1], top, 1);
      for (const k of earcut(flat, holes.length ? holes : null, 2)) index.push(base + k);
      // walls
      for (const r of rings)
        for (let i = 0; i + 1 < r.length; i++) {
          const [x0, y0] = r[i], [x1, y1] = r[i + 1];
          const sh = wallShade(y1 - y0, -(x1 - x0));
          const a = vert(x0, y0, bottom, sh * 0.92), b = vert(x1, y1, bottom, sh * 0.92);
          const c = vert(x1, y1, top, sh), d = vert(x0, y0, top, sh);
          index.push(a, b, c, a, c, d);
        }
    }
  }
  return { data: Float32Array.from(data), index: Uint32Array.from(index) };
}
