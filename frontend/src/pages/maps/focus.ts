/**
 * Focus, as on the tree map: only what is near the middle of the view, zoomed in, gets full detail.
 * A block is IN FOCUS when the view is zoomed in to at least FOCUS_MIN_ZOOM and the block's box comes
 * within FOCUS_RADIUS_M of the view's centre; every other block is drawn coarse (Hexas, not their
 * triangles). Blocks, not single cells, switch, so a block never shows half one way, half the other.
 */
import type maplibregl from "maplibre-gl";

/** Ground radius around the view centre (metres) within which blocks get their triangles. */
export const FOCUS_RADIUS_M = 150;
/** Below this zoom nothing is in focus (the whole farm reads as Hexas). */
export const FOCUS_MIN_ZOOM = 17;

export interface Focus {
  /** view centre, mercator */
  x: number;
  y: number;
  /** radius, mercator units; negative = nothing in focus */
  r: number;
}

export const NO_FOCUS: Focus = { x: 0, y: 0, r: -1 };

/** The focus of a view centre (lng/lat) at a zoom. Pure. */
export function focusAt(lng: number, lat: number, zoom: number, radiusM = FOCUS_RADIUS_M, minZoom = FOCUS_MIN_ZOOM): Focus {
  if (!(zoom >= minZoom)) return NO_FOCUS;
  const x = (lng + 180) / 360;
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  const r = radiusM / (2 * Math.PI * 6378137 * Math.cos((lat * Math.PI) / 180));
  return { x, y, r };
}

/** The focus of a map's current view. */
export function mapFocus(map: maplibregl.Map): Focus {
  const c = map.getCenter();
  return focusAt(c.lng, c.lat, map.getZoom());
}

/** A mercator box [x0, y0, x1, y1] is in focus: it comes within the radius of the centre. Pure. */
export function boxInFocus(box: ArrayLike<number>, f: Focus): boolean {
  if (f.r < 0) return false;
  const dx = Math.max(box[0] - f.x, 0, f.x - box[2]);
  const dy = Math.max(box[1] - f.y, 0, f.y - box[3]);
  return dx * dx + dy * dy <= f.r * f.r;
}
