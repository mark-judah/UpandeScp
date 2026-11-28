/**
 * Pure geometry for the scout pins layer (ScoutPinsLayer): where each pin head is, the string
 * through a walk's pins, the travelling pulse, and picking a pin under the pointer.
 */

/** A scouted hexa's pin: ``topM`` = where the pole starts (ground × exaggeration + column), metres. */
export interface PinDatum {
  key: string;
  lngLat: [number, number];
  topM: number;
}
/** One walk: its pins in walking order, drawn in the scout's colour. */
export interface StringDatum {
  color: string;
  keys: string[];
}

/** Pole length above the column top (metres); the head sits at its top. */
export const POLE_M = 3;
/** Length of the bright pulse segment (metres). */
export const PULSE_LEN_M = 5;

// MapLibre's own earth (mean radius 6 371 008.8 m), so heights agree with its 3D layers.
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6371008.8;

/** Web-Mercator [x, y] (0..1) of a LngLat. */
export function mercXY(lng: number, lat: number): [number, number] {
  const y = (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
  return [(lng + 180) / 360, y];
}

/** Mercator units per metre at a latitude (MapLibre's meterInMercatorCoordinateUnits). */
export function mercPerMetre(lat: number): number {
  return 1 / EARTH_CIRCUMFERENCE / Math.cos((lat * Math.PI) / 180);
}

/** Mercator [x, y, z] of a pin's head (top of its pole). */
export function headMerc(p: PinDatum): [number, number, number] {
  const [x, y] = mercXY(p.lngLat[0], p.lngLat[1]);
  return [x, y, (p.topM + POLE_M) * mercPerMetre(p.lngLat[1])];
}

/** The string's points: mercator x, y, z of each pin head in walking order; keys with no pin are
 *  skipped (the walk goes on to the next pin it has). */
export function stringPolyline(s: StringDatum, pins: Map<string, PinDatum>): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const k of s.keys) {
    const p = pins.get(k);
    if (p) out.push(headMerc(p));
  }
  return out;
}

/** Where the pulse is along a string of ``lengthM`` metres after ``tSec`` seconds: loops. */
export function pulseOffset(tSec: number, lengthM: number, speedMps = 6): number {
  if (!(lengthM > 0) || !Number.isFinite(tSec)) return 0;
  const d = (tSec * speedMps) % lengthM;
  return d < 0 ? d + lengthM : d;
}

/** The pin nearest the pointer within ``radiusPx`` screen pixels, or null. */
export function pickPin(
  screen: [number, number],
  projected: { key: string; xy: [number, number] }[],
  radiusPx = 10,
): string | null {
  let best: string | null = null;
  let bestD = radiusPx * radiusPx;
  for (const p of projected) {
    const dx = p.xy[0] - screen[0];
    const dy = p.xy[1] - screen[1];
    const d = dx * dx + dy * dy;
    if (d <= bestD) {
      bestD = d;
      best = p.key;
    }
  }
  return best;
}

/** Screen position (CSS px) of a mercator point under a MapLibre projection matrix, or null when
 *  it is behind the camera. */
export function projectMerc(m: ArrayLike<number>, p: [number, number, number], width: number, height: number): [number, number] | null {
  const [x, y, z] = p;
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (!(cw > 0)) return null;
  return [((cx / cw + 1) / 2) * width, ((1 - cy / cw) / 2) * height];
}
