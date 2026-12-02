/**
 * The map's ground: OpenFreeMap's vector style (the default, open source) or a raster basemap —
 * Esri imagery / topography, or the open OpenStreetMap / OpenTopoMap tiles.
 *
 * A raster basemap never swaps the style (that would wipe every layer a page added, our WebGL
 * layers included): it goes in as one raster layer just above the style's background, and the
 * style's own vector layers are hidden while it shows. Satellite keeps the style's labels on top
 * (a hybrid view); the other rasters carry their own. Picked per viewer, remembered.
 */
import type maplibregl from "maplibre-gl";
import { DARK_RASTER, LIGHT_RASTER, darkenColor, mapColors, mapIsDark, type ColorRole } from "@/lib/map-theme";

export type BasemapId = "map" | "satellite" | "topo" | "osm" | "opentopo";

export interface Basemap {
  id: BasemapId;
  label: string;
  /** who makes it, shown under the label */
  source: string;
  /** raster tiles ({z}/{x}/{y} or Esri's {z}/{y}/{x}); none = the vector style itself */
  tiles?: string[];
  maxzoom?: number;
  /** keep the style's place / road labels over the raster */
  labels?: boolean;
  /** attribution HTML for the credit ⓘ */
  credit: string;
  /** a swatch for the picker (the basemap's typical colour) */
  swatch: string;
  /** photographic ground: outlines drawn over it go white for contrast */
  imagery?: boolean;
}

const OSM_CREDIT = 'Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors';
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";

export const BASEMAPS: Basemap[] = [
  { id: "map", label: "Map", source: "OpenFreeMap · open source", credit: `${OSM_CREDIT} · <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a>`, swatch: "#efeae0" },
  {
    id: "satellite",
    label: "Satellite",
    source: "Esri World Imagery",
    tiles: [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`],
    maxzoom: 19,
    labels: true,
    imagery: true,
    credit: `Imagery © Esri, Maxar, Earthstar Geographics · ${OSM_CREDIT}`,
    swatch: "#4f5a3c",
  },
  {
    id: "topo",
    label: "Topographic",
    source: "Esri World Topo",
    tiles: [`${ESRI}/World_Topo_Map/MapServer/tile/{z}/{y}/{x}`],
    maxzoom: 19,
    credit: "© Esri, HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors",
    swatch: "#dfe3cf",
  },
  {
    id: "osm",
    label: "OpenStreetMap",
    source: "OpenStreetMap · open source",
    tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
    maxzoom: 19,
    credit: OSM_CREDIT,
    swatch: "#f2efe9",
  },
  {
    id: "opentopo",
    label: "OpenTopoMap",
    source: "OpenTopoMap · open source",
    tiles: ["a", "b", "c"].map((s) => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`),
    maxzoom: 17,
    credit: `${OSM_CREDIT}, SRTM · style © <a href="https://opentopomap.org" target="_blank" rel="noreferrer">OpenTopoMap</a> (CC-BY-SA)`,
    swatch: "#e6e2c8",
  },
];

/** The picker swatch for the current theme: the dark map's ground for every basemap but imagery. */
export function swatchFor(b: Basemap, dark: boolean): string {
  return dark && !b.imagery ? darkenColor(b.swatch, "ground") : b.swatch;
}

export const DEFAULT_BASEMAP: BasemapId = "map";
const KEY = "scp.map.basemap";
export const BASEMAP_SOURCE = "scp-basemap";
export const BASEMAP_LAYER = "scp-basemap";

export function basemapById(id: string | null | undefined): Basemap {
  return BASEMAPS.find((b) => b.id === id) ?? BASEMAPS[0];
}

export function loadBasemap(): BasemapId {
  try {
    return basemapById(window.localStorage.getItem(KEY)).id;
  } catch {
    return DEFAULT_BASEMAP;
  }
}

export function saveBasemap(id: BasemapId): void {
  try {
    window.localStorage.setItem(KEY, id);
  } catch {
    /* no storage */
  }
}

type StyleLayer = { id: string; type: string; source?: string };

/** The style's own layers (vector sources, not ours: ours are GeoJSON / raster-dem / custom). */
export function styleLayers(map: maplibregl.Map): StyleLayer[] {
  const style = map.getStyle?.();
  if (!style) return [];
  const vector = new Set(Object.entries(style.sources ?? {}).filter(([, s]) => (s as { type?: string }).type === "vector").map(([id]) => id));
  return (style.layers as StyleLayer[]).filter((l) => l.source && vector.has(l.source));
}

/** Maps currently showing a photographic basemap (satellite). */
const onImagery = new WeakSet<object>();

/** Is ``map`` showing satellite imagery? Line work over it is drawn white. */
export function isOnImagery(map: maplibregl.Map): boolean {
  return onImagery.has(map);
}

/** Fired on the map after a basemap is applied (pages repaint their outlines). */
export const BASEMAP_EVENT = "scp:basemap";

/** Which role a paint property plays when the vector style is turned over for the dark map. */
function roleOf(layer: { id: string; type: string }, prop: string): ColorRole | null {
  if (prop === "text-color" || prop === "icon-color") return "text";
  if (prop === "text-halo-color" || prop === "icon-halo-color") return "halo";
  if (prop === "background-color" || prop === "fill-color" || prop === "fill-extrusion-color" || prop === "fill-outline-color") return "ground";
  if (prop === "line-color") return /road|bridge|tunnel|highway|motorway|aeroway|rail|transit|path|ferry/i.test(layer.id) ? "road" : "line";
  return null;
}

type PaintOf = { id: string; type: string; paint?: Record<string, unknown>; layout?: Record<string, unknown> };
/** Each style layer's paint before the dark theme touched it (keyed by the style object). */
const originalPaint = new WeakMap<object, Map<string, PaintOf>>();

/**
 * Turn the OpenFreeMap vector style over for the dark theme, or back. The land goes charcoal, the
 * roads a muted grey above it, water and parks a desaturated trace of themselves, labels light
 * grey and dim. Done on the style's own layers at runtime (the style is fetched, not ours), from
 * the first-seen light paint, so switching back restores it exactly.
 */
export function themeVectorStyle(map: maplibregl.Map, dark: boolean, styleKey: object, themeable: (l: PaintOf) => boolean): void {
  let orig = originalPaint.get(styleKey);
  if (!orig) {
    orig = new Map(((map.getStyle().layers ?? []) as PaintOf[]).filter(themeable).map((l) => [l.id, { id: l.id, type: l.type, paint: { ...(l.paint ?? {}) }, layout: l.layout }]));
    originalPaint.set(styleKey, orig);
  }
  for (const l of orig.values()) {
    if (!map.getLayer(l.id)) continue;
    const paint = l.paint ?? {};
    for (const [prop, value] of Object.entries(paint)) {
      const role = roleOf(l, prop);
      if (!role) continue;
      map.setPaintProperty(l.id, prop, (dark ? mapColors(value, (c) => darkenColor(c, role)) : value) as never);
    }
    if (l.type === "symbol") {
      // text colours the style left at their default (black) need an explicit light value
      if (dark && l.layout && "text-field" in l.layout && paint["text-color"] === undefined) map.setPaintProperty(l.id, "text-color", darkenColor("#000000", "text") as never);
      if (dark && l.layout && "text-field" in l.layout && paint["text-halo-color"] === undefined) map.setPaintProperty(l.id, "text-halo-color", darkenColor("#ffffff", "halo") as never);
      // sprite icons (shields, POIs) are light artwork: keep them dim rather than glaring
      if (l.layout && "icon-image" in l.layout) map.setPaintProperty(l.id, "icon-opacity", (dark ? 0.45 : (paint["icon-opacity"] ?? null)) as never);
    }
  }
}

/** Each loaded style's own layer visibility before any basemap touched it (keyed by the style object). */
const original = new WeakMap<object, Map<string, string>>();

/** Show ``id`` as the map's ground. Safe to call again after a style (re)load. */
export function applyBasemap(map: maplibregl.Map, id: BasemapId): void {
  const b = basemapById(id);
  if (!map.getStyle?.()) return;
  if (b.imagery) onImagery.add(map);
  else onImagery.delete(map);
  // listeners repaint once this call has finished swapping the ground
  queueMicrotask(() => map.fire?.(BASEMAP_EVENT, { id }));
  if (map.getLayer(BASEMAP_LAYER)) map.removeLayer(BASEMAP_LAYER);
  if (map.getSource(BASEMAP_SOURCE)) map.removeSource(BASEMAP_SOURCE);
  const own = styleLayers(map);
  const styleKey = ((map as unknown as { style?: object }).style ?? map) as object;
  let orig = original.get(styleKey);
  if (!orig) {
    orig = new Map(own.map((l) => [l.id, String(map.getLayoutProperty(l.id, "visibility") ?? "visible")]));
    original.set(styleKey, orig);
  }
  for (const l of own) {
    const was = orig.get(l.id) ?? "visible";
    const show = !b.tiles || (b.labels && l.type === "symbol");
    map.setLayoutProperty(l.id, "visibility", show ? was : "none");
  }
  // The dark theme: the vector style is turned over; imagery stays imagery (its labels too, in the
  // style's own light colours); the other rasters are dimmed below.
  const dark = mapIsDark();
  const own2 = new Set(own.map((l) => l.id));
  themeVectorStyle(map, dark && !b.imagery, styleKey, (l) => own2.has(l.id) || l.id === "background" || l.id === "scp-paper");
  if (!b.tiles) return;
  map.addSource(BASEMAP_SOURCE, { type: "raster", tiles: b.tiles, tileSize: 256, maxzoom: b.maxzoom ?? 19 } as never);
  // just above the background: under the style's (hidden) layers and everything a page added
  const layers = map.getStyle().layers;
  const bg = layers.findIndex((l) => l.type === "background");
  const before = layers[bg + 1]?.id;
  map.addLayer({ id: BASEMAP_LAYER, type: "raster", source: BASEMAP_SOURCE, paint: { "raster-fade-duration": 200, ...(dark && !b.imagery ? DARK_RASTER : LIGHT_RASTER) } } as never, before);
}
