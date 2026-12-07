declare module "earcut" {
  /** Triangulate a flat [x0, y0, x1, y1, …] polygon (holes start at ``holeIndices``): triangle vertex indices. */
  export default function earcut(data: ArrayLike<number>, holeIndices?: ArrayLike<number> | null, dim?: number): number[];
}
