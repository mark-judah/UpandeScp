/**
 * The block's way in and out, as one scene. Named once (charles-ux-animation):
 *
 *   open   0 ms     the camera eases into the block (one move: centre, zoom, bearing, pitch)
 *          410 ms   the other blocks sink and fade, overlapping the camera's second half
 *          820 ms   the camera settles; the block's flat extrusion hands over to the surface, which
 *                   deforms into the concentration (MORPH_MS in terrain-scene)
 *   back   0 ms     the surface flattens (FLATTEN_MS), the exact reverse of the deform
 *          520 ms   the block hands back to its extrusion; the other blocks rise and fade in while
 *                   the camera eases out (CLOSE_CAM_MS, an exit is shorter than its entrance)
 *   views  3D / Top / Left / Right are camera moves on the same map (VIEW_MS, ease-in-out), each
 *          pivoting on the block's centre; into Top / Left / Right the projection blends from the
 *          perspective camera to an orthographic one over the move's second half (and back, over its first)
 *
 * Reduced motion: every duration is 0, so each step lands on its result at once.
 */
export const CAM_MS = 820;
export const FADE_AT_MS = CAM_MS / 2;
export const FADE_MS = CAM_MS / 2;
export const CLOSE_CAM_MS = 640;
export const VIEW_MS = 450;
/** Where in a view move (0..1) the projection blend runs: into orthographic late, out of it early. */
export const BLEND_IN: [number, number] = [0.45, 1];
export const BLEND_OUT: [number, number] = [0, 0.55];

/** CSS-style cubic-bezier as an easing function t -> t (0..1). */
export function bezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (s: number) => ((ax * s + bx) * s + cx) * s;
  const dX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  const Y = (s: number) => ((ay * s + by) * s + cy) * s;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let s = x;
    for (let i = 0; i < 8; i++) {
      const e = X(s) - x;
      if (Math.abs(e) < 1e-6) return Y(s);
      const d = dX(s);
      if (Math.abs(d) < 1e-6) break;
      s -= e / d;
    }
    let lo = 0, hi = 1;
    s = x;
    for (let i = 0; i < 24; i++) {
      const e = X(s) - x;
      if (Math.abs(e) < 1e-6) break;
      if (e > 0) hi = s;
      else lo = s;
      s = (lo + hi) / 2;
    }
    return Y(s);
  };
}
/** A thing that stays on screen while it moves: pulls away and brakes. */
export const EASE_MOVE = bezier(0.77, 0, 0.175, 1);

/** 3D is an isometric three-quarter view: tilted, from the block's left front corner. */
export const ISO_PITCH = 58;
export const ISO_TURN = 45;
/** The map camera's pitch in the side views (its maximum is 85): the orthographic projection takes over at 90. */
export const SIDE_PITCH = 85;

export type CamView = "iso" | "top" | "left" | "right";

/** Degrees in (-180, 180]. */
const wrap = (d: number) => {
  let x = ((d + 180) % 360 + 360) % 360 - 180;
  if (x === -180) x = 180;
  return x;
};

/** Top, Left and Right are true orthographic projections (BlockTerrainLayer draws them with its own matrix). */
export const isOrtho = (v: CamView) => v !== "iso";
/** The pitch the orthographic projection looks from: straight down, or exactly side-on. */
export const orthoPitchOf = (v: CamView): number | null => (v === "top" ? 0 : v === "iso" ? null : 90);

/**
 * The camera for a view of a block whose long side runs `theta` radians counter-clockwise from east.
 * The map's bearing is the direction the camera faces, clockwise from north; looking along the block's
 * short axis (local +y, which is north turned by -theta) puts the long side across the screen.
 *   3D     isometric three-quarter, perspective: swung 45 degrees round from the long-side view, so the
 *          top surface, one long side and one end of the plinth show
 *   Top    orthographic, straight down, long side across
 *   Right  orthographic, side-on, looking along +y: left to right is the block's x
 *   Left   the same from the other side
 * For the orthographic views this is the MAP camera's pose (at most 85 degrees of pitch); the layer's own
 * matrix then takes it to exactly 0 or 90, so the camera move and the projection blend are continuous.
 */
export function viewCamera(view: CamView, theta: number): { bearing: number; pitch: number } {
  const along = -(theta * 180) / Math.PI; // facing local +y
  switch (view) {
    case "top":
      return { bearing: wrap(along), pitch: 0 };
    case "right":
      return { bearing: wrap(along), pitch: SIDE_PITCH };
    case "left":
      return { bearing: wrap(along + 180), pitch: SIDE_PITCH };
    default:
      return { bearing: wrap(along + ISO_TURN), pitch: ISO_PITCH };
  }
}

/** Padding that keeps the block clear of the panels (legend and stats at the bottom, the chips on top). */
export function paddingFor(view: CamView, width: number): { top: number; bottom: number; left: number; right: number } {
  const narrow = width < 700;
  const sides = narrow ? 24 : 56;
  switch (view) {
    case "top":
      return { top: 84, bottom: narrow ? 150 : 140, left: sides, right: sides };
    case "iso":
      return { top: 130, bottom: narrow ? 190 : 210, left: sides, right: sides };
    default:
      return { top: 150, bottom: narrow ? 190 : 200, left: sides, right: sides };
  }
}

/** Zoom to take off the fitted zoom: a tilted camera sees a longer stretch across the block's depth. */
export const zoomTrim = (view: CamView) => (view === "top" ? 0 : view === "iso" ? 0.25 : 0.1);
