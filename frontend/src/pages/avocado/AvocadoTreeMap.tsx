import { captureStamp } from "@/lib/capture-time";
import { parseNames } from "@/lib/places";
import { useEffect, useMemo, useRef, useState } from "react";
import { FilterSelect } from "@/components/FilterSelect";
import maplibregl from "maplibre-gl";
import { ChevronDown, Layers } from "lucide-react";
import { useScouting } from "@/hooks/use-scouting";
import { MapControlPanel } from "@/components/maps/MapControlPanel";
import { MapPanelDock } from "@/components/maps/MapPanelDock";
import { MapKpiPill } from "@/components/maps/MapKpiPill";
import { Map3D } from "@/components/Map3D";
import { LoadProgress, TextSkeleton, firstLoad } from "@/components/Loading";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { HEADER_PILL } from "@/components/header-controls";
import { ALL, MapHeader, type MapFilterValue } from "../maps/MapHeader";
import { TreesLayer } from "../maps/TreesLayer";
import {
  BIG_TRI_ZOOM,
  CHUNK_PREFIX,
  FADE_DZ,
  HEXA_LINE_ZOOM,
  TRI_ZOOM,
  addFieldChunk,
  addFieldLayers,
  blockColors,
  paintLatticeColors,
  paintFieldColors,
  pointFeatures,
  removeFieldChunks,
  setChunkRelief,
  setChunkVisibility,
  setFieldTriBlocks,
  setFieldTriZoom,
  setFieldVisibility,
  visitedUnits,
} from "../maps/field-layers";
import {
  FULL_LOAD_MAX_TRIADS,
  FarmLattice,
  StaleFieldIndex,
  chunkBlocks,
  clipHeights,
  edgePiecesGeojsonText,
  fetchFieldIndex,
  blockRelative,
  fetchHexaHeights,
  type HexaHeights,
  geometryBBox,
  loadLatticeBlocks,
  type HeldLattice,
  resetFieldIndexCache,
  type BBox,
  type FieldIndex,
} from "@/lib/field-geo";
import { warmBasemapTiles } from "../maps/warm-basemap";
import { FieldLatticeLayer, LATTICE_LAYER_ID } from "../maps/FieldLatticeLayer";
import { SCOUT_PINS_LAYER_ID, ScoutPinsLayer } from "../maps/ScoutPinsLayer";
import { pickPin } from "../maps/pins-geometry";
import { observationColor } from "@/lib/observation-colors";
import {
  DEFAULT_EXAGGERATION,
  EXAGGERATIONS,
  HEIGHTS_RETRY_MS,
  buildHexa3d,
  chunkHeightsFor,
  groundOf,
  pickOnRelief,
  reliefFor,
} from "./hexa-3d";
import { hexaKeyOf } from "@/lib/scout-walks";
import { useCropFarms } from "@/hooks/use-crop-farms";
import {
  fetchBlocksGeojson,
  fetchOrchardTreeRows,
  fetchScoutLookup,
  fetchTanksValvesGeojson,
  farmsBoundsSync,
  type GeoJsonFC,
  type OrchardTreePoints,
} from "@/lib/scouting-api";
import { BLOCK_MAP_MONTHS, lastMonthsRange } from "@/lib/utils";
import type { AvocadoView, MapUnitKind, MarkerPoint } from "./tree-map-types";
import { deriveScoutColorMap } from "./derive-scouts";
import { MapFloatingCard } from "@/components/maps/MapFloatingCard";
import { StationCardBody } from "@/components/scouting/StationCard";
import {
  deriveStations,
  stationDays,
  stationFeatures,
  stationScouts,
  stationsInScope,
  type Station,
} from "@/lib/scouting-stations";
import {
  STATION_CLICK_LAYER,
  belowStations,
  ensureStationLayers,
  raiseStations,
  setStationData,
  setStationOpen,
  setStationsVisible,
} from "../maps/stations-layer";
import { savePin } from "@/lib/spread-api";
import type { Pt } from "@/lib/hull";
import { useDrawArea } from "../maps/use-draw-area";
import { useHouseOverlays } from "../maps/use-house-overlays";
import { DrawAreaBar } from "../maps/DrawAreaBar";
import { areaPinFeatures, draftFeatures, patchFeatures } from "./patch-features";
import { TRAP_FOCUS_ZOOM } from "@/lib/trap-pulse";
import { prefersReducedMotion, trapMarkerColors, trapMarkerHtml, trapPulse } from "@/lib/trap-pulse";

/** Compute a polygon's bounds quickly for fitBounds. */
function geometryBounds(
  geom: any,
): [[number, number], [number, number]] | null {
  if (!geom) return null;
  let coords: number[][] = [];
  if (geom.type === "Polygon") coords = geom.coordinates?.[0] || [];
  else if (geom.type === "MultiPolygon")
    coords = geom.coordinates?.[0]?.[0] || [];
  else if (geom.type === "Point" && geom.coordinates) {
    return [geom.coordinates as [number, number], geom.coordinates as [number, number]];
  } else return null;
  if (!coords.length) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const c of coords) {
    if (c[0] < minX) minX = c[0];
    if (c[0] > maxX) maxX = c[0];
    if (c[1] < minY) minY = c[1];
    if (c[1] > maxY) maxY = c[1];
  }
  return [
    [minX, minY],
    [maxX, maxY],
  ];
}

const EMPTY_FC = { type: "FeatureCollection" as const, features: [] as never[] };

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function farmBoundsFromBlocks(
  blocks: GeoJsonFC,
): Record<string, [[number, number], [number, number]]> {
  const farms: Record<string, { minX: number; minY: number; maxX: number; maxY: number }> = {};
  for (const f of blocks.features) {
    const farm = (f.properties?.farm || "") as string;
    if (!farm) continue;
    const b = geometryBounds(f.geometry);
    if (!b) continue;
    if (!farms[farm])
      farms[farm] = {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
      };
    farms[farm].minX = Math.min(farms[farm].minX, b[0][0]);
    farms[farm].minY = Math.min(farms[farm].minY, b[0][1]);
    farms[farm].maxX = Math.max(farms[farm].maxX, b[1][0]);
    farms[farm].maxY = Math.max(farms[farm].maxY, b[1][1]);
  }
  const out: Record<string, [[number, number], [number, number]]> = {};
  Object.entries(farms).forEach(([k, v]) => {
    out[k] = [
      [v.minX, v.minY],
      [v.maxX, v.maxY],
    ];
  });
  return out;
}

/** The bounds a block map opens on: the picked farms', else every farm of the crop. */
export function openingBounds(selFarms: readonly string[], cropFarms: readonly string[]) {
  return farmsBoundsSync(selFarms.length ? selFarms : cropFarms);
}

export function AvocadoTreeMap({ view, crop = "Avocado" }: { view: AvocadoView; crop?: string }) {
  const [filters, setFilters] = useState<MapFilterValue>(() => ({
    crop,
    farm: ALL,
    greenhouse: ALL,
    // Fetched crop-scoped, a week at a time: open on the last quarter, widen with the range.
    ...lastMonthsRange(BLOCK_MAP_MONTHS),
  }));
  const selFarms = useMemo(() => parseNames(filters.farm), [filters.farm]);
  const ghList = useMemo(() => parseNames(filters.greenhouse), [filters.greenhouse]);
  const { data, loading, progress, error } = useScouting({
    from: filters.from,
    to: filters.to,
    greenhouses: ghList.length ? ghList : undefined,
    crop: filters.crop,
  });

  const [blocks, setBlocks] = useState<GeoJsonFC | null>(null);
  const [treePoints, setTreePoints] = useState<OrchardTreePoints | null>(null);
  const [tanks, setTanks] = useState<GeoJsonFC | null>(null);
  const [loadingGeo, setLoadingGeo] = useState(false);
  // True while the tree instances are still being placed (chunked build) — the
  // loader stays up until every tree is in place.
  const [treesPlacing, setTreesPlacing] = useState(false);
  // Layer visibility toggles (Boundary/blocks + Tanks), like the greenhouse
  // picker but as show/hide checkboxes. Both start hidden — the first view of
  // the map is just the trees; boundaries/tanks are opt-in via the Layers menu.
  // Block boundaries are on from the first frame: they are what orients you on a farm whose
  // trees are not mapped (Mutara), and they cost almost nothing. Hexagons and rows are layers
  // in their own right and only draw once you are zoomed in (see maps/field-layers).
  // Kaitet keeps avocado opening on the trees alone (boundaries opt-in).
  const [showBlocks, setShowBlocks] = useState(crop !== "Avocado");
  const [showTanks, setShowTanks] = useState(false);
  // Stations (where a scout took a record): on by default on the scouting map.
  // "Top view" levels the map to pitch 0 so the markers read as a plan.
  const [showStations, setShowStations] = useState(true);
  const [topView, setTopView] = useState(false);
  const topViewRef = useRef(false);
  topViewRef.current = topView;
  const [stationScout, setStationScout] = useState("");
  const [stationDay, setStationDay] = useState("");
  const [openStationId, setOpenStationId] = useState<string | null>(null);
  const [scoutNames, setScoutNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (view.showTracks) fetchScoutLookup().then(setScoutNames);
  }, [view.showTracks]);
  const nameOf = (k: string) => scoutNames[k] || k;
  const [showHex, setShowHex] = useState(true);
  const [showRows, setShowRows] = useState(true);
  // A single-farm crop is switched to its farm by MapHeader once the farm list is in: until
  // then the farm is not settled, and the per-farm geometry waits (no "All farms" fetch first).
  const cropFarms = useCropFarms(filters.crop);
  const farmSettled =
    filters.farm !== ALL || (!cropFarms.loading && Object.keys(cropFarms.farms).length !== 1);
  const farmKey = filters.farm === ALL ? "" : filters.farm;
  // Where the map opens: framed on the picked farm(s), or every farm of the crop, from the Map
  // Settings shipped with the page. The map is only created once the farm is settled, so its
  // first frame is the farm itself, not a national default with a fly-in.
  const openBounds = farmSettled ? openingBounds(selFarms, Object.keys(cropFarms.farms)) : null;
  const [fieldIndex, setFieldIndex] = useState<FieldIndex | null>(null);
  // Background load of the whole farm's Hexas and triangles (null when done / nothing to load).
  const [farmLoad, setFarmLoad] = useState<{ done: number; total: number } | null>(null);
  const paintedRef = useRef<{ units: Map<string, string> | null; blocks: Map<string, string> | null }>({ units: null, blocks: null });

  // Keep map + layer refs across renders so updateColors is cheap.
  const mapRef = useRef<maplibregl.Map | null>(null);
  const treesLayerRef = useRef<TreesLayer | null>(null);
  // State (not a ref) so that when the map finishes loading, the layer-setup
  // effects below RE-RUN and add their sources/layers — otherwise any geometry
  // that arrived before the map's `load` event would never get rendered.
  const [mapReady, setMapReady] = useState(false);

  // Blocks + tanks are light — gate the map load on them. Filtered by farm;
  // endpoint caches per-farm server-side.
  useEffect(() => {
    setLoadingGeo(true);
    const farm = filters.farm === ALL ? undefined : filters.farm;
    Promise.all([fetchBlocksGeojson(), fetchTanksValvesGeojson({ farm })])
      .then(([b, tv]) => {
        setBlocks({
          ...b,
          features: (b.features || []).filter((f) => !!f.geometry),
        });
        setTanks({
          ...tv,
          features: (tv.features || []).filter((f) => !!f.geometry),
        });
      })
      .finally(() => setLoadingGeo(false));
  }, [filters.farm]);

  // Hexas and triangles: first only an index (per block, how many), off the critical path; then
  // the whole farm in the background (see the chunk loader below). A big farm (more than
  // FULL_LOAD_MAX_TRIADS) shows its triangles from BIG_TRI_ZOOM, a small one from TRI_ZOOM.
  const [indexEpoch, setIndexEpoch] = useState(0);
  useEffect(() => {
    if (!farmSettled) return;
    let alive = true;
    setFieldIndex(null);
    fetchFieldIndex(farmKey)
      .then((r) => alive && setFieldIndex(r))
      .catch(() => alive && setFieldIndex(null));
    return () => {
      alive = false;
    };
  }, [farmKey, farmSettled, indexEpoch]);
  const bigField = (fieldIndex?.triads ?? 0) > FULL_LOAD_MAX_TRIADS;
  const triBlockNames = useMemo(
    () => Object.entries(fieldIndex?.counts ?? {}).filter(([, c]) => c[0] > 0).map(([b]) => b),
    [fieldIndex],
  );

  // Orchard trees can be huge (every tree on every avocado block), so fetch
  // them OFF the critical path — the map paints from blocks/tanks + scouting
  // immediately and the trees stream in when ready, instead of blocking the
  // whole load behind one big request.
  useEffect(() => {
    if (!farmSettled) return;
    const farm = filters.farm === ALL ? undefined : filters.farm;
    let cancelled = false;
    setTreesPlacing(true);
    fetchOrchardTreeRows({ farm }).then((p) => {
      if (cancelled) return;
      // Nothing to place (e.g. "All farms" returns no trees) → clear the
      // loader immediately; otherwise the chunked build clears it on ready.
      if (!p.names.length) setTreesPlacing(false);
      setTreePoints(p);
    });
    return () => {
      cancelled = true;
    };
  }, [filters.farm, farmSettled]);

  // Build the per-tree color map from scouting entries, per the view.
  const treeColors = useMemo(() => view.deriveColors(data), [data, view]);

  // tree_name → [lng, lat], from the lean orchard-tree points.
  const treeCoords = useMemo(() => {
    const m = new Map<string, [number, number]>();
    const p = treePoints;
    if (p) {
      for (let i = 0; i < p.names.length; i++) {
        m.set(p.names[i], [p.coords[i * 2], p.coords[i * 2 + 1]]);
      }
    }
    return m;
  }, [treePoints]);

  // Spread (piece 3c): patches of the view's picked observation on a picked
  // block, its patch / area pins, and drawing an area pin (C5, C10).
  const obs = view.patchObservation ?? null;
  const [block, setBlock] = useState<string | null>(null);
  const spread = useHouseOverlays({
    crop: filters.crop,
    warehouse: obs ? block : null,
    observation: obs?.name ?? null,
    kind: obs?.kind ?? "pest",
    week: null,
  });
  // A hot spot's "Show on map": pick its block and fly to it, once, when the map and blocks are ready.
  const focusedRef = useRef<string | null>(null);
  const focusBlock = view.focusBlock ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (!focusBlock || !blocks || !mapReady || !map || focusedRef.current === focusBlock) return;
    const f = blocks.features.find((x) => String(x.properties?.block ?? "") === focusBlock);
    const b = f ? geometryBounds(f.geometry) : null;
    focusedRef.current = focusBlock;
    setBlock(focusBlock);
    if (b) map.fitBounds(b, { padding: 60, pitch: topViewRef.current ? 0 : 60, duration: 1000, bearing: 0 });
  }, [focusBlock, blocks, mapReady]);
  const [pendingArea, setPendingArea] = useState<Pt[] | null>(null);
  const [areaBusy, setAreaBusy] = useState(false);
  const [areaError, setAreaError] = useState<string | null>(null);
  const draw = useDrawArea(setPendingArea);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const cancelDraw = draw.cancel;
  useEffect(() => {
    cancelDraw();
    setPendingArea(null);
  }, [block, obs?.name, obs?.kind, cancelDraw]);
  const blockNames = useMemo(
    () =>
      [
        ...new Set(
          (blocks?.features ?? [])
            .filter((f) => !selFarms.length || selFarms.includes(String(f.properties?.farm ?? "")))
            .map((f) => String(f.properties?.block ?? ""))
            .filter(Boolean),
        ),
      ].sort(),
    [blocks, selFarms],
  );
  const saveArea = async (title: string, shared: boolean) => {
    if (!pendingArea || !block || !obs) return;
    setAreaBusy(true);
    setAreaError(null);
    try {
      await savePin({
        crop: filters.crop,
        warehouse: block,
        kind: "Area",
        title,
        observation: obs.name,
        obs_kind: obs.kind,
        shared,
        polygon: { type: "Polygon", coordinates: [[...pendingArea, pendingArea[0]]] },
        source_week: spread.clusters?.week ?? null,
      });
      setPendingArea(null);
      spread.reloadPins();
    } catch (e) {
      setAreaError(e instanceof Error ? e.message : "Could not save the area");
    } finally {
      setAreaBusy(false);
    }
  };

  // Optional point overlay (e.g. trap catches) driven by the view.
  const markers = useMemo<MarkerPoint[]>(
    () => (view.deriveMarkers ? view.deriveMarkers(data) : []),
    [data, view],
  );

  // scout → colour: the same one the trees, tracks and stations use.
  const scoutColors = useMemo(() => deriveScoutColorMap(data), [data]);

  // Stations: one per tree a scout recorded at, per scout-day-block walk, at the
  // tree's position (the entry's GPS when the tree has none).
  const allStations = useMemo<Station[]>(() => {
    if (!view.showTracks || !data?.entries?.length) return [];
    return deriveStations(data.entries, {
      keyOf: (e) => e.tree || null,
      positionOf: (k) => treeCoords.get(k) ?? null,
      placeSource: "tree",
    });
  }, [view.showTracks, data, treeCoords]);
  const stationView = useMemo(
    () => stationsInScope(allStations, stationScout, stationDay),
    [allStations, stationScout, stationDay],
  );
  const stationScoutOptions = useMemo(() => stationScouts(allStations), [allStations]);
  const stationDayOptions = useMemo(() => stationDays(allStations), [allStations]);
  // A picked scout / day that the new range no longer has falls back to all.
  useEffect(() => {
    if (stationScout && !stationScoutOptions.includes(stationScout)) setStationScout("");
    if (stationDay && !stationDayOptions.includes(stationDay)) setStationDay("");
  }, [stationScout, stationDay, stationScoutOptions, stationDayOptions]);
  const stationById = useMemo(() => {
    const m = new Map<string, Station>();
    for (const st of stationView.stations) m.set(st.id, st);
    return m;
  }, [stationView]);
  const openStation = openStationId ? stationById.get(openStationId) ?? null : null;
  const stationFC = useMemo(
    () => stationFeatures(stationView, (sc) => scoutColors.get(sc) || "#2BA6E0"),
    [stationView, scoutColors],
  );
  const stationFCRef = useRef(stationFC);
  stationFCRef.current = stationFC;

  // Scout movement tracks — per scout, tree-to-tree in time order, cut when
  // the day or block changes (so a line never jumps across the orchard). Each
  // track carries the scout's colour, drawn faint like the rose/spray trails.
  // Visits per triangle in the range (the click card on a triangle).
  const triadVisits = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of data?.entries ?? []) if (e.triad) m.set(e.triad, (m.get(e.triad) || 0) + 1);
    return m;
  }, [data]);
  const triadVisitsRef = useRef(triadVisits);
  triadVisitsRef.current = triadVisits;

  const tracks = useMemo<GeoJsonFC>(() => {
    const features: GeoJsonFC["features"] = [];
    if (!data?.entries?.length || treeCoords.size === 0) {
      return { type: "FeatureCollection", features };
    }
    const ordered = [...data.entries].sort((a, b) => {
      // Padded: "9:17" must come before "10:00" (it sorted after it as text,
      // so a morning's walk was drawn out of order).
      const ta = captureStamp(a);
      const tb = captureStamp(b);
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
    const byScout = new Map<string, typeof ordered>();
    for (const e of ordered) {
      if (!e.scouts_name || !e.tree || !treeCoords.has(e.tree)) continue;
      const arr = byScout.get(e.scouts_name) || [];
      arr.push(e);
      byScout.set(e.scouts_name, arr);
    }
    byScout.forEach((entries, scout) => {
      const color = scoutColors.get(scout) || "#2BA6E0";
      let seg: [number, number][] = [];
      let prevKey = "";
      const flush = () => {
        if (seg.length >= 2) {
          features.push({
            type: "Feature",
            properties: { scout, color },
            geometry: { type: "LineString", coordinates: seg },
          } as GeoJsonFC["features"][number]);
        }
        seg = [];
      };
      for (const e of entries) {
        const key = `${e.date_of_capture || ""}|${e.greenhouse || e.block || ""}`;
        if (key !== prevKey) {
          flush();
          prevKey = key;
        }
        const c = treeCoords.get(e.tree as string);
        if (!c) continue;
        const last = seg[seg.length - 1];
        if (!last || last[0] !== c[0] || last[1] !== c[1]) seg.push(c);
      }
      flush();
    });
    return { type: "FeatureCollection", features };
  }, [data, treeCoords]);

  // Add MapLibre sources / layers + the Three.js TreesLayer.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (!blocks) return;

    if (!map.getSource("blocks")) {
      map.addSource("blocks", { type: "geojson", data: blocks, promoteId: "block" });
      // Block boundaries in the page's warm-paper/ink palette (mirrors the
      // --sd-* design tokens; MapLibre paint takes literal colors, not CSS
      // vars). Kept subtle: a faint ink wash + a low-opacity ink hairline so
      // the boundaries read as quiet guides, not a blue overlay.
      map.addLayer({
        id: "blocks-fill",
        type: "fill",
        source: "blocks",
        paint: { "fill-color": "#0a0a0a", "fill-opacity": 0.05 }, // --sd-ink
      });
      map.addLayer({
        id: "blocks-line",
        type: "line",
        source: "blocks",
        paint: {
          "line-color": "#2a2a26", // --sd-accent (ink-2)
          "line-width": 1.25,
          "line-opacity": 0.4,
        },
      });
      map.addLayer({
        id: "blocks-labels",
        type: "symbol",
        source: "blocks",
        layout: {
          "text-field": ["get", "block_label"] as any,
          "text-font": ["Noto Sans Regular"],
          "text-size": 12,
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#2a2a26", // --sd-accent (ink-2)
          "text-halo-color": "#f4f3ef", // --sd-bg (warm paper)
          "text-halo-width": 1.5,
        },
      });
    } else {
      (map.getSource("blocks") as maplibregl.GeoJSONSource).setData(blocks);
    }

    // Tank/valve points as a small circle layer.
    if (tanks && tanks.features.length) {
      if (!map.getSource("tanks")) {
        map.addSource("tanks", { type: "geojson", data: tanks });
        map.addLayer({
          id: "tanks-circle",
          type: "circle",
          source: "tanks",
          paint: {
            "circle-color": "#8466C7",
            "circle-radius": 5,
            "circle-stroke-color": "#3D54B0",
            "circle-stroke-width": 1,
          },
        });
      } else {
        (map.getSource("tanks") as maplibregl.GeoJSONSource).setData(tanks);
      }
    }
  }, [blocks, tanks, mapReady]);

  // (Re)create the TreesLayer when trees data changes; updateColors when
  // only the colour map changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !treePoints) return;
    if (treesLayerRef.current && map.getLayer("trees")) {
      map.removeLayer("trees");
    }
    if (treePoints.names.length) {
      const layer = new TreesLayer(treePoints, treeColors, () =>
        setTreesPlacing(false),
      );
      treesLayerRef.current = layer;
      map.addLayer(layer, belowStations(map));
    } else {
      treesLayerRef.current = null;
      setTreesPlacing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treePoints, mapReady]);

  useEffect(() => {
    treesLayerRef.current?.updateColors(treeColors);
  }, [treeColors]);

  // Hexas / triangles / visit points under the block outline, then coloured by the view.
  const blockBoxes = useMemo(() => {
    const m = new Map<string, BBox>();
    const want = new Set(triBlockNames);
    for (const f of blocks?.features ?? []) {
      const b = String(f.properties?.block ?? "");
      if (!want.has(b)) continue;
      const box = geometryBBox(f.geometry as never);
      if (!box) continue;
      const had = m.get(b);
      m.set(b, had ? [Math.min(had[0], box[0]), Math.min(had[1], box[1]), Math.max(had[2], box[2]), Math.max(had[3], box[3])] : box);
    }
    return m;
  }, [blocks, triBlockNames]);
  const farmFieldRef = useRef<FarmLattice>(new FarmLattice());
  const latticeRef = useRef<FieldLatticeLayer | null>(null);
  const setInstance = (held: unknown, i: number, c: string | null) =>
    latticeRef.current?.setColor(held as HeldLattice, i, c);
  const visRef = useRef({ tri: showHex, hexa: showRows });
  visRef.current = { tri: showHex, hexa: showRows };
  const treeColorsRef = useRef(treeColors);
  treeColorsRef.current = treeColors;

  // The whole farm, once it is picked: every block's lattice, nearest the view first, a chunk
  // (~CHUNK_TRIADS triangles) at a time in the background. Full triangles and Hexa outlines go to
  // the GPU instanced layer (FieldLatticeLayer: a few bytes per triangle); the clipped edge pieces
  // to one small GeoJSON source per chunk (passed to MapLibre's worker as a blob URL). Nothing is
  // dropped while the farm stays picked, so once it is in, zooming and panning fetch nothing.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !blocks || !fieldIndex) return;
    addFieldLayers(map, { fc: EMPTY_FC }, EMPTY_FC, triBlockNames); // visit points + block wash
    setFieldTriBlocks(map, triBlockNames);
    const triZoom = bigField ? BIG_TRI_ZOOM : TRI_ZOOM;
    setFieldTriZoom(map, triZoom);
    setFieldVisibility(map, visRef.current);
    removeFieldChunks(map);
    if (map.getLayer(LATTICE_LAYER_ID)) map.removeLayer(LATTICE_LAYER_ID);
    const field = (farmFieldRef.current = new FarmLattice());
    const layer = (latticeRef.current = new FieldLatticeLayer(triZoom));
    layer.setVisible(visRef.current);
    map.addLayer(layer, map.getLayer("blocks-line") ? "blocks-line" : undefined);
    paintedRef.current = { units: null, blocks: null };
    const c = map.getCenter();
    const dist = (b: string) => {
      const x = blockBoxes.get(b);
      if (!x) return Infinity;
      const dx = Math.max(x[0] - c.lng, 0, c.lng - x[2]);
      const dy = Math.max(x[1] - c.lat, 0, c.lat - x[3]);
      return dx * dx + dy * dy;
    };
    const order = [...triBlockNames].sort((a, b) => dist(a) - dist(b) || a.localeCompare(b));
    const chunks = chunkBlocks(order, fieldIndex.counts);
    const total = order.length;
    setFarmLoad(total ? { done: 0, total } : null);
    let alive = true;
    const pending = new Map<string, string>(); // source -> blob URL, revoked once loaded
    const onSourceData = (e: maplibregl.MapSourceDataEvent) => {
      const url = pending.get(e.sourceId);
      if (url && e.sourceDataType === "metadata") {
        URL.revokeObjectURL(url);
        pending.delete(e.sourceId);
      }
    };
    map.on("sourcedata", onSourceData);
    (async () => {
      let done = 0;
      for (let i = 0; i < chunks.length; i++) {
        let got: Awaited<ReturnType<typeof loadLatticeBlocks>>;
        try {
          got = await loadLatticeBlocks(farmKey, fieldIndex.version, chunks[i]);
        } catch (e) {
          if (!alive) return;
          if (e instanceof StaleFieldIndex) {
            resetFieldIndexCache();
            setIndexEpoch((n) => n + 1);
          } else setFarmLoad(null);
          return;
        }
        if (!alive || mapRef.current !== map) return;
        // Full triangles and Hexa outlines go to the GPU layer; the clipped edge pieces (about a
        // tenth) to a small GeoJSON source of their own.
        const source = `${CHUNK_PREFIX}${i}`;
        const held = chunks[i].map((b) => field.add(b, got.get(b)!, source));
        layer.addBlocks(held);
        const url = URL.createObjectURL(new Blob([edgePiecesGeojsonText(held)], { type: "application/json" }));
        pending.set(source, url);
        addFieldChunk(map, String(i), url, triZoom, visRef.current);
        // Colour this chunk's visited triangles (the rest were coloured as their chunks came).
        const mine = new Set(held);
        const here = new Map(
          [...treeColorsRef.current].filter(([k]) => {
            const at = field.lookup(k);
            return !!at && (at.kind === "clip" ? at.source === source : mine.has(at.held));
          }),
        );
        paintLatticeColors(map, (n) => field.lookup(n), setInstance, null, here);
        layer.repaint();
        done += chunks[i].length;
        setFarmLoad({ done, total });
        await new Promise((r) => window.setTimeout(r, 0)); // let the page paint between chunks
        if (!alive) return;
      }
      setFarmLoad(null);
      // Then the basemap tiles under the farm, so moving around it never waits on them either.
      const box = [...blockBoxes.values()].reduce<BBox | null>(
        (u, x) => (u ? [Math.min(u[0], x[0]), Math.min(u[1], x[1]), Math.max(u[2], x[2]), Math.max(u[3], x[3])] : x),
        null,
      );
      if (box) warmBasemapTiles(map, box);
    })();
    return () => {
      alive = false;
      map.off("sourcedata", onSourceData);
      for (const url of pending.values()) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldIndex, blocks, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.getSource("fg-tri")) return;
    const perBlock = blockColors(data?.entries ?? [], treeColors);
    const field = farmFieldRef.current;
    paintLatticeColors(map, (n) => field.lookup(n), setInstance, paintedRef.current.units, treeColors);
    latticeRef.current?.repaint();
    paintFieldColors(map, { idByName: new Map() }, null, new Map(), {
      prev: paintedRef.current.blocks,
      next: perBlock,
    });
    paintedRef.current = { units: treeColors, blocks: perBlock };
    (map.getSource("fg-pts") as maplibregl.GeoJSONSource | undefined)?.setData(
      pointFeatures(data?.entries ?? [], treeColors) as never,
    );
  }, [treeColors, data, fieldIndex, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    setFieldVisibility(map, { tri: showHex, hexa: showRows });
    setChunkVisibility(map, { tri: showHex, hexa: showRows });
    latticeRef.current?.setVisible({ tri: showHex, hexa: showRows });
  }, [showHex, showRows, mapReady, fieldIndex]);

  // Hexa 3D (spec 2026-11-27): on a farm with Hexas, the tilted view lifts the lattice onto the
  // ground (heights worked out once on the server), stands a pressure column on each hexa with
  // findings, a pin on every walked hexa, and strings + a pulse along each scout's walks. The top
  // view (2D) is unchanged. The map keeps opening framed on the farm (openBounds above).
  const hexa3d = !topView && (fieldIndex?.triads ?? 0) > 0;
  const [rawHeights, setHeights] = useState<HexaHeights | null>(null);
  const [ex, setEx] = useState<number>(DEFAULT_EXAGGERATION);
  // The farm whose heights are wanted: set the first time its 3D view shows, kept afterwards
  // (toggling the top view does not ask again).
  const [heightsFarm, setHeightsFarm] = useState<string | null>(null);
  useEffect(() => {
    if (hexa3d && farmKey && heightsFarm !== farmKey) setHeightsFarm(farmKey);
  }, [hexa3d, farmKey, heightsFarm]);
  useEffect(() => {
    setHeights(null);
    if (!heightsFarm) return;
    let alive = true;
    let timer = 0;
    const ask = () =>
      fetchHexaHeights(heightsFarm)
        .then((h) => {
          if (!alive) return;
          // Each block from its own lowest Hexa: the grid sits on the map where the block's outline is.
          setHeights(blockRelative(h));
          // Still being worked out: drawn flat meanwhile, asked again later.
          if (h.pending) timer = window.setTimeout(ask, HEIGHTS_RETRY_MS);
        })
        .catch(() => {});
    ask();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [heightsFarm]);
  const heights = heightsFarm === farmKey ? rawHeights : null;
  const loadedBlocks = farmLoad?.done ?? -1; // re-run as each chunk of the farm arrives
  // Relief on the lattice (GPU, one float per triangle) and on the edge pieces (feature-state h).
  const lifted = useRef(new WeakSet<object>());
  const liftedFor = useRef<HexaHeights | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    const layer = latticeRef.current;
    if (!map || !mapReady || !layer) return;
    const triZoom = bigField ? BIG_TRI_ZOOM : TRI_ZOOM;
    const field = farmFieldRef.current;
    const relief = hexa3d ? reliefFor(field, heights) : null;
    if (!relief || !relief.size) {
      layer.setRelief(null, ex);
      setChunkRelief(map, null, triZoom);
      return;
    }
    layer.setRelief(relief, ex);
    setChunkRelief(map, ex, triZoom);
    if (liftedFor.current !== heights) {
      liftedFor.current = heights;
      lifted.current = new WeakSet();
    }
    for (const [held, by] of chunkHeightsFor(field, heights)) {
      if (lifted.current.has(held) || !map.getSource(held.clipSource)) continue;
      lifted.current.add(held);
      for (const [id, h] of clipHeights(held, by)) map.setFeatureState({ source: held.clipSource, id }, { h });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hexa3d, heights, ex, mapReady, fieldIndex, loadedBlocks]);

  const findingFilter = view.findingFilter;
  const h3d = useMemo(() => {
    if (!hexa3d || !data?.entries?.length) return null;
    return buildHexa3d({
      entries: data.entries,
      field: farmFieldRef.current,
      heights,
      ex,
      filter: findingFilter,
      colorOf: (o) => observationColor(o.name, o.kind),
      scoutColor: (sc) => scoutColors.get(sc) || "#2BA6E0",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hexa3d, data, heights, ex, findingFilter, scoutColors, fieldIndex, loadedBlocks]);
  const pinsRef = useRef<ScoutPinsLayer | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (!h3d) {
      if (map.getLayer("hexa-columns")) map.removeLayer("hexa-columns");
      if (map.getSource("hexa-columns")) map.removeSource("hexa-columns");
      if (map.getLayer(SCOUT_PINS_LAYER_ID)) map.removeLayer(SCOUT_PINS_LAYER_ID);
      pinsRef.current = null;
      return;
    }
    const src = map.getSource("hexa-columns") as maplibregl.GeoJSONSource | undefined;
    if (src) src.setData(h3d.columns as never);
    else {
      map.addSource("hexa-columns", { type: "geojson", data: h3d.columns as never });
      map.addLayer(
        {
          id: "hexa-columns",
          type: "fill-extrusion",
          source: "hexa-columns",
          paint: {
            "fill-extrusion-color": ["get", "color"] as never,
            "fill-extrusion-base": ["get", "base"] as never,
            "fill-extrusion-height": ["get", "top"] as never,
            "fill-extrusion-opacity": 0.9,
          },
        },
        belowStations(map),
      );
    }
    if (!pinsRef.current || !map.getLayer(SCOUT_PINS_LAYER_ID)) {
      pinsRef.current = new ScoutPinsLayer(prefersReducedMotion());
      map.addLayer(pinsRef.current, belowStations(map));
    }
    pinsRef.current.setData(h3d.pins, h3d.strings);
  }, [h3d, mapReady]);
  // Hover a pin: scout visits and findings by pest (picked on the pin heads' screen positions).
  const [hoverPin, setHoverPin] = useState<{ key: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !h3d) {
      setHoverPin(null);
      return;
    }
    let raf = 0;
    const onMove = (e: maplibregl.MapMouseEvent) => {
      if (raf) return;
      const at: [number, number] = [e.point.x, e.point.y];
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const proj = pinsRef.current?.projectedPins() ?? [];
        const key = pickPin(at, proj);
        const p = key ? proj.find((q) => q.key === key) : null;
        setHoverPin((cur) => (p ? (cur?.key === p.key ? cur : { key: p.key, x: p.xy[0], y: p.xy[1] }) : null));
      });
    };
    const onLeave = () => setHoverPin(null);
    map.on("mousemove", onMove);
    map.on("mouseout", onLeave);
    return () => {
      map.off("mousemove", onMove);
      map.off("mouseout", onLeave);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [h3d, mapReady]);
  const hoverInfo = hoverPin ? h3d?.info.get(hoverPin.key) ?? null : null;
  // The triangle under the cursor: on the flat map, where MapLibre unprojects it; with relief, where
  // the camera ray meets the lifted lattice (pickOnRelief), so a click names what it is drawn over.
  // highest drawn ground (metres, before exaggeration): where a pick starts down the ray
  const reliefMaxM = useMemo(() => {
    let m = 0;
    if (heights && !heights.pending)
      for (const [b, by] of Object.entries(heights.blocks)) if (!heights.unavailable.includes(b)) for (const v of Object.values(by)) if (v > m) m = v;
    return m;
  }, [heights]);
  const pickAtRef = useRef<(lng: number, lat: number) => string | null>(() => null);
  pickAtRef.current = (lng, lat) => {
    const field = farmFieldRef.current;
    const map = mapRef.current;
    if (!hexa3d || !heights || heights.pending || !map || !(reliefMaxM > 0)) return field.pick(lng, lat);
    const cam = maplibregl.MercatorCoordinate.fromLngLat(map.transform.getCameraLngLat(), map.transform.getCameraAltitude());
    const g = maplibregl.MercatorCoordinate.fromLngLat([lng, lat]);
    const mpm = g.meterInMercatorCoordinateUnits();
    const toLngLat = (x: number, y: number) => new maplibregl.MercatorCoordinate(x, y, 0).toLngLat();
    const heightAt = (x: number, y: number) => {
      const ll = toLngLat(x, y);
      const k = hexaKeyOf(field.pick(ll.lng, ll.lat) ?? "");
      return k ? groundOf(heights, k.block, k.hexa) * ex * mpm : 0;
    };
    const [x, y] = pickOnRelief([cam.x, cam.y, cam.z], [g.x, g.y], heightAt, reliefMaxM * ex * mpm);
    const ll = toLngLat(x, y);
    return field.pick(ll.lng, ll.lat);
  };
  const unavailableBlocks = hexa3d && heights && !heights.pending ? heights.unavailable : [];

  // Optional marker overlay (e.g. trap catches), driven by the view. Each is a
  // DOM marker: the same polygon + pulse ring as the rose map (lib/trap-pulse),
  // sized by the catch count, sides from the highest single catch, colour =
  // the pest's. The pulse is CSS (transform/opacity), paused off-screen.
  const markersRef = useRef<MarkerPoint[]>([]);
  markersRef.current = markers;
  const domMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const [markerEpoch, setMarkerEpoch] = useState(0);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const reduced = prefersReducedMotion();
    const made: maplibregl.Marker[] = [];
    domMarkersRef.current = new Map();
    for (const m of markers) {
      const { size } = trapPulse(m.count);
      const el = document.createElement("div");
      el.className = "scp-trap-marker";
      el.style.width = `${size}px`;
      el.style.height = `${size}px`;
      el.style.cursor = "pointer";
      el.title = `${m.label || ""} · ${m.count} catches`;
      el.setAttribute("role", "button");
      el.tabIndex = 0;
      el.innerHTML = trapMarkerHtml({
        key: m.label || `${m.lng},${m.lat}`,
        count: m.count,
        maxCount: m.maxCount,
        reducedMotion: reduced,
        ...trapMarkerColors(m.color, m.count),
      });
      const open = (ev: Event) => {
        ev.stopPropagation();
        if (drawRef.current.active) return;
        focusMarkerRef.current(m);
      };
      el.addEventListener("click", open);
      el.addEventListener("keydown", (ev) => {
        if ((ev as KeyboardEvent).key === "Enter" || (ev as KeyboardEvent).key === " ") open(ev);
      });
      const mk = new maplibregl.Marker({ element: el }).setLngLat([m.lng, m.lat]).addTo(map);
      made.push(mk);
      if (m.label) domMarkersRef.current.set(m.label, mk);
    }
    setMarkerEpoch((n) => n + 1);
    return () => {
      made.forEach((mk) => mk.remove());
      domMarkersRef.current = new Map();
    };
  }, [markers, mapReady]);

  // Click a marker → fly to it, then the view's card (spec TM3).
  const [selectedMarker, setSelectedMarker] = useState<MarkerPoint | null>(null);
  const focusMarkerRef = useRef<(m: MarkerPoint) => void>(() => {});
  focusMarkerRef.current = (m: MarkerPoint) => {
    const map = mapRef.current;
    if (!map || !view.markerCard) return;
    setSelectedMarker(null);
    // Zoom IN to the trap, never out: current zoom or ~19.
    const zoom = Math.max(map.getZoom(), TRAP_FOCUS_ZOOM);
    if (prefersReducedMotion()) {
      map.jumpTo({ center: [m.lng, m.lat], zoom });
      setSelectedMarker(m);
      return;
    }
    let done = false;
    const reveal = () => {
      if (done) return;
      done = true;
      setSelectedMarker(m);
    };
    // Listen only after flyTo starts: stopping an earlier flight fires
    // moveend synchronously, which would reveal this card too early.
    map.flyTo({ center: [m.lng, m.lat], zoom, duration: 600, essential: false });
    map.once("moveend", reveal);
    window.setTimeout(reveal, 1000);
  };
  // The selected trap's marker is ringed.
  useEffect(() => {
    domMarkersRef.current.forEach((mk, label) => {
      mk.getElement().classList.toggle("scp-trap-selected", label === selectedMarker?.label);
    });
  }, [selectedMarker, markerEpoch]);
  // A marker gone from the data (range / farm change) closes its card.
  useEffect(() => {
    setSelectedMarker((cur) =>
      cur ? markers.find((m) => m.label === cur.label) ?? null : null,
    );
  }, [markers]);

  // Scout movement tracks — a faint per-scout polyline layer over the map.
  useEffect(() => {
    if (!view.showTracks) return;
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = "scout-tracks";
    if (!map.getSource(src)) {
      map.addSource(src, { type: "geojson", data: tracks as never });
      map.addLayer({
        id: "scout-tracks-line",
        type: "line",
        source: src,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"] as never,
          "line-width": 2,
          "line-opacity": 0.4,
        },
      }, belowStations(map));
    } else {
      (map.getSource(src) as maplibregl.GeoJSONSource).setData(tracks as never);
    }
  }, [tracks, mapReady, view.showTracks]);

  // Stations layers: created once the map is ready, kept above trees and tracks.
  useEffect(() => {
    if (!view.showTracks) return;
    const map = mapRef.current;
    if (!map || !mapReady) return;
    ensureStationLayers(map);
    raiseStations(map);
    setStationData(map, stationFCRef.current);
  }, [view.showTracks, mapReady, treePoints]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !view.showTracks) return;
    setStationData(map, stationFC);
  }, [stationFC, mapReady, view.showTracks]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !view.showTracks) return;
    setStationsVisible(map, showStations);
    setStationOpen(map, showStations ? openStationId : null);
  }, [showStations, openStationId, mapReady, view.showTracks, stationFC]);
  // The open card closes when its station leaves the picked scope.
  useEffect(() => {
    if (openStationId && !stationById.has(openStationId)) setOpenStationId(null);
  }, [openStationId, stationById]);

  // Top view: level the map to a plan (pitch 0) and back to the 3D tilt.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.easeTo({ pitch: topView ? 0 : 60, bearing: 0, duration: 500 });
  }, [topView, mapReady]);

  // Patch outlines (red), patch / area pins (purple, dashed) and the area being
  // drawn. MapLibre paint takes literal colours: these mirror --sd-data-red /
  // --sd-data-purple. Lines only; the draft alone gets a faint fill.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const put = (id: string, data: GeoJsonFC, paint: Record<string, unknown>) => {
      const src = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
      if (src) {
        src.setData(data as never);
        return;
      }
      map.addSource(id, { type: "geojson", data: data as never });
      map.addLayer({ id: `${id}-line`, type: "line", source: id, paint: paint as never });
    };
    put("patches", patchFeatures(spread.clusters, treeCoords), { "line-color": "#C2453A", "line-width": 2.5, "line-opacity": 0.9 });
    put("pin-areas", areaPinFeatures(spread.pins, treeCoords), { "line-color": "#8466C7", "line-width": 2, "line-dasharray": [2, 1.5] });
    put("draw-area", draftFeatures(draw.vertices), { "line-color": "#8466C7", "line-width": 2, "line-dasharray": [1, 1] });
    if (!map.getLayer("draw-area-fill")) {
      map.addLayer({
        id: "draw-area-fill",
        type: "fill",
        source: "draw-area",
        filter: ["==", ["geometry-type"], "Polygon"] as never,
        paint: { "fill-color": "#8466C7", "fill-opacity": 0.08 },
      });
    }
  }, [spread.clusters, spread.pins, treeCoords, draw.vertices, mapReady]);

  // While drawing, a double-click closes the area instead of zooming.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (draw.active) map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
  }, [draw.active, mapReady]);

  // Show/hide the boundary (blocks) + tanks layers per the Layers toggle.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const setVis = (id: string, on: boolean) => {
      if (map.getLayer(id))
        map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    };
    setVis("blocks-fill", showBlocks);
    setVis("blocks-heat", showBlocks);
    setVis("blocks-heat-tri", showBlocks);
    setVis("blocks-line", showBlocks);
    setVis("blocks-labels", showBlocks);
    setVis("tanks-circle", showTanks);
  }, [showBlocks, showTanks, mapReady, blocks, tanks]);

  // Fly-to. Whenever the farm filter changes, fly to the farm's bounds; the
  // user can click a block on the map to drill in further. The first fit jumps (no flight from
  // the default centre: nothing to see on the way, and its tiles cost seconds).
  const fittedRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !blocks || !farmSettled) return;
    const duration = fittedRef.current ? 1000 : 0;
    fittedRef.current = true;
    if (!selFarms.length) {
      // Fit to all blocks present.
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const f of blocks.features) {
        const b = geometryBounds(f.geometry);
        if (!b) continue;
        if (b[0][0] < minX) minX = b[0][0];
        if (b[0][1] < minY) minY = b[0][1];
        if (b[1][0] > maxX) maxX = b[1][0];
        if (b[1][1] > maxY) maxY = b[1][1];
      }
      if (Number.isFinite(minX)) {
        map.fitBounds(
          [
            [minX, minY],
            [maxX, maxY],
          ],
          { padding: 80, pitch: topViewRef.current ? 0 : 60, duration },
        );
      }
      return;
    }
    // One farm → its bounds; several → the union of theirs.
    const farmBounds = farmBoundsFromBlocks(blocks);
    const bs = selFarms.map((f) => farmBounds[f]).filter(Boolean);
    if (bs.length) {
      const b: [[number, number], [number, number]] = [
        [Math.min(...bs.map((x) => x[0][0])), Math.min(...bs.map((x) => x[0][1]))],
        [Math.max(...bs.map((x) => x[1][0])), Math.max(...bs.map((x) => x[1][1]))],
      ];
      map.fitBounds(b, { padding: 80, pitch: topViewRef.current ? 0 : 60, duration, bearing: 0 });
    }
  }, [selFarms, blocks, mapReady, farmSettled]);

  // Click a block → fly into it.
  const onMapReady = (map: maplibregl.Map) => {
    mapRef.current = map;
    // Our layers only need the style, not the basemap tiles of the opening view (MapLibre's
    // `load` waits for those too: seconds on a slow laptop, for a place we fly away from).
    const ready = () => setMapReady(true);
    map.once("style.load", ready);
    map.on("load", ready);
    if (map.isStyleLoaded()) ready();
    map.on("click", "blocks-fill", (e) => {
      if (drawRef.current.active) return;
      // Close enough to see Hexas: a click names the triangle under it (lattice maths, the
      // same the grid was cut with) instead of flying to the block.
      if (map.getZoom() >= HEXA_LINE_ZOOM - FADE_DZ) {
        const triad = pickAtRef.current(e.lngLat.lng, e.lngLat.lat);
        if (triad) {
          const visits = triadVisitsRef.current.get(triad);
          new maplibregl.Popup({ closeButton: true, maxWidth: "260px" })
            .setLngLat(e.lngLat)
            .setText(`${triad} · ${visits ? `${visits} visit${visits === 1 ? "" : "s"} in range` : "not scouted in range"}`)
            .addTo(map);
          return;
        }
      }
      const f = e.features?.[0];
      if (!f) return;
      const name = (f.properties as Record<string, unknown> | null)?.block;
      if (name) setBlock(String(name));
      const b = geometryBounds((f as any).geometry);
      if (!b) return;
      map.fitBounds(b, {
        padding: 60,
        pitch: topViewRef.current ? 0 : 60,
        duration: 1000,
        bearing: 0,
      });
    });
    map.on("click", STATION_CLICK_LAYER, (e) => {
      if (drawRef.current.active) return;
      const sid = (e.features?.[0]?.properties as Record<string, unknown> | undefined)?.sid;
      if (sid) setOpenStationId(String(sid));
    });
    map.on("mouseenter", STATION_CLICK_LAYER, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", STATION_CLICK_LAYER, () => {
      map.getCanvas().style.cursor = "";
    });
    map.on("click", (e) => {
      const d = drawRef.current;
      if (d.active) d.add([e.lngLat.lng, e.lngLat.lat]);
    });
    map.on("dblclick", (e) => {
      const d = drawRef.current;
      if (!d.active) return;
      e.preventDefault();
      d.finish();
    });
    map.on("mouseenter", "blocks-fill", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "blocks-fill", () => {
      map.getCanvas().style.cursor = "";
    });
  };

  // First load (no scouting processed yet): the legend, header and panel
  // headings stand, the counts and the panel's list are skeletons.
  // A failed load ends the skeletons and says so (below), rather than pulsing on.
  const first = firstLoad(loading || (!data && !error), !!data);
  const treeCount = treePoints?.names.length || 0;
  // The blocks drawn for the farm(s) picked (all of them on "All farms").
  const shownBlocks = useMemo(() => {
    const out = new Set<string>();
    for (const f of blocks?.features ?? []) {
      if (selFarms.length && !selFarms.includes(String(f.properties?.farm ?? ""))) continue;
      const b = String(f.properties?.block ?? "");
      if (b) out.add(b);
    }
    return out;
  }, [blocks, selFarms]);
  const blockCount = shownBlocks.size;
  const visited = useMemo(
    () => visitedUnits(data?.entries ?? [], treeColors, selFarms.length ? (b) => shownBlocks.has(b) : undefined),
    [data, treeColors, shownBlocks, selFarms],
  );
  const hexaTotal = fieldIndex?.hexas ?? 0;
  const triadTotal = fieldIndex?.triads ?? 0;
  // What this farm is mapped in: trees, Hexas/triangles, or only block outlines (null = not known yet).
  const unitKind: MapUnitKind | null =
    !farmSettled || !treePoints || !fieldIndex ? null : treeCount ? "trees" : triadTotal ? "triads" : "blocks";

  return (
    <div className="flex flex-col h-svh overflow-hidden">
      <MapHeader
        title={view.title}
        subtitle={view.subtitleFor ? view.subtitleFor(unitKind) : view.subtitle}
        value={filters}
        onChange={setFilters}
        showGreenhouse={false}
        rightSlot={
          <>
            {view.headerControls}
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className={HEADER_PILL}>
                  <Layers className="h-3.5 w-3.5" />
                  Layers
                  <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-48 p-2">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-muted">
                  <Checkbox
                    checked={showBlocks}
                    onCheckedChange={(v) => setShowBlocks(!!v)}
                  />
                  Boundary
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-muted">
                  <Checkbox
                    checked={showHex}
                    onCheckedChange={(v) => setShowHex(!!v)}
                  />
                  Triangles
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-muted">
                  <Checkbox
                    checked={showRows}
                    onCheckedChange={(v) => setShowRows(!!v)}
                  />
                  Hexas
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-muted">
                  <Checkbox
                    checked={showTanks}
                    onCheckedChange={(v) => setShowTanks(!!v)}
                  />
                  Tanks
                </label>
                {view.showTracks ? (
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-muted">
                    <Checkbox
                      checked={showStations}
                      onCheckedChange={(v) => setShowStations(!!v)}
                    />
                    Stations
                  </label>
                ) : null}
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-muted">
                  <Checkbox
                    checked={topView}
                    onCheckedChange={(v) => setTopView(!!v)}
                  />
                  Top view (2D)
                </label>
              </PopoverContent>
            </Popover>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3 px-4 md:px-6 py-2 text-xs text-muted-foreground border-b">
        {/* Was a full-screen overlay; inline here so the live map shows through.
            Deliberately NOT gated on ``treesPlacing``. Placing the orchard-tree
            instances is the single most expensive thing this page does — measured
            on kaitetv16, ~28s of a 32s load, and unchanged by network throttling
            because it is CPU, not transfer. Holding a full-screen overlay over it
            hid a map that was ready to use, while the bar read "45 of 45 weeks ·
            100%" — the scouting data finishes at ~2s — so everyone diagnosed the
            fetch instead. Trees stream in over a live map now; the header says so. */}
        {error && !data && !loading && (
          <span role="alert" className="text-destructive">{error}</span>
        )}
        <LoadProgress
          active={loading || loadingGeo}
          progress={loading ? progress : 100}
          label={loading ? "Loading scouting data" : "Loading map"}
        />
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-[#7c8b6a]" /> Unscouted
        </span>
        {hexa3d ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="hexa3d-legend">
            <span>Column height: findings (√ scale)</span>
            <FilterSelect
              label="Ground exaggeration"
              value={`${ex}`}
              onChange={(v) => setEx(Number(v) || DEFAULT_EXAGGERATION)}
              options={EXAGGERATIONS.map(String)}
              format={(o) => `Ground ×${o}`}
            />
            {heights?.pending ? <span>Ground heights are being worked out · drawn flat for now</span> : null}
            {unavailableBlocks.length ? (
              <span role="note" title={unavailableBlocks.join(", ")}>
                Ground height unavailable: {unavailableBlocks.length <= 3 ? unavailableBlocks.join(", ") : plural(unavailableBlocks.length, "block", "blocks")} (drawn flat)
              </span>
            ) : null}
          </div>
        ) : null}
        {view.showTracks && showStations ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5">
              <span
                className="inline-block h-3 w-3 rounded-full border-2 border-foreground bg-white"
                aria-hidden
              />
              Station (a record was taken)
            </span>
            <FilterSelect
              label="Station scout"
              allLabel="All scouts"
              value={stationScout}
              onChange={setStationScout}
              options={stationScoutOptions}
              format={nameOf}
            />
            <FilterSelect
              label="Station day"
              allLabel="All days"
              value={stationDay}
              onChange={setStationDay}
              options={stationDayOptions}
            />
            <span className="tabular-nums">
              {stationView.stations.length} station{stationView.stations.length === 1 ? "" : "s"}
              {stationView.numbered ? " · numbered in visit order" : ""}
            </span>
          </div>
        ) : null}
        {obs ? (
          <div className="flex flex-wrap items-center gap-2">
            <FilterSelect
              label="Block for patches"
              allLabel="Pick a block"
              value={block ?? ""}
              onChange={(v) => setBlock(v || null)}
              options={blockNames}
            />
            {block ? (
              <span className="tabular-nums">
                {obs.name}: {spread.clusters?.clusters.length ?? 0} patch
                {(spread.clusters?.clusters.length ?? 0) === 1 ? "" : "es"}
                {spread.clusters?.week ? ` · ${spread.clusters.week}` : ""}
              </span>
            ) : null}
            <DrawAreaBar
              draw={draw}
              pending={pendingArea}
              busy={areaBusy}
              disabled={!block}
              defaultTitle={`${obs.name} · area`}
              onSave={saveArea}
              onDiscard={() => setPendingArea(null)}
            />
            {areaError ? (
              <span role="alert" className="text-[var(--sd-data-red)]">
                {areaError}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex-1 min-h-0 px-4 pb-4 md:px-6 md:pb-6">
        <div
          className="relative h-full w-full min-h-0 overflow-hidden rounded-[20px] border border-border shadow-[var(--sd-shadow-1)]"
          aria-busy={first || undefined}
        >
          {farmSettled ? <Map3D onReady={onMapReady} initialBounds={openBounds} /> : null}

          {hoverPin && hoverInfo ? (
            <div
              role="tooltip"
              data-testid="pin-tooltip"
              className="pointer-events-none absolute z-10 w-60 -translate-x-1/2 -translate-y-full rounded-xl border border-border bg-card px-3 py-2 text-xs shadow-[var(--sd-shadow-1)]"
              style={{ left: hoverPin.x, top: hoverPin.y - 10 }}
            >
              <div className="font-medium">
                {hoverInfo.block} · Hexa {hoverInfo.hexa}
              </div>
              {hoverInfo.visits.slice(0, 6).map((v, i) => (
                <div key={i} className="flex justify-between gap-2 text-muted-foreground">
                  <span className="truncate">{nameOf(v.scout)}</span>
                  <span className="tabular-nums">{v.stamp.slice(5, 16)}</span>
                </div>
              ))}
              {hoverInfo.visits.length > 6 ? (
                <div className="text-muted-foreground">and {hoverInfo.visits.length - 6} more visits</div>
              ) : null}
              {hoverInfo.column ? (
                <div className="mt-1 border-t border-border pt-1">
                  {[...hoverInfo.column.byObs.values()]
                    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
                    .map((f) => (
                      <div key={`${f.kind}|${f.name}`} className="flex justify-between gap-2">
                        <span className="truncate">{f.name}</span>
                        <span className="tabular-nums">{f.count}</span>
                      </div>
                    ))}
                </div>
              ) : (
                <div className="mt-1 text-muted-foreground">No matching findings</div>
              )}
            </div>
          ) : null}

          <MapKpiPill>
            {first || !blocks ? (
              <TextSkeleton width="26ch" />
            ) : (
              <>
                {plural(blockCount, "block", "blocks")}
                {treeCount ? ` · ${plural(treeCount, "tree", "trees")}` : ""}
                {hexaTotal ? ` · ${plural(hexaTotal, "hexa", "hexas")} · ${plural(triadTotal, "triangle", "triangles")}` : ""}
                {treeCount || !triadTotal ? ` · ${plural(visited.trees, "visited tree", "visited trees")}` : ""}
                {triadTotal ? ` · ${plural(visited.triads, "visited triangle", "visited triangles")}` : ""}
                {treesPlacing && treeCount > 0 ? " · drawing trees…" : ""}
                {farmLoad ? ` · Loading farm ${farmLoad.done}/${farmLoad.total} blocks` : ""}
              </>
            )}
          </MapKpiPill>

          {/* The view's roster / legend (and any pick-to-outline control)
              docks bottom-right; MapLibre's zoom buttons sit top-right. */}
          <MapPanelDock>
          <MapControlPanel title={view.panelTitle}>
            {view.renderPanel(data, first)}
          </MapControlPanel>

          {view.renderLegend && !selectedMarker ? view.renderLegend(data, first) : null}

          {openStation && showStations ? (
            <MapFloatingCard
              key={openStation.id}
              eyebrow={`Station${openStation.visits > 1 ? ` · ${openStation.visits} visits, latest shown` : ""}`}
              title={`Tree ${openStation.key}`}
              onClose={() => setOpenStationId(null)}
              label={`Station at tree ${openStation.key}`}
              closeLabel="Close station card"
              testId="station-card"
            >
              <StationCardBody station={openStation} scoutName={nameOf(openStation.scout)} color={scoutColors.get(openStation.scout) || "#2BA6E0"} />
            </MapFloatingCard>
          ) : null}

          {selectedMarker && view.markerCard
            ? view.markerCard(selectedMarker, { from: filters.from, to: filters.to }, () =>
                setSelectedMarker(null),
              )
            : null}
          </MapPanelDock>
        </div>
      </div>

    </div>
  );
}
