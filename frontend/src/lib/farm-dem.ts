/**
 * A farm's ground heights from the same public Terrarium tiles MapLibre's terrain draws
 * (AWS Open Data, no key), as one float grid: the 3D lattice samples it per vertex in its shader
 * (so shared vertices share a height and the net is one continuous surface on the terrain), and
 * pins sample it on the CPU. Heights are absolute metres above sea level, as MapLibre's terrain.
 *
 * Pixel convention, MapLibre's (its terrain get_elevation): pixel (i, j) of tile (x, y) at zoom z
 * holds the height at global pixel position (256x + i, 256y + j); a point at global pixel position
 * p samples bilinearly between the pixels around p.
 */
import { tilesForBox, type BBox } from "./field-geo";

export const TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
export const DEM_ZOOM = 15;
const TILE = 256;

export function terrariumM(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** Heights on a grid of whole tiles: global pixel origin (x0, y0) at zoom z, w × h pixels. */
export interface DemGrid {
  z: number;
  x0: number;
  y0: number;
  w: number;
  h: number;
  data: Float32Array;
}

/** Pixels per mercator unit at the grid's zoom. */
export const demScale = (dem: Pick<DemGrid, "z">) => TILE * 2 ** dem.z;

/** Assemble decoded tiles (RGBA bytes, 256 × 256) into one grid; a missing tile leaves NaN. */
export function assembleDem(z: number, tiles: Array<{ x: number; y: number; rgba: Uint8ClampedArray | null }>): DemGrid | null {
  if (!tiles.length) return null;
  const xs = tiles.map((t) => t.x);
  const ys = tiles.map((t) => t.y);
  const tx0 = Math.min(...xs);
  const ty0 = Math.min(...ys);
  const w = (Math.max(...xs) - tx0 + 1) * TILE;
  const h = (Math.max(...ys) - ty0 + 1) * TILE;
  const data = new Float32Array(w * h).fill(NaN);
  let any = false;
  for (const t of tiles) {
    if (!t.rgba) continue;
    any = true;
    const ox = (t.x - tx0) * TILE;
    const oy = (t.y - ty0) * TILE;
    for (let j = 0; j < TILE; j++)
      for (let i = 0; i < TILE; i++) {
        const k = (j * TILE + i) * 4;
        data[(oy + j) * w + ox + i] = terrariumM(t.rgba[k], t.rgba[k + 1], t.rgba[k + 2]);
      }
  }
  if (!any) return null;
  // A missing tile takes the grid's median, so nothing dives to NaN / -32 km.
  const vals = Array.from(data).filter(Number.isFinite).sort((a, b) => a - b);
  const median = vals[vals.length >> 1];
  for (let k = 0; k < data.length; k++) if (!Number.isFinite(data[k])) data[k] = median;
  return { z, x0: tx0 * TILE, y0: ty0 * TILE, w, h, data };
}

/** Bilinear height (metres) at a LngLat, clamped to the grid's edge. */
export function sampleDem(dem: DemGrid, lng: number, lat: number): number {
  const n = demScale(dem);
  const mx = (lng + 180) / 360;
  const my = (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
  const px = mx * n - dem.x0;
  const py = my * n - dem.y0;
  const cl = (v: number, hi: number) => Math.max(0, Math.min(hi, v));
  const x0 = cl(Math.floor(px), dem.w - 1);
  const y0 = cl(Math.floor(py), dem.h - 1);
  const x1 = cl(x0 + 1, dem.w - 1);
  const y1 = cl(y0 + 1, dem.h - 1);
  const fx = cl(px - Math.floor(px), 1);
  const fy = cl(py - Math.floor(py), 1);
  const d = dem.data;
  const top = d[y0 * dem.w + x0] * (1 - fx) + d[y0 * dem.w + x1] * fx;
  const bot = d[y1 * dem.w + x0] * (1 - fx) + d[y1 * dem.w + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

/** One tile's RGBA bytes, or null when it cannot be fetched / decoded. */
export async function fetchTerrariumTile(z: number, x: number, y: number): Promise<Uint8ClampedArray | null> {
  try {
    const r = await fetch(TERRARIUM_URL.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)));
    if (!r.ok) return null;
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    const c = new OffscreenCanvas(TILE, TILE);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    return ctx.getImageData(0, 0, TILE, TILE).data;
  } catch {
    return null;
  }
}

/** The DEM under a LngLat box (a farm's blocks, a little padded), or null when no tile came. */
export async function loadFarmDem(box: BBox, z = DEM_ZOOM, fetchTile = fetchTerrariumTile): Promise<DemGrid | null> {
  const pad = 0.002;
  const tiles = tilesForBox([box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad], z);
  if (!tiles.length || tiles.length > 64) return null; // not a farm-sized box
  const got = await Promise.all(tiles.map(async ([x, y]) => ({ x, y, rgba: await fetchTile(z, x, y) })));
  return assembleDem(z, got);
}
