/** How far beyond a farm's blocks a map may pan or zoom out (metres). */
export const FARM_PAN_LIMIT_M = 2000;

type LL = [number, number];

/** A LngLat box grown by ``metres`` on every side (latitude-correct east-west). Pure. */
export function bufferBounds(b: [LL, LL], metres = FARM_PAN_LIMIT_M): [LL, LL] {
  const dLat = metres / 111_320;
  const midLat = ((b[0][1] + b[1][1]) / 2) * (Math.PI / 180);
  const dLng = metres / (111_320 * Math.max(0.01, Math.cos(midLat)));
  return [
    [b[0][0] - dLng, Math.max(-85, b[0][1] - dLat)],
    [b[1][0] + dLng, Math.min(85, b[1][1] + dLat)],
  ];
}

/** Web-Mercator zoom at which ``b`` just fits a ``width`` × ``height`` px view (512 px tiles, as
 *  MapLibre): the lowest zoom worth allowing when the view is limited to ``b``. Pure. */
export function zoomToFit(b: [LL, LL], width: number, height: number): number {
  const mx = (lng: number) => (lng + 180) / 360;
  const my = (lat: number) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
  const w = Math.abs(mx(b[1][0]) - mx(b[0][0]));
  const h = Math.abs(my(b[0][1]) - my(b[1][1]));
  if (!(w > 0) || !(h > 0) || !(width > 0) || !(height > 0)) return 0;
  return Math.max(0, Math.log2(Math.min(width / (512 * w), height / (512 * h))));
}

/** The slice of a MapLibre map the limit needs (so tests can pass a fake). */
export interface LimitableMap {
  setMaxBounds(b: [LL, LL] | null): unknown;
  setMinZoom(z: number | null): unknown;
  getCanvas(): { clientWidth: number; clientHeight: number } | undefined;
  on(type: "resize", fn: () => void): unknown;
  off(type: "resize", fn: () => void): unknown;
}

const active = new WeakMap<object, { lim: [LL, LL]; onResize: () => void }>();

/**
 * Limit a map's navigation to FARM_PAN_LIMIT_M around a farm: pan stays inside the buffered box and
 * zoom-out stops where that box fills the canvas. ``null`` (all farms) lifts the limit. Safe to call
 * again whenever the farm or its bounds change; the minimum zoom follows canvas resizes. Returns the
 * buffered box (or null).
 */
export function limitToFarm(map: LimitableMap, farm: [LL, LL] | null): [LL, LL] | null {
  // a stub map without the limit API (page tests) has nothing to limit
  if (typeof map.setMaxBounds !== "function" || typeof map.setMinZoom !== "function") return null;
  const prev = active.get(map);
  if (prev) {
    map.off("resize", prev.onResize);
    active.delete(map);
  }
  map.setMaxBounds(null);
  map.setMinZoom(null);
  if (!farm) return null;
  const lim = bufferBounds(farm);
  const minZoom = () => {
    const c = map.getCanvas();
    return Math.max(0, zoomToFit(lim, c?.clientWidth || 800, c?.clientHeight || 600));
  };
  map.setMinZoom(minZoom());
  map.setMaxBounds(lim);
  const onResize = () => map.setMinZoom(minZoom());
  map.on("resize", onResize);
  active.set(map, { lim, onResize });
  return lim;
}
