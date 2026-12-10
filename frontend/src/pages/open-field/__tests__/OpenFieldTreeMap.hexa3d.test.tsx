/**
 * Hexa 3D on the block scouting map: a farm with Hexas (and no trees) opens tilted with its ground
 * as one procedurally-textured mesh per block on a farm apron (BlockSurfaceLayer), draped on the
 * farm's DEM itself — MapLibre's 3D terrain stays OFF — the scouted triads coloured on it in their scout's clay tint,
 * a pin on each station and the path between them in capture order, and a flat fallback when the
 * DEM cannot be fetched; the top view (2D) eases the relief flat. MapLibre, the surface and the
 * pins layer are recording fakes.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";

Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  setPointerCapture: () => {},
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});
(URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:x";
(URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};

type Fn = (...a: any[]) => void;
function fakeMap() {
  const handlers: Record<string, Fn[]> = {};
  const sources = new Map<string, any>();
  const layers = new Map<string, any>();
  const map: any = {
    handlers,
    sources,
    layers,
    on: (ev: string, a: any, b?: any) => {
      const key = typeof a === "string" ? `${ev}:${a}` : ev;
      (handlers[key] ||= []).push(typeof a === "function" ? a : b);
    },
    once: (_ev: string, fn: Fn) => fn(),
    off: () => {},
    isStyleLoaded: () => true,
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, spec: any) => sources.set(id, { spec, data: spec.data, setData(d: any) { this.data = d; } }),
    removeSource: (id: string) => sources.delete(id),
    getLayer: (id: string) => layers.get(id),
    addLayer: (l: any) => layers.set(l.id, l),
    removeLayer: (id: string) => layers.delete(id),
    moveLayer: () => {},
    getStyle: () => ({ layers: [...layers.values()], sources: Object.fromEntries(sources) }),
    setLayoutProperty: () => {},
    setPaintProperty: () => {},
    setFilter: () => {},
    setFeatureState: () => {},
    maxBounds: null as unknown,
    minZoom: null as unknown,
    setMaxBounds(b: unknown) {
      map.maxBounds = b;
    },
    setMinZoom(z: unknown) {
      map.minZoom = z;
    },
    terrain: null as unknown,
    setTerrain(t: unknown) {
      map.terrain = t;
      map.terrainCalls.push(t);
    },
    getTerrain: () => map.terrain,
    terrainCalls: [] as unknown[],
    removeFeatureState: () => {},
    fitBounds: vi.fn(),
    flyTo: vi.fn(),
    jumpTo: vi.fn(),
    easeTo: vi.fn(),
    triggerRepaint: () => {},
    getBearing: () => 0,
    getPitch: () => 60,
    getCenter: () => ({ lng: 36.67, lat: 0.04 }),
    getZoom: () => 17,
    getCanvas: () => ({ style: {}, clientWidth: 1200, clientHeight: 700 }),
    doubleClickZoom: { enable() {}, disable() {} },
  };
  return map;
}
let MAP: any;

const lattice = vi.hoisted(() => ({ relief: [] as Array<[unknown, number]> }));
vi.mock("../../maps/FieldLatticeLayer", () => ({
  LATTICE_LAYER_ID: "fg-lattice",
  FieldLatticeLayer: class {
    id = "fg-lattice";
    setVisible() {}
    addBlocks() {}
    setColor() {}
    repaint() {}
    setTerrain(dem: unknown, ex: number) {
      lattice.relief.push([dem, ex]);
    }
  },
}));
const pins = vi.hoisted(() => ({ data: [] as Array<[unknown[], unknown[]]>, visible: [] as boolean[], pulse: [] as boolean[] }));
vi.mock("../../maps/ScoutPinsLayer", () => ({
  SCOUT_PINS_LAYER_ID: "scout-pins",
  ScoutPinsLayer: class {
    id = "scout-pins";
    setData(p: unknown[], s: unknown[]) {
      pins.data.push([p, s]);
    }
    setVisible(on: boolean) {
      pins.visible.push(on);
    }
    setMover(on: boolean) {
      pins.pulse.push(on);
    }
    setRelief(k: number) {
      relief.pins.push(k);
    }
    projectedPins() {
      return [];
    }
  },
}));
const relief = vi.hoisted(() => ({ tri: [] as number[], pins: [] as number[] }));
const surf = vi.hoisted(() => ({
  terrain: [] as Array<[unknown, number]>,
  fine: [] as Array<Map<string, string>>,
  coarse: [] as Array<Map<string, string>>,
  blocks: [] as string[],
  visible: [] as Array<{ tri: boolean; hexa: boolean }>,
}));
vi.mock("../../maps/BlockSurfaceLayer", () => ({
  BLOCK_SURFACE_LAYER_ID: "fg-block-surface",
  APRON_MARGIN_M: 1200,
  surfaceBase: (d: { data: Float32Array }) => d.data[0],
  BlockSurfaceLayer: class {
    id = "fg-block-surface";
    addBlocks(items: Array<{ held: { name: string } }>) {
      for (const i of items) surf.blocks.push(i.held.name);
    }
    setColors(f: Map<string, string>, c: Map<string, string>) {
      surf.fine.push(f);
      surf.coarse.push(c);
    }
    setVisible(v: { tri: boolean; hexa: boolean }) {
      surf.visible.push(v);
    }
    setTerrain(dem: unknown, ex: number) {
      surf.terrain.push([dem, ex]);
    }
    surfaceAt() {
      return null;
    }
  },
}));
const tri3 = vi.hoisted(() => ({
  data: [] as Array<Array<{ key: string; ring: [number, number][]; raiseM: number; scout: string }>>,
  visible: [] as boolean[],
  color: [] as string[],
  exact: [] as boolean[],
  terrain: [] as Array<[unknown, number]>,
}));
vi.mock("../../maps/ScoutedTriadsLayer", async (orig) => ({
  triadColors: (await orig<any>()).triadColors,
  SCOUTED_TRIADS_LAYER_ID: "scouted-triads-3d",
  ScoutedTriadsLayer: class {
    id = "scouted-triads-3d";
    setData(items: (typeof tri3.data)[number]) {
      tri3.data.push(items);
    }
    setVisible(on: boolean) {
      tri3.visible.push(on);
    }
    setColor(c: string) {
      tri3.color.push(c);
    }
    setScoutColors(fn: (sc: string) => string) {
      tri3.color.push(fn("E1"));
    }
    setHighlight() {}
    setExactColors(on: boolean) {
      tri3.exact.push(on);
    }
    setRelief(k: number) {
      relief.tri.push(k);
    }
    setTerrain(dem: unknown, ex: number) {
      tri3.terrain.push([dem, ex]);
    }
    pick() {
      return null;
    }
  },
}));
vi.mock("../../maps/field-layers", async (orig) => ({
  ...(await orig<any>()),
  addFieldLayers: () => {},
  addFieldChunk: () => {},
  setFieldTriBlocks: () => {},
  setFieldTriZoom: () => {},
  setFieldVisibility: () => {},
  setChunkVisibility: () => {},
  removeFieldChunks: () => {},
  paintLatticeColors: () => {},
  paintFieldColors: () => {},
}));
vi.mock("../../maps/warm-basemap", () => ({ warmBasemapTiles: () => {} }));
vi.mock("../../maps/use-house-overlays", () => ({ useHouseOverlays: () => ({ clusters: null, pins: [], reloadPins() {} }) }));
vi.mock("maplibre-gl", () => ({ default: { Marker: class {}, Popup: class {} } }));
vi.mock("@/components/Map3D", () => ({
  Map3D: ({ onReady, view3d, onView3dChange }: { onReady: (m: any) => void; view3d?: boolean; onView3dChange?: (v: boolean) => void }) => {
    useEffect(() => onReady(MAP), [onReady]);
    return (
      <div data-testid="map3d">
        <button type="button" onClick={() => onView3dChange?.(!view3d)}>
          {view3d ? "Switch to top view (2D)" : "Switch to tilted view (3D)"}
        </button>
      </div>
    );
  },
}));
vi.mock("../../maps/MapHeader", async (orig) => ({
  ...(await orig<any>()),
  MapHeader: ({ rightSlot, value, onChange }: any) => {
    useEffect(() => {
      if (value.farm === "__all__" || value.farm === "") onChange({ ...value, farm: "Endebess" });
    }, [value, onChange]);
    return <header>{rightSlot}</header>;
  },
}));
vi.mock("@/hooks/use-crop-farms", () => ({ useCropFarms: () => ({ farms: { Endebess: ["B"] }, loading: false }) }));

const entry = (n: number, triad: string, time: string, thrips: number) => ({
  name: `SE-${n}`,
  triad,
  block: "B",
  date_of_capture: "2026-11-20",
  time_of_capture: time,
  scouts_name: "E1",
  pests_scouting_entry: thrips ? [{ pest: "Thrips", count: thrips }] : [],
  diseases_scouting_entry: [],
  trap_scouting_entry: [],
});
const DATA = {
  entries: [entry(1, "B - Hexa 7 - Triad 1", "08:00:00", 4), entry(2, "B - Hexa 9 - Triad 5", "08:05:00", 0)],
};
vi.mock("@/hooks/use-scouting", () => ({ useScouting: () => ({ data: DATA, loading: false, progress: 100, error: null }) }));
vi.mock("@/lib/scouting-api", () => ({
  fetchBlocksGeojson: vi.fn(() =>
    Promise.resolve({
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [[[36.67, 0.04], [36.671, 0.04], [36.671, 0.041], [36.67, 0.04]]] }, properties: { block: "B", farm: "Endebess" } }],
    }),
  ),
  fetchTanksValvesGeojson: vi.fn(() => Promise.resolve({ type: "FeatureCollection", features: [] })),
  fetchOrchardTreeRows: vi.fn(() => Promise.resolve({ names: [], coords: [] })),
  fetchScoutLookup: vi.fn(() => Promise.resolve({})),
  farmsBoundsSync: () => [[36.67, 0.04], [36.671, 0.041]],
}));

const R = 6378137;
const X0 = ((36.67 * Math.PI) / 180) * R;
const Y0 = Math.log(Math.tan(Math.PI / 4 + (0.04 * Math.PI) / 360)) * R;
const BLOCK_B = {
  side: 5,
  aff: [1, 0, X0, 0, 1, Y0],
  h: [0, 0, 63 | (0b000101 << 6), 0, 1, 63 | (0b110000 << 6)],
  e: [[0, 2, [0, 0, 400, 100, 300, 300]]],
  x: [],
  no: [7, 9],
};
vi.mock("@/lib/field-geo", async (orig) => ({
  ...(await orig<any>()),
  fetchFieldIndex: vi.fn(() => Promise.resolve({ version: "v1", counts: { B: [5, 2] }, triads: 5, hexas: 2 })),
  loadLatticeBlocks: vi.fn(() => Promise.resolve(new Map([["B", BLOCK_B]]))),
}));
// a flat 1900 m DEM: every hexa's ground is 1900 m (× exaggeration)
const DEM = { z: 15, x0: 0, y0: 0, w: 1, h: 1, data: new Float32Array([1900]) };
const loadFarmDem = vi.hoisted(() => vi.fn());
vi.mock("@/lib/farm-dem", async (orig) => ({ ...(await orig<any>()), loadFarmDem, sampleDem: () => 1900 }));

import { OpenFieldTreeMap } from "../OpenFieldTreeMap";

const VIEW = {
  title: "Scouting Map",
  subtitle: "",
  panelTitle: "Scouts",
  deriveColors: () => new Map(),
  // a roster of one scout whose row toggles the pick, like the real Scouts legend
  renderPanel: (_d: unknown, _l: unknown, scout?: { selectedScout: string; onSelectScout: (k: string) => void }) => (
    <button type="button" onClick={() => scout?.onSelectScout("E1")}>
      scout E1 {scout?.selectedScout === "E1" ? "(picked)" : ""}
    </button>
  ),
  showTracks: true,
};

async function renderMap() {
  render(<OpenFieldTreeMap view={VIEW as never} crop="Coffee" />);
  await waitFor(() => expect(pins.data.length).toBeGreaterThan(0));
}

beforeEach(() => {
  MAP = fakeMap();
  lattice.relief.length = 0;
  pins.data.length = 0;
  pins.visible.length = 0;
  pins.pulse.length = 0;
  tri3.data.length = 0;
  tri3.visible.length = 0;
  tri3.color.length = 0;
  tri3.exact.length = 0;
  tri3.terrain.length = 0;
  relief.tri.length = 0;
  relief.pins.length = 0;
  surf.terrain.length = 0;
  surf.fine.length = 0;
  surf.coarse.length = 0;
  surf.blocks.length = 0;
  surf.visible.length = 0;
  try {
    window.localStorage.clear();
  } catch {
    /* none */
  }
  loadFarmDem.mockReset().mockResolvedValue(DEM);
});

describe("hexa 3D on the block scouting map", () => {
  it("opens tilted on MapLibre's own flat map (no terrain): the grid and the scouted triads lie flat on it in the scout's tint", async () => {
    await renderMap();
    expect(loadFarmDem).toHaveBeenCalledWith([36.67, 0.04, 36.671, 0.041]); // the farm's blocks
    // flat: no MapLibre terrain, the lattice and the scouted area are not draped on any heights
    await waitFor(() => expect(tri3.data.length).toBeGreaterThan(0));
    expect(MAP.terrain).toBeNull();
    expect(lattice.relief.every(([d]) => d === null)).toBe(true);
    expect(tri3.terrain.every(([d]) => d === null)).toBe(true);
    // the 3D ground (branch feat/hexa-3d-ground) is not used here
    expect(MAP.layers.has("fg-block-surface")).toBe(false);
    expect(MAP.layers.has("scouted-triads-3d")).toBe(true);
    const area = tri3.data.at(-1)!;
    // "Station only" coverage: the two stations (as triads, plus their whole hexas out of focus), all E1's
    expect(area.map((t) => t.key)).toEqual(expect.arrayContaining(["B - Hexa 7 - Triad 1", "B - Hexa 9 - Triad 5"]));
    for (const t of area) expect([t.raiseM, t.ring.length, t.scout]).toEqual([0, 3, "E1"]);
    expect(tri3.color.at(-1)).not.toBe("#C8553D"); // the scout's own colour
    expect(tri3.visible.at(-1)).toBe(true);
  });

  it("the Scouting map keeps scout colours and strings (no paint view option)", async () => {
    await renderMap();
    await waitFor(() => expect(tri3.data.length).toBeGreaterThan(0));
    expect(tri3.exact.every((x) => x === false)).toBe(true);
    const [, s] = pins.data.at(-1)! as [unknown, unknown[]];
    expect(s.length).toBe(1);
  });

  it("a triadPaint view colours each scouted triad by its finding, spills lighter onto neighbours, and hides strings", async () => {
    const RED = "#dc2626";
    const view = {
      ...VIEW,
      showTracks: false,
      showStrings: false,
      triadPaint: {
        derive: () => new Map([["B - Hexa 7 - Triad 1", { color: RED, rank: 1 }]]),
        neutral: "#7c8b6a",
        spreadM: 5,
      },
    };
    render(<OpenFieldTreeMap view={view as never} crop="Coffee" />);
    await waitFor(() => expect(tri3.data.length).toBeGreaterThan(0));
    expect(tri3.exact.at(-1)).toBe(true);
    const area = tri3.data.at(-1)!;
    const by = new Map(area.map((t) => [t.key, t.scout]));
    expect(by.get("B - Hexa 7 - Triad 1")).toBe(RED); // the triad stood on: the finding's own colour
    expect(by.get("B - Hexa 9 - Triad 5")).toBe("#7c8b6a"); // a clean station: quiet neutral
    // the triads around the red one are a lighter red
    const neighbours = area.filter((t) => t.key !== "B - Hexa 7 - Triad 1" && t.scout !== "#7c8b6a");
    expect(neighbours.length).toBeGreaterThan(0);
    for (const t of neighbours) expect(t.scout).not.toBe(RED);
    // strings hidden, pins stay
    const [p, s] = pins.data.at(-1)! as [unknown[], unknown[]];
    expect(p.length).toBe(2);
    expect(s).toEqual([]);
  });

  it("has none of the old widgets: no scout/day/ground dropdowns, no explanatory text, no Unscouted, no station dots", async () => {
    await renderMap();
    for (const name of ["Ground exaggeration", "Station scout", "Station day"]) expect(screen.queryByRole("combobox", { name })).toBeNull();
    expect(screen.queryByText(/All scouts|All days|Ground ×|Unscouted|Raised: scouted|Station \(a record|stations ·/)).toBeNull();
    expect(MAP.layers.has("stations-dots")).toBe(false);
    expect(MAP.layers.has("hexa-columns")).toBe(false);
  });

  it("the top chip shows two plain numbers and no internal jargon", async () => {
    await renderMap();
    // coverage "Triad only" by default: the 2 station cells of the 5 mapped; 2 stations
    await waitFor(() => expect(screen.getByText(/Area visited: 40%/)).toBeInTheDocument());
    expect(screen.getByText(/Stations covered: 2/)).toBeInTheDocument();
    expect(screen.queryByText(/triad|triangle|hexa/i)).toBeNull();
  });

  it("no Dev panel: the scouted area and pins (with their strings) show, the moving marker is off", async () => {
    await renderMap();
    await waitFor(() => expect(pins.data.length).toBeGreaterThan(0));
    expect(screen.queryByTestId("dev-switches")).toBeNull();
    expect(screen.queryByRole("button", { name: "Moving marker" })).toBeNull();
    expect(pins.visible.at(-1)).toBe(true);
    expect(pins.pulse.at(-1)).toBe(false);
    expect(tri3.visible.at(-1)).toBe(true);
    const [p, s] = pins.data.at(-1)! as [Array<{ key: string; topM: number }>, Array<{ keys: string[] }>];
    // flat map: pins stand on it, 0.75 m tall
    expect(p.map((x) => [x.key, x.topM])).toEqual([["B - Hexa 7 - Triad 1", 0.75], ["B - Hexa 9 - Triad 5", 0.75]]);
    expect(s).toEqual([expect.objectContaining({ keys: ["B - Hexa 7 - Triad 1", "B - Hexa 9 - Triad 5"] })]);
    expect(MAP.terrain).toBeNull();
  });

  it("clicking a scout in the Scouts legend narrows the raised triads to theirs; clicking again clears", async () => {
    const user = userEvent.setup();
    await renderMap();
    const raised = () => tri3.data.at(-1)!.length;
    const before = raised();
    await user.click(screen.getByRole("button", { name: /scout E1/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /\(picked\)/ })).toBeInTheDocument());
    expect(raised()).toBe(before); // E1 scouted both
    // the picked scout's path and moving marker show although the marker's dev switch is off; the camera eases 800 ms
    expect(pins.visible.at(-1)).toBe(true);
    expect(pins.pulse.at(-1)).toBe(true);
    const fit = MAP.fitBounds.mock.calls.at(-1)!;
    expect(fit[1].duration).toBe(800);
    await user.click(screen.getByRole("button", { name: /scout E1/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /\(picked\)/ })).toBeNull());
    expect(pins.pulse.at(-1)).toBe(false); // the moving marker is off again
    await waitFor(() => expect(MAP.fitBounds.mock.calls.at(-1)![1].duration).toBe(800)); // back to the farm
  });

  it("navigation stays within 2 km of the farm's blocks; the farm is fitted with a jump, not a flight", async () => {
    await renderMap();
    await waitFor(() => expect(MAP.maxBounds).not.toBeNull());
    const [[w, s], [e, n]] = MAP.maxBounds as [[number, number], [number, number]];
    const kmLng = (d: number) => d * 111.32 * Math.cos((0.0405 * Math.PI) / 180);
    expect(kmLng(36.67 - w)).toBeCloseTo(2, 1);
    expect(kmLng(e - 36.671)).toBeCloseTo(2, 1);
    expect((0.04 - s) * 111.32).toBeCloseTo(2, 1);
    expect((n - 0.041) * 111.32).toBeCloseTo(2, 1);
    expect(MAP.minZoom).toBeGreaterThan(10);
    expect(MAP.fitBounds).toHaveBeenCalled();
    for (const c of MAP.fitBounds.mock.calls) expect(c[1].duration).toBe(0);
    expect(MAP.flyTo).not.toHaveBeenCalled();
  });

  it("no elevation tiles: drawn flat, no terrain", async () => {
    loadFarmDem.mockResolvedValue(null);
    await renderMap();
    await waitFor(() => expect(loadFarmDem).toHaveBeenCalled());
    expect(MAP.terrain).toBeNull();
    expect(screen.queryByText(/Ground height unavailable/)).toBeNull();
  });

  it("the top view (2D) levels the map and back: the same layers throughout, never MapLibre terrain", async () => {
    const user = userEvent.setup();
    await renderMap();
    await waitFor(() => expect(MAP.layers.has("scout-pins")).toBe(true));
    const triLayer = MAP.layers.get("scouted-triads-3d");
    await user.click(screen.getByRole("button", { name: /top view \(2D\)/ }));
    await waitFor(() => expect(relief.pins.at(-1)).toBe(0), { timeout: 3000 });
    expect(MAP.terrain).toBeNull();
    expect(MAP.jumpTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 0 }));
    // the pins and their strings stay (laid flat on the map), on the same stations
    expect(MAP.layers.has("scout-pins")).toBe(true);
    expect((pins.data.at(-1)![1] as Array<{ keys: string[] }>)[0].keys).toEqual(["B - Hexa 7 - Triad 1", "B - Hexa 9 - Triad 5"]);
    await user.click(screen.getByRole("button", { name: /tilted view \(3D\)/ }));
    await waitFor(() => expect(relief.pins.at(-1)).toBe(1), { timeout: 3000 });
    expect(MAP.terrain).toBeNull();
    expect(MAP.layers.get("scouted-triads-3d")).toBe(triLayer); // the same layer throughout
    expect(MAP.jumpTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 60 }));
  });
});
