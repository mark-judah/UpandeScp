/**
 * Single source of truth for pest / disease colours across the SPA.
 *
 * Resolution order (highest precedence first):
 *   1. Live override map fetched from the Pest / Plant Disease doctypes
 *      (their ``pests_legend_color`` / ``disease_legend_color`` fields).
 *      Edit a doc → cache invalidates server-side → next call re-fetches.
 *   2. Canonical hardcoded fallback (kept in sync with the backend
 *      ``observation_colors.PEST_DEFAULTS`` / ``DISEASE_DEFAULTS``) so a
 *      fresh install — or a name we haven't seen before but matches a
 *      synonym — still renders something meaningful.
 *   3. Deterministic hash palette colour (stable per name); grey only for a
 *      blank name.
 *
 * Use the React hook ``useObservationColors`` from a component to get a
 * resolver bound to the live override map; non-React callers can call
 * ``pestColor(name)`` / ``diseaseColor(name)`` directly and they'll use
 * whatever the most recent fetch loaded into the module-level cache.
 */

import { useEffect, useMemo, useState } from "react";
import { call } from "./frappe";

export type ObsKind = "pest" | "disease";

export interface ObsColorMap {
  pests: Record<string, string>;
  diseases: Record<string, string>;
}

const norm = (s: string): string =>
  String(s || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");

/** ──────────────────────────────────────────────────────────────────────
 *  Canonical hardcoded fallback (mirror of observation_colors.py).
 *  ────────────────────────────────────────────────────────────────────── */

export const PEST_PALETTE: Record<string, string> = {
  FCM: "#dc2626",
  Helicoverpa: "#eab308",
  Spodoptera: "#f97316",
  Duponchelia: "#38bdf8",
  Thrips: "#2563eb",
  Spidermites: "#8b4513",
  Aphids: "#16a34a",
  "White Flies": "#6b7280",
  Mealybugs: "#d4a017",
};

export const DISEASE_PALETTE: Record<string, string> = {
  "Powdery Mildew": "#166534",
  "Downy Mildew": "#ec4899",
  Botrytis: "#a855f7",
  Agrobacteria: "#eab308",
  Rust: "#c8a165",
};

export const OBS_DEFAULT_COLOR = "#9ca3af";

/** Multi-crop (Rose / Avocado / Coffee) canonical colours: mirror of the
 *  second half of observation_colors.py. Without these a coffee pest whose
 *  live colour has not arrived (slow or failed fetch) rendered grey. */
const EXTRA_PESTS: Record<string, string> = {
  "Scale Insects": "#78716b",
  Weevils: "#57534e",
  Caterpillars: "#84cc16",
  "Coconut Bug": "#b45309",
  "Fruit fly (Bactocera)": "#0891b2",
  "Fruit fly (Ceratitis)": "#0e7490",
  "Leaf Rollers": "#65a30d",
  Loopers: "#4d7c0f",
  "Mosquito Bugs": "#be123c",
  Stinkbug: "#15803d",
  "Unidentified Insects": "#9ca3af",
  "Antestia Bug": "#7c3aed",
  "Capsid Bug": "#db2777",
  "Lace Bug": "#0d9488",
  "Leaf Skeletonizer": "#ca8a04",
  "Leaf Miner": "#a16207",
  "Tailed Caterpillar": "#22c55e",
  "Systates Weevil": "#78350f",
  "Kenya Mealybug": "#facc15",
  "Brown Scale": "#92400e",
  "Yellow Termites": "#fde047",
  "Green Scale": "#4ade80",
  "Coffee Thrips": "#1d4ed8",
  "Berry Moth": "#e11d48",
  "Berry Borer": "#831843",
  "Sting Caterpillar": "#a3e635",
};

const EXTRA_DISEASES: Record<string, string> = {
  "Bacterial Wilt": "#b91c1c",
  "Coffee Berry Disease": "#7f1d1d",
  "Coffee Leaf Rust": "#ea580c",
  "Coffee Wilt (Fusarium)": "#713f12",
  "Brown Eye Spot": "#a16207",
  "Bacterial Blight of Coffee": "#1e3a8a",
  Anthracnose: "#292524",
  "Cercospora Spot": "#6d28d9",
  "Phytophthora Root Rot": "#365314",
  "Avocado Scab": "#9a3412",
};

/** Distinct hues for names nobody has coloured yet: stable per name. */
const HASH_PALETTE = [
  "#e11d48", "#2563eb", "#16a34a", "#d97706", "#7c3aed", "#0891b2",
  "#db2777", "#65a30d", "#ea580c", "#4f46e5", "#0d9488", "#a21caf",
  "#ca8a04", "#0369a1", "#be123c", "#15803d",
];

/** Deterministic fallback colour for a known name: same name, same colour,
 *  every load. Never grey. */
export function hashColor(name: string, kind: ObsKind): string {
  const k = `${kind}:${norm(name)}`;
  let h = 2166136261;
  for (let i = 0; i < k.length; i++) {
    h ^= k.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return HASH_PALETTE[(h >>> 0) % HASH_PALETTE.length];
}

const PEST_LOOKUP: Record<string, string> = (() => {
  const m: Record<string, string> = {};
  const add = (keys: string[], hex: string) =>
    keys.forEach((k) => {
      m[norm(k)] = hex;
    });
  add(["FCM", "False Codling Moth", "False Codling Moths"], "#dc2626");
  add(["Helicoverpa", "Helicoverpa Armigera"], "#eab308");
  add(["Spodoptera", "Spodoptera Litura", "Spodoptera Frugiperda"], "#f97316");
  add(
    ["Duponchelia", "Duponchella", "Duponchelia Fovealis"],
    "#38bdf8",
  );
  add(["Thrips"], "#2563eb");
  add(
    ["Spidermites", "Spidermite", "Spider Mite", "Spider Mites", "Red Spider Mite"],
    "#8b4513",
  );
  add(["Aphids", "Aphid"], "#16a34a");
  add(["White Flies", "White Fly", "Whitefly", "Whiteflies"], "#6b7280");
  add(["Mealybugs", "Mealybug", "Mealy Bug", "Mealy Bugs"], "#d4a017");
  add(["Unidentified Moth", "Unknown Moth"], "#fb923c");
  for (const [k, hex] of Object.entries(EXTRA_PESTS)) add([k], hex);
  return m;
})();

const DISEASE_LOOKUP: Record<string, string> = (() => {
  const m: Record<string, string> = {};
  const add = (keys: string[], hex: string) =>
    keys.forEach((k) => {
      m[norm(k)] = hex;
    });
  add(["Powdery Mildew"], "#166534");
  add(["Downy Mildew"], "#ec4899");
  add(["Botrytis", "Botyrtis"], "#a855f7");
  add(["Agrobacteria", "Agrobacterium"], "#eab308");
  add(["Rust"], "#c8a165");
  for (const [k, hex] of Object.entries(EXTRA_DISEASES)) add([k], hex);
  return m;
})();

/** ──────────────────────────────────────────────────────────────────────
 *  Live doctype-fed override map. Module-level cache so every call reuses
 *  one in-flight fetch.
 *  ────────────────────────────────────────────────────────────────────── */

let liveColors: ObsColorMap = { pests: {}, diseases: {} };
let liveColorsPromise: Promise<ObsColorMap> | null = null;
type Subscriber = (map: ObsColorMap) => void;
const subscribers = new Set<Subscriber>();

function emitLive() {
  subscribers.forEach((fn) => {
    try {
      fn(liveColors);
    } catch {
      /* never let a subscriber break the others */
    }
  });
}

/** Fire-and-forget fetch of the doctype-stored colours. Cached: a second
 *  caller during the in-flight request piggybacks on the same promise. */
export function loadObservationColors(force = false): Promise<ObsColorMap> {
  if (!force && liveColorsPromise) return liveColorsPromise;
  liveColorsPromise = call<ObsColorMap>(
    "upande_scp.serverscripts.scouting.observation_colors.get_observation_colors",
    {},
  )
    .then((r) => {
      liveColors = {
        pests: (r && r.pests) || {},
        diseases: (r && r.diseases) || {},
      };
      emitLive();
      return liveColors;
    })
    .catch(() => {
      // A failed fetch must not be cached for the session, or every later
      // caller gets the empty map for good: drop it so the next one retries.
      liveColorsPromise = null;
      return liveColors;
    });
  return liveColorsPromise;
}

/** Subscribe to live-map updates. Returns an unsubscribe fn. */
export function subscribeObservationColors(fn: Subscriber): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

/** Snapshot of the most recent live map (or empty if not yet loaded). */
export function getObservationColors(): ObsColorMap {
  return liveColors;
}

/** ──────────────────────────────────────────────────────────────────────
 *  Resolvers.
 *  ────────────────────────────────────────────────────────────────────── */

export function pestColor(
  name: string,
  override?: Record<string, string>,
): string {
  if (!name) return OBS_DEFAULT_COLOR;
  const live = override ?? liveColors.pests;
  if (live?.[name]) return live[name];
  // Some upstream callers normalise to lowercase before persisting; also try
  // a case-insensitive match against the live map.
  const k = norm(name);
  if (live) {
    for (const [doc, hex] of Object.entries(live)) {
      if (norm(doc) === k) return hex;
    }
  }
  const hit = PEST_LOOKUP[k];
  return hit || hashColor(name, "pest");
}

export function diseaseColor(
  name: string,
  override?: Record<string, string>,
): string {
  if (!name) return OBS_DEFAULT_COLOR;
  const live = override ?? liveColors.diseases;
  if (live?.[name]) return live[name];
  const k = norm(name);
  if (live) {
    for (const [doc, hex] of Object.entries(live)) {
      if (norm(doc) === k) return hex;
    }
  }
  const hit = DISEASE_LOOKUP[k];
  return hit || hashColor(name, "disease");
}

export function observationColor(
  name: string,
  kind: ObsKind,
  overrides?: Partial<ObsColorMap>,
): string {
  return kind === "pest"
    ? pestColor(name, overrides?.pests)
    : diseaseColor(name, overrides?.diseases);
}

/** Pick a readable text colour (white or charcoal) for a given hex fill. */
export function readableInk(hexBackground: string): string {
  const m = /^#?([a-f0-9]{6})$/i.exec(hexBackground.replace("#", ""));
  if (!m) return "#1f2937";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return L > 0.62 ? "#1f2937" : "#ffffff";
}

/** ──────────────────────────────────────────────────────────────────────
 *  React integration.
 *  ────────────────────────────────────────────────────────────────────── */

/** Returns the live doctype colour map plus a re-render guarantee — the
 *  hook subscribes to updates so a slow first fetch refreshes consumers. */
export function useObservationColors(): {
  map: ObsColorMap;
  pest: (name: string) => string;
  disease: (name: string) => string;
} {
  const [map, setMap] = useState<ObsColorMap>(liveColors);
  useEffect(() => {
    const unsub = subscribeObservationColors(setMap);
    // The fetch can finish between first render and this effect (App.tsx
    // starts it at boot): resync, or that update is lost.
    setMap(liveColors);
    void loadObservationColors();
    return unsub;
  }, []);
  // Memoised: consumers list these functions in effect deps, and a fresh
  // identity every render re-ran those effects (e.g. refitting a map).
  return useMemo(
    () => ({
      map,
      pest: (name: string) => pestColor(name, map.pests),
      disease: (name: string) => diseaseColor(name, map.diseases),
    }),
    [map],
  );
}

/** Static legend entries — used by the colour-key panels. */
export const PEST_LEGEND: Array<{ name: string; color: string }> = Object.entries(
  PEST_PALETTE,
).map(([name, color]) => ({ name, color }));

export const DISEASE_LEGEND: Array<{ name: string; color: string }> =
  Object.entries(DISEASE_PALETTE).map(([name, color]) => ({ name, color }));
