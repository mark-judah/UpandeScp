/**
 * The one z-index scale. Values live in index.css as --z-* custom properties;
 * components use `z-[var(--z-popover)]` and never a raw number.
 * Order, low to high: map layer < map panel < map control < page header <
 * sidebar < overlay < dialog < viewer < popover (portaled dropdowns, the date
 * picker: also valid inside dialogs) < tooltip < toast.
 */
export const Z_LAYERS = [
  "map-layer",
  "map-panel",
  "map-control",
  "header",
  "sidebar",
  "overlay",
  "dialog",
  "viewer",
  "popover",
  "tooltip",
  "toast",
] as const;
export type ZLayer = (typeof Z_LAYERS)[number];
