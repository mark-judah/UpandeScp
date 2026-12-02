/**
 * The farm overview's blocks, eased from one reading to the next (a timeline step, a new pest).
 * Each block has a height and a colour; between two readings both are interpolated, and the page
 * writes the result as MapLibre feature-state, so the layer repaints without re-tiling the polygons.
 * Pure: the page owns the tween and the map.
 */
export interface BlockLook {
  h: number;
  /** "#rrggbb" */
  color: string;
}

export type RGB = [number, number, number];

export function hexToRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [205, 200, 187];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const h2 = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");
export const rgbToHex = (c: RGB) => `#${h2(c[0])}${h2(c[1])}${h2(c[2])}`;

/** Colour at k (0..1) between two hex colours, in sRGB (the ramp is short, so the midpoints read). */
export function lerpHex(a: string, b: string, k: number): string {
  if (a === b) return a;
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex([A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k, A[2] + (B[2] - A[2]) * k]);
}

/**
 * The looks at k between `from` and `to`. A block the old reading did not have appears at its
 * target; a block that is not in `to` is not carried.
 */
export function looksAt(from: Map<string, BlockLook>, to: Map<string, BlockLook>, k: number): Map<string, BlockLook> {
  const out = new Map<string, BlockLook>();
  for (const [id, t] of to) {
    const f = from.get(id);
    out.set(id, f ? { h: f.h + (t.h - f.h) * k, color: lerpHex(f.color, t.color, k) } : t);
  }
  return out;
}

/** True when the two readings differ at all (an unchanged one needs no tween). */
export function looksDiffer(a: Map<string, BlockLook>, b: Map<string, BlockLook>): boolean {
  for (const [id, t] of b) {
    const f = a.get(id);
    if (f && (Math.abs(f.h - t.h) > 0.01 || f.color !== t.color)) return true;
  }
  return false;
}
