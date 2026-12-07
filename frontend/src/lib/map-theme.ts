/**
 * The maps' dark theme: one place for the palette and for recolouring a light map style.
 *
 * The page theme lives in lib/theme.ts (a `dark` class on <html>); maps read it through
 * ``mapIsDark`` and re-theme live: ``applyBasemap`` (pages/maps/basemaps.ts) re-runs on a theme
 * change and fires BASEMAP_EVENT, which every map layer already listens to for its outlines.
 *
 * The dark ground is the app's own: warm charcoal (the --sd-bg family), roads one step lighter,
 * greys for everything neutral. Data colours (pests, the heat ramp, severity) are NOT touched.
 */
import { useSyncExternalStore } from "react";
import { isDarkTheme } from "@/lib/heat-style";
import { getResolved, subscribeTheme } from "@/lib/theme";

export const mapIsDark = isDarkTheme;

/** Dark-mode colours for what the maps draw themselves (light values stay where they were). */
export const MAP_DARK = {
  /** the land under the outlines (the app background, a notch lifted) */
  land: "#1b1b18",
  /** unscouted triads / blocks: a grey a little above the land */
  unscouted: "#3a3a35",
  /** haze / fog / sky: melts the far ground into the page */
  haze: "#161614",
  sky: "#12120f",
  horizon: "#1c1c19",
  /** outlines: light warm grey */
  line: "#b4b1a6",
  /** block boundary */
  block: "#dcd9ce",
  /** ink that sits on the ground (labels, pins' strings, north marks) */
  ink: "#cfccc0",
  inkMuted: "#8d8a80",
  /** the halo behind a map label */
  halo: "rgba(17,17,15,0.85)",
  /** the neutral "paper" colours are mixed towards */
  paper: [0x1c, 0x1c, 0x19] as [number, number, number],
  /** hillshade */
  hillShadow: "#000000",
  hillHigh: "#6c6a60",
} as const;

/** Pick by theme. */
export function byTheme<T>(light: T, dark: T, isDark: boolean = mapIsDark()): T {
  return isDark ? dark : light;
}

/* ---------- colour maths (enough for CSS strings in a MapLibre style) ---------- */

export type RGBA = [number, number, number, number]; // 0..255, alpha 0..1

const NAMED: Record<string, string> = { white: "#ffffff", black: "#000000", transparent: "rgba(0,0,0,0)" };

export function parseColor(input: string): RGBA | null {
  const s = (NAMED[input.trim().toLowerCase()] ?? input).trim();
  let m = /^#([0-9a-f]{3,8})$/i.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const n = parseInt(h.slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1];
  }
  m = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i.exec(s);
  if (m) return [+m[1], +m[2], +m[3], alphaOf(m[4])];
  m = /^hsla?\(\s*([\d.]+)(?:deg)?\s*[, ]\s*([\d.]+)%\s*[, ]\s*([\d.]+)%\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i.exec(s);
  if (m) {
    const [r, g, b] = hslToRgb(+m[1], +m[2] / 100, +m[3] / 100);
    return [r, g, b, alphaOf(m[4])];
  }
  return null;
}

function alphaOf(a: string | undefined): number {
  if (a === undefined) return 1;
  return a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, s, l];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

const css = (r: number, g: number, b: number, a: number) => `rgba(${r},${g},${b},${+a.toFixed(3)})`;

/** What a style colour is for: decides how it is turned over for the dark map. */
export type ColorRole = "ground" | "road" | "text" | "halo" | "line";

/**
 * Turn a light-style colour into its dark-map counterpart. Lightness is inverted into a narrow
 * charcoal band (so the ground keeps its depth ordering: water, parks, buildings stay distinct),
 * saturation is pulled right down (grey with a trace of the original hue), and text goes the other
 * way round: light grey, kept dim. Roads are lifted above the land instead of sunk below it.
 */
export function darkenColor(input: string, role: ColorRole): string {
  const c = parseColor(input);
  if (!c) return input;
  const [h, s, l] = rgbToHsl(c[0], c[1], c[2]);
  let nl: number;
  let ns = s * 0.4;
  switch (role) {
    case "text":
      nl = 0.4 + 0.26 * (1 - l);
      ns = s * 0.25;
      break;
    case "halo":
      nl = 0.07 + 0.14 * (1 - l);
      ns = s * 0.2;
      break;
    case "road":
      nl = 0.17 + 0.24 * l;
      ns = s * 0.2;
      break;
    case "line":
      nl = 0.12 + 0.3 * (1 - l);
      ns = s * 0.35;
      break;
    default:
      nl = 0.075 + 0.25 * (1 - l);
  }
  const [r, g, b] = hslToRgb(h, Math.min(1, ns), nl);
  return css(r, g, b, c[3]);
}

/** Recolour every colour string inside a style value (a plain colour, a stop list, an expression). */
export function mapColors(value: unknown, fn: (c: string) => string): unknown {
  if (typeof value === "string") return parseColor(value) ? fn(value) : value;
  if (Array.isArray(value)) {
    // a ["literal", ...] is data, not colours
    if (value[0] === "literal") return value;
    return value.map((v) => mapColors(v, fn));
  }
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o)) out[k] = k === "stops" && Array.isArray(o[k]) ? (o[k] as unknown[]).map((st) => (Array.isArray(st) ? [st[0], mapColors(st[1], fn)] : st)) : mapColors(o[k], fn);
    return out;
  }
  return value;
}

export const DARK_RASTER = {
  /** min above max inverts luminance; the range is kept narrow so it stays a dim chart, not a negative */
  "raster-brightness-min": 0.88,
  "raster-brightness-max": 0.13,
  "raster-hue-rotate": 180,
  "raster-saturation": -0.55,
  "raster-contrast": 0.12,
} as const;
export const LIGHT_RASTER = {
  "raster-brightness-min": 0,
  "raster-brightness-max": 1,
  "raster-hue-rotate": 0,
  "raster-saturation": 0,
  "raster-contrast": 0,
} as const;

/** React: re-render when the theme flips (maps and legends that bake colours into data). */
export function useMapDark(): boolean {
  return useSyncExternalStore(subscribeTheme, () => getResolved() === "dark", () => false);
}
