import { BlockSelect } from "@/components/BlockSelect";
import { FilterSelect } from "@/components/FilterSelect";
import { MapFloatingCard } from "@/components/maps/MapFloatingCard";
import { StationCardBody } from "@/components/scouting/StationCard";
import { captureStamp } from "@/lib/capture-time";
import { parseNames } from "@/lib/places";
import { entryPoint, unitKey, POINT_PREFIX } from "@/lib/unit-key";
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
import { fetchBlockCrops, type BlockCrop } from "@/lib/open-field-api";
import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { ChevronDown, Layers } from "lucide-react";
import { useCropFarms } from "@/hooks/use-crop-farms";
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
import { blockColors } from "../maps/field-layers";
import { useFieldIndex, useFieldLattice } from "../maps/use-field-lattice";
import {
  fetchBlocksGeojson,
  fetchOrchardTreeRows,
  fetchScoutLookup,
  fetchTanksValvesGeojson,
  type GeoJsonFC,
  type OrchardTreePoints,
} from "@/lib/scouting-api";
import { useScoutingSummary } from "@/hooks/use-scouting-summary";
import { BLOCK_MAP_MONTHS, lastMonthsRange } from "@/lib/utils";
import type { AvocadoView, MarkerPoint } from "./tree-map-types";
import { deriveScoutColorMap } from "./derive-scouts";
import { savePin } from "@/lib/spread-api";
import type { Pt } from "@/lib/hull";
import { useDrawArea } from "../maps/use-draw-area";
import { useHouseOverlays } from "../maps/use-house-overlays";
import { DrawAreaBar } from "../maps/DrawAreaBar";
import { areaPinFeatures, draftFeatures, patchFeatures } from "./patch-features";
import { TRAP_FOCUS_ZOOM } from "@/lib/trap-pulse";
import { trapUnitLayers } from "@/lib/trap-units";
import { addTrapMarkers, drawTrapUnits, flyToTrap } from "../maps/trap-layers";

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

/** `crops`: a crop group's selection — the scouting rows of all of them (the
 *  Traps view); `crop` stays the group's lead crop for everything else. */
export function AvocadoTreeMap({
  view,
  crop = "Avocado",
  crops,
}: {
  view: AvocadoView;
  crop?: string;
  crops?: string[];
}) {
  const [filters, setFilters] = useState<MapFilterValue>(() => ({
    crop,
    farm: ALL,
    greenhouse: ALL,
    // Fetched crop-scoped, a week at a time: open on the last quarter, widen with the range.
    ...lastMonthsRange(BLOCK_MAP_MONTHS),
  }));
  // The header picks one farm or several (a JSON list); the field-layer endpoint takes one farm or all.
  const selFarms = useMemo(() => parseNames(filters.farm), [filters.farm]);
  const oneFarm = selFarms.length === 1 ? selFarms[0] : "";
  const ghList = useMemo(() => parseNames(filters.greenhouse), [filters.greenhouse]);
  const scopedGreenhouse = ghList.length === 1 ? ghList[0] : undefined;
  // The Scouting Map asks the server for one row per hexagon / visit point (one request) and only
  // falls back to the raw per-week entries when the farm has orchard trees.
  const summary = useScoutingSummary({
    enabled: !!view.aggregate,
    from: filters.from,
    to: filters.to,
    greenhouse: scopedGreenhouse,
    crop: filters.crop,
  });
  const raw = useScouting({
    from: filters.from,
    to: filters.to,
    greenhouses: ghList.length ? ghList : undefined,
    crop: filters.crop,
    crops,
    enabled: summary.state === "off" || summary.state === "raw",
  });
  const aggregated = summary.state === "aggregated";
  const data = aggregated ? summary.data : raw.data;
  const loading = aggregated ? false : summary.state === "pending" || raw.loading;
  const progress = raw.progress;
  const error = aggregated ? null : raw.error;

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
  const [showBlocks, setShowBlocks] = useState(true);
  const [showTanks, setShowTanks] = useState(false);
  const [showHex, setShowHex] = useState(true);
  const [showRows, setShowRows] = useState(true);
  // Stations (where a scout took a record): on by default on the scouting map.
  // "Top view" levels the map to a plan (pitch 0) so the markers read as a plan.
  const [showStations, setShowStations] = useState(true);
  const [topView, setTopView] = useState(false);
  const [stationScout, setStationScout] = useState("");
  const [stationDay, setStationDay] = useState("");
  const [openStationId, setOpenStationId] = useState<string | null>(null);
  const [scoutNames, setScoutNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (view.showTracks) fetchScoutLookup().then(setScoutNames);
  }, [view.showTracks]);
  const nameOf = (k: string) => scoutNames[k] || k;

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

  // Hexas and triangles: an index first (per block, how many), then the whole farm's lattice in
  // the background (useFieldLattice below), drawn instanced once zoomed in.
  // One farm, or "" (all) when several are picked: the field index and lattice are per farm.
  const farmKey = oneFarm;
  // A single-farm crop is switched to its farm by MapHeader once the farm list is in: until then
  // the farm is not settled and the per-farm geometry waits (no "All farms" fetch first).
  const cropFarms = useCropFarms(filters.crop);
  const farmSettled = filters.farm !== ALL || (!cropFarms.loading && Object.keys(cropFarms.farms).length !== 1);
  const { index: fieldIndex, refresh: refreshFieldIndex } = useFieldIndex(farmKey, farmSettled);

  // Orchard trees can be huge (every tree on every avocado block), so fetch
  // them OFF the critical path — the map paints from blocks/tanks + scouting
  // immediately and the trees stream in when ready, instead of blocking the
  // whole load behind one big request.
  useEffect(() => {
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
  }, [filters.farm]);

  // Build the per-tree color map from scouting entries, per the view.
  // A visit with no triad of its own is tied to the nearest triad by the lattice maths (once the
  // farm's lattice is in), so every located visit colours a triangle.
  const [nearest, setNearest] = useState<Map<string, string>>(new Map());
  const colorData = useMemo(
    () =>
      data && nearest.size
        ? { ...data, entries: data.entries.map((e) => (!e.triad && !e.tree && nearest.has(e.name) ? { ...e, triad: nearest.get(e.name) } : e)) }
        : data,
    [data, nearest],
  );
  const treeColors = useMemo(() => view.deriveColors(colorData), [colorData, view]);
  const blockTones = useMemo(() => blockColors(colorData?.entries ?? [], treeColors), [colorData, treeColors]);
  const pointEntries = useMemo(() => colorData?.entries ?? [], [colorData]);
  const fieldLattice = useFieldLattice({
    mapRef,
    mapReady,
    blocks,
    farmKey,
    index: fieldIndex,
    onStale: refreshFieldIndex,
    colors: treeColors,
    perBlock: blockTones,
    pointEntries,
    showTri: showHex,
    showHexa: showRows,
    unscoutedFill: false,
  });
  useEffect(() => {
    if (!fieldLattice.ready || !data) return;
    const m = new Map<string, string>();
    for (const e of data.entries) {
      if (e.triad || e.tree || !e.block) continue;
      const pt = entryPoint(e);
      const t = pt && fieldLattice.pick(pt[0], pt[1], e.block);
      if (t) m.set(e.name, t);
    }
    setNearest(m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldLattice.ready, data]);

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
    if (b) map.fitBounds(b, { padding: 60, pitch: tiltRef.current, duration: 1000, bearing: 0 });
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
  // What each block is growing, so the picker names the crop beside a pivot's blocks.
  const [blockCrops, setBlockCrops] = useState<Record<string, BlockCrop>>({});
  useEffect(() => {
    if (!blockNames.length) return;
    let alive = true;
    fetchBlockCrops(blockNames)
      .then((r) => alive && setBlockCrops(r || {}))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [blockNames]);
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
  // The 2D/3D switch (Top view) means trees: it shows, and the map tilts, only when the farm has
  // tree-level elements mapped. Flat views (open-field Observations) never tilt either.
  const hasTrees = (treePoints?.names.length ?? 0) > 0;
  const tilt = view.flat || topView || !hasTrees ? 0 : 60;
  const tiltRef = useRef(tilt);
  tiltRef.current = tilt;

  // scout → colour: the same one the trees, tracks and stations use.
  const scoutColors = useMemo(() => deriveScoutColorMap(data), [data]);

  // Stations: one per tree / hexagon / visit point a scout recorded at, per scout-day-block
  // walk. A tree sits at its own position, a hexagon at its centre, a visit point (or a unit
  // with no position) at the entry's GPS.
  const allStations = useMemo<Station[]>(() => {
    if (!view.showTracks || !data?.entries?.length) return [];
    return deriveStations(data.entries, {
      keyOf: (e) => unitKey(e) || null,
      positionOf: (k) => treeCoords.get(k) ?? fieldLattice.centroid(k),
      placeSource: "tree",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.showTracks, data, treeCoords, fieldLattice.ready]);
  const stationView = useMemo(
    // The server summary has no capture times (one latest row per unit): no visit numbers.
    () => stationsInScope(allStations, stationScout, stationDay, !aggregated),
    [allStations, stationScout, stationDay, aggregated],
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
  const tracks = useMemo<GeoJsonFC>(() => {
    const features: GeoJsonFC["features"] = [];
    if (!data?.entries?.length || treeCoords.size === 0) {
      return { type: "FeatureCollection", features };
    }
    const ordered = [...data.entries].sort((a, b) => {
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
          "text-size": 12,
          // OpenFreeMap serves Noto Sans; MapLibre's default stack (Open Sans) is a 404 there.
          "text-font": ["Noto Sans Regular"] as any,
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
    const made = addTrapMarkers(map, markers, (m) => {
      if (drawRef.current.active) return;
      focusMarkerRef.current(m);
    });
    domMarkersRef.current = made;
    setMarkerEpoch((n) => n + 1);
    return () => {
      made.forEach((mk) => mk.remove());
      domMarkersRef.current = new Map();
    };
  }, [markers, mapReady]);

  // Each trap's unit (hexagon, tree, bed) outlined in its catch colour, with the trap number.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !view.trapUnits) return;
    const colors = Object.fromEntries(markers.filter((m) => m.label && m.count > 0).map((m) => [m.label!, m.color]));
    drawTrapUnits(map, trapUnitLayers(view.trapUnits, colors));
  }, [view.trapUnits, markers, mapReady]);

  // Click a marker → fly to it, then the view's card (spec TM3).
  const [selectedMarker, setSelectedMarker] = useState<MarkerPoint | null>(null);
  const focusMarkerRef = useRef<(m: MarkerPoint) => void>(() => {});
  focusMarkerRef.current = (m: MarkerPoint) => {
    const map = mapRef.current;
    if (!map || !view.markerCard) return;
    setSelectedMarker(null);
    // Zoom IN to the trap, never out: current zoom or ~19.
    flyToTrap(map, m, TRAP_FOCUS_ZOOM, () => setSelectedMarker(m));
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
    const flat = topView || view.flat || !hasTrees;
    // 2D: pitch locked at 0 (no tilting by drag, touch or the compass); 3D: free again.
    map.setMaxPitch(flat ? 0 : 85);
    if (flat) {
      map.dragRotate.disable();
      map.touchPitch.disable();
    } else {
      map.dragRotate.enable();
      map.touchPitch.enable();
    }
    map.easeTo({ pitch: flat ? 0 : 60, bearing: 0, duration: 500 });
  }, [topView, mapReady, hasTrees]);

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
  // user can click a block on the map to drill in further.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !blocks) return;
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
          { padding: 80, pitch: tiltRef.current, duration: 1000 },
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
      map.fitBounds(b, { padding: 80, pitch: tiltRef.current, duration: 1000, bearing: 0 });
    }
  }, [selFarms, blocks, mapReady]);

  // Click a block → fly into it.
  const onMapReady = (map: maplibregl.Map) => {
    mapRef.current = map;
    if (tiltRef.current === 0) {
      // 2D: pitch locked at 0 — no tilting by drag, touch or the compass.
      map.setMaxPitch(0);
      map.dragRotate.disable();
      map.touchPitch.disable();
    }
    map.on("load", () => {
      setMapReady(true);
    });
    map.on("click", "blocks-fill", (e) => {
      if (drawRef.current.active) return;
      const f = e.features?.[0];
      if (!f) return;
      const name = (f.properties as Record<string, unknown> | null)?.block;
      if (name) setBlock(String(name));
      const b = geometryBounds((f as any).geometry);
      if (!b) return;
      map.fitBounds(b, {
        padding: 60,
        pitch: tiltRef.current,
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
  const blockCount = blocks?.features.length || 0;
  const scoutedTreeCount = treeColors.size;
  const hexCount = fieldIndex?.triads ?? 0;

  return (
    <div className="flex flex-col h-svh overflow-hidden">
      <MapHeader
        title={view.title}
        subtitle={view.subtitle}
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
                {view.flat || !hasTrees ? null : (
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-muted">
                    <Checkbox
                      checked={topView}
                      onCheckedChange={(v) => setTopView(!!v)}
                    />
                    Top view (2D)
                  </label>
                )}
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
            <BlockSelect
              label="Block for patches"
              placeholder="Pick a block"
              value={block ?? ""}
              onChange={(v) => setBlock(v || null)}
              options={blockNames}
              crops={blockCrops}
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
          <Map3D onReady={onMapReady} initialPitch={tilt} />

          <MapKpiPill>
            {first || !blocks ? (
              <TextSkeleton width="26ch" />
            ) : (
              <>
                {blockCount} blocks
                {treeCount ? ` · ${treeCount} trees` : ""}
                {hexCount ? ` · ${hexCount.toLocaleString()} hexagons` : ""} · {scoutedTreeCount.toLocaleString()} visited
                {treesPlacing && treeCount > 0 ? " · drawing trees…" : ""}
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
              title={stationTitle(openStation.key)}
              onClose={() => setOpenStationId(null)}
              label={`Station ${stationTitle(openStation.key)}`}
              closeLabel="Close station card"
              testId="station-card"
            >
              <StationCardBody station={openStation} scoutName={nameOf(openStation.scout)}
                color={scoutColors.get(openStation.scout) || "#2BA6E0"}
                summary={aggregated}
              />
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

/** A station's heading: the tree, the hexagon, or a bare visit point. */
function stationTitle(key: string): string {
  if (key.startsWith(POINT_PREFIX)) return "Visit point";
  return /Triad/i.test(key) ? key : `Tree ${key}`;
}
