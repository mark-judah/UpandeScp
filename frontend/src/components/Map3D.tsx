import { mapHomeSync } from "@/lib/scouting-api";
import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { cn } from "@/lib/utils";
import { applySoftSky } from "@/pages/maps/soft-view";
import { subscribeTheme } from "@/lib/theme";
import { applyBasemap, basemapById, loadBasemap, saveBasemap, type BasemapId } from "@/pages/maps/basemaps";
import { MapControls } from "@/components/maps/MapControls";

/**
 * MapLibre-GL wrapper used by the 3D map pages (avocado, future rose-3D).
 * Exposes the underlying ``maplibregl.Map`` via ``onReady`` so consumers
 * can attach GeoJSON sources, custom Three.js layers, click handlers, etc.
 *
 * Default style is OpenFreeMap "liberty" — same as the JS avocado_scouts_map
 * page, no API key needed. Pitch defaults to 60° because the canopy mesh
 * looks flat from straight overhead.
 *
 * The canvas is antialiased on standard-density screens (MSAA: MapLibre's default is off, which
 * leaves every lattice line and prism edge jagged) and the style gets the soft paper sky and fog (soft-view) on every style load.
 */
export interface Map3DProps {
  className?: string;
  initialCenter?: [number, number];
  initialZoom?: number;
  /** Open framed on these LngLat bounds (wins over centre/zoom): a block map's farm, so the first
   *  frame is already the farm and nothing flies in from elsewhere. */
  initialBounds?: [[number, number], [number, number]] | null;
  /** The view may not leave these LngLat bounds (pan or zoom out); null = anywhere. */
  maxBounds?: [[number, number], [number, number]] | null;
  initialPitch?: number;
  styleUrl?: string;
  onReady: (map: maplibregl.Map) => void;
  /** The 2D / 3D button, driven by the page (it eases its own layers with the tilt). Omitted: the
   *  map tilts itself (60° ↔ top view). */
  view3d?: boolean;
  onView3dChange?: (to3d: boolean) => void;
  /** Hide the round 2D / 3D button (fades out, inert): the page has its own view control. */
  hide3dToggle?: boolean;
  /** The zoom pill goes to the page instead of the map (a page with its own camera, e.g. an open block). */
  onZoom?: (dir: 1 | -1) => void;
}

/** A plain paper background with no network dependencies: what the map falls back to when the
 *  basemap style cannot be fetched (offline, blocked, DNS), so block boundaries, rows and hexagons
 *  still draw instead of leaving a blank canvas. Glyphs stay on OpenFreeMap: labels simply do not
 *  render if that is unreachable too. */
export const FALLBACK_STYLE = {
  version: 8 as const,
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: {},
  layers: [{ id: "scp-paper", type: "background" as const, paint: { "background-color": "#ece9de" } }],
};
const STYLE_TIMEOUT_MS = 10_000;

/** Antialias the canvas on standard-density screens (jagged lines show); hi-DPI needs none. */
export function wantsMsaa(dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1): boolean {
  return dpr < 1.75;
}

/** Metres per CSS pixel at the map centre: Web-Mercator at this zoom and latitude, 512-px tiles. */
export function metresPerPixel(zoom: number, lat: number): number {
  return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * Math.pow(2, zoom));
}

/** The scale bar for ``maxPx`` pixels: a round length (1, 2, 3, 5 × 10ⁿ m) and its width. */
export function scaleBar(mpp: number, maxPx = 100): { metres: number; px: number; label: string } {
  const max = mpp * maxPx;
  const p = Math.pow(10, Math.floor(Math.log10(max)));
  const d = max / p;
  const metres = p * (d >= 5 ? 5 : d >= 3 ? 3 : d >= 2 ? 2 : 1);
  const label = metres >= 1000 ? `${metres / 1000} km` : `${metres} m`;
  return { metres, px: Math.round(metres / mpp), label };
}

/**
 * The scale bar, from the zoom and latitude only. MapLibre's own ScaleControl unprojects two
 * screen points on every ``move``, and with terrain on an unproject reads the GPU's coordinate
 * buffer back (readPixels): a full pipeline stall on every frame of every camera animation — the
 * 2D↔3D switch stalled on it. This one is pure arithmetic, once per animation frame at most.
 */
function scaleControl(): maplibregl.IControl {
  let el: HTMLDivElement | null = null;
  let m: maplibregl.Map | null = null;
  let raf = 0;
  const update = () => {
    raf = 0;
    if (!el || !m) return;
    const b = scaleBar(metresPerPixel(m.getZoom(), m.getCenter().lat));
    el.style.width = `${b.px}px`;
    el.textContent = b.label;
  };
  const onMove = () => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  return {
    onAdd(map) {
      m = map;
      el = document.createElement("div");
      el.className = "maplibregl-ctrl maplibregl-ctrl-scale";
      map.on("move", onMove);
      update();
      return el;
    },
    onRemove() {
      m?.off("move", onMove);
      if (raf) cancelAnimationFrame(raf);
      el?.remove();
      el = null;
      m = null;
    },
  };
}

export const DEFAULT_CENTER: [number, number] = [36.756, -1.387];
export const DEFAULT_ZOOM = 14;

export function Map3D({
  className,
  initialCenter,
  initialZoom,
  initialBounds,
  maxBounds,
  initialPitch = 60,
  styleUrl = "https://tiles.openfreemap.org/styles/liberty",
  onReady,
  view3d,
  onView3dChange,
  hide3dToggle,
  onZoom,
}: Map3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const [basemap, setBasemapState] = useState<BasemapId>(loadBasemap);
  const basemapRef = useRef(basemap);
  basemapRef.current = basemap;
  const creditRef = useRef<HTMLSpanElement | null>(null);
  const [own3d, setOwn3d] = useState(initialPitch > 0);
  const is3d = view3d ?? own3d;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    // Open on the farm (Map Settings, or the middle of its blocks), not a fixed place.
    const home = initialCenter || initialBounds ? null : mapHomeSync();
    const map = new maplibregl.Map({
      container: el,
      style: styleUrl,
      center: initialCenter ?? home?.center ?? DEFAULT_CENTER,
      zoom: initialZoom ?? home?.zoom ?? DEFAULT_ZOOM,
      ...(initialBounds ? { bounds: initialBounds, fitBoundsOptions: { padding: 80, pitch: initialPitch, bearing: 0 } } : {}),
      ...(maxBounds ? { maxBounds } : {}),
      pitch: initialPitch,
      bearing: 0,
      hash: false,
      attributionControl: false,
      // MSAA where it shows: a 1× screen. At 2× and up the pixels are already fine and MSAA would
      // only multiply the fill cost.
      canvasContextAttributes: { antialias: wantsMsaa() },
    });
    map.on("style.load", () => {
      applySoftSky(map);
      applyBasemap(map, basemapRef.current);
    });
    // The theme toggled (or the OS scheme moved): re-theme the ground in place, no reload. The same
    // call fires BASEMAP_EVENT, which every layer's outline repaint already listens to.
    const unTheme = subscribeTheme(() => {
      if (!map.isStyleLoaded?.()) return; // a stub map (page tests) has no style
      applySoftSky(map);
      applyBasemap(map, basemapRef.current);
      map.triggerRepaint();
    });
    map.addControl(scaleControl(), "bottom-left");
    // The basemap credit, folded into a small ⓘ (see MapBase's MapCredit).
    map.addControl(
      {
        onAdd() {
          const el = document.createElement("div");
          el.className = "maplibregl-ctrl scp-map-credit";
          el.innerHTML = '<button type="button" aria-label="Map data credits" title="Map data credits">i</button><span></span>';
          creditRef.current = el.querySelector("span");
          if (creditRef.current) creditRef.current.innerHTML = basemapById(basemapRef.current).credit;
          el.querySelector("button")!.addEventListener("click", () => el.classList.toggle("open"));
          return el;
        },
        onRemove() {},
      },
      "bottom-left",
    );
    // The map's own `load` only fires once the style arrived. If the style host is unreachable it
    // never does, and every consumer that waits for `load` before adding its layers shows nothing
    // at all: swap in the offline style so the farm still draws.
    let loaded = false;
    let fellBack = false;
    const fallBack = () => {
      if (loaded || fellBack) return;
      fellBack = true;
      map.setStyle(FALLBACK_STYLE as never);
    };
    map.once("load", () => {
      loaded = true;
    });
    // The style document arriving is what the fallback is about: once it has, slow basemap
    // tiles are no reason to swap the style (and wipe layers a page added on style load).
    map.once("style.load", () => {
      loaded = true;
    });
    map.on("error", (e) => {
      // Only the style document itself failing means "no basemap"; a missing glyph range or tile
      // is not a reason to throw the basemap away.
      const url = (e as unknown as { error?: { url?: string } }).error?.url;
      if (!loaded && url === styleUrl) fallBack();
    });
    const styleTimer = window.setTimeout(fallBack, STYLE_TIMEOUT_MS);
    mapRef.current = map;
    setReady(true);
    onReady(map);
    return () => {
      window.clearTimeout(styleTimer);
      unTheme();
      map.remove();
      mapRef.current = null;
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the canvas in sync with parent resizes (sidebar collapse, layout
  // changes). MapLibre auto-resizes on window changes only.
  useEffect(() => {
    if (!ready) return;
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      mapRef.current?.resize();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  const reduced = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const pickBasemap = (id: BasemapId) => {
    setBasemapState(id);
    saveBasemap(id);
    if (creditRef.current) creditRef.current.innerHTML = basemapById(id).credit;
    const map = mapRef.current;
    if (map?.isStyleLoaded()) applyBasemap(map, id);
  };
  const toggle3d = () => {
    const next = !is3d;
    if (onView3dChange) return onView3dChange(next);
    setOwn3d(next);
    mapRef.current?.easeTo({ pitch: next ? 60 : 0, bearing: 0, duration: reduced() ? 0 : 600 });
  };

  return (
    <div className={cn("relative w-full h-full min-h-[420px] bg-[var(--sd-bg-soft)]", className)}>
      <div ref={containerRef} className="h-full w-full" />
      {ready ? (
        <MapControls
          onZoomIn={() => (onZoom ? onZoom(1) : mapRef.current?.zoomIn({ duration: reduced() ? 0 : 250 }))}
          onZoomOut={() => (onZoom ? onZoom(-1) : mapRef.current?.zoomOut({ duration: reduced() ? 0 : 250 }))}
          is3d={is3d}
          onToggle3d={toggle3d}
          hide3d={hide3dToggle}
          basemap={basemap}
          onBasemap={pickBasemap}
        />
      ) : null}
    </div>
  );
}
