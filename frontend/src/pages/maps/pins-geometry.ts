/**
 * Pure geometry for the scout pins layer (ScoutPinsLayer): where each pin head is, the string
 * through a walk's pins, where the marker is along it, and picking a pin under the pointer.
 */

/** A scouted hexa's pin: ``topM`` = where the pole starts (ground × exaggeration + column), metres. */
export interface PinDatum {
  key: string;
  lngLat: [number, number];
  topM: number;
  /** the head's colour: the scout who last stood there (absent = the neutral pin ink) */
  color?: string;
}
/** One walk: its pins in walking order, drawn in the scout's colour. */
export interface StringDatum {
  color: string;
  keys: string[];
  /** each key's capture time, seconds after the walk's start: the marker replays them (optional) */
  secs?: number[];
}

/** The marker replays a walk at this many times real time (1 s on screen = 1 min walked). */
export const REPLAY_SPEED = 60;
/** It rests this long (screen seconds) at the walk's end before starting over. */
export const REPLAY_REST_S = 1.5;

/**
 * Where the marker is after ``tSec`` screen seconds on a walk timed by ``times`` (seconds after its
 * start, one per point, non-decreasing): the segment it is on and how far along (0..1), moving
 * between two stations in the time the scout took and looping after a rest at the end. Times that
 * are missing or not increasing fall back to an even pace.
 */
export function replayAt(times: ArrayLike<number>, tSec: number, speed = REPLAY_SPEED): { seg: number; f: number } {
  const n = times.length;
  if (n < 2) return { seg: 0, f: 0 };
  let ok = Number.isFinite(times[0]);
  for (let i = 1; i < n && ok; i++) ok = Number.isFinite(times[i]) && times[i] >= times[i - 1];
  const T = (i: number) => (ok ? times[i] - times[0] : i * 60);
  const total = T(n - 1);
  if (!(total > 0)) return { seg: 0, f: 0 };
  const loop = total + REPLAY_REST_S * speed;
  const w = (Math.max(0, tSec) * speed) % loop;
  if (w >= total) return { seg: n - 2, f: 1 };
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (T(mid) <= w) lo = mid;
    else hi = mid;
  }
  const d = T(lo + 1) - T(lo);
  return { seg: lo, f: d > 0 ? (w - T(lo)) / d : 1 };
}

/** Pole length above the column top (metres); the head sits at its top. */
export const POLE_M = 3;
/** The marker's steady pace along a string (metres per second). */
export const MOVER_SPEED_MPS = 5;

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

/** How far along a string of ``lengthM`` metres the mover is after ``tSec`` seconds: loops. */
export function loopOffset(tSec: number, lengthM: number, speedMps = MOVER_SPEED_MPS): number {
  if (!(lengthM > 0) || !Number.isFinite(tSec)) return 0;
  const d = (tSec * speedMps) % lengthM;
  return d < 0 ? d + lengthM : d;
}

/**
 * The point ``d`` metres along a polyline and the heading of its segment there.
 * ``pts`` = flat [x, y, z, x, y, z, ...] (any metric frame), ``cum`` = the distance at each point
 * (``cum[0] = 0``, non-decreasing). ``d`` is clamped to the line. Binary search: O(log n).
 * ``dir`` is the segment's unit direction (zero for a zero-length line).
 */
export function pointAlong(pts: ArrayLike<number>, cum: ArrayLike<number>, d: number): { p: [number, number, number]; dir: [number, number, number] } {
  const n = cum.length;
  if (!n) return { p: [0, 0, 0], dir: [0, 0, 0] };
  const len = cum[n - 1];
  const t = Math.min(Math.max(d, 0), len);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= t) lo = mid;
    else hi = mid;
  }
  const a = lo * 3;
  const b = Math.min(hi, n - 1) * 3;
  const seg = cum[hi] - cum[lo];
  const f = seg > 0 ? (t - cum[lo]) / seg : 0;
  const dx = pts[b] - pts[a];
  const dy = pts[b + 1] - pts[a + 1];
  const dz = pts[b + 2] - pts[a + 2];
  const l = Math.hypot(dx, dy, dz);
  return {
    p: [pts[a] + dx * f, pts[a + 1] + dy * f, pts[a + 2] + dz * f],
    dir: l > 0 ? [dx / l, dy / l, dz / l] : [0, 0, 0],
  };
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
