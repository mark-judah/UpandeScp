import type { EvaluationCell } from "@/lib/scout-evaluation-api";

/**
 * Scout vs evaluator surfaces for the 3D comparison, as GeoJSON prisms for Map3D.
 *
 * Each visited cell is a square; its left half is the scout's total, its right half the
 * evaluator's, each raised by its count. `x`/`y` are geographic (lng/lat) when they look like it,
 * otherwise bed / row indexes laid out on a local grid (one block of columns per greenhouse).
 */
export const SCOUT_COLOR = "#6b7a8f";
export const EVALUATOR_COLOR = "#b8892b";
export const HIGHLIGHT_COLOR = "#c0392b";

const CELL_M = 4;
const M_PER_DEG_LAT = 111_320;
/** Where an index grid is drawn when the cells carry no coordinates. */
const GRID_ORIGIN: [number, number] = [36.756, -1.387];

export interface SurfaceData {
  prisms: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  outlines: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
  bounds: [[number, number], [number, number]] | null;
}

export function looksGeographic(cells: EvaluationCell[]): boolean {
  if (!cells.length) return false;
  const inRange = cells.every((c) => Math.abs(c.x) <= 180 && Math.abs(c.y) <= 90);
  const fractional = cells.some((c) => !Number.isInteger(c.x) || !Number.isInteger(c.y));
  const xs = cells.map((c) => c.x);
  // Bed indexes are small and non-negative; a real fix is far from the origin or has many decimals.
  return inRange && fractional && Math.max(...xs.map(Math.abs)) > 0.5 && cells.every((c) => String(c.x).length > 5);
}

function rect(x0: number, y0: number, x1: number, y1: number): GeoJSON.Polygon {
  return { type: "Polygon", coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] };
}

export function buildSurfaces(cells: EvaluationCell[], metresPerUnit = 1): SurfaceData {
  const prisms: GeoJSON.Feature<GeoJSON.Polygon>[] = [];
  const outlines: GeoJSON.Feature<GeoJSON.Polygon>[] = [];
  if (!cells.length) return { prisms: { type: "FeatureCollection", features: [] }, outlines: { type: "FeatureCollection", features: [] }, bounds: null };

  const geo = looksGeographic(cells);
  const peak = Math.max(1, ...cells.flatMap((c) => [c.scout_value, c.evaluator_value]));
  const heightOf = (v: number) => (v / peak) * CELL_M * 2.5 * metresPerUnit;

  // Index grid: greenhouses side by side, each shifted past the previous one's columns.
  const houses = [...new Set(cells.map((c) => c.greenhouse))];
  const shift = new Map<string, number>();
  let run = 0;
  for (const h of houses) {
    shift.set(h, run);
    const xs = cells.filter((c) => c.greenhouse === h).map((c) => c.x);
    run += Math.max(...xs) - Math.min(...xs) + 3;
  }
  const mPerLng = M_PER_DEG_LAT * Math.cos((GRID_ORIGIN[1] * Math.PI) / 180);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of cells) {
    let x0: number, y0: number, x1: number, y1: number;
    if (geo) {
      const dx = CELL_M / 2 / (M_PER_DEG_LAT * Math.cos((c.y * Math.PI) / 180));
      const dy = CELL_M / 2 / M_PER_DEG_LAT;
      [x0, y0, x1, y1] = [c.x - dx, c.y - dy, c.x + dx, c.y + dy];
    } else {
      const gx = (c.x + (shift.get(c.greenhouse) ?? 0)) * CELL_M * 1.2;
      const gy = c.y * CELL_M * 1.2;
      x0 = GRID_ORIGIN[0] + gx / mPerLng;
      y0 = GRID_ORIGIN[1] + gy / M_PER_DEG_LAT;
      x1 = x0 + CELL_M / mPerLng;
      y1 = y0 + CELL_M / M_PER_DEG_LAT;
    }
    const mid = (x0 + x1) / 2;
    const base = { greenhouse: c.greenhouse, cell: c.cell, highlight: c.highlight };
    prisms.push({
      type: "Feature",
      properties: { ...base, side: "scout", value: c.scout_value, height: heightOf(c.scout_value), color: SCOUT_COLOR },
      geometry: rect(x0, y0, mid, y1),
    });
    prisms.push({
      type: "Feature",
      properties: { ...base, side: "evaluator", value: c.evaluator_value, height: heightOf(c.evaluator_value), color: c.highlight ? HIGHLIGHT_COLOR : EVALUATOR_COLOR },
      geometry: rect(mid, y0, x1, y1),
    });
    if (c.highlight) outlines.push({ type: "Feature", properties: base, geometry: rect(x0, y0, x1, y1) });
    minX = Math.min(minX, x0); minY = Math.min(minY, y0); maxX = Math.max(maxX, x1); maxY = Math.max(maxY, y1);
  }
  return {
    prisms: { type: "FeatureCollection", features: prisms },
    outlines: { type: "FeatureCollection", features: outlines },
    bounds: [[minX, minY], [maxX, maxY]],
  };
}
