/**
 * MapLibre terrain without the GPU read-back on every mouse move.
 *
 * With 3D terrain on, MapLibre finds the ground under a screen point (every mouse event's lngLat,
 * every `unproject`) by drawing two extra off-screen passes and reading a pixel back from the GPU
 * (`Terrain.pointCoordinate`), and hides markers by reading depth back (`depthAtPoint`). A read-back
 * makes the browser wait for the GPU to finish the frame: measured, it was 247 of 257 s of a drag
 * (software GL), and on a real GPU a stall on every mouse move — the stutter.
 *
 * Here the same question is answered on the CPU: the camera ray through the point is solved for
 * the height MapLibre's terrain already holds on the CPU (`getElevationForLngLatZoom`), by
 * bisection on the ray's mercator z. Markers are no longer hidden behind hills (always shown).
 * Patches only this map's own terrain instance; a new terrain gets patched on the next call.
 */
import maplibregl from "maplibre-gl";

type Pt = { x: number; y: number };
type MercCoord = { x: number; y: number; z: number; toLngLat(): maplibregl.LngLat };
interface TerrainLike {
  pointCoordinate(p: Pt): MercCoord | null;
  depthAtPoint(p: Pt): number;
  getElevationForLngLatZoom(ll: maplibregl.LngLat, zoom: number): number;
  tileManager?: { maxzoom: number };
  __cpuPick?: boolean;
}
interface TransformLike {
  screenPointToMercatorCoordinateAtZ(p: Pt, mercatorZ?: number): MercCoord;
}

/** Highest ground considered (metres × exaggeration): above Kilimanjaro at ×1, plenty at ×5. */
const TOP_M = 30000;

/**
 * The mercator z (on the camera ray through ``p``) where the ray meets ``groundZ``: bisection on
 * f(z) = groundZ(ray(z)) − z, which is ≥ 0 at z = 0 and < 0 at ``top``. Pure but for the callbacks.
 */
export function solveRay(
  rayAt: (z: number) => { x: number; y: number },
  groundZ: (x: number, y: number) => number,
  top: number,
  steps = 26,
): number {
  let lo = 0, hi = top;
  const f = (z: number) => {
    const q = rayAt(z);
    return groundZ(q.x, q.y) - z;
  };
  if (f(lo) <= 0) return 0;
  if (f(hi) > 0) return hi;
  for (let i = 0; i < steps; i++) {
    const m = (lo + hi) / 2;
    if (f(m) > 0) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}

export function installCpuTerrainPick(map: maplibregl.Map): boolean {
  const terrain = (map as unknown as { terrain?: TerrainLike | null }).terrain;
  const tr = (map as unknown as { transform?: TransformLike }).transform;
  if (!terrain || !tr || terrain.__cpuPick || typeof tr.screenPointToMercatorCoordinateAtZ !== "function") return false;
  const zoomOf = () => Math.min(Math.max(0, Math.round(map.getZoom())), terrain.tileManager?.maxzoom ?? 15);
  terrain.pointCoordinate = (p: Pt) => {
    try {
      const zoom = zoomOf();
      const groundZ = (x: number, y: number) => {
        const ll = new maplibregl.MercatorCoordinate(x, y, 0).toLngLat();
        const m = terrain.getElevationForLngLatZoom(ll, zoom);
        return maplibregl.MercatorCoordinate.fromLngLat(ll, Number.isFinite(m) ? m : 0).z;
      };
      const ref = tr.screenPointToMercatorCoordinateAtZ(p, 0);
      const top = maplibregl.MercatorCoordinate.fromLngLat(ref.toLngLat(), TOP_M).z;
      const z = solveRay((zz) => tr.screenPointToMercatorCoordinateAtZ(p, zz), groundZ, top);
      const c = tr.screenPointToMercatorCoordinateAtZ(p, z);
      return new maplibregl.MercatorCoordinate(c.x, c.y, z) as unknown as MercCoord;
    } catch {
      return null;
    }
  };
  // marker occlusion read the depth buffer back too: treat the terrain as never in front
  terrain.depthAtPoint = () => 1;
  terrain.__cpuPick = true;
  return true;
}
