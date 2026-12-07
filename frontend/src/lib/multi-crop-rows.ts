/**
 * Rows of a crop group's dashboard carry the crop they belong to (server:
 * dashboard_aggregates/_multi_crop). The same pest on two crops is two rows, each
 * judged on its own crop's thresholds.
 *
 * Charts draw a row by its `name`, so in a chart two "Thrips" bars would read the
 * same: `labelByCrop` names such rows "Thrips · Onion" and keeps the plain name in
 * `obs` for colours. Lists keep the plain name (it opens the pest's gallery) and
 * show the crop as a chip, keyed by `rowKey`.
 */
export type CropRow = { name: string; crop?: string };

export function rowKey(r: CropRow): string {
  return `${r.crop ?? ""}|${r.name}`;
}

/** A chart's rows with every crop-tagged name made unique. Rows without a crop
 *  (a single crop's dashboard) come back unchanged. Pure. */
export function labelByCrop<T extends CropRow>(rows: T[] | undefined): Array<T & { obs: string }> {
  const list = rows ?? [];
  const crops = new Set(list.map((r) => r.crop).filter(Boolean));
  return list.map((r) => ({
    ...r,
    obs: r.name,
    name: r.crop && crops.size > 1 ? `${r.name} · ${r.crop}` : r.name,
  }));
}
