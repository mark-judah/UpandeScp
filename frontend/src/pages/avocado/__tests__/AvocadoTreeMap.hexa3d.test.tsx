/**
 * Hexa 3D on the block scouting map: a farm with Hexas (and no trees) opens tilted on its relief,
 * with pressure columns only where filtered findings are, a pin layer, the 1× / 3× / 5× ground
 * pill, and a flat fallback for unavailable / pending heights; the top view (2D) has none of it.
 * MapLibre, the lattice GPU layer and the pins layer are recording fakes.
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
    removeFeatureState: () => {},
    fitBounds: vi.fn(),
    flyTo: vi.fn(),
    jumpTo: vi.fn(),
    easeTo: vi.fn(),
    getCenter: () => ({ lng: 36.67, lat: 0.04 }),
    getZoom: () => 17,
    getCanvas: () => ({ style: {} }),
    doubleClickZoom: { enable() {}, disable() {} },
  };
  return map;
}
let MAP: any;

const lattice = vi.hoisted(() => ({ relief: [] as Array<[Map<unknown, Float32Array> | null, number]> }));
vi.mock("../../maps/FieldLatticeLayer", () => ({
  LATTICE_LAYER_ID: "fg-lattice",
  FieldLatticeLayer: class {
    id = "fg-lattice";
    setVisible() {}
    addBlocks() {}
    setColor() {}
    repaint() {}
    setRelief(h: Map<unknown, Float32Array> | null, ex: number) {
      lattice.relief.push([h, ex]);
    }
  },
}));
const pins = vi.hoisted(() => ({ data: [] as Array<[unknown[], unknown[]]> }));
vi.mock("../../maps/ScoutPinsLayer", () => ({
  SCOUT_PINS_LAYER_ID: "scout-pins",
  ScoutPinsLayer: class {
    id = "scout-pins";
    setData(p: unknown[], s: unknown[]) {
      pins.data.push([p, s]);
    }
    projectedPins() {
      return [];
    }
  },
}));
const chunkRelief = vi.hoisted(() => vi.fn());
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
  setChunkRelief: chunkRelief,
}));
vi.mock("../../maps/warm-basemap", () => ({ warmBasemapTiles: () => {} }));
vi.mock("../../maps/use-house-overlays", () => ({ useHouseOverlays: () => ({ clusters: null, pins: [], reloadPins() {} }) }));
vi.mock("maplibre-gl", () => ({ default: { Marker: class {}, Popup: class {} } }));
vi.mock("@/components/Map3D", () => ({
  Map3D: ({ onReady }: { onReady: (m: any) => void }) => {
    useEffect(() => onReady(MAP), [onReady]);
    return <div data-testid="map3d" />;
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
const fetchHexaHeights = vi.hoisted(() => vi.fn());
vi.mock("@/lib/field-geo", async (orig) => ({
  ...(await orig<any>()),
  fetchFieldIndex: vi.fn(() => Promise.resolve({ version: "v1", counts: { B: [5, 2] }, triads: 5, hexas: 2 })),
  loadLatticeBlocks: vi.fn(() => Promise.resolve(new Map([["B", BLOCK_B]]))),
  fetchHexaHeights,
}));

import { AvocadoTreeMap } from "../AvocadoTreeMap";
import { HEIGHTS_RETRY_MS } from "../hexa-3d";

const VIEW = { title: "Scouting Map", subtitle: "", panelTitle: "Scouts", deriveColors: () => new Map(), renderPanel: () => null, showTracks: true };
const lastRelief = () => lattice.relief.at(-1);

async function renderMap() {
  render(<AvocadoTreeMap view={VIEW as never} crop="Coffee" />);
  await waitFor(() => expect(pins.data.length).toBeGreaterThan(0));
}

beforeEach(() => {
  MAP = fakeMap();
  lattice.relief.length = 0;
  pins.data.length = 0;
  chunkRelief.mockReset();
  fetchHexaHeights.mockReset().mockResolvedValue({ version: "v1", base_m: 1900, blocks: { B: { "7": 2, "9": 4 } }, unavailable: [] });
});

describe("hexa 3D on the block scouting map", () => {
  it("opens tilted on the relief at ×1 (each block from its own lowest hexa), columns only where filtered findings are, pins on every walked hexa", async () => {
    await renderMap();
    expect(fetchHexaHeights).toHaveBeenCalledWith("Endebess");
    await waitFor(() => expect(lastRelief()?.[0]).not.toBeNull());
    const [h, ex] = lastRelief()!;
    expect(ex).toBe(1);
    // the server's farm-relative 2 / 4 m become block-relative 0 / 2 m: the block's lowest hexa is on the map
    expect([...[...h!.values()][0]]).toEqual([0, 0, 2, 2]);
    expect(chunkRelief).toHaveBeenLastCalledWith(MAP, 1, expect.any(Number));
    expect(MAP.layers.get("hexa-columns")?.type).toBe("fill-extrusion");
    const cols = MAP.sources.get("hexa-columns").data.features;
    expect(cols.map((f: any) => f.properties.key)).toEqual(["B|7"]);
    expect(cols[0].properties.base).toBe(0); // the block's lowest hexa: on the map
    expect(cols[0].properties.top).toBeCloseTo(4); // + 2·√4
    const [p, s] = pins.data.at(-1)! as [Array<{ key: string; topM: number }>, Array<{ keys: string[] }>];
    expect(p.map((x) => [x.key, x.topM])).toEqual([["B|7", 4], ["B|9", 2]]); // hexa 9: pin on its ground (2 m × 1)
    expect(s).toEqual([expect.objectContaining({ keys: ["B|7", "B|9"] })]);
    expect(MAP.layers.has("scout-pins")).toBe(true);
    expect(screen.getByText("Column height: findings (√ scale)")).toBeInTheDocument();
  });

  it("offers 1× / 3× / 5× ground and re-lifts at the one picked", async () => {
    const user = userEvent.setup();
    await renderMap();
    const pill = screen.getByRole("combobox", { name: "Ground exaggeration" });
    expect(pill).toHaveTextContent("Ground ×1");
    await user.click(pill);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Ground ×1", "Ground ×3", "Ground ×5"]);
    await user.click(screen.getByRole("option", { name: "Ground ×5" }));
    await waitFor(() => expect(lastRelief()?.[1]).toBe(5));
    expect(pins.data.at(-1)![0]).toEqual(expect.arrayContaining([expect.objectContaining({ key: "B|9", topM: 10 })])); // 2 m × 5
  });

  it("an unavailable block is drawn flat and named", async () => {
    fetchHexaHeights.mockResolvedValue({ version: "v1", base_m: 1900, blocks: {}, unavailable: ["B"] });
    await renderMap();
    expect(await screen.findByText(/Ground height unavailable: B/)).toBeInTheDocument();
    expect(lattice.relief.every(([h]) => h === null)).toBe(true);
    expect(pins.data.at(-1)![0]).toEqual(expect.arrayContaining([expect.objectContaining({ key: "B|9", topM: 0 })]));
  });

  it("pending heights: flat meanwhile, asked again later", async () => {
    fetchHexaHeights.mockResolvedValue({ version: "v1", pending: true, blocks: {}, unavailable: [] });
    const timers: Array<[Fn, number]> = [];
    const real = window.setTimeout;
    const spy = vi.spyOn(window, "setTimeout").mockImplementation(((fn: Fn, ms?: number, ...a: unknown[]) => {
      if (ms === HEIGHTS_RETRY_MS) {
        timers.push([fn, ms]);
        return 0;
      }
      return real(fn, ms, ...a);
    }) as never);
    try {
      await renderMap();
      expect(await screen.findByText(/being worked out/)).toBeInTheDocument();
      expect(lattice.relief.every(([h]) => h === null)).toBe(true);
      await waitFor(() => expect(timers.length).toBe(1));
      fetchHexaHeights.mockResolvedValue({ version: "v1", base_m: 1900, blocks: { B: { "7": 2, "9": 4 } }, unavailable: [] });
      await act(async () => timers[0][0]());
      expect(fetchHexaHeights).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(lastRelief()?.[0]).not.toBeNull());
    } finally {
      spy.mockRestore();
    }
  });

  it("the top view (2D) is unchanged: no relief, no columns, no pins layer", async () => {
    const user = userEvent.setup();
    await renderMap();
    await user.click(screen.getByRole("button", { name: /Layers/ }));
    await user.click(screen.getByRole("checkbox", { name: /Top view/ }));
    await waitFor(() => expect(lastRelief()?.[0]).toBeNull());
    expect(chunkRelief).toHaveBeenLastCalledWith(MAP, null, expect.any(Number));
    expect(MAP.layers.has("hexa-columns")).toBe(false);
    expect(MAP.layers.has("scout-pins")).toBe(false);
    expect(screen.queryByText("Column height: findings (√ scale)")).toBeNull();
  });
});
