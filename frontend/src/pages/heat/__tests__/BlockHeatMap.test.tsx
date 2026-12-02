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
    getContainer: () => ({ clientWidth: 1200, getBoundingClientRect: () => ({ width: 1200, height: 800, top: 0, left: 0 }), querySelector: () => null }),
    // a flat, unrotated stand-in for the camera: enough for the fit to run
    cam: { center: [35, 1] as [number, number], zoom: 15, bearing: 0, pitch: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 } },
    getZoom() {
      return this.cam.zoom;
    },
    getBearing() {
      return this.cam.bearing;
    },
    getPitch() {
      return this.cam.pitch;
    },
    getPadding() {
      return this.cam.padding;
    },
    jumpTo(o: any) {
      this.cam = { ...this.cam, ...o };
      this.jumps.push(o);
    },
    project([lng, lat]: [number, number]) {
      const px = 100 * 2 ** this.cam.zoom;
      const p = this.cam.padding;
      return { x: 600 + (p.left - p.right) / 2 + (lng - this.cam.center[0]) * px, y: 400 + (p.top - p.bottom) / 2 - (lat - this.cam.center[1]) * px };
    },
    unproject([x, y]: [number, number]) {
      const px = 100 * 2 ** this.cam.zoom;
      return { lng: this.cam.center[0] + (x - 600) / px, lat: this.cam.center[1] - (y - 400) / px };
    },
    minZoom: 0,
    maxZoom: 22,
    getMinZoom() {
      return this.minZoom;
    },
    getMaxZoom() {
      return this.maxZoom;
    },
    setMinZoom: vi.fn(function (this: any, z: number) {
      this.minZoom = z;
    }),
    setMaxZoom: vi.fn(function (this: any, z: number) {
      this.maxZoom = z;
    }),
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

// two 100 m blocks side by side near (35, 1)
const D = 100 / 111_320;
const square = (x0: number) => ({
  type: "Polygon",
  coordinates: [[[35 + x0, 1], [35 + x0 + D, 1], [35 + x0 + D, 1 + D], [35 + x0, 1 + D], [35 + x0, 1]]],
});
const BLOCKS = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", geometry: square(0), properties: { block: "A1 - KL", block_label: "A1", farm: "Endebess" } },
    { type: "Feature", geometry: square(2 * D), properties: { block: "B2 - KL", block_label: "B2", farm: "Endebess" } },
    { type: "Feature", geometry: square(4 * D), properties: { block: "C3 - KL", block_label: "C3", farm: "Endebess" } },
    { type: "Feature", geometry: square(0), properties: { block: "Z9", farm: "Elsewhere" } },
  ],
};
let n = 0;
const visit = (block: string, x0: number, fx: number, fy: number, pests: Array<[string, number]>, diseases: string[] = []) => ({
  name: `SE-${n++}`,
  block,
  longitude: 35 + x0 + fx * D,
  latitude: 1 + fy * D,
  pests_scouting_entry: pests.map(([pest, count]) => ({ pest, count })),
  diseases_scouting_entry: diseases.map((disease) => ({ disease })),
  trap_scouting_entry: [],
});
const DATA = {
  entries: [
    visit("A1 - KL", 0, 0.2, 0.2, [["Antestia", 1]]),
    visit("A1 - KL", 0, 0.8, 0.8, [["Antestia", 9]]),
    visit("A1 - KL", 0, 0.5, 0.5, [], ["Leaf rust"]),
    visit("B2 - KL", 2 * D, 0.5, 0.5, [["Mealybug", 2]]),
    visit("B2 - KL", 2 * D, 0.2, 0.7, [["Antestia", 1]]),
  ],
};
vi.mock("@/hooks/use-scouting", () => ({ useScouting: () => ({ data: DATA, loading: false, progress: 100, error: null }) }));
vi.mock("@/lib/scouting-api", () => ({
  fetchBlocksGeojson: vi.fn(() => Promise.resolve(BLOCKS)),
  farmsBoundsSync: () => null,
}));
vi.mock("@/lib/thresholds-api", () => ({
  getThresholds: vi.fn(() =>
    Promise.resolve({
      station: "visit",
      pests: [{ pest: "Antestia", measure: "Count", low: 1, moderate: 2, high: 4, stages: [] }],
      diseases: [],
    }),
  ),
}));

import { BlockHeatMap } from "../BlockHeatMap";

/** Narrow the standard picker to exactly these names. */
async function pickOnly(user: ReturnType<typeof userEvent.setup>, ...names: string[]) {
  await user.click(screen.getByRole("button", { name: "Pests and diseases" }));
  await user.click(await screen.findByRole("button", { name: "Deselect all" }));
  for (const n of names) await user.click(await screen.findByText(n));
  await user.keyboard("{Escape}");
}

async function renderPage() {
  render(<BlockHeatMap initialCrop="Coffee" />);
  await waitFor(() => expect(MAP.sources.get("bhm-blocks")).toBeTruthy());
}
const props = () => new Map<string, any>(MAP.sources.get("bhm-blocks").data.features.map((f: any) => [f.properties.block, f.properties]));

beforeEach(() => {
  // a stage with a size, so the framing (the free area around the panels) can be measured
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const big = this.classList.contains("bhm-stage");
    return { width: big ? 1200 : 0, height: big ? 800 : 0, top: 0, left: 0, right: big ? 1200 : 0, bottom: big ? 800 : 0, x: 0, y: 0, toJSON() {} } as DOMRect;
  };
  MAP = fakeMap();
  terrain.models.length = 0;
  terrain.axis.length = 0;
  terrain.views.length = 0;
  terrain.shown.length = 0;
  terrain.limits.length = 0;
  terrain.frames.length = 0;
  terrain.zoom.length = 0;
  terrain.hidden = 0;
  terrain.blendOut = 0;
  terrain.flattened = 0;
  terrain.leave = null;
  window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
});

describe("BlockHeatMap — the farm", () => {
  it("raises and colours each of the farm's blocks by pressure, unscouted ones flat and grey", async () => {
    await renderPage();
    expect(MAP.layers.get("bhm-fill").type).toBe("fill-extrusion");
    const p = props();
    expect([...p.keys()].sort()).toEqual(["A1 - KL", "B2 - KL", "C3 - KL"]); // only the picked farm
    expect(p.get("A1 - KL").h).toBeGreaterThan(p.get("B2 - KL").h);
    expect(p.get("C3 - KL").h).toBeLessThan(1);
    expect(p.get("C3 - KL").color).toBe("#cdc8bb");
  });

  it("ranks the blocks with enough scouting first; a block with too few spots is listed apart and washed out", async () => {
    await renderPage();
    const list = await screen.findByRole("list", { name: "Blocks by pressure" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.textContent?.slice(0, 2))).toEqual(["A1", "B2"]);
    expect(within(list).getByText(/not ranked/i)).toBeInTheDocument(); // B2 has 2 spots
    expect(within(rows[1]).getByText("~", { exact: false })).toBeInTheDocument();
    const p = props();
    expect(p.get("B2 - KL").color).not.toBe("#cdc8bb");
    expect(p.get("B2 - KL").text).toContain("~");
    expect(screen.queryByText(/triad|hexa|lattice/i)).toBeNull();
  });

  it("the standard pests-and-diseases picker re-scores the farm for that pest", async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickOnly(user, "Mealybug");
    await waitFor(() => expect(props().get("B2 - KL").h).toBeGreaterThan(props().get("A1 - KL").h));
  });
});

describe("BlockHeatMap — one scene", () => {
  it("opening eases the map camera in, sinks the other blocks, then hands the block over to the orbit view on the map camera's exact pose", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    await screen.findByTestId("block-focus");
    // one camera move: tilted, a bearing, never a second view
    await waitFor(() => expect(MAP.easeTo).toHaveBeenCalled());
    const cam = MAP.easeTo.mock.calls.at(0)![0];
    expect(cam.pitch).toBe(58); // 3D: the isometric corner view
    expect(cam.zoom).toBeGreaterThan(10);
    expect(typeof cam.bearing).toBe("number");
    // the open block is on its own extrusion layer, the rest on the main one, and they fade and sink
    expect(MAP.filters.get("bhm-fill")).toEqual(["!=", ["get", "block"], "A1 - KL"]);
    expect(MAP.filters.get("bhm-fill-focus")).toEqual(["==", ["get", "block"], "A1 - KL"]);
    expect(MAP.paints.get("bhm-fill:fill-extrusion-opacity")).toBe(0);
    expect(MAP.paints.get("bhm-dim:background-opacity")).toBeGreaterThan(0);
    // when the camera has landed the orbit view takes the map's pose, in the same tick the extrusion goes
    await waitFor(() => expect(terrain.shown.length).toBe(1));
    expect(terrain.shown[0]).toMatchObject({ pitch: expect.any(Number), bearing: expect.any(Number), zoom: expect.any(Number) });
    expect(terrain.shown[0].padding).toBeDefined();
    expect(MAP.layouts.get("bhm-fill-focus:visibility")).toBe("none");
    expect(terrain.frames.at(-1).theta).toBeDefined();
    expect(terrain.axis.at(-1)).toBeNull(); // 3D: no value scale
    // the zoom limits: in to a quarter of the opening distance; out to where the disc is ~40% of the free area
    expect(terrain.limits.at(-1)).toEqual({ minDist: 25, maxDist: 300 });
  });

  it("back is the exact reverse: flatten, the map takes the orbit camera's pose, the block is its extrusion again, the others rise, the camera eases out", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    await waitFor(() => expect(terrain.shown.length).toBe(1));
    await user.click(screen.getByRole("button", { name: "Back to all blocks" }));
    await waitFor(() => expect(screen.queryByTestId("block-focus")).toBeNull());
    expect(terrain.flattened).toBe(1);
    expect(terrain.hidden).toBeGreaterThanOrEqual(1);
    // the map jumped to the orbit camera's pose (the same picture) before it zoomed out
    const jump = MAP.jumps.find((j: any) => j.bearing === 20 && j.pitch === 50);
    expect(jump).toBeTruthy();
    expect(jump.padding).toEqual({ top: 30, bottom: 0, left: 0, right: 0 });
    expect(MAP.layouts.get("bhm-fill-focus:visibility")).toBe("visible");
    expect(MAP.filters.get("bhm-fill")).toBeNull();
    expect(MAP.paints.get("bhm-fill:fill-extrusion-opacity")).toBeCloseTo(0.92);
    expect(MAP.paints.get("bhm-dim:background-opacity")).toBe(0);
    const out = MAP.easeTo.mock.calls.at(-1)![0];
    expect(out.pitch).toBe(45);
    expect(out.bearing).toBe(0);
    expect(out.padding).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  });
});

describe("BlockHeatMap — views and the orbit", () => {
  const openA1 = async (user: ReturnType<typeof userEvent.setup>) => {
    await renderPage();
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    const group = await screen.findByRole("radiogroup", { name: "View" });
    await waitFor(() => expect(terrain.shown.length).toBe(1));
    return group;
  };

  it("each view is one pose move on the orbit camera: Top and the sides orthographic, 3D the perspective corner", async () => {
    const user = userEvent.setup();
    const group = await openA1(user);
    await user.click(within(group).getByRole("radio", { name: "Top" }));
    expect(terrain.views.at(-1)).toMatchObject({ view: "top" });
    expect(terrain.axis.at(-1)).toBeNull(); // no value scale in Top
    await user.click(within(group).getByRole("radio", { name: "Left side" }));
    expect(terrain.views.at(-1)).toMatchObject({ view: "left" });
    expect(terrain.axis.at(-1)).toBe("right"); // the ruler stands at the screen-left end of the profile: Left looks from the other side
    await user.click(within(group).getByRole("radio", { name: "Right side" }));
    expect(terrain.views.at(-1)).toMatchObject({ view: "right" });
    expect(terrain.axis.at(-1)).toBe("left");
    await user.click(within(group).getByRole("radio", { name: "3D" }));
    expect(terrain.views.at(-1)).toMatchObject({ view: "iso" });
    expect(terrain.axis.at(-1)).toBeNull();
    // and the map camera was not asked to move for any of it
    expect(MAP.easeTo.mock.calls.length).toBe(1);
  });

  it("rotating by hand in an orthographic view returns to 3D, the projection easing out under the drag", async () => {
    const user = userEvent.setup();
    const group = await openA1(user);
    await user.click(within(group).getByRole("radio", { name: "Left side" }));
    const moves = terrain.views.length;
    act(() => terrain.leave?.());
    await waitFor(() => expect(within(group).getByRole("radio", { name: "3D" })).toHaveAttribute("aria-checked", "true"));
    expect(terrain.blendOut).toBeGreaterThanOrEqual(1);
    expect(terrain.views.length).toBe(moves); // the pose is the user's own: no tween on top of the drag
  });

  it("a block always opens on 3D", async () => {
    const user = userEvent.setup();
    const group = await openA1(user);
    await user.click(within(group).getByRole("radio", { name: "Top" }));
    await user.click(screen.getByRole("button", { name: "Back to all blocks" }));
    await waitFor(() => expect(screen.queryByTestId("block-focus")).toBeNull());
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    const g2 = await screen.findByRole("radiogroup", { name: "View" });
    expect(within(g2).getByRole("radio", { name: "3D" })).toHaveAttribute("aria-checked", "true");
  });

  it("the map's own 2D/3D button goes while a block is open and returns on Back", async () => {
    const user = userEvent.setup();
    await renderPage();
    expect(screen.getByTestId("map3d")).toHaveAttribute("data-hide3d", "false");
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    await waitFor(() => expect(screen.getByTestId("map3d")).toHaveAttribute("data-hide3d", "true"));
    await user.click(screen.getByRole("button", { name: "Back to all blocks" }));
    await waitFor(() => expect(screen.getByTestId("map3d")).toHaveAttribute("data-hide3d", "false"));
  });

  it("the zoom pill zooms the orbit camera while a block is open (towards the block), and the map otherwise", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(screen.getByTestId("zoom-in"));
    expect(MAP.zoomIn).toHaveBeenCalledTimes(1);
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    await waitFor(() => expect(terrain.shown.length).toBe(1));
    await user.click(screen.getByTestId("zoom-in"));
    await user.click(screen.getByTestId("zoom-out"));
    expect(terrain.zoom).toHaveLength(2);
    expect(terrain.zoom[0]).toBeGreaterThan(1);
    expect(terrain.zoom[1]).toBeLessThan(1);
    expect(MAP.zoomIn).toHaveBeenCalledTimes(1); // the map did not zoom
  });

  it("the orbit camera starts from the scene's own centre (where the disc is): the map is fitted on it first", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    await waitFor(() => expect(MAP.easeTo).toHaveBeenCalled());
    const [lng, lat] = MAP.easeTo.mock.calls.at(0)![0].center;
    // A1 is a 100 m square at (35, 1): its middle
    expect(lng).toBeCloseTo(35 + 50 / 111_320, 5);
    expect(lat).toBeCloseTo(1 + 50 / 111_320, 5);
  });
});

describe("BlockHeatMap — one block", () => {
  it("opening a block from the list hides the rest of the farm and shows it alone, on its worst pest", async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickOnly(user, "Antestia");
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    const focus = await screen.findByTestId("block-focus");
    expect(MAP.filters.get("bhm-fill-focus")).toEqual(["==", ["get", "block"], "A1 - KL"]);
    expect(MAP.fitBounds).toHaveBeenCalled();
    await waitFor(() => expect(terrain.models.at(-1)?.key).toBe("A1 - KL"));
    expect(within(focus).getByRole("heading", { name: "A1" })).toBeInTheDocument();
    // the selection (one pest): Antestia has a Count threshold → its lines
    expect(within(focus).getAllByText("Antestia").length).toBeGreaterThan(0);
    const m = terrain.models.at(-1);
    expect(m.bands.map((b: any) => b.label)).toEqual(["Low 1", "Moderate 2", "High 4"]);
    expect(m.samples).toHaveLength(3);
    expect(m.scaleMax).toBe(10); // 9 rounds up to 10
    // no lattice for this block: the wire falls back to the regular grid; the surface rises from the overview's plateau
    await waitFor(() => expect(terrain.models.at(-1).wire?.triad.length).toBeGreaterThan(0));
    // the surface rises from the block as the farm view drew it: the same height and colour
    expect(terrain.models.at(-1).plateau).toEqual({ h: props().get("A1 - KL").h, color: props().get("A1 - KL").color });
    expect(within(focus).getByText(/1 of 3/)).toBeInTheDocument(); // spots at High
  });

  it("several selected: the block shows their sum per visit, with no single-pest thresholds", async () => {
    const user = userEvent.setup();
    await renderPage();
    await pickOnly(user, "Antestia", "Leaf rust");
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    await screen.findByTestId("block-focus");
    await waitFor(() => expect(terrain.models.at(-1).key).toBe("A1 - KL"));
    const m = terrain.models.at(-1);
    expect(m.bands).toEqual([]);
    expect(m.unit).toBe("per visit");
    // the 0.5/0.5 visit found Leaf rust (1), the other two Antestia 1 and 9
    expect(m.samples.map((s: any) => s.v).sort((a: number, b: number) => a - b)).toEqual([1, 1, 9]);
  });

  it("switching pest keeps the block (same terrain, new surface)", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    const focus = await screen.findByTestId("block-focus");
    await user.click(screen.getByRole("button", { name: "Pests and diseases" }));
    await user.click(await screen.findByRole("button", { name: "Deselect all" }));
    await user.click(await screen.findByText("Leaf rust"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(terrain.models.at(-1).bands).toEqual([]));
    expect(terrain.models.at(-1).key).toBe("A1 - KL");
    expect(within(focus).getAllByText("% of visits").length).toBeGreaterThan(0); // a disease reads as a share
  });

  it("the view switch is a radio group; arrow keys move it", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    const group = await screen.findByRole("radiogroup", { name: "View" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["3D", "Top", "Left side", "Right side"]);
    await user.click(within(group).getByRole("radio", { name: "Left side" }));
    expect(terrain.axis.at(-1)).toBe("right"); // Left: the ruler stands at the block's x-max end, the screen-left end of the profile
    expect(terrain.views.at(-1)).toMatchObject({ view: "left" });
    await user.keyboard("{ArrowRight}");
    expect(terrain.views.at(-1)).toMatchObject({ view: "right" });
    expect(within(group).getByRole("radio", { name: "Right side" })).toHaveAttribute("aria-checked", "true");
  });

  it("Back and Esc return to the farm", async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole("button", { name: /Open A1/ }));
    await screen.findByTestId("block-focus");
    await user.click(screen.getByRole("button", { name: "Back to all blocks" }));
    await waitFor(() => expect(screen.queryByTestId("block-focus")).toBeNull());
    expect(MAP.filters.get("bhm-fill")).toBeNull();

    await user.click(await screen.findByRole("button", { name: /Open B2/ }));
    await screen.findByTestId("block-focus");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await waitFor(() => expect(screen.queryByTestId("block-focus")).toBeNull());
  });

  it("clicking a block on the map opens it", async () => {
    await renderPage();
    act(() => MAP.handlers["click:bhm-fill"][0]({ features: [{ properties: { block: "B2 - KL" } }] }));
    expect(await screen.findByTestId("block-focus")).toBeInTheDocument();
    expect(MAP.filters.get("bhm-fill-focus")).toEqual(["==", ["get", "block"], "B2 - KL"]);
  });
});
