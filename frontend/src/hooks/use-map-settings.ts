/**
 * React hook + leaflet helper for the cached Map Settings payload —
 * global default lat/lon/zoom plus per-farm overrides from the
 * ``Map Settings`` / ``Farm Map Coordinate`` doctype. Used by every
 * scouting map page so picking a farm in the header re-frames the
 * map to that farm's centre + preferred zoom.
 *
 * Reads only from the IDB-cached payload (warmed on app boot via
 * ``primeMapSettings``); this hook never causes a network round-trip
 * after the first session boot.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { LatLngBounds, Map as LeafletMap } from "leaflet";
import {
  fetchMapSettings,
  type FarmCoord,
  type MapSettings,
} from "@/lib/scouting-api";

const EMPTY: MapSettings = { lat: 0, lon: 0, default_zoom: 16, farms: {} };

export function useMapSettings(): MapSettings {
  const [settings, setSettings] = useState<MapSettings>(EMPTY);
  useEffect(() => {
    let cancelled = false;
    fetchMapSettings()
      .then((s) => {
        if (!cancelled) setSettings(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return settings;
}

/**
 * Re-frame a leaflet map to a specific farm's saved coordinates, or to
 * the global default when ``farm`` is null/empty/unknown. Animates the
 * transition so the operator sees the relocation rather than a hard
 * jump. Caller can pass ``animate: false`` for the initial boot frame.
 */
/** True for a coordinate that is really "unset" rather than a real place.
 *  Exactly (0, 0) is Null Island; no farm in this system is within ~100m of it. */
function isUnset(v: number): boolean {
  return !Number.isFinite(v) || Math.abs(v) < 0.001;
}

export function flyToFarm(
  map: LeafletMap | null | undefined,
  settings: MapSettings,
  farm: string | null | undefined,
  options: { animate?: boolean } = {},
): void {
  if (!map) return;
  const coord: FarmCoord | undefined =
    farm && settings.farms[farm] ? settings.farms[farm] : undefined;
  const target = coord
    ? { lat: coord.lat, lon: coord.lon, zoom: coord.zoom }
    : {
        lat: settings.lat || 0,
        lon: settings.lon || 0,
        zoom: settings.default_zoom || 16,
      };
  if (!Number.isFinite(target.lat) || !Number.isFinite(target.lon)) return;
  // An unconfigured Map Settings reads as (0, 0) — Null Island, in the Gulf of
  // Guinea — and the old code obediently flew there at zoom 16, leaving the
  // operator on blank ocean with no clue why, and a long pinch-zoom back to
  // Kenya. Nowhere on any of these farms is at (0, 0), so treat it as "not
  // configured" and leave the viewport alone: whatever the caller already
  // fitted to the data stays put, which is nearly always the better answer.
  if (isUnset(target.lat) && isUnset(target.lon)) return;
  const animate = options.animate !== false;
  if (animate) {
    map.flyTo([target.lat, target.lon], target.zoom, {
      duration: 0.85,
      easeLinearity: 0.5,
    });
  } else {
    map.setView([target.lat, target.lon], target.zoom);
  }
}

/**
 * Frame a map once per view instead of on every redraw.
 *
 * ``key`` names the view (farm, greenhouses, dates). The first time the view's
 * data is in (``settled``) the map fits it; with nothing to fit it falls back to
 * the farm's saved centre, once. Later redraws for the same key (data arriving,
 * a hover, a selection, a name lookup) leave the operator's pan and zoom alone,
 * so the map never pulls them back to the default farm while they look around.
 */
export function useFrameOnce() {
  const fitted = useRef<string | null>(null);
  const fellBack = useRef<string | null>(null);
  return useCallback(
    (
      map: LeafletMap | null | undefined,
      bounds: LatLngBounds,
      key: string,
      settings: MapSettings,
      farm: string | null,
      opts: { pad?: number; settled?: boolean } = {},
    ) => {
      if (!map || fitted.current === key) return;
      const settled = opts.settled !== false;
      if (bounds.isValid()) {
        if (!settled) return; // wait for the whole view before framing it
        map.fitBounds(bounds.pad(opts.pad ?? 0.05), { animate: false });
        fitted.current = key;
        return;
      }
      if (!(settings.lat || settings.lon)) return;
      const fbKey = `${key}#${settings.lat},${settings.lon}`;
      if (fellBack.current === fbKey) return;
      fellBack.current = fbKey;
      // Not marked as framed: when the view's data turns up it is fitted, once.
      flyToFarm(map, settings, farm, { animate: false });
    },
    [],
  );
}
