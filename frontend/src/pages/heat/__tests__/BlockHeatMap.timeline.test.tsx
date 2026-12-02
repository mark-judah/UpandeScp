/**
 * Block heat map page: the farm's blocks raised and coloured by pressure (one GeoJSON source),
 * ranked in a list; opening a block (click or keyboard) hides the rest of the farm and shows the
 * block alone as a terrain, pest-selective, with the four views; Back and Esc return. MapLibre's
 * map and the three.js terrain are recording fakes.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";

Object.assign(Element.prototype, { scrollIntoView: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {} });

type Fn = (...a: any[]) => void;
function fakeMap() {
  const handlers: Record<string, Fn[]> = {};
  const sources = new Map<string, any>();
  const layers = new Map<string, any>();
  const filters = new Map<string, unknown>();
  return {
    handlers,
    sources,
    layers,
    filters,
    on: (ev: string, a: any, b?: any) => {
      const key = typeof a === "string" ? `${ev}:${a}` : ev;
      (handlers[key] ||= []).push(typeof a === "function" ? a : b);
    },
    once: (_ev: string, fn: Fn) => fn(),
    off: (ev: string, a: any, b?: any) => {
      const key = typeof a === "string" ? `${ev}:${a}` : ev;
      const fn = typeof a === "function" ? a : b;
      handlers[key] = (handlers[key] || []).filter((h) => h !== fn);
    },
    center: { lng: 35.0005, lat: 1.0005 },
    getCenter() {
      return this.center;
    },
    setCenter: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    jumps: [] as any[],
    isStyleLoaded: () => true,
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, spec: any) => sources.set(id, { spec, data: spec.data, setData(d: any) { this.data = d; } }),
    getLayer: (id: string) => layers.get(id),
    addLayer: (l: any) => layers.set(l.id, l),
    setFilter: (id: string, f: unknown) => filters.set(id, f),
    fitBounds: vi.fn(),
    easeTo: vi.fn(),
    cameraForBounds: vi.fn(() => ({ center: [35, 1], zoom: 17 })),
    setMaxPitch: vi.fn(),
    paints: new Map<string, unknown>(),
    setPaintProperty(id: string, prop: string, v: unknown) {
      this.paints.set(`${id}:${prop}`, v);
    },
    layouts: new Map<string, unknown>(),
    setLayoutProperty(id: string, prop: string, v: unknown) {
      this.layouts.set(`${id}:${prop}`, v);
    },
    setFeatureState: vi.fn(),
    getContainer: () => ({ clientWidth: 1200 }),
    getZoom: () => 16,
    getBearing: () => 0,
    getPitch: () => 45,
    getPadding: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    jumpTo: vi.fn(),
    getCanvas: () => ({ style: {} }),
  };
}
let MAP: ReturnType<typeof fakeMap>;

vi.mock("maplibre-gl", () => ({ default: {} }));
vi.mock("@/components/Map3D", () => ({
  Map3D: ({ onReady, hide3dToggle, onZoom }: { onReady: (m: any) => void; hide3dToggle?: boolean; onZoom?: (d: 1 | -1) => void }) => {
    useEffect(() => onReady(MAP), [onReady]);
    return (
      <div data-testid="map3d" data-hide3d={String(!!hide3dToggle)}>
        <button type="button" data-testid="zoom-in" onClick={() => (onZoom ? onZoom(1) : MAP.zoomIn?.())} />
        <button type="button" data-testid="zoom-out" onClick={() => (onZoom ? onZoom(-1) : MAP.zoomOut?.())} />
      </div>
    );
  },
}));
const terrain = vi.hoisted(() => ({
  models: [] as any[],
  axis: [] as unknown[],
  views: [] as Array<{ view: string; ms: number }>,
  shown: [] as any[],
  hidden: 0,
  limits: [] as any[],
  frames: [] as any[],
  zoom: [] as number[],
  blendOut: 0,
  flattened: 0,
  leave: null as null | (() => void),
}));
// the open block is its own three.js orbit view on a canvas over the map: a recording fake takes its place
vi.mock("../block-orbit", () => ({
  fitView: () => ({ dist: 100, off: { x: 0, y: 0 }, minDist: 25, maxDist: 300 }),
  BlockOrbit: class {
    ok = true;
    onHover: unknown = null;
    set onLeaveOrtho(f: (() => void) | null) {
      terrain.leave = f;
    }
    hasModel = false;
    isVisible = false;
    distance = 100;
    box = { L: 100, size: { x: 100, y: 40, z: 100 }, center: { x: 0, y: 10, z: 0 } };
    setFrame(f: any) {
      terrain.frames.push(f);
    }
    setModel(m: any) {
      this.hasModel = true;
      terrain.models.push(m);
    }
    setAxis(side: unknown) {
      terrain.axis.push(side);
    }
    show(pose: any) {
      this.isVisible = true;
      terrain.shown.push(pose);
    }
    hide() {
      this.isVisible = false;
      terrain.hidden++;
    }
    mapPose() {
      return { center: [35.0005, 1.0005], zoom: 18, bearing: 20, pitch: 50, padding: { top: 30, bottom: 0, left: 0, right: 0 } };
    }
    setView(view: string, _fit: unknown, ms: number) {
      terrain.views.push({ view, ms });
    }
    setLimits(l: unknown) {
      terrain.limits.push(l);
    }
    blendOut() {
      terrain.blendOut++;
    }
    zoomBy(f: number) {
      terrain.zoom.push(f);
    }
    flatten(done?: () => void) {
      terrain.flattened++;
      done?.();
    }
    dispose() {}
  },
}));
vi.mock("../../maps/MapHeader", async (orig) => ({
  ...(await orig<any>()),
  MapHeader: ({ rightSlot, value, onChange }: any) => {
    useEffect(() => {
      if (value.farm === "__all__") onChange({ ...value, farm: "Endebess" });
    }, [value, onChange]);
    return <header>{rightSlot}</header>;
  },
}));
vi.mock("@/lib/observation-colors", () => ({
  useObservationColors: () => ({ map: {}, pest: () => "#3366cc", disease: () => "#8b5cf6" }),
}));
vi.mock("@/lib/field-geo", async (orig) => ({ ...(await orig<any>()), fetchLatticeBlocks: vi.fn(() => Promise.resolve({})) }));
vi.mock("@/hooks/use-crop-farms", () => ({ useCropFarms: () => ({ farms: { Endebess: [] }, loading: false }) }));

// one 100 m block near (35, 1)
const D = 100 / 111_320;
const BLOCKS = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [[[35, 1], [35 + D, 1], [35 + D, 1 + D], [35, 1 + D], [35, 1]]] },
      properties: { block: "A1 - KL", block_label: "A1", farm: "Endebess" },
    },
    {
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [[[35 + 2 * D, 1], [35 + 3 * D, 1], [35 + 3 * D, 1 + D], [35 + 2 * D, 1 + D], [35 + 2 * D, 1]]] },
      properties: { block: "B2 - KL", block_label: "B2", farm: "Endebess" },
    },
  ],
};
const ago = (days: number) => {
  const d = new Date(Date.now() - days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
let n = 0;
const visit = (days: number, fx: number, fy: number, count: number, block = "A1 - KL", x0 = 0) => ({
  name: `SE-${n++}`,
  block,
  date_of_capture: ago(days),
  longitude: 35 + x0 + fx * D,
  latitude: 1 + fy * D,
  pests_scouting_entry: [{ pest: "Antestia", count }],
  diseases_scouting_entry: [],
  trap_scouting_entry: [],
});
// three scouted weeks (a week apart or more): quiet, a peak, then middling
// B2 was scouted in only two of those weeks (the first and the last)
const DATA = {
  entries: [
    visit(26, 0.2, 0.2, 1), visit(13, 0.8, 0.8, 9), visit(5, 0.5, 0.5, 2),
    visit(26, 0.3, 0.3, 1, "B2 - KL", 2 * D), visit(5, 0.6, 0.6, 1, "B2 - KL", 2 * D),
  ],
};
vi.mock("@/hooks/use-scouting", () => ({ useScouting: () => ({ data: DATA, loading: false, progress: 100, error: null }) }));

// 3 rows x 4 trees, 8 m between rows and 5 m along them, inside the block
const TREES = {
  names: [] as string[],
  coords: [] as number[],
};
for (let r = 1; r <= 3; r++)
  for (let t = 1; t <= 4; t++) {
    TREES.names.push(`A1 - Row ${r} - Tree ${t}`);
    TREES.coords.push(35 + ((20 + t * 5) / 100) * D, 1 + ((20 + r * 8) / 100) * D);
  }
vi.mock("@/lib/scouting-api", () => ({
  fetchBlocksGeojson: vi.fn(() => Promise.resolve(BLOCKS)),
  fetchOrchardTreeRows: vi.fn(() => Promise.resolve(TREES)),
  farmsBoundsSync: () => null,
}));
vi.mock("@/lib/thresholds-api", () => ({
  getThresholds: vi.fn(() => Promise.resolve({ station: "visit", pests: [], diseases: [] })),
}));

import { BlockHeatMap } from "../BlockHeatMap";

beforeEach(() => {
  MAP = fakeMap();
  terrain.models.length = 0;
  // reduced motion: no Play, the step buttons move through the weeks
  window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
});

const hOf = () => MAP.sources.get("bhm-blocks").data.features[0].properties.h as number;

describe("BlockHeatMap, the timeline", () => {
  it("steps the farm week by week on one scale: the quiet week stands lower than the peak week", async () => {
    render(<BlockHeatMap initialCrop="Coffee" />);
    await waitFor(() => expect(MAP.sources.get("bhm-blocks")).toBeTruthy());
    const tl = await screen.findByTestId("heat-timeline");
    expect(within(tl).getByTestId("heat-timeline-label").textContent).toMatch(/^3 weeks$/);
    const whole = hOf(); // the mean of 1, 9, 2 against the window's top week
    await act(async () => within(tl).getByLabelText("Next week").click());
    const quiet = hOf();
    await act(async () => within(tl).getByLabelText("Next week").click());
    const peak = hOf();
    expect(quiet).toBeLessThan(peak);
    expect(whole).toBeGreaterThan(peak); // three spots read firmer than one (a lone spot is washed low)
    expect(within(tl).getByTestId("heat-timeline-label").textContent).toMatch(/^Wk \d+/);
    expect(screen.getByTestId("map-kpi-pill").textContent).toMatch(/Wk \d+/);
    // All returns to the whole window
    await act(async () => within(tl).getByTestId("heat-timeline-all").click());
    expect(hOf()).toBeCloseTo(whole);
  });

  it("build-up shows everything up to the week", async () => {
    render(<BlockHeatMap initialCrop="Coffee" />);
    await waitFor(() => expect(MAP.sources.get("bhm-blocks")).toBeTruthy());
    const tl = await screen.findByTestId("heat-timeline");
    await act(async () => within(tl).getByRole("radio", { name: "Build-up" }).click());
    await act(async () => within(tl).getByLabelText("Next week").click());
    await act(async () => within(tl).getByLabelText("Next week").click());
    await act(async () => within(tl).getByLabelText("Next week").click());
    // all three weeks together: the mean of 1, 9 and 2 spots = 4 (the last week alone reads 2)
    expect(screen.getByTestId("map-kpi-pill").textContent).toMatch(/average 4 /);
  });

  it("the block keeps the timeline, on the block's own highest week, and an avocado block wears the tree grid", async () => {
    const user = userEvent.setup();
    render(<BlockHeatMap initialCrop="Avocado" />);
    await waitFor(() => expect(MAP.sources.get("bhm-blocks")).toBeTruthy());
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    const focus = await screen.findByTestId("block-focus");
    await waitFor(() => expect(terrain.models.at(-1)?.wire?.kind).toBe("trees"));
    const tree = terrain.models.at(-1).wire;
    expect(tree.hexa.length / 4).toBeGreaterThanOrEqual(9); // 3 rows x 3 gaps
    expect(tree.triad.length / 4).toBeGreaterThanOrEqual(8); // 2 row gaps x 4 trees
    expect(within(focus).getByText(/Tree rows/)).toBeInTheDocument();
    const tl = within(focus).getByTestId("heat-timeline");
    await act(async () => within(tl).getByLabelText("Next week").click());
    await waitFor(() => expect(terrain.models.at(-1).samples).toHaveLength(1));
    expect(terrain.models.at(-1).samples[0].v).toBe(1);
    expect(terrain.models.at(-1).scaleMax).toBe(10); // the block's highest week sets the ruler
    expect(terrain.models.at(-1).key).toBe("A1 - KL"); // same block: the terrain morphs, it is not rebuilt
  });

  it("once a block is open the timeline shows only that block's own scouted weeks, and a step it lacks moves to its latest", async () => {
    const user = userEvent.setup();
    render(<BlockHeatMap initialCrop="Coffee" />);
    await waitFor(() => expect(MAP.sources.get("bhm-blocks")).toBeTruthy());
    const farm = await screen.findByTestId("heat-timeline");
    expect(within(farm).getByTestId("heat-timeline-label").textContent).toMatch(/^3 weeks$/);
    // the farm's second week (the peak) is one B2 was not scouted in
    await act(async () => within(farm).getByLabelText("Next week").click());
    await act(async () => within(farm).getByLabelText("Next week").click());
    act(() => MAP.handlers["click:bhm-fill"][0]({ features: [{ properties: { block: "B2 - KL" } }] }));
    const focus = await screen.findByTestId("block-focus");
    const tl = within(focus).getByTestId("heat-timeline");
    // 2 weeks for B2, on its latest
    await waitFor(() => expect(tl.textContent).toMatch(/2 of 2/));
    await act(async () => within(tl).getByLabelText("Previous week").click());
    expect(tl.textContent).toMatch(/1 of 2/);
    // back to the farm: its three weeks again
    await user.click(screen.getByRole("button", { name: "Back to all blocks" }));
    await waitFor(() => expect(screen.queryByTestId("block-focus")).toBeNull());
    expect((await screen.findByTestId("heat-timeline")).textContent).toMatch(/of 3/);
  });
});
