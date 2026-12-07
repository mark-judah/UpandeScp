import type { ReactNode } from "react";
import type { ProcessedData } from "@/lib/scouting-types";
import type { TrapLocations } from "@/lib/scouting-api";

/** A point overlay (e.g. a trap catch) drawn over the trees. */
export interface MarkerPoint {
  lng: number;
  lat: number;
  count: number; // total catches: drives size and pulse
  /** Highest single catch: drives the polygon's number of sides. */
  maxCount?: number;
  /** The pest caught most here (its colour is `color`). */
  pest?: string;
  color: string; // the pest's colour (grey at zero)
  label?: string;
  /** The block / greenhouse the trap hangs in (for the Traps picker's tree). */
  house?: string;
  /** The newest reading in the window (traps), for the click card. */
  latest?: { date: string; time: string; scout: string; count: number; pest: string };
}

/** What a farm's map is drawn in: orchard trees, Hexas and their triangles, or block outlines only. */
export type MapUnitKind = "trees" | "triads" | "blocks";

/** What a view (Scouting / Observations / Traps / …) supplies to the shell. */
export interface AvocadoView {
  title: string;
  subtitle: string;
  /** The subtitle worded for what the farm is mapped in (null while that is not known yet);
   *  overrides ``subtitle`` when given. */
  subtitleFor?: (unit: MapUnitKind | null) => string;
  /** Per-tree tint from the cached entries. Empty → all trees unscouted. */
  deriveColors: (data: ProcessedData | null) => Map<string, string>;
  /** Optional point overlay (traps). Omit for tree-only views. */
  deriveMarkers?: (data: ProcessedData | null) => MarkerPoint[];
  /** Title of the floating control panel that holds `renderPanel`. */
  panelTitle: string;
  /** Floating control-panel content (top-left of the map). `loading` = first load (no data yet): keep the
   *  panel's headings, put skeleton rows where the list goes. */
  renderPanel: (
    data: ProcessedData | null,
    loading?: boolean,
    /** The scout the map is narrowed to ("" = none): the roster rows toggle it. */
    scout?: { selectedScout: string; onSelectScout: (key: string) => void },
  ) => ReactNode;
  /** Optional controls for MapHeader's rightSlot (e.g. a pest/disease toggle). */
  headerControls?: ReactNode;
  /** Same slot, for controls that are built from the loaded entries (an observation picker). */
  headerControlsFor?: (data: ProcessedData | null, loading: boolean) => ReactNode;
  /** Card shown over the map after a marker click has flown to it (traps). */
  markerCard?: (
    marker: MarkerPoint,
    range: { from: string; to: string },
    onClose: () => void,
  ) => ReactNode;
  /** Floating legend at the bottom-right; hidden while a marker card is open. */
  renderLegend?: (data: ProcessedData | null, loading?: boolean) => ReactNode;
  /** Colour from the one-request per-unit summary where the farm allows it (hexagons / visit
   *  points); farms with orchard trees keep the raw per-week entries. */
  aggregate?: boolean;
  /** Which findings raise a hexa's 3D pressure column (the view's pest / disease filter); every
   *  finding when absent. Strings always follow every entry. */
  findingFilter?: (o: { kind: "pest" | "disease"; name: string }) => boolean;
  /** Hexa farms: colour each scouted triad by what was found there (not by scout) and spill that
   *  colour ``spreadM`` metres onto the triads around it, lighter. Absent = the scout colours
   *  (the Scouting map). */
  triadPaint?: {
    derive: (data: ProcessedData | null) => Map<string, { color: string; rank: number }>;
    /** a station with nothing found (or no paint yet): a quiet neutral */
    neutral: string;
    spreadM: number;
  };
  /** Draw the scout walk strings on Hexa farms; ``false`` hides them (pins stay). Default true. */
  showStrings?: boolean;
  /** Draw the per-scout movement trails layer (scouting only). */
  showTracks?: boolean;
  /** The observation whose patches the map outlines on a picked block
   *  (spread spec C5); null/absent = no patches. */
  /** Fly to this block once the map is ready, and pick it (a hot spot's "Show on map"). */
  focusBlock?: string | null;
  patchObservation?: { kind: "pest" | "disease"; name: string } | null;
  /** Draw the map flat (2D: no tilt, pitch locked at 0) — the open-field Observations map. */
  flat?: boolean;
  /** Traps with their units (get_trap_locations): each unit is outlined and labelled with the
   *  trap number under its marker. */
  trapUnits?: TrapLocations;
}
