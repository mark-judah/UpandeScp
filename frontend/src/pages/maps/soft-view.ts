/**
 * The calm look of the 3D maps, and the eased switch between the top view (2D) and 3D.
 *
 * - ``SOFT_SKY``: MapLibre sky + fog in the paper palette, so the horizon and the far terrain melt
 *   into a warm haze instead of ending on a hard edge (fog draws on MapLibre's terrain only).
 * - ``hazeRange``: the same haze for our custom layers — a clip-space ``w`` window relative to the
 *   map centre's ``w``, so it is zoom-invariant and vanishes at pitch 0 (every point is as far).
 * - ``SOFT_HILLSHADE``: a faint warm hillshade off a second DEM source (MapLibre asks hillshade
 *   and terrain not to share one).
 * - ``easeViewMode``: pitch and terrain ease together, one easing and one clock (stepped per frame). Terrain is never
 *   removed or re-added on the switch: its exaggeration goes to 0 for the top view and back, so the
 *   DEM tiles, MapLibre's render-to-texture and our custom layers all stay (no flash, no reload, no
 *   layer disappearing, no camera jump). ``onFrame(k)`` (k = 0 flat … 1 full 3D) lets the page carry
 *   the custom layers' relief with the same k.
 */
import type maplibregl from "maplibre-gl";
import { MAP_DARK, mapIsDark, parseColor } from "@/lib/map-theme";

/** Haze colour: the paper, a breath cooler (also MapLibre's fog). */
export const HAZE = "#ece9e1";
export const HAZE_RGB: [number, number, number] = [0xec / 255, 0xe9 / 255, 0xe1 / 255];

export const SOFT_SKY = {
  "sky-color": "#f1eee6",
  "horizon-color": "#ebe7dc",
  "fog-color": HAZE,
  "sky-horizon-blend": 0.7,
  "horizon-fog-blend": 0.6,
  "fog-ground-blend": 0.55,
  "atmosphere-blend": 0,
};

/** The dark map's haze and sky: the page's charcoal, so the far ground melts into it. */
export const DARK_SKY = { ...SOFT_SKY, "sky-color": MAP_DARK.sky, "horizon-color": MAP_DARK.horizon, "fog-color": MAP_DARK.haze };

/** Point the shared haze colour (read by the custom layers every frame) at the current theme. */
export function syncHaze(): void {
  const c = parseColor(mapIsDark() ? MAP_DARK.haze : HAZE);
  if (!c) return;
  HAZE_RGB[0] = c[0] / 255;
  HAZE_RGB[1] = c[1] / 255;
  HAZE_RGB[2] = c[2] / 255;
}

/** Set the soft sky (no-op on a MapLibre without ``setSky``). Follows the theme. */
export function applySoftSky(map: maplibregl.Map): void {
  const m = map as unknown as { setSky?: (s: unknown) => void };
  syncHaze();
  try {
    m.setSky?.(mapIsDark() ? DARK_SKY : SOFT_SKY);
  } catch {
    /* style not ready: the caller re-applies on style.load */
  }
}

/** Haze window (clip ``w``) and strength: none until 1.3× the centre's distance, full by 4×. */
export const HAZE_NEAR = 1.3;
export const HAZE_FAR = 4;
export const HAZE_MAX = 0.7;

/** Clip ``w`` of a mercator point under a column-major 4×4. */
export function clipW(m: ArrayLike<number>, x: number, y: number, z: number): number {
  return m[3] * x + m[7] * y + m[11] * z + m[15];
}

/**
 * The haze's [near, far] in clip ``w`` and the centre's own ``w`` for this frame. ``centre`` =
 * the map centre in mercator, ``z`` its ground height in mercator units (0 when flat). Falls back
 * to "no haze" when the centre is behind the camera (never in practice).
 */
export function hazeRange(m: ArrayLike<number>, centre: [number, number], z = 0): { near: number; far: number; w0: number } {
  const w0 = clipW(m, centre[0], centre[1], z);
  if (!(w0 > 0)) return { near: 1e30, far: 2e30, w0: 1 };
  return { near: w0 * HAZE_NEAR, far: w0 * HAZE_FAR, w0 };
}

/** The map centre in mercator and its ground height (mercator units), for ``hazeRange``. */
export function centreMerc(map: maplibregl.Map): { xy: [number, number]; z: number } {
  const c = map.getCenter();
  const lat = Math.max(-85, Math.min(85, c.lat));
  const x = (c.lng + 180) / 360;
  const y = (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
  const elev = (map as unknown as { getCenterElevation?: () => number }).getCenterElevation?.() ?? 0;
  const mpm = 1 / (2 * Math.PI * 6371008.8) / Math.cos((lat * Math.PI) / 180);
  return { xy: [x, y], z: (Number.isFinite(elev) ? elev : 0) * mpm };
}

/** Screen pixels per mercator unit at the map centre (MapLibre's world size, 512-px tiles). */
export function worldSize(map: maplibregl.Map): number {
  return 512 * Math.pow(2, map.getZoom());
}

/** Faint warm hillshade: shadows a soft ink, highlights the paper, no accent. */
export const DARK_HILLSHADE = {
  "hillshade-exaggeration": 0.3,
  "hillshade-shadow-color": MAP_DARK.hillShadow,
  "hillshade-highlight-color": MAP_DARK.hillHigh,
  "hillshade-accent-color": MAP_DARK.hillShadow,
  "hillshade-illumination-direction": 315,
};
export const SOFT_HILLSHADE = {
  "hillshade-exaggeration": 0.22,
  "hillshade-shadow-color": "#5f5a4c",
  "hillshade-highlight-color": "#fbf9f3",
  "hillshade-accent-color": "#5f5a4c",
  "hillshade-illumination-direction": 315,
};
export const HILLSHADE_LAYER_ID = "soft-hillshade";

/**
 * Add (or show / hide) the soft hillshade from ``tiles`` (a Terrarium DEM URL), below ``beforeId``.
 * Its own source, so it never shares the terrain's.
 */
export function setSoftHillshade(
  map: maplibregl.Map,
  on: boolean,
  opts: { tiles: string; maxzoom: number; encoding?: "terrarium" | "mapbox"; beforeId?: string },
): void {
  const src = `${HILLSHADE_LAYER_ID}-dem`;
  if (!on) {
    if (map.getLayer(HILLSHADE_LAYER_ID)) map.setLayoutProperty(HILLSHADE_LAYER_ID, "visibility", "none");
    return;
  }
  if (!map.getSource(src))
    map.addSource(src, { type: "raster-dem", tiles: [opts.tiles], encoding: opts.encoding ?? "terrarium", tileSize: 256, maxzoom: opts.maxzoom });
  if (!map.getLayer(HILLSHADE_LAYER_ID)) {
    const before = opts.beforeId && map.getLayer(opts.beforeId) ? opts.beforeId : undefined;
    map.addLayer({ id: HILLSHADE_LAYER_ID, type: "hillshade", source: src, paint: (mapIsDark() ? DARK_HILLSHADE : SOFT_HILLSHADE) as never }, before);
  } else map.setLayoutProperty(HILLSHADE_LAYER_ID, "visibility", "visible");
  if (map.getLayer(HILLSHADE_LAYER_ID)) {
    const p = (mapIsDark() ? DARK_HILLSHADE : SOFT_HILLSHADE) as Record<string, unknown>;
    for (const k of Object.keys(p)) map.setPaintProperty?.(HILLSHADE_LAYER_ID, k, p[k] as never);
  }
}

/* ---------- the eased 2D <-> 3D switch ---------- */

/** Smooth in-out (cubic): no jolt at either end. */
export function easeInOut(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export const VIEW_EASE_MS = 900;
export const PITCH_3D = 60;

type TerrainHolder = { terrain?: { exaggeration: number } | null };

/**
 * Set the live terrain's exaggeration without rebuilding it (``map.setTerrain`` makes a new
 * Terrain, a new render-to-texture and reloads the DEM tiles: a flash and a pop). MapLibre reads
 * the value every frame (shaders, camera elevation), so a repaint is all it takes.
 */
export function setTerrainExaggeration(map: maplibregl.Map, ex: number): boolean {
  const t = (map as unknown as TerrainHolder).terrain;
  if (!t) return false;
  t.exaggeration = ex;
  map.triggerRepaint();
  return true;
}

export interface ViewModeOptions {
  to3d: boolean;
  /** the terrain's full exaggeration (3D) */
  exaggeration: number;
  /** where the 3D-ness starts (0 flat … 1 3D); default: the opposite end */
  from?: number;
  pitch3d?: number;
  duration?: number;
  reducedMotion?: boolean;
  /** each frame's 3D-ness, last call exactly 0 or 1 */
  onFrame?: (k: number) => void;
  onDone?: () => void;
}

/**
 * Ease pitch and relief together between the top view and 3D, one clock and one easing. The pitch
 * is stepped with ``jumpTo`` in the same frame as the exaggeration, NOT with ``easeTo``: during an
 * easeTo MapLibre freezes the camera's ground elevation and, when it ends, re-derives the zoom so
 * the camera stays put in space — with the terrain's absolute heights (a farm at 1 800 m) moving
 * under it, that lands the camera hundreds of metres off, or inside the hill (a blank map). Stepped,
 * MapLibre re-clamps the centre to the ground every frame, so the camera keeps its distance while
 * the ground flattens or rises under it. Returns a cancel function (the relief and pitch stay where
 * they got to; call again from there with ``from``). Reduced motion: one step.
 */
export function easeViewMode(map: maplibregl.Map, o: ViewModeOptions): () => void {
  const pitch3d = o.pitch3d ?? PITCH_3D;
  const target = o.to3d ? 1 : 0;
  const from = o.from ?? 1 - target;
  const duration = o.reducedMotion ? 0 : o.duration ?? VIEW_EASE_MS;
  const p0 = map.getPitch();
  const b0 = map.getBearing();
  const p1 = o.to3d ? pitch3d : 0;
  const apply = (e: number) => {
    const k = from + (target - from) * e;
    setTerrainExaggeration(map, o.exaggeration * k);
    o.onFrame?.(k);
    map.jumpTo({ pitch: p0 + (p1 - p0) * e, bearing: e >= 1 ? 0 : b0 * (1 - e) });
  };
  if (!duration) {
    apply(1);
    o.onDone?.();
    return () => {};
  }
  let raf = 0;
  let stopped = false;
  const t0 = performance.now();
  const step = () => {
    if (stopped) return;
    const t = (performance.now() - t0) / duration;
    apply(t >= 1 ? 1 : easeInOut(t));
    if (t < 1) raf = requestAnimationFrame(step);
    else o.onDone?.();
  };
  apply(0);
  raf = requestAnimationFrame(step);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
}
