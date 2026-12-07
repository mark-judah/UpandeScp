/**
 * Heat map for block-grown crops (coffee, avocado): the farm first, then one block up close.
 *
 * **The farm.** Every block is its own polygon, raised and coloured by its pressure for the
 * picked pest or disease (or everything together): the higher and redder, the worse. A block is
 * judged on the mean of its scouted spots, so a block walked twice as often does not read twice
 * as bad. Blocks with no scouting stay flat and grey; blocks with fewer than MIN_SPOTS spots are
 * washed out, kept off the top of the ranking and listed apart as "thin". A ranked list beside the
 * map opens any block from the keyboard as well. The pest/disease filter is the app's standard
 * multi-select: several selected = their sum per visit.
 *
 * **One block.** Opening a block is one continuous scene on the same map: the camera eases into the
 * block (tilted, its long side to the viewer), the other blocks sink and fade, and the block's own
 * extrusion hands over to the pest's pressure as a smooth surface at the same place, height and
 * colour (BlockTerrainLayer, a three.js custom layer in map coordinates), which then deforms into
 * high red peaks and calm valleys, with threshold lines at their heights. 3D, Top, Left and Right are
 * camera moves on the same map. Back, or Esc, is the exact reverse. See scene-motion.ts.
 *
 * Light by design: the farm is one GeoJSON source (extrusions, outlines, labels), the block is
 * one surface mesh rendered on demand, and three.js only loads once a block is opened.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { ChevronLeft } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useScouting } from "@/hooks/use-scouting";
import { useCropFarms } from "@/hooks/use-crop-farms";
import { Map3D } from "@/components/Map3D";
import { limitToFarm } from "@/lib/map-bounds";
import { MapKpiPill } from "@/components/maps/MapKpiPill";
import { MapPanelDock } from "@/components/maps/MapPanelDock";
import { MapControlPanel } from "@/components/maps/MapControlPanel";
import { LoadProgress, TextSkeleton } from "@/components/Loading";
import { HEADER_PILL } from "@/components/header-controls";
import { fetchBlocksGeojson, fetchOrchardTreeRows, farmsBoundsSync, type GeoJsonFC, type OrchardTreePoints } from "@/lib/scouting-api";
import gsap from "gsap";
import { HeatTimeline } from "@/components/heat/HeatTimeline";
import {
  bucketByWeek,
  entriesAt,
  stepsFromWeeks,
  weeksInRange,
  type TimelineMode,
} from "@/components/heat/timeline-steps";
import { looksAt, looksDiffer, type BlockLook } from "./overview-morph";
import { parseNames } from "@/lib/places";
import { fetchLatticeBlocks, type LatticeBlock } from "@/lib/field-geo";
import { cn, lastMonthsRange } from "@/lib/utils";
import { observationOptions } from "@/lib/pest-heat";
import { getThresholds } from "@/lib/thresholds-api";
import { thresholdMapFromBundle, type MeasuredBand } from "@/lib/threshold-measure";
import { ALL, MapHeader, type MapFilterValue } from "../maps/MapHeader";
import { ObservationMultiPicker, obsOptionKey, pillText } from "@/components/ObservationMultiPicker";
import {
  blockPressures,
  coverage,
  entriesByBlock,
  fmtValue,
  frameFor,
  heightField,
  isThin,
  localPolys,
  MIN_SPOTS,
  modeFor,
  niceMax,
  northInFrame,
  pointValues,
  polysBounds,
  polysOfGeometry,
  rampGradient,
  rampHex,
  sideProfile,
  stepFor,
  splitRanked,
  ticks,
  toLocal,
  unitLabel,
  washHex,
  type HeatMode,
  type ObsRef,
  type ObsSel,
  type Profile,
} from "./block-field";
import { blockWire } from "./block-wire";
import { treeGridEdges, wireFromTrees, type TreePoint } from "./tree-grid";
import type { BlockOrbit } from "./block-orbit";
import type { BandLine, Plateau, TerrainHover, TerrainModel, TerrainView } from "./terrain-scene";
import { fitCamera, freeRect, NO_PADDING, type FitMap, type Fitted, type Region } from "./fit-camera";
import { applySoftSky } from "../maps/soft-view";
import { CAM_MS, CLOSE_CAM_MS, EASE_MOVE, FADE_AT_MS, FADE_MS, VIEW_MS, paddingFor, viewCamera, zoomTrim } from "./scene-motion";
import { MAP_DARK, mapIsDark, useMapDark } from "@/lib/map-theme";
import "./block-heat.css";

// three.js and the orbit view arrive with the first block (prefetched while the farm is on screen)
const loadTerrain = () => import("./block-orbit");

/** Motion: the farm's own framing move. The block's way in and out is in scene-motion.ts. */
const FLY_MS = 400;
/** How far the other blocks sink while they fade (metres), and how far the basemap fades (1 = gone). */
const SUNK_H = 0.4;
const DIM = 1; // the basemap fades out to the page background
const UNSCOUTED = "#cdc8bb";
const PAPER = "#f4f3ef";
const BAND_COLORS_LIGHT = { low: "#8a8578", moderate: "#d08a1e", high: "#c81e1e" } as const;
const BAND_COLORS_DARK = { low: "#9b978b", moderate: "#e6a23c", high: "#ff6a5f" } as const;
/** What the dark theme swaps: the unscouted grey, the paper washes mix towards, the ink on the ground. */
const unscoutedOf = (dark: boolean) => (dark ? MAP_DARK.unscouted : UNSCOUTED);
const paperOf = (dark: boolean) => (dark ? "#1b1b18" : PAPER);
const inkOf = (dark: boolean) => (dark ? MAP_DARK.block : "#2a2a26");
const MONTHS = 3;

type Stage = "closed" | "opening" | "open" | "closing";

const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

const blockOf = (p: Record<string, unknown> | null | undefined): string => String(p?.block || p?.name || "");
const labelOf = (p: Record<string, unknown> | null | undefined): string => String(p?.block_label || p?.name || p?.block || "");

type BBox = [number, number, number, number];
function bboxOf(features: GeoJsonFC["features"]): BBox | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const f of features)
    for (const poly of polysOfGeometry(f.geometry as never))
      for (const [x, y] of poly[0] || []) {
        if (x < w) w = x;
        if (x > e) e = x;
        if (y < s) s = y;
        if (y > n) n = y;
      }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}
const toBounds = (b: BBox): [[number, number], [number, number]] => [[b[0], b[1]], [b[2], b[3]]];

function bandLines(band: MeasuredBand | undefined): BandLine[] {
  if (!band) return [];
  const BAND_COLORS = mapIsDark() ? BAND_COLORS_DARK : BAND_COLORS_LIGHT;
  const out: BandLine[] = [];
  if (band.low) out.push({ label: `Low ${fmtValue(band.low)}`, value: band.low, color: BAND_COLORS.low });
  if (band.moderate) out.push({ label: `Moderate ${fmtValue(band.moderate)}`, value: band.moderate, color: BAND_COLORS.moderate });
  if (band.high) out.push({ label: `High ${fmtValue(band.high)}`, value: band.high, color: BAND_COLORS.high });
  return out;
}

export function BlockHeatMap({ initialCrop = "Coffee" }: { initialCrop?: string } = {}) {
  const dark = useMapDark();
  const [filters, setFilters] = useState<MapFilterValue>(() => ({
    crop: initialCrop,
    farm: ALL,
    greenhouse: ALL,
    ...lastMonthsRange(MONTHS),
  }));
  const selFarms = useMemo(() => parseNames(filters.farm), [filters.farm]);
  const { data, loading, progress, error } = useScouting({ from: filters.from, to: filters.to, crop: filters.crop });
  const cropFarms = useCropFarms(filters.crop);
  const farmSettled = filters.farm !== ALL || (!cropFarms.loading && Object.keys(cropFarms.farms).length !== 1);
  const farmsShown = useMemo(
    () => (selFarms.length ? selFarms : Object.keys(cropFarms.farms)),
    [selFarms, cropFarms.farms],
  );

  const [blocks, setBlocks] = useState<GeoJsonFC | null>(null);
  useEffect(() => {
    let alive = true;
    fetchBlocksGeojson().then((b) => alive && setBlocks({ ...b, features: (b.features || []).filter((f) => !!f.geometry) }));
    return () => {
      alive = false;
    };
  }, []);
  const farmBlocks = useMemo(() => {
    if (!blocks) return [];
    const want = new Set(farmsShown);
    return blocks.features.filter((f) => want.has(String(f.properties?.farm || "")) && blockOf(f.properties));
  }, [blocks, farmsShown]);
  const blockSet = useMemo(() => new Set(farmBlocks.map((f) => blockOf(f.properties))), [farmBlocks]);
  const labels = useMemo(() => new Map(farmBlocks.map((f) => [blockOf(f.properties), labelOf(f.properties)])), [farmBlocks]);

  const [bands, setBands] = useState<Map<string, MeasuredBand>>(new Map());
  useEffect(() => {
    let off = false;
    getThresholds(filters.crop)
      .then((b) => !off && setBands(thresholdMapFromBundle(b)))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [filters.crop]);
  const bandOf = useCallback((o: ObsRef | null) => (o ? bands.get(`${o.kind}::${o.name}::`) : undefined), [bands]);

  // The visits on the shown blocks, by block.
  const byBlockAll = useMemo(() => {
    const all = entriesByBlock(data?.entries ?? []);
    for (const b of [...all.keys()]) if (!blockSet.has(b)) all.delete(b);
    return all;
  }, [data, blockSet]);
  const allShown = useMemo(() => [...byBlockAll.values()].flat(), [byBlockAll]);
  // the picker lists what the whole window saw, whichever week the timeline is on
  const options = useMemo(() => observationOptions(allShown), [allShown]);

  // ---- the timeline: ISO weeks over the picked date range (the bounds). null = the whole window.
  // Default view is the week alone (what the pressure WAS that week, so it can fall as well as rise);
  // "Build-up" shows everything from the window's start up to the week.
  const weeks = useMemo(() => weeksInRange(filters.from, filters.to), [filters.from, filters.to]);
  const buckets = useMemo(() => bucketByWeek(allShown), [allShown]);
  const steps = useMemo(() => stepsFromWeeks(weeks, buckets), [weeks, buckets]);
  // the chosen week (a key, so it survives the step list changing between the farm and a block)
  const [selWeek, setSelWeek] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [tlMode, setTlMode] = useState<TimelineMode>("week");
  useEffect(() => {
    setSelWeek(null);
    setPlaying(false);
  }, [filters.from, filters.to, filters.crop, filters.farm]);
  const weekIdx = selWeek != null ? weeks.indexOf(selWeek) : -1;
  const tlIdx = weekIdx >= 0 && !steps[weekIdx].disabled ? weekIdx : null;
  const byBlock = useMemo(
    () => (tlIdx == null ? byBlockAll : entriesByBlock(entriesAt(buckets, weeks, tlIdx, tlMode, allShown))),
    [tlIdx, tlMode, buckets, weeks, allShown, byBlockAll],
  );

  // null = everything; else the picked keys (the standard picker's value)
  const [picked, setPicked] = useState<Set<string> | null>(null);
  // picks that are no longer in the window fall back to everything
  useEffect(() => {
    if (picked && picked.size && options.length && !options.some((o) => picked.has(obsOptionKey(o)))) setPicked(null);
  }, [options, picked]);
  const selected = useMemo(() => (picked ? options.filter((o) => picked.has(obsOptionKey(o))) : options), [options, picked]);
  const selectedKeys = useMemo(() => new Set(selected.map(obsOptionKey)), [selected]);
  const onPick = (next: Set<string>) =>
    setPicked(options.length > 0 && options.every((o) => next.has(obsOptionKey(o))) ? null : next);
  const sel: ObsSel = picked ? selected.map((o) => ({ kind: o.kind, name: o.name })) : null;
  // one pest or disease keeps its own thresholds and measure; a sum is a plain count per visit
  const obs: ObsRef | null = sel && sel.length === 1 ? sel[0] : null;
  const band = bandOf(obs);
  const mode: HeatMode = sel && sel.length > 1 ? "count" : modeFor(obs, band?.measure);
  const unit = unitLabel(mode);
  const pressures = useMemo(() => blockPressures(byBlock, sel, mode), [byBlock, picked, selected, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const { ranked, thin } = useMemo(() => splitRanked(pressures), [pressures]);
  // While a week is on, the scale is the window's highest week, so a quiet week reads quiet and the
  // heights across the playback stay comparable.
  const playing_ = tlIdx != null;
  const windowMax = useMemo(() => {
    if (!playing_) return null;
    let top = 0;
    weeks.forEach((_, i) => {
      if (steps[i].disabled) return;
      const sp = splitRanked(blockPressures(entriesByBlock(entriesAt(buckets, weeks, i, tlMode, allShown)), sel, mode));
      top = Math.max(top, sp.ranked[0]?.mean || sp.thin[0]?.mean || 0);
    });
    return top;
  }, [playing_, tlMode, buckets, weeks, steps, allShown, picked, selected, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  // the scale follows blocks with enough scouting: one spot with a high count must not set it
  const farmMax = useMemo(
    () => niceMax(Math.max(windowMax ?? (ranked[0]?.mean || thin[0]?.mean || 0), band?.high ?? 0, 1e-9)),
    [windowMax, ranked, thin, band],
  );

  // ---------------------------------------------------------------- the farm (MapLibre)
  const farmBox = useMemo(() => bboxOf(farmBlocks), [farmBlocks]);
  const overviewFC = useMemo(() => {
    let relief = 30;
    if (farmBox) {
      const lat = (farmBox[1] + farmBox[3]) / 2;
      const long = Math.max((farmBox[2] - farmBox[0]) * 111_320 * Math.cos((lat * Math.PI) / 180), (farmBox[3] - farmBox[1]) * 111_320);
      relief = Math.min(70, Math.max(12, long * 0.035));
    }
    return {
      type: "FeatureCollection" as const,
      features: farmBlocks.map((f) => {
        const block = blockOf(f.properties);
        const p = pressures.get(block);
        const t = p ? Math.min(1, p.mean / farmMax) : 0;
        const weak = !!p && isThin(p);
        return {
          type: "Feature" as const,
          geometry: f.geometry,
          properties: {
            block,
            label: labelOf(f.properties),
            text: p ? `${labelOf(f.properties)}\n${weak ? "~" : ""}${fmtValue(p.mean)}` : labelOf(f.properties),
            // thin blocks are washed toward the paper and stand lower: a hint, not a reading
            color: p ? (weak ? washHex(rampHex(t), paperOf(dark), 0.55) : rampHex(t)) : unscoutedOf(dark),
            h: p ? 1.5 + t * relief * (weak ? 0.35 : 1) : 0.4,
            sort: p ? -p.mean : 0,
          },
        };
      }),
    };
  }, [farmBlocks, pressures, farmMax, farmBox, dark]);

  const mapRef = useRef<maplibregl.Map | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [hover, setHover] = useState<{ x: number; y: number; block: string } | null>(null);
  const openRef = useRef<(b: string) => void>(() => {});
  const stageRef = useRef<Stage>("closed");

  const onMapReady = (map: maplibregl.Map) => {
    mapRef.current = map;
    const ready = () => setMapReady(true);
    if (map.isStyleLoaded()) ready();
    else map.once("load", ready);
    // a style swap (basemap picker, offline fallback) drops our layers: put them back
    map.on("style.load", () => setStyleEpoch((n) => n + 1));
  };
  const [styleEpoch, setStyleEpoch] = useState(0);

  // The blocks as drawn now (height, colour): an eased move starts from here, even mid-move.
  const shownRef = useRef<Map<string, BlockLook>>(new Map());
  const easeRef = useRef<gsap.core.Tween | null>(null);
  const looksOf = (fc: typeof overviewFC) => {
    const m = new Map<string, BlockLook>();
    for (const f of fc.features) m.set(f.properties.block, { h: f.properties.h, color: f.properties.color });
    return m;
  };
  const easeOverview = (map: maplibregl.Map, fc: typeof overviewFC) => {
    const to = looksOf(fc);
    // a block is open: the farm's other blocks are sunk away; they rise to the latest reading on the way out
    if (stageRef.current !== "closed") {
      restRef.current = to;
      return;
    }
    const write = (looks: Map<string, BlockLook>) => {
      if (!map.setFeatureState) return;
      for (const [id, l] of looks) map.setFeatureState({ source: "bhm-blocks", id }, { h: l.h, color: l.color });
      shownRef.current = looks;
    };
    easeRef.current?.kill();
    const from = shownRef.current;
    if (reducedMotion() || !from.size || !looksDiffer(from, to)) return write(to);
    const s = { k: 0 };
    easeRef.current = gsap.to(s, {
      k: 1,
      duration: 0.7,
      ease: "power3.out",
      onUpdate: () => write(looksAt(from, to, s.k)),
      onComplete: () => write(to),
    });
  };
  useEffect(
    () => () => {
      easeRef.current?.kill();
    },
    [],
  );

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource("bhm-blocks") as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(overviewFC as never);
      easeOverview(map, overviewFC);
      return;
    }
    map.addSource("bhm-blocks", { type: "geojson", data: overviewFC as never, promoteId: "block" });
    shownRef.current = looksOf(overviewFC);
    // the basemap dims while a block is open (the farm view's other blocks sink away over it)
    map.addLayer({
      id: "bhm-dim",
      type: "background",
      layout: { visibility: "none" },
      paint: { "background-color": paperOf(mapIsDark()), "background-opacity": 0 },
    });
    const extrusion = (id: string) =>
      map.addLayer({
        id,
        type: "fill-extrusion",
        source: "bhm-blocks",
        // the page eases these through feature-state between readings; the property is the resting value
        paint: {
          "fill-extrusion-color": ["coalesce", ["feature-state", "color"], ["get", "color"]],
          "fill-extrusion-height": ["coalesce", ["feature-state", "h"], ["get", "h"]],
          "fill-extrusion-base": 0,
          "fill-extrusion-opacity": 0.92,
          "fill-extrusion-vertical-gradient": true,
        },
      });
    // the open block's own extrusion: the same object as the farm's, kept apart so the others can fade
    extrusion("bhm-fill-focus");
    map.setFilter("bhm-fill-focus", ["==", ["get", "block"], ""]);
    map.addLayer({
      id: "bhm-fill",
      type: "fill-extrusion",
      source: "bhm-blocks",
      paint: {
        // the page eases these through feature-state between readings; the property is the resting value
        "fill-extrusion-color": ["coalesce", ["feature-state", "color"], ["get", "color"]],
        "fill-extrusion-height": ["coalesce", ["feature-state", "h"], ["get", "h"]],
        "fill-extrusion-base": 0,
        "fill-extrusion-opacity": 0.92,
        "fill-extrusion-vertical-gradient": true,
      },
    });
    map.addLayer({
      id: "bhm-line",
      type: "line",
      source: "bhm-blocks",
      paint: { "line-color": inkOf(mapIsDark()), "line-width": 0.8, "line-opacity": 0.45 },
    });
    map.addLayer({
      id: "bhm-hover",
      type: "line",
      source: "bhm-blocks",
      filter: ["==", ["get", "block"], ""],
      paint: { "line-color": "#d9a514", "line-width": 3 },
    });
    map.addLayer({
      id: "bhm-label",
      type: "symbol",
      source: "bhm-blocks",
      // names from far out (the highest-pressure blocks win a crowded spot), the reading too once close
      minzoom: 12,
      layout: {
        "text-field": ["step", ["zoom"], ["get", "label"], 14.6, ["get", "text"]],
        "text-font": ["Noto Sans Regular"],
        "symbol-sort-key": ["get", "sort"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 12, 10, 16, 13],
        "text-line-height": 1.15,
        "text-allow-overlap": false,
      },
      paint: mapIsDark()
        ? { "text-color": MAP_DARK.ink, "text-halo-color": MAP_DARK.halo, "text-halo-width": 1.8 }
        : { "text-color": "#2a2a26", "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.8 },
    });
    map.on("mousemove", "bhm-fill", (e) => {
      const b = blockOf(e.features?.[0]?.properties as never);
      map.getCanvas().style.cursor = b ? "pointer" : "";
      if (map.getLayer("bhm-hover")) map.setFilter("bhm-hover", ["==", ["get", "block"], b]);
      setHover(b ? { x: e.point.x, y: e.point.y, block: b } : null);
    });
    map.on("mouseleave", "bhm-fill", () => {
      map.getCanvas().style.cursor = "";
      if (map.getLayer("bhm-hover")) map.setFilter("bhm-hover", ["==", ["get", "block"], ""]);
      setHover(null);
    });
    map.on("click", "bhm-fill", (e) => {
      const b = blockOf(e.features?.[0]?.properties as never);
      if (b && stageRef.current === "closed") openRef.current(b);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, overviewFC, styleEpoch]);

  // Frame the farm whenever the shown blocks change (not while a block is open).
  const framedRef = useRef("");
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !farmBox || stageRef.current !== "closed") return;
    const key = farmBox.join(",");
    if (framedRef.current === key) return;
    const first = !framedRef.current;
    framedRef.current = key;
    map.fitBounds(toBounds(farmBox), { padding: 60, duration: first || reducedMotion() ? 0 : FLY_MS });
  }, [mapReady, farmBox]);

  // ---------------------------------------------------------------- one block
  // One continuous scene: the camera eases into the block, the other blocks sink and fade, then the
  // block's flat extrusion hands over to the terrain layer (same place, height and colour) which
  // deforms into the concentration. Back is the exact reverse. See scene-motion.ts for the storyboard.
  const [focus, setFocus] = useState<string | null>(null);
  const [stage, setStageState] = useState<Stage>("closed");
  const setStage = (s: Stage) => {
    stageRef.current = s;
    setStageState(s);
  };

  // Navigation stays within FARM_PAN_LIMIT_M of the farm (free on "all farms" of a multi-farm crop).
  // Re-applied whenever the farm changes and when a block closes, so the limit always comes back.
  const limitFarm = selFarms.length > 0 || farmsShown.length === 1;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || stage !== "closed") return;
    limitToFarm(map, limitFarm && farmBox ? toBounds(farmBox) : null);
  }, [mapReady, farmBox, limitFarm, stage]);

  const [view, setView] = useState<TerrainView>("iso");

  // The timeline follows what is on screen: the farm's weeks, or (once a block is open) only the
  // weeks in which THAT block was scouted in the range. A step that the block does not have moves
  // to its latest week; closing returns to the farm's weeks.
  const scopeBlock = focus && stage !== "closed" ? focus : null;
  const scopeBuckets = useMemo(
    () => (scopeBlock ? bucketByWeek(byBlockAll.get(scopeBlock) ?? []) : buckets),
    [scopeBlock, byBlockAll, buckets],
  );
  const scopeWeeks = useMemo(() => (scopeBlock ? weeks.filter((w) => scopeBuckets.has(w)) : weeks), [scopeBlock, weeks, scopeBuckets]);
  const tlSteps = useMemo(() => stepsFromWeeks(scopeWeeks, scopeBuckets), [scopeWeeks, scopeBuckets]);
  const timelineOn = tlSteps.filter((x) => !x.disabled).length >= 2;
  const tlUiIdx = selWeek != null && scopeWeeks.includes(selWeek) ? scopeWeeks.indexOf(selWeek) : null;
  const onTlIndex = useCallback((i: number | null) => setSelWeek(i == null ? null : scopeWeeks[i] ?? null), [scopeWeeks]);
  useEffect(() => {
    if (selWeek && !scopeWeeks.includes(selWeek)) setSelWeek(scopeWeeks[scopeWeeks.length - 1] ?? null);
  }, [scopeWeeks, selWeek]);
  const timerRef = useRef(0);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const focusRef = useRef<string | null>(null);
  const stageElRef = useRef<HTMLDivElement | null>(null);
  const orbitRef = useRef<BlockOrbit | null>(null);
  const orbitMod = useRef<typeof import("./block-orbit") | null>(null);
  const [orbitTick, setOrbitTick] = useState(0);
  const plateauRef = useRef<Plateau | undefined>(undefined);
  /** the other blocks as the farm view shows them: what they rise back to */
  const restRef = useRef<Map<string, BlockLook>>(new Map());
  const fadeTween = useRef<gsap.core.Tween | null>(null);
  const fadeK = useRef(0);
  const camViewRef = useRef<TerrainView>("iso");
  const overviewRef = useRef(overviewFC);
  overviewRef.current = overviewFC;
  // the ruler stands at the screen-left end of the profile: that is the block's x-min end looking from
  // the Right view (left to right is +x), and its x-max end from the Left view
  const axisSideOf = (v: TerrainView): "left" | "right" | null => (v === "right" ? "left" : v === "left" ? "right" : null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const mapSupports = (m: maplibregl.Map | null) => !!m;

  // three.js arrives with the first block, so fetch it while the farm is on screen
  useEffect(() => {
    if (!data) return;
    const id = window.setTimeout(() => void loadTerrain(), 1500);
    return () => window.clearTimeout(id);
  }, [data]);

  /** Show only the open block's extrusion on its own layer, the rest on the main one (null = all again). */
  const isolate = (map: maplibregl.Map, block: string | null) => {
    const others = block ? (["!=", ["get", "block"], block] as maplibregl.FilterSpecification) : null;
    // outlines and names stay on every block and fade with the rest (the terrain's own rim takes over)
    if (map.getLayer("bhm-fill")) map.setFilter("bhm-fill", others);
    if (map.getLayer("bhm-fill-focus"))
      map.setFilter("bhm-fill-focus", ["==", ["get", "block"], block ?? ""]);
    if (map.getLayer("bhm-hover")) map.setFilter("bhm-hover", ["==", ["get", "block"], ""]);
  };

  // The theme flipped: the layers' own ink, halo and dim colour follow (the block colours ride
  // the overview data above, and the basemap re-themes itself in Map3D).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const set = (id: string, prop: string, v: unknown) => map.getLayer(id) && map.setPaintProperty(id, prop, v as never);
    set("bhm-dim", "background-color", paperOf(dark));
    set("bhm-line", "line-color", inkOf(dark));
    set("bhm-label", "text-color", dark ? MAP_DARK.ink : "#2a2a26");
    set("bhm-label", "text-halo-color", dark ? MAP_DARK.halo : "rgba(255,255,255,0.9)");
  }, [dark, mapReady, styleEpoch]);

  /** 0 = the farm view; 1 = the other blocks sunk to nothing, faded out, the basemap dimmed. */
  const setFade = (map: maplibregl.Map, k: number) => {
    fadeK.current = k;
    const paint = (id: string, prop: string, v: number) => {
      if (map.getLayer(id)) map.setPaintProperty?.(id, prop, v);
    };
    paint("bhm-fill", "fill-extrusion-opacity", 0.92 * (1 - k));
    paint("bhm-line", "line-opacity", 0.45 * (1 - k));
    paint("bhm-label", "text-opacity", 1 - k);
    paint("bhm-dim", "background-opacity", DIM * k);
    for (const id of ["bhm-fill", "bhm-line", "bhm-label"])
      if (map.getLayer(id)) map.setLayoutProperty?.(id, "visibility", k >= 1 ? "none" : "visible");
    if (map.getLayer("bhm-dim")) map.setLayoutProperty?.("bhm-dim", "visibility", k > 0 ? "visible" : "none");
    if (!map.setFeatureState) return;
    for (const [id, l] of restRef.current) {
      if (id === focusRef.current) continue;
      map.setFeatureState({ source: "bhm-blocks", id }, { h: l.h + (SUNK_H - l.h) * k, color: l.color });
    }
  };

  /** How high the tallest peak stands against the scale (0..1), for the framing's headroom. */
  const peakRatioRef = useRef(0.75);

  /**
   * Where a view should put the block on screen: the region it fills (about half the canvas width, two
   * thirds in the side views, as the old separate view drew them) and the free area around the panels'
   * real rects. Top is centred in the free area; the tilted views sit low, the base running under the
   * bottom panels' edge. Null when there is no layout to measure (a fake map in a test).
   */
  const framingFor = (v: TerrainView): { width: number; height: number; free: Region; region: Region } | null => {
    const el = stageElRef.current;
    if (!el?.getBoundingClientRect) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const scope = el.querySelector('[data-testid="block-focus"]');
    const rel = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { top: r.top - rect.top, bottom: r.bottom - rect.top, w: r.width };
    };
    const tops = scope ? [...scope.querySelectorAll(".bhm-top > *")].map(rel).filter((r) => r.w > 0) : [];
    const bottoms = scope
      ? [...scope.querySelectorAll('[data-testid="heat-legend"],[data-testid="block-stats"],[data-testid="heat-timeline"]')].map(rel).filter((r) => r.w > 0)
      : [];
    // the map's own controls sit top right
    const free = freeRect({ width: rect.width, height: rect.height }, tops.length ? tops : [{ bottom: 56 }], bottoms.length ? bottoms : [{ top: rect.height - 200 }], 16, 64);
    const cw = rect.width, ch = rect.height;
    const half = (v === "left" || v === "right" ? 0.67 : 0.5) / 2;
    const region =
      v === "top"
        ? { x0: cw / 2 - cw * half, x1: cw / 2 + cw * half, y0: free.y0, y1: free.y1 }
        : { x0: cw / 2 - cw * half, x1: cw / 2 + cw * half, y0: Math.max(free.y0, ch * 0.28), y1: Math.min(ch - 12, ch * 0.88) };
    return { width: cw, height: ch, free, region };
  };

  /**
   * The MAP camera for the fly-in to a block (the 3D view): centred on the scene's own middle (where the disc
   * and plinth are built), fitted to the framing, with padding placing it. The orbit view takes over from this
   * exact pose when the camera lands.
   */
  const cameraFor = (block: string, v: TerrainView) => {
    const map = mapRef.current;
    if (!map) return null;
    const feats = farmBlocks.filter((f) => blockOf(f.properties) === block);
    const box = bboxOf(feats);
    if (!box) return null;
    const polys = feats.flatMap((f) => polysOfGeometry(f.geometry as never));
    const frame = frameFor(polys);
    const { bearing, pitch } = viewCamera(v, frame.theta);
    const el = map.getContainer?.() as HTMLElement | undefined;
    let fit: Fitted | null = null;
    const m = map as unknown as Partial<FitMap>;
    const fr = framingFor(v);
    if (fr && m.jumpTo && m.project && m.unproject) {
      const pts: Array<[number, number]> = [];
      for (const poly of polys) {
        const ring = poly[0] || [];
        const stride = Math.max(1, Math.ceil(ring.length / 150));
        for (let i = 0; i < ring.length; i += stride) pts.push([ring[i][0], ring[i][1]]);
      }
      const lb = polysBounds(localPolys(frame, polys));
      const L = Math.max(lb.maxX - lb.minX, lb.maxY - lb.minY, 1);
      // the pivot is the scene's own centre (the middle of the block's box in its turned frame), not the
      // lng/lat box of the outline: they differ on an irregular block
      const cxl = (lb.minX + lb.maxX) / 2, cyl = (lb.minY + lb.maxY) / 2;
      const pivot: [number, number] = [
        frame.lng0 + (cxl * frame.cos - cyl * frame.sin) / frame.mx,
        frame.lat0 + (cxl * frame.sin + cyl * frame.cos) / frame.my,
      ];
      fit = fitCamera(map as unknown as FitMap, pts, { bearing, pitch }, fr.region, L * 0.34 * peakRatioRef.current, { x: fr.width / 2, y: fr.height / 2 }, 3, pivot);
    }
    return { box, bearing, pitch, fit, padding: paddingFor(v, el?.clientWidth ?? 1000), trim: zoomTrim(v) };
  };
  const moveTo = (c: NonNullable<ReturnType<typeof cameraFor>>, ms: number) => {
    const map = mapRef.current;
    if (!map) return;
    if (c.fit && map.easeTo) {
      map.easeTo({ center: c.fit.center, zoom: c.fit.zoom, bearing: c.bearing, pitch: c.pitch, padding: c.fit.padding, duration: ms, easing: EASE_MOVE, essential: true });
      return;
    }
    const fit = map.cameraForBounds?.(toBounds(c.box), { padding: c.padding, bearing: c.bearing });
    if (fit && fit.center && map.easeTo) {
      map.easeTo({ center: fit.center, zoom: Math.min(20, (fit.zoom ?? 17) - c.trim), bearing: c.bearing, pitch: c.pitch, duration: ms, easing: EASE_MOVE, essential: true });
    } else {
      map.fitBounds(toBounds(c.box), { padding: c.padding, bearing: c.bearing, pitch: c.pitch, duration: ms, easing: EASE_MOVE, essential: true });
    }
  };

  /** The orbit camera's fit for a view: the block's box filling the framing's region, and the zoom limits it implies. */
  const orbitFit = (v: TerrainView) => {
    const orbit = orbitRef.current, mod = orbitMod.current;
    const fr = framingFor(v);
    const box = orbit?.box;
    if (!orbit || !mod || !fr || !box) return null;
    return mod.fitView(v, box, fr.width, fr.height, fr.region, fr.free);
  };
  /** The map's camera as an orbit pose (what the fly-in ended on). */
  const mapPose = (map: maplibregl.Map) => {
    const c = map.getCenter();
    const pd = map.getPadding?.() ?? NO_PADDING;
    return {
      center: [c.lng, c.lat] as [number, number],
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      pitch: map.getPitch(),
      padding: { top: pd.top ?? 0, bottom: pd.bottom ?? 0, left: pd.left ?? 0, right: pd.right ?? 0 },
    };
  };

  const openBlock = (block: string) => {
    window.clearTimeout(timerRef.current);
    fadeTween.current?.kill();
    setPlaying(false);
    const map = mapRef.current;
    const r = reducedMotion();
    plateauRef.current = shownRef.current.get(block) ?? looksOf(overviewRef.current).get(block);
    restRef.current = new Map(shownRef.current.size ? shownRef.current : looksOf(overviewRef.current));
    focusRef.current = block;
    // a block always opens on 3D (the map's camera lands on the isometric pose the orbit view starts from)
    camViewRef.current = "iso";
    setView("iso");
    setFocus(block);
    setHover(null);
    setStage("opening");
    // three.js and the orbit view, ready by the time the camera settles
    void loadTerrain().then((m) => {
      const host = stageElRef.current;
      if (!host || orbitRef.current) return;
      orbitMod.current = m;
      const orbit = new m.BlockOrbit(host);
      orbit.onHover = setTerrainHover;
      orbit.onLeaveOrtho = () => {
        // a hand-rotate in an orthographic view: back to 3D, the projection easing out under the drag
        camViewRef.current = "iso";
        orbit.blendOut();
        setView("iso");
      };
      orbitRef.current = orbit;
      setOrbitTick((n) => n + 1);
    });
    if (map) {
      map.setMaxPitch?.(85);
      isolate(map, block);
      // the panels are measured once the open block's chrome is on screen: next frame
      requestAnimationFrame(() => {
        if (focusRef.current !== block) return;
        const cam = cameraFor(block, "iso");
        if (cam) moveTo(cam, r ? 0 : CAM_MS);
      });
      // no grey sky band over the block: the sky takes the page's colour while it is open
      const paper = getComputedStyle(document.documentElement).getPropertyValue("--sd-bg").trim() || PAPER;
      (map as unknown as { setSky?: (o: unknown) => void }).setSky?.({
        "sky-color": paper, "horizon-color": paper, "fog-color": paper,
        "sky-horizon-blend": 0.5, "horizon-fog-blend": 0.5, "fog-ground-blend": 0.2,
      });
      if (r) setFade(map, 1);
      else {
        // the others sink and fade over the camera's second half
        const o = { k: fadeK.current };
        fadeTween.current = gsap.to(o, { k: 1, delay: FADE_AT_MS / 1000, duration: FADE_MS / 1000, ease: "power2.out", onUpdate: () => setFade(map, o.k) });
      }
    }
    timerRef.current = window.setTimeout(() => setStage("open"), r ? 0 : CAM_MS);
  };
  openRef.current = openBlock;

  const closeBlock = () => {
    if (stageRef.current === "closed" || stageRef.current === "closing") return;
    window.clearTimeout(timerRef.current);
    fadeTween.current?.kill();
    setPlaying(false);
    const was = stageRef.current;
    const map = mapRef.current;
    const r = reducedMotion();
    setStage("closing");
    const finish = () => {
      const b = focusRef.current ?? focus;
      if (map) {
        isolate(map, null);
        // every block back at its reading in the farm view (the weeks may have moved while it was open)
        restRef.current = looksOf(overviewRef.current);
        focusRef.current = null;
        setFade(map, 0);
        map.setMaxPitch?.(60);
        applySoftSky(map);
        shownRef.current = new Map(restRef.current);
      }
      setStage("closed");
      focusRef.current = null;
      setFocus(null);
      // hand focus back to the block's row in the list
      window.setTimeout(() => {
        const row = b ? document.querySelector<HTMLButtonElement>(`[data-block-row="${CSS.escape(b)}"]`) : null;
        row?.focus({ preventScroll: true });
      }, 0);
    };
    // the surface is flat again: the block hands back to its extrusion, the rest rise as the camera eases out
    const reverse = () => {
      // hand the camera back: the map jumps to the pose the orbit camera is on (the same picture), the orbit
      // canvas goes, the block is its flat extrusion again, and the map zooms out from there
      const orbit = orbitRef.current;
      const pose = orbit?.isVisible ? orbit.mapPose() : null;
      if (pose && map?.jumpTo) map.jumpTo({ center: pose.center, zoom: pose.zoom, bearing: pose.bearing, pitch: pose.pitch, padding: pose.padding });
      orbit?.hide();
      if (!map) return finish();
      if (map.getLayer("bhm-fill-focus")) map.setLayoutProperty?.("bhm-fill-focus", "visibility", "visible");
      restRef.current = looksOf(overviewRef.current);
      if (farmBox) {
        // the farm's framing, and the map's own padding (the block pivot's offset) back to none
        const farm = map.cameraForBounds?.(toBounds(farmBox), { padding: 60, bearing: 0 });
        if (farm && farm.center && map.easeTo)
          map.easeTo({ center: farm.center, zoom: farm.zoom, bearing: 0, pitch: 45, padding: NO_PADDING, duration: r ? 0 : CLOSE_CAM_MS, easing: EASE_MOVE, essential: true });
        else map.fitBounds(toBounds(farmBox), { padding: 60, bearing: 0, pitch: 45, duration: r ? 0 : CLOSE_CAM_MS, easing: EASE_MOVE });
      }
      if (r) return finish();
      const o = { k: fadeK.current };
      fadeTween.current = gsap.to(o, { k: 0, duration: CLOSE_CAM_MS / 1000, ease: "power2.out", onUpdate: () => setFade(map, o.k), onComplete: finish });
    };
    const orbit = orbitRef.current;
    if (was === "open" && orbit?.isVisible && orbit.hasModel) {
      orbit.blendOut(); // an orthographic view eases back to perspective while the surface flattens
      orbit.flatten(reverse);
    } else reverse();
  };
  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
      fadeTween.current?.kill();
    },
    [],
  );

  // Esc goes back (unless a popover is open: Esc closes that first)
  useEffect(() => {
    if (!focus) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // an open popover takes the first Esc; a tooltip (the Back button's, which shows while it has focus) does not
      const popovers = [...document.querySelectorAll("[data-radix-popper-content-wrapper]")].filter((w) => !w.querySelector('[role="tooltip"]'));
      if (popovers.length) return;
      closeBlock();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    if (stage === "open") backRef.current?.focus({ preventScroll: true });
  }, [stage]);

  const focusFeatures = useMemo(() => farmBlocks.filter((f) => blockOf(f.properties) === focus), [farmBlocks, focus]);
  const focusEntries = useMemo(() => (focus ? byBlock.get(focus) ?? [] : []), [byBlock, focus]);
  const focusGeo = useMemo(() => {
    const polys = focusFeatures.flatMap((f) => polysOfGeometry(f.geometry as never));
    if (!polys.length) return null;
    const frame = frameFor(polys);
    return { frame, local: localPolys(frame, polys), north: northInFrame(frame) };
  }, [focusFeatures]);

  // the block's Hexa / Triad lattice, fetched when the block opens (a block without one: null)
  const [lattices, setLattices] = useState<Map<string, LatticeBlock | null>>(new Map());
  useEffect(() => {
    if (!focus || lattices.has(focus)) return;
    const farm = String(farmBlocks.find((f) => blockOf(f.properties) === focus)?.properties?.farm || "");
    let alive = true;
    fetchLatticeBlocks([focus], farm)
      .then((r) => alive && setLattices((m) => new Map(m).set(focus, r[focus] ?? null)))
      .catch(() => alive && setLattices((m) => new Map(m).set(focus, null)));
    return () => {
      alive = false;
    };
  }, [focus, farmBlocks, lattices]);
  // Avocado blocks are planted in rows, not Hexas: their wire is the tree grid (every tree a vertex,
  // joined along the row and to the neighbouring rows). Coffee keeps the Hexa / Triad wire.
  const wantsTrees = /avocado/i.test(filters.crop);
  const [trees, setTrees] = useState<Map<string, OrchardTreePoints | null>>(new Map());
  useEffect(() => {
    if (!wantsTrees || !focus || trees.has(focus)) return;
    let alive = true;
    fetchOrchardTreeRows({ block: focus })
      .then((r) => alive && setTrees((m) => new Map(m).set(focus, r.names.length ? r : null)))
      .catch(() => alive && setTrees((m) => new Map(m).set(focus, null)));
    return () => {
      alive = false;
    };
  }, [wantsTrees, focus, trees]);
  const focusWire = useMemo(() => {
    if (!focus || !focusGeo || !lattices.has(focus)) return undefined;
    if (wantsTrees && !trees.has(focus)) return undefined; // the trees are on their way
    const step = stepFor(focusGeo.local, 96);
    const own = wantsTrees ? trees.get(focus) : null;
    if (own) {
      const pts: TreePoint[] = own.names.map((name, i) => {
        const [x, y] = toLocal(focusGeo.frame, own.coords[i * 2], own.coords[i * 2 + 1]);
        return { name, x, y };
      });
      const edges = treeGridEdges(pts);
      if (edges.along.length + edges.across.length) return wireFromTrees(pts, edges, Math.max(1.5, step * 0.9));
    }
    return blockWire(lattices.get(focus), focusGeo.frame, focusGeo.local, step).wire;
  }, [focus, focusGeo, lattices, wantsTrees, trees]);

  const focusPeak = useMemo(() => {
    if (tlIdx == null || !focus) return null;
    let top = 0;
    weeks.forEach((_, i) => {
      if (steps[i].disabled) return;
      const es = entriesAt(buckets, weeks, i, tlMode, allShown).filter((e) => e.block === focus);
      for (const p of pointValues(es, sel, mode)) top = Math.max(top, p.v);
    });
    return top;
  }, [tlIdx == null, focus, tlMode, buckets, weeks, steps, allShown, picked, selected, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusView = useMemo(() => {
    if (!focus || !focusGeo) return null;
    const pts = pointValues(focusEntries, sel, mode);
    const samples = pts.map((p) => {
      const [x, y] = toLocal(focusGeo.frame, p.lng, p.lat);
      return { x, y, v: p.v };
    });
    const field = heightField(focusGeo.local, samples, 96);
    if (!field) return null;
    const measuredPeak = samples.reduce((m, s) => Math.max(m, s.v), 0);
    // on a timeline the scale is the block's highest week, so the hills grow and fall against one ruler
    const scaleMax = niceMax(Math.max(measuredPeak, focusPeak ?? 0, band?.high ?? 0, 1e-9));
    const lines = bandLines(band);
    const model: TerrainModel = {
      key: focus,
      polys: focusGeo.local,
      field,
      samples,
      scaleMax,
      levels: ticks(scaleMax, 4),
      bands: lines,
      north: focusGeo.north,
      unit,
      wire: focusWire,
      plateau: plateauRef.current,
    };
    const visits = pts.reduce((s, p) => s + p.visits, 0);
    const mean = samples.length ? samples.reduce((s, p) => s + p.v, 0) / samples.length : 0;
    const over = band?.high ? samples.filter((s) => s.v >= band.high!).length : null;
    return {
      model,
      profile: sideProfile(field, 64),
      stats: { spots: samples.length, visits, peak: measuredPeak, mean, over, covered: coverage(field), clean: samples.filter((s) => s.v === 0).length },
    };
  }, [focus, focusGeo, focusEntries, picked, selected, mode, band, unit, focusWire, pressures, focusPeak]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (focusView && focusView.model.scaleMax > 0) peakRatioRef.current = Math.min(1, Math.max(0.2, focusView.stats.peak / focusView.model.scaleMax));
  }, [focusView]);
  // The theme flipped with a block open: the orbit scene repaints in its tones and the sky takes the page colour.
  useEffect(() => {
    orbitRef.current?.retheme();
    const map = mapRef.current;
    if (!map || stageRef.current === "closed") return;
    const paper = getComputedStyle(document.documentElement).getPropertyValue("--sd-bg").trim() || paperOf(dark);
    (map as unknown as { setSky?: (o: unknown) => void }).setSky?.({
      "sky-color": paper, "horizon-color": paper, "fog-color": paper,
      "sky-horizon-blend": 0.5, "horizon-fog-blend": 0.5, "fog-ground-blend": 0.2,
    });
  }, [dark]);
  const [terrainHover, setTerrainHover] = useState<TerrainHover | null>(null);
  useEffect(() => setTerrainHover(null), [focus, view]);

  // When the map's camera has landed, the block hands over from its extrusion to the orbit view: the
  // orbit camera takes the map camera's exact pose (nothing moves), the extrusion goes in the same tick,
  // the ground rises under the block and the surface deforms. A later model (another week or pest) morphs it.
  useEffect(() => {
    const orbit = orbitRef.current, map = mapRef.current;
    if (!orbit?.ok || !map || stage !== "open" || !focusView || !focusGeo) return;
    orbit.setFrame(focusGeo.frame);
    orbit.setModel(focusView.model);
    orbit.setAxis(axisSideOf(view));
    if (!orbit.isVisible) {
      orbit.show(mapPose(map));
      // zoom limits from the framing: in to a quarter of the opening distance, out to where the disc is 40% of the free area
      const f = orbitFit("iso");
      if (f) orbit.setLimits({ minDist: orbit.distance / 4, maxDist: f.maxDist * (orbit.distance / f.dist) });
      if (map.getLayer("bhm-fill-focus")) map.setLayoutProperty?.("bhm-fill-focus", "visibility", "none");
    }
  }, [stage, focusView, focusGeo, orbitTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // 3D is the perspective camera; Top, Left and Right are orthographic. A view change is one pose move
  // around the same target (the old orbit's tween) with the projection blending between the two.
  useEffect(() => {
    if (stage !== "open" || !focus) return;
    const orbit = orbitRef.current;
    orbit?.setAxis(axisSideOf(view));
    if (camViewRef.current === view) return;
    camViewRef.current = view;
    const fit = orbitFit(view);
    if (orbit && fit) orbit.setView(view, fit, reducedMotion() ? 0 : VIEW_MS);
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  // the orbit view goes with the page
  useEffect(
    () => () => {
      orbitRef.current?.dispose();
      orbitRef.current = null;
    },
    [],
  );

  // ---------------------------------------------------------------- chrome
  const first = !data && loading;
  const scoutedBlocks = ranked.length + thin.length;
  const farmMean = ranked.length ? ranked.reduce((s, b) => s + b.mean, 0) / ranked.length : 0;
  const obsLabel = pillText(options, selectedKeys);
  const hoverP = hover ? pressures.get(hover.block) : undefined;
  const emptyMsg =
    !blocks || first
      ? null
      : !farmBlocks.length
        ? "No blocks are mapped for this crop yet"
        : data && !ranked.length
          ? "No scouting with a position on these blocks in this window"
          : null;

  return (
    <div className="flex flex-col h-svh overflow-hidden">
      <MapHeader
        title="Heat map"
        subtitle="Pest pressure by block: open a block to see where it peaks"
        value={filters}
        onChange={setFilters}
        showGreenhouse={false}
        rightSlot={<ObservationMultiPicker options={options} value={selectedKeys} onChange={onPick} />}
      />
      <div className="flex-1 min-h-0 px-4 pb-4 md:px-6 md:pb-6">
        <div
          ref={stageElRef}
          className="bhm-stage relative h-full w-full min-h-0 overflow-hidden rounded-[20px] border border-border bg-[var(--sd-bg-soft)] shadow-[var(--sd-shadow-1)]"
          data-tl={timelineOn ? "on" : undefined}
          aria-busy={first || undefined}
        >
          {error && !data && !loading ? (
            <span role="alert" className="absolute left-3 top-3 z-10 rounded-full bg-card px-3 py-1 text-xs text-destructive shadow-[var(--sd-shadow-1)]">
              {error}
            </span>
          ) : null}
          <LoadProgress
            className="pointer-events-none absolute bottom-3 left-1/2 z-[var(--z-map-control)] -translate-x-1/2 rounded-xl bg-card/90 p-2 text-xs"
            active={loading}
            progress={progress}
            label="Loading scouting data"
          />
          {farmSettled && blocks ? (
            <Map3D
              onReady={onMapReady}
              initialBounds={(farmBox && toBounds(farmBox)) || farmsBoundsSync(farmsShown)}
              initialPitch={45}
              hide3dToggle={stage !== "closed"}
              onZoom={stage === "open" ? (dir) => orbitRef.current?.zoomBy(dir > 0 ? 1.6 : 1 / 1.6) : undefined}
            />
          ) : null}

          <div className="bhm-chrome" data-hide={stage !== "closed"} inert={stage !== "closed" ? true : undefined}>
              <MapKpiPill>
                {first || !blocks ? (
                  <TextSkeleton width="30ch" />
                ) : (
                  <>
                    {tlIdx != null ? `${steps[tlIdx].label}${tlMode === "build" ? " (build-up)" : ""} · ` : ""}
                    {obsLabel} · average {fmtValue(farmMean)} {unit} · {ranked.length} of {farmBlocks.length} blocks ranked
                    {thin.length ? ` · ${thin.length} with under ${MIN_SPOTS} spots` : ""}
                  </>
                )}
              </MapKpiPill>

              {emptyMsg ? (
                <div className="pointer-events-none absolute left-1/2 top-1/2 z-[var(--z-map-panel)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border bg-card/95 px-4 py-3 text-sm shadow-[var(--sd-shadow-1)]">
                  {emptyMsg}
                </div>
              ) : null}

              {hover ? (
                <div
                  role="tooltip"
                  className="bhm-tip absolute z-[var(--z-map-control)] w-56 -translate-x-1/2 -translate-y-full rounded-xl border bg-card px-3 py-2 text-xs shadow-[var(--sd-shadow-1)]"
                  style={{ left: hover.x, top: hover.y - 12 }}
                >
                  <div className="font-semibold">{labels.get(hover.block) || hover.block}</div>
                  {hoverP ? (
                    <>
                      <div className="mt-0.5 tabular-nums">
                        {fmtValue(hoverP.mean)} {unit} on average · highest {fmtValue(hoverP.peak)}
                      </div>
                      <div className="text-muted-foreground tabular-nums">
                        {hoverP.points} spots scouted, {hoverP.visits} visits
                      </div>
                      {isThin(hoverP) ? (
                        <div className="mt-0.5 text-[0.7rem] text-[#a15c07] dark:text-[#e6ad55]">Under {MIN_SPOTS} spots: a hint, not ranked</div>
                      ) : null}
                    </>
                  ) : (
                    <div className="mt-0.5 text-muted-foreground">Not scouted in this window</div>
                  )}
                  <div className="mt-1 text-muted-foreground">Click to open the block</div>
                </div>
              ) : null}

              {timelineOn ? (
                <div className="bhm-tl bhm-pe" data-in="overview">
                  <HeatTimeline
                  steps={tlSteps}
                  index={tlUiIdx}
                  onIndex={onTlIndex}
                  playing={playing}
                  onPlaying={setPlaying}
                  allLabel={weeksText(tlSteps.filter((x) => !x.disabled).length)}
                  mode={tlMode}
                  onMode={setTlMode}
                />
                </div>
              ) : null}

              <RampLegend
                className="bhm-lift bhm-pe absolute bottom-3 left-3 z-[var(--z-map-panel)] max-sm:hidden"
                title={obsLabel}
                unit={unit}
                max={farmMax}
                bands={bandLines(band)}
                extra={
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: unscoutedOf(dark) }} aria-hidden /> Not scouted
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: washHex("#ec8b3a", paperOf(dark), 0.55) }} aria-hidden /> Under {MIN_SPOTS} spots
                    </span>
                  </>
                }
                note="Taller and redder: more pressure"
              />

              <MapPanelDock className="bhm-lift">
                <MapControlPanel title="Blocks, highest first" count={scoutedBlocks || undefined} testId="block-rank">
                  {first ? (
                    <TextSkeleton width="18ch" />
                  ) : scoutedBlocks ? (
                    <ul className="flex flex-col gap-0.5" aria-label="Blocks by pressure">
                      {[...ranked, ...thin].map((b, i) => {
                        const t = Math.min(1, b.mean / farmMax);
                        const weak = isThin(b);
                        return (
                          <li key={b.block}>
                            {weak && i === ranked.length ? (
                              <div className="px-1.5 pb-0.5 pt-2 text-[0.65rem] uppercase tracking-wide text-muted-foreground">
                                Under {MIN_SPOTS} spots, not ranked
                              </div>
                            ) : null}
                            <button
                              type="button"
                              data-block-row={b.block}
                              onClick={() => openBlock(b.block)}
                              onMouseEnter={() => mapRef.current?.getLayer("bhm-hover") && mapRef.current.setFilter("bhm-hover", ["==", ["get", "block"], b.block])}
                              onMouseLeave={() => mapRef.current?.getLayer("bhm-hover") && mapRef.current.setFilter("bhm-hover", ["==", ["get", "block"], ""])}
                              className={cn(
                                "grid w-full grid-cols-[3.6rem_1fr_2.4rem_2.2rem] items-center gap-2 rounded-lg px-1.5 py-1 text-left text-xs hover:bg-muted focus-visible:bg-muted focus-visible:outline-none",
                                weak && "opacity-70",
                              )}
                              aria-label={`Open ${labels.get(b.block) || b.block}: ${fmtValue(b.mean)} ${unit}, ${b.points} spots`}
                            >
                              <span className="truncate font-medium">{labels.get(b.block) || b.block}</span>
                              <span className="relative h-1.5 rounded-full bg-[var(--sd-bg-soft)]">
                                <span
                                  className="absolute inset-y-0 left-0 block rounded-full"
                                  style={{ width: `${Math.max(3, t * 100)}%`, background: weak ? washHex(rampHex(t), paperOf(dark), 0.4) : rampHex(t) }}
                                />
                                {band?.high && band.high <= farmMax ? (
                                  <span
                                    className="absolute -top-0.5 h-2.5 w-px bg-[#c81e1e] dark:bg-[#ff6a5f]"
                                    style={{ left: `${(band.high / farmMax) * 100}%` }}
                                    aria-hidden
                                  />
                                ) : null}
                              </span>
                              <span className="text-right tabular-nums text-muted-foreground">{weak ? "~" : ""}{fmtValue(b.mean)}</span>
                              <span className="text-right text-[0.65rem] tabular-nums text-muted-foreground" title={`${b.points} spots scouted`}>
                                {b.points} sp.
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <div className="px-1 py-1 text-xs text-muted-foreground">No scouted blocks in this window</div>
                  )}
                </MapControlPanel>
              </MapPanelDock>
          </div>

          {focus ? (
            <section
              className="bhm-focus bhm-chrome"
              data-hide={stage !== "open"}
              inert={stage !== "open" ? true : undefined}
              data-stage={stage}
              aria-label={`Block ${labels.get(focus) || focus}`}
              data-testid="block-focus"
            >
              {!focusView ? (
                <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">This block has no outline to draw</div>
              ) : null}

              {/* top: back, the block, its pests; the view switch on the right */}
              <TooltipProvider delayDuration={200}>
              <div className="bhm-top pointer-events-none absolute left-3 right-[4.5rem] top-3 z-10 flex flex-wrap items-start gap-2 [&>*]:pointer-events-auto">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      ref={backRef}
                      type="button"
                      onClick={closeBlock}
                      className={cn(HEADER_PILL, "bhm-press inline-flex min-w-0 items-center gap-1.5 border bg-card")}
                      aria-label="Back to all blocks"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                      All blocks
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="flex items-center gap-1.5">
                    Back to all blocks
                    <kbd className="rounded border border-current/30 px-1 text-[0.6rem] font-normal opacity-80">Esc</kbd>
                  </TooltipContent>
                </Tooltip>
                <div className={cn(HEADER_PILL, "inline-flex min-w-0 items-center gap-1.5")}>
                  <span className="text-[0.65rem] font-normal text-muted-foreground">Block</span>
                  <h2 className="truncate text-xs font-medium">{labels.get(focus) || focus}</h2>
                </div>
                <div className={cn(HEADER_PILL, "inline-flex min-w-0 items-center gap-1.5")}>
                  <span className="text-[0.65rem] font-normal text-muted-foreground">Showing</span>
                  <span className="max-w-[16rem] truncate text-xs font-medium">{obsLabel}</span>
                </div>
                <div className="ml-auto">
                  <ViewSwitch value={view} onChange={setView} />
                </div>
              </div>
              </TooltipProvider>

              {terrainHover ? (
                <div
                  className="bhm-tip absolute z-20 -translate-x-1/2 -translate-y-full rounded-lg border bg-card px-2 py-1 text-[0.7rem] tabular-nums shadow-[var(--sd-shadow-1)]"
                  style={{ left: terrainHover.x, top: terrainHover.y - 10 }}
                >
                  {fmtValue(terrainHover.value)} {unit}
                  <span className="text-muted-foreground"> · {terrainHover.conf > 0.5 ? "near a scouted spot" : terrainHover.conf > 0.05 ? "estimated between spots" : "not scouted near here"}</span>
                </div>
              ) : null}

              {focusView ? (
                <>
                  {timelineOn ? (
                    <div className="bhm-tl bhm-pe" data-in="focus">
                      <HeatTimeline
                  steps={tlSteps}
                  index={tlUiIdx}
                  onIndex={onTlIndex}
                  playing={playing}
                  onPlaying={setPlaying}
                  allLabel={weeksText(tlSteps.filter((x) => !x.disabled).length)}
                  mode={tlMode}
                  onMode={setTlMode}
                />
                    </div>
                  ) : null}
                  <RampLegend
                    className="bhm-lift bhm-pe absolute bottom-3 left-3 z-10"
                    title={obsLabel}
                    unit={unit}
                    max={focusView.model.scaleMax}
                    bands={focusView.model.bands}
                    extra={
                      <>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#2a2a26] dark:bg-[#dcd9ce]" aria-hidden /> Found
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#4f8a5b]" aria-hidden /> Scouted, clean
                        </span>
                        {focusView.model.wire?.kind === "trees" ? (
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-px w-3 bg-[#2a2a26] dark:bg-[#dcd9ce]" aria-hidden /> Tree rows
                            <span className="h-px w-3 bg-[#2a2a26]/40 dark:bg-[#dcd9ce]/40" aria-hidden /> Across rows
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-px w-3 bg-[#2a2a26] dark:bg-[#dcd9ce]" aria-hidden /> Hexa
                            <span className="h-px w-3 bg-[#2a2a26]/40 dark:bg-[#dcd9ce]/40" aria-hidden /> Triad
                          </span>
                        )}
                      </>
                    }
                    note="Height and colour: pressure"
                  />
                  <div data-testid="block-stats" className="bhm-lift bhm-pe absolute bottom-3 right-3 z-10 w-[min(340px,calc(100%-1.5rem))] rounded-2xl border bg-card/95 p-3 shadow-[var(--sd-shadow-1)] backdrop-blur max-sm:hidden">
                    <dl className="grid grid-cols-4 gap-2 text-xs">
                      <Stat label="Highest spot" value={fmtValue(focusView.stats.peak)} />
                      <Stat label="Average" value={fmtValue(focusView.stats.mean)} />
                      {focusView.stats.over != null ? (
                        <Stat label="At High" value={`${focusView.stats.over} of ${focusView.stats.spots}`} />
                      ) : (
                        <Stat label="Spots found" value={`${focusView.stats.spots - focusView.stats.clean} of ${focusView.stats.spots}`} />
                      )}
                      <Stat label="Scouted ground" value={`${Math.round(focusView.stats.covered * 100)}%`} />
                    </dl>
                    {focusView.stats.spots < MIN_SPOTS ? (
                      <div className="mt-2 rounded-lg bg-[var(--sd-bg-soft)] px-2 py-1 text-[0.7rem] text-muted-foreground">
                        Only {focusView.stats.spots} scouted {focusView.stats.spots === 1 ? "spot" : "spots"}: the surface is mostly estimated, read it as a hint.
                      </div>
                    ) : null}
                    <div className="mt-2 text-[0.65rem] uppercase tracking-wide text-muted-foreground">Along the block, end to end</div>
                    <ProfileStrip profile={focusView.profile} max={focusView.model.scaleMax} bands={focusView.model.bands} />
                    <div className="mt-1 text-[0.65rem] text-muted-foreground tabular-nums">
                      Line: average · fill: highest · {unit} · {focusView.stats.visits} visits · {Math.round(focusView.profile.length)} m long
                    </div>
                  </div>
                </>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** "7 weeks": what the timeline says when no week is chosen. */
const weeksText = (n: number) => `${n} ${n === 1 ? "week" : "weeks"}`;

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-[0.65rem] text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** The ramp, its scale, and the threshold marks on it. */
function RampLegend({
  title,
  unit,
  max,
  bands,
  extra,
  note,
  className,
}: {
  title: string;
  unit: string;
  max: number;
  bands: BandLine[];
  extra?: React.ReactNode;
  note?: string;
  className?: string;
}) {
  const ts = ticks(max, 4);
  return (
    <div className={cn("w-[min(260px,calc(100%-1.5rem))] rounded-2xl border bg-card/95 p-3 text-xs shadow-[var(--sd-shadow-1)] backdrop-blur", className)} data-testid="heat-legend">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-semibold">{title}</span>
        <span className="shrink-0 text-[0.65rem] text-muted-foreground">{unit}</span>
      </div>
      <div className="relative mt-2 h-2.5 rounded-full" style={{ background: rampGradient() }}>
        {bands.map((b) =>
          b.value <= max ? (
            <span
              key={b.label}
              className="absolute -top-1 h-[18px] w-0.5 -translate-x-1/2 rounded-full"
              style={{ left: `${(b.value / max) * 100}%`, background: b.color }}
              title={b.label}
            />
          ) : null,
        )}
      </div>
      <div className="mt-1 flex justify-between text-[0.65rem] tabular-nums text-muted-foreground">
        {ts.map((t, i) => (
          <span key={i}>{fmtValue(t)}</span>
        ))}
      </div>
      {bands.length ? (
        <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[0.65rem]">
          {bands.map((b) => (
            <span key={b.label} className="inline-flex items-center gap-1">
              <span className="h-0.5 w-3 rounded-full" style={{ background: b.color }} aria-hidden />
              {b.label}
            </span>
          ))}
        </div>
      ) : null}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.65rem] text-muted-foreground">
        {extra}
        {note ? <span>{note}</span> : null}
      </div>
    </div>
  );
}

/** The highest reading along the block (filled, coloured by height) and the mean (line). */
export function ProfileStrip({ profile, max, bands, mirror = false }: { profile: Profile; max: number; bands: BandLine[]; mirror?: boolean }) {
  const W = 276, H = 56;
  const n = profile.max.length;
  // the Left view sees the block from its other side: the strip reads the same way round
  const x = (i: number) => {
    const t = n > 1 ? (i / (n - 1)) * W : W / 2;
    return mirror ? W - t : t;
  };
  const y = (v: number) => H - (Math.min(max, Math.max(0, v)) / (max || 1)) * (H - 2);
  const area =
    `M${x(0).toFixed(1)},${H} ` + profile.max.map((v, i) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ") + ` L${x(n - 1).toFixed(1)},${H} Z`;
  const mean = profile.mean.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const id = "bhm-prof-grad";
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 h-14 w-full" role="img" aria-label="Highest and average pressure along the block">
      <defs>
        <linearGradient id={id} x1="0" y1="1" x2="0" y2="0">
          {[0, 0.3, 0.58, 0.82, 1].map((t) => (
            <stop key={t} offset={t} stopColor={rampHex(t)} />
          ))}
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} opacity={0.9} />
      <path d={mean} fill="none" stroke={inkOf(mapIsDark())} strokeWidth={1} strokeOpacity={0.55} />
      {bands.map((b) =>
        b.value <= max ? (
          <line key={b.label} x1={0} x2={W} y1={y(b.value)} y2={y(b.value)} stroke={b.color} strokeDasharray="4 3" strokeWidth={1} />
        ) : null,
      )}
      <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} stroke="#d9a514" strokeWidth={1} />
      <text x={2} y={9} fontSize={8} fill={mapIsDark() ? MAP_DARK.inkMuted : "#6b675e"}>{fmtValue(max)}</text>
    </svg>
  );
}

const VIEWS: Array<{ id: TerrainView; label: string }> = [
  { id: "iso", label: "3D" },
  { id: "top", label: "Top" },
  { id: "left", label: "Left side" },
  { id: "right", label: "Right side" },
];

/**
 * 3D / Top / Left side / Right side, as one radio group (arrow keys move). The active pill is one
 * element that slides to the chosen option with a short spring (about 300 ms, a few px of overshoot);
 * it does not animate on first paint, and not at all under reduced motion.
 */
function ViewSwitch({ value, onChange }: { value: TerrainView; onChange: (v: TerrainView) => void }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const [armed, setArmed] = useState(false);
  const idx = VIEWS.findIndex((v) => v.id === value);
  const measure = useCallback(() => {
    const el = refs.current[idx];
    if (el) setPill({ x: el.offsetLeft, w: el.offsetWidth });
  }, [idx]);
  useLayoutEffect(measure, [measure]);
  useEffect(() => {
    const id = requestAnimationFrame(() => setArmed(true));
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const j = (i + d + VIEWS.length) % VIEWS.length;
    onChange(VIEWS[j].id);
    refs.current[j]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="View" className="bhm-seg relative inline-flex h-9 items-center rounded-full border bg-card p-0.5 shadow-[var(--sd-shadow-1)]">
      {pill ? (
        <span
          aria-hidden
          data-testid="view-pill"
          data-armed={armed}
          className="bhm-pill"
          style={{ transform: `translateX(${pill.x}px)`, width: pill.w }}
        />
      ) : null}
      {VIEWS.map((v, i) => {
        const on = v.id === value;
        return (
          <button
            key={v.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onKeyDown={(e) => onKey(e, i)}
            onClick={() => onChange(v.id)}
            className={cn("relative z-10 h-8 rounded-full px-3 text-xs font-medium", on ? "text-background" : "text-muted-foreground hover:text-foreground")}
          >
            {v.label}
          </button>
        );
      })}
    </div>
  );
}
