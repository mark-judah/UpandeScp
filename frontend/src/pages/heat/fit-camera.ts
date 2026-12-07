/**
 * Fit a block to the free part of the map. MapLibre's cameraForBounds ignores pitch and the
 * terrain's height, so a tilted block ends up small. This fits on the block's PROJECTED footprint
 * at the camera it will actually be seen from: it parks the camera there (no frame is drawn in
 * between), projects the outline, adds the peak's rise on screen, scales the zoom so the result fills
 * the target region, re-centres, repeats, and then restores the camera it found. Pure over a map-like.
 */
export interface Padding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface FitMap {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getBearing(): number;
  getPitch(): number;
  getPadding?(): Padding;
  jumpTo(o: { center: [number, number]; zoom: number; bearing: number; pitch: number; padding?: Padding }): unknown;
  project(p: [number, number]): { x: number; y: number };
  unproject(p: [number, number]): { lng: number; lat: number };
}

export interface Region {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Fitted {
  /** the block's middle: the map's centre, so orbiting, zooming and panning pivot on the block */
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
  /** map padding that moves the pivot on screen to where the block sits (a pure screen shift) */
  padding: Padding;
}

export const NO_PADDING: Padding = { top: 0, bottom: 0, left: 0, right: 0 };

/** Metres per CSS pixel at a zoom and latitude (512 px tiles). */
export const metresPerPixel = (zoom: number, lat: number) => (78271.517 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;

/**
 * The camera for a block: CENTRED ON THE BLOCK (so every orbit, zoom and pan pivots on it), at the
 * zoom that fits its projected footprint plus the peak's rise into `region`, with map padding that
 * puts the pivot where the block should sit on screen. A pure screen translation, so the fit is a
 * zoom search at the centred camera and one arithmetic step for the padding: no iteration on the
 * centre, which is not linear at pitch. `screen` is the middle of the map (W / 2, H / 2).
 */
export function fitCamera(
  map: FitMap,
  pts: Array<[number, number]>,
  cam: { bearing: number; pitch: number },
  region: Region,
  /** how high the tallest part of the surface stands (metres): it adds screen height at pitch */
  riseM: number,
  screen: { x: number; y: number },
  iterations = 3,
  /** the block's middle, if it is not the footprint's lng/lat box centre (it is the scene's own centre: the disc's) */
  pivot?: [number, number],
): Fitted | null {
  if (!pts.length) return null;
  const saved = {
    center: map.getCenter(),
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
    padding: map.getPadding?.() ?? NO_PADDING,
  };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const center: [number, number] = pivot ?? [(minX + maxX) / 2, (minY + maxY) / 2];
  let zoom = Math.min(20, Math.max(8, saved.zoom));
  const rw = Math.max(1, region.x1 - region.x0), rh = Math.max(1, region.y1 - region.y0);
  const rcx = (region.x0 + region.x1) / 2, rcy = (region.y0 + region.y1) / 2;
  const sinP = Math.sin((cam.pitch * Math.PI) / 180);
  const W = screen.x * 2, H = screen.y * 2;
  /** The footprint's projected box at this zoom, its top lifted by the peak's rise. */
  const measure = (z: number, padding: Padding) => {
    map.jumpTo({ center, zoom: z, bearing: cam.bearing, pitch: cam.pitch, padding });
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
      const q = map.project(p);
      x0 = Math.min(x0, q.x);
      x1 = Math.max(x1, q.x);
      y0 = Math.min(y0, q.y);
      y1 = Math.max(y1, q.y);
    }
    y0 -= (riseM / metresPerPixel(z, center[1])) * sinP;
    return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
  };
  try {
    for (let i = 0; i < iterations; i++) {
      const m = measure(zoom, NO_PADDING);
      const k = Math.min(rw / Math.max(1, m.x1 - m.x0), rh / Math.max(1, m.y1 - m.y0));
      zoom = Math.min(20, Math.max(8, zoom + Math.log2(Math.min(2.5, Math.max(0.4, k)))));
    }
    // the box's middle is some fixed offset from the pivot (the screen middle); put the pivot so that
    // the box's middle lands on the region's middle
    const m = measure(zoom, NO_PADDING);
    const px = rcx - (m.cx - screen.x), py = rcy - (m.cy - screen.y);
    const padding: Padding = {
      left: Math.max(0, 2 * px - W),
      right: Math.max(0, W - 2 * px),
      top: Math.max(0, 2 * py - H),
      bottom: Math.max(0, H - 2 * py),
    };
    const ok = measure(zoom, padding);
    // a fit that did not land (the box nowhere near the region) is worse than none: the caller falls back
    if (!(ok.cx >= region.x0 - 2 && ok.cx <= region.x1 + 2 && ok.cy >= region.y0 - 2 && ok.cy <= region.y1 + 2)) return null;
    return { center, zoom, bearing: cam.bearing, pitch: cam.pitch, padding };
  } finally {
    map.jumpTo({ center: [saved.center.lng, saved.center.lat], zoom: saved.zoom, bearing: saved.bearing, pitch: saved.pitch, padding: saved.padding });
  }
}

/**
 * Keep the map's centre (the block, the pivot of every orbit) inside the block's box plus a margin
 * (a fraction of its longer side), so panning can never carry the block away from the pivot.
 */
export function clampCentre(c: [number, number], box: [number, number, number, number], marginFrac = 0.25): [number, number] {
  const [w, s, e, n] = box;
  const lat = (s + n) / 2;
  const kLng = Math.cos((lat * Math.PI) / 180);
  const m = marginFrac * Math.max((e - w) * kLng, n - s); // degrees of latitude
  const mx = m / Math.max(1e-6, kLng);
  return [Math.min(e + mx, Math.max(w - mx, c[0])), Math.min(n + m, Math.max(s - m, c[1]))];
}

/** The target region inside the free area: `fill` (0..1) of it, centred. */
export function targetRegion(free: Region, fill = 0.78): Region {
  const w = (free.x1 - free.x0) * fill, h = (free.y1 - free.y0) * fill;
  const cx = (free.x0 + free.x1) / 2, cy = (free.y0 + free.y1) / 2;
  return { x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
}

/**
 * The free part of the map: the container minus the panels' real rects. `top` panels cut from the
 * top, `bottom` ones from the bottom; `side` is a margin kept on the left and right (map controls,
 * and the value scale in the side views).
 */
export function freeRect(
  box: { width: number; height: number },
  top: Array<{ bottom: number }>,
  bottom: Array<{ top: number }>,
  left: number,
  right: number,
  gap = 12,
): Region {
  const y0 = Math.max(gap, ...top.map((r) => r.bottom + gap));
  const y1 = Math.min(box.height - gap, ...bottom.map((r) => r.top - gap));
  return { x0: left, x1: Math.max(left + 1, box.width - right), y0, y1: Math.max(y0 + 1, y1) };
}

/** The zoom limits while a block is open: out to where the block and its disc fill `minFill` of the free
 *  area, in to `maxIn` times the fitted framing (a factor of 2 in scale is one zoom level). */
export function zoomLimits(fitZoom: number, discFitZoom: number, maxIn = 4): { min: number; max: number } {
  return { min: Math.min(discFitZoom, fitZoom - 0.25), max: fitZoom + Math.log2(maxIn) };
}
