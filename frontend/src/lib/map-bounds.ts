/** How far beyond a farm's blocks the block map may pan or zoom out (metres). */
export const FARM_PAN_LIMIT_M = 4000;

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
