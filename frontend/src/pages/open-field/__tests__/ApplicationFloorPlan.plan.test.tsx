/**
 * The open-field Application Plan (spec 2026-10-29): the map on the left and the planning column on
 * the right pick the same blocks, the column plans each block and creates the drafts in one batch,
 * a trap click flies to the trap and opens its reading card, and the heat is drawn in the pest's
 * own colour (the weekly alert thresholds vary its intensity, never its hue). Blocks are picked
 * from a filter pill above the map (or on the map); the 2D/3D switch exists only with trees mapped. MapLibre is replaced by a recording fake; the planner's plan panel by a stub.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";

// ------------------------------------------------------------------ a recording fake map
type Fn = (...a: any[]) => void;
function fakeMap() {
  const handlers: Record<string, Fn[]> = {};
  const sources = new Map<string, any>();
  const layers = new Set<string>();
  const map: any = {
    handlers,
    sources,
    layers,
    hits: [] as any[],
    on: (ev: string, a: any, b?: any) => {
      const key = typeof a === "string" ? `${ev}:${a}` : ev;
      (handlers[key] ||= []).push(typeof a === "function" ? a : b);
    },
    once: (_ev: string, fn: Fn) => fn(),
    off: () => {},
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, spec: any) =>
      sources.set(id, { spec, data: spec.data, setData(d: any) { this.data = d; }, updateImage() {} }),
    getLayer: (id: string) => (layers.has(id) ? { id } : undefined),
    addLayer: (l: any) => layers.add(l.id),
    removeLayer: (id: string) => layers.delete(id),
    setLayoutProperty: () => {},
    setFilter: () => {},
    setPaintProperty: () => {},
    setFeatureState: (t: any, st: any) => { (map.states ||= []).push([t, st]); },
    removeFeatureState: () => {},
    fitBounds: vi.fn(),
    flyTo: vi.fn(),
    jumpTo: vi.fn(),
    easeTo: vi.fn(),
    getStyle: () => ({ layers: [], sources: {} }),
    getZoom: () => 15,
    getPitch: () => 0,
    getCanvas: () => ({ style: {} }),
    queryRenderedFeatures: () => map.hits,
  };
  return map;
}
let MAP: any;

vi.mock("maplibre-gl", () => {
  class Marker {
    el: HTMLElement;
    constructor({ element }: { element: HTMLElement }) {
      this.el = element;
    }
    setLngLat() {
      return this;
    }
    addTo() {
      document.body.appendChild(this.el);
      return this;
    }
    remove() {
      this.el.remove();
    }
    getElement() {
      return this.el;
    }
  }
  return { default: { Marker, MercatorCoordinate: { fromLngLat: () => ({ x: 0, y: 0, z: 0, meterInMercatorCoordinateUnits: () => 1 }) } } };
});
vi.mock("@/components/Map3D", () => ({
  Map3D: ({ onReady, view3d, onView3dChange }: { onReady: (m: any) => void; view3d?: boolean; onView3dChange?: (v: boolean) => void }) => {
    useEffect(() => onReady(MAP), [onReady]);
    // The map's own round 2D / 3D button: driven by the page only when it passes onView3dChange.
    return (
      <div data-testid="map3d">
        {onView3dChange && (
          <button type="button" aria-label="Map 3D view" aria-pressed={!!view3d} onClick={() => onView3dChange(!view3d)} />
        )}
      </div>
    );
  },
}));
vi.mock("../../maps/MapHeader", async (orig) => ({
  ...(await orig<any>()),
  MapHeader: ({ title, rightSlot, beforeDate }: any) => (
    <header data-testid="page-header">
      <h1>{title}</h1>
      {beforeDate}
      {rightSlot}
    </header>
  ),
}));

// ------------------------------------------------------------------ data
const ring = (x0: number) => [[[x0, 0], [x0 + 0.001, 0], [x0 + 0.001, 0.001], [x0, 0.001], [x0, 0]]];
const BLOCKS = {
  type: "FeatureCollection",
  features: ["P1-B1 - MUT", "P1-B2 - MUT"].map((b, i) => ({
    type: "Feature",
    geometry: { type: "Polygon", coordinates: ring(36 + i * 0.001) },
    properties: { block: b, block_label: b.split(" - ")[0], farm: "Mutara", heat_style: "" },
  })),
};
const entry = (n: number, block: string, lng: number, thrips: number, trap?: number) => ({
  name: `SE-${n}`,
  block,
  latitude: "0.0005",
  longitude: String(lng),
  date_of_capture: "2026-10-20",
  time_of_capture: "08:00:00",
  scouts_name: "E1",
  pests_scouting_entry: thrips ? [{ pest: "Thrips", count: thrips }] : [],
  diseases_scouting_entry: [],
  trap_scouting_entry: trap ? [{ trap: "Mutara - T01", pest: "Thrips", count: trap }] : [],
});
const DATA = {
  entries: [entry(1, "P1-B1 - MUT", 36.0004, 6), entry(2, "P1-B1 - MUT", 36.0006, 0), entry(3, "P1-B2 - MUT", 36.0015, 2), entry(4, "P1-B1 - MUT", 36.0005, 0, 12)],
};
const TRAPS = {
  "Mutara - T01": {
    lat: 0.0005, lng: 36.0005, source: "Unit", fixes: 0, spread_m: 0, flag: "", trap_number: "T01",
    unit_type: "Triad", unit: "P1-B1 - MUT - Hexa 1 - Triad 1",
    unit_geometry: { type: "Polygon", coordinates: [[[36.0004, 0.0004], [36.0006, 0.0004], [36.0006, 0.0006], [36.0004, 0.0004]]] },
  },
};

vi.mock("@/hooks/use-scouting", () => ({ useScouting: () => ({ data: DATA, loading: false, progress: 100, error: null }) }));
vi.mock("@/hooks/use-house-figures", () => ({ useHouseFigures: () => ({}) }));
vi.mock("@/lib/observation-colors", () => ({
  useObservationColors: () => ({ map: {}, pest: () => "#3366cc", disease: () => "#8b5cf6" }),
}));
vi.mock("@/lib/scouting-api", () => ({
  fetchBlockAreas: vi.fn().mockResolvedValue({ "P1-B1 - MUT": 2 }),
  fetchBlocksGeojson: vi.fn(() => Promise.resolve(BLOCKS)),
  fetchOrchardTreeRows: vi.fn().mockResolvedValue({ names: [], coords: [] }),
  fetchTrapLocations: vi.fn(() => Promise.resolve(TRAPS)),
  fetchFarmsAndWarehousesResult: vi.fn().mockResolvedValue({ farms: { Mutara: ["P1-B1 - MUT"] } }),
}));
// Zoomed in far enough for triangles: the lattice names the triangle under a click.
const TRI = vi.hoisted(() => ({ on: false, name: "" }));
vi.mock("../../maps/use-field-lattice", async (orig) => {
  const m = await orig<any>();
  return {
    ...m,
    triangleClickable: (...a: any[]) => TRI.on || m.triangleClickable(...a),
    useFieldLattice: (...a: any[]) => {
      const f = m.useFieldLattice(...a);
      return { ...f, pick: (...p: any[]) => (TRI.on ? TRI.name : f.pick(...p)) };
    },
  };
});
vi.mock("@/lib/field-geo", async (orig) => ({
  ...(await orig<any>()),
  fetchFieldIndex: vi.fn().mockRejectedValue(new Error("offline")),
}));
vi.mock("@/lib/trap-reading-api", () => ({
  fetchLatestTrapReading: vi.fn().mockResolvedValue(null),
  fetchTrapPhotos: vi.fn().mockResolvedValue([]),
}));

const fetchOpenFieldBlocks = vi.fn();
const createDraftPlansBatch = vi.fn();
vi.mock("@/lib/open-field-api", () => ({
  fetchOpenFieldBlocks: (...a: unknown[]) => fetchOpenFieldBlocks(...a),
  fetchBlockFindings: vi.fn().mockResolvedValue({}),
  createDraftPlansBatch: (...a: unknown[]) => createDraftPlansBatch(...a),
}));
vi.mock("@/lib/spray-plan-creator-api", () => ({
  fetchCreatorBootstrap: vi.fn().mockResolvedValue({ spray_teams: [], kits: [], tank_mixes: [], farm_stores: {}, pest_catalog: [], disease_catalog: [], blocks: [] }),
}));
vi.mock("@/components/spray-plan/DraftBatchPanel", () => ({ DraftBatchPanel: () => <div data-testid="drafts" /> }));
vi.mock("@/components/spray-plan/PlansInProgress", () => ({ PlansInProgress: () => <div data-testid="in-progress" /> }));
vi.mock("@/components/spray-plan/BlockPlanPanel", () => ({
  BlockPlanPanel: (p: any) => (
    <div data-testid="plan-panel">
      {p.week && <span data-testid="plan-week">{p.week.label}</span>}
      {p.blocks.map((b: any) => (
        <button
          key={b.name}
          onClick={() =>
            p.onPlanChange(b.name, {
              classification: "Curative", reason: "", team: "T", kit: "", bom: "BOM-1", targets: ["Thrips"], area: "",
              chemicals: [{ item_code: "X", rate: 1, source: "S" }],
            })
          }
        >
          complete {b.label}
        </button>
      ))}
    </div>
  ),
}));

import { ToastProvider } from "@/components/Toast";
import { fetchOrchardTreeRows } from "@/lib/scouting-api";
import { fetchRoundPerHa } from "@/lib/cumulative-api";
import { ApplicationFloorPlan } from "@/pages/open-field/ApplicationFloorPlan";

vi.mock("@/lib/cumulative-api", () => ({
  fetchRoundPerHa: vi.fn(),
  perHaLabel: (v: number | null) => (v == null ? "—" : `${v} / ha`),
  formatPerHa: (v: number) => String(v),
}));

const blk = (n: string) => ({ name: `${n} - MUT`, label: n, farm: "Mutara", crop: "Potato", crop_label: "Potato", area_ha: 2, cost_center: `${n} - MUT` });

async function renderPage() {
  render(
    <ToastProvider>
      <ApplicationFloorPlan initialCrop="Potato" />
    </ToastProvider>,
  );
  await act(async () => {
    MAP.handlers.load?.forEach((f: Fn) => f());
  });
  await screen.findByRole("button", { name: "Blocks" });
  // the filter pill is enabled once the planner has loaded the blocks
  await waitFor(() => expect(screen.getByRole("button", { name: "Blocks" })).toBeEnabled());
}
const pill = () => screen.getByRole("button", { name: "Blocks" });
/** Open the block filter pill (idempotent) and return its checkboxes' finder. */
async function openPill() {
  if (pill().getAttribute("aria-expanded") !== "true") await userEvent.click(pill());
  await screen.findByRole("checkbox", { name: "P1-B1" });
}
const selData = () => (MAP.sources.get("block-sel")?.data?.features ?? []).map((f: any) => f.properties.block);

beforeEach(() => {
  MAP = fakeMap();
  document.body.innerHTML = "";
  fetchOpenFieldBlocks.mockReset().mockResolvedValue({
    groups: [{ kind: "Pivot", name: "Pivot 1 - MUT", label: "Pivot 1", blocks: [blk("P1-B1"), blk("P1-B2")] }],
  });
  vi.mocked(fetchOrchardTreeRows).mockResolvedValue({ names: [], coords: [] });
  vi.mocked(fetchRoundPerHa).mockReset().mockResolvedValue({ crop: "Potato", round: { start: "", end: "", days: 7, label: "" }, blocks: [], summary: [], no_area: [] } as any);
  createDraftPlansBatch.mockReset().mockResolvedValue({
    results: [{ block: "P1-B1 - MUT", work_order: "WO-1", warnings: [] }, { block: "P1-B2 - MUT", work_order: "WO-2", warnings: [] }],
  });
});

describe("open-field Application Plan", () => {
  it("lays the map out on the left and the planning column on the right", async () => {
    await renderPage();
    const map = screen.getByTestId("plan-map");
    const col = screen.getByTestId("plan-column");
    expect(map.compareDocumentPosition(col) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(col).getByTestId("open-field-planner")).toBeInTheDocument();
    // one header row: blocks picker then pests & diseases (before the date range); no second row
    const header = screen.getByTestId("page-header");
    const blocksBtn = within(header).getByRole("button", { name: "Blocks" });
    expect(blocksBtn).toBeInTheDocument();
    expect(screen.queryByTestId("filter-row")).toBeNull();
    // Layers is a map control and the key a floating card inside the map, not in the header
    expect(within(map).getByRole("button", { name: "Layers" })).toBeInTheDocument();
    expect(within(header).queryByRole("button", { name: /Layers/ })).toBeNull();
    expect(within(map).getByTestId("heat-legend")).toBeInTheDocument();
    expect(within(col).queryByRole("checkbox", { name: "P1-B1" })).toBeNull();
    expect(fetchOpenFieldBlocks).toHaveBeenCalledWith("Potato");
  });

  it("gives the planning column 35% and the map the rest, with the block selector in the toolbar", async () => {
    await renderPage();
    const col = screen.getByTestId("plan-column");
    expect(col.className).toContain("lg:w-[35%]");
    expect(col.className).toContain("w-full");
    expect(screen.getByTestId("plan-map").className).toContain("flex-1");
    expect(within(col).queryAllByRole("article")).toHaveLength(0);
  });

  it("a block clicked on the map joins the plan (pill and plan panel) and opens its card over the map", async () => {
    await renderPage();
    MAP.hits = [{ layer: { id: "blocks-fill" }, properties: { block: "P1-B1 - MUT" } }];
    MAP.layers.add("blocks-fill");
    await act(async () => MAP.handlers.click[0]({ point: { x: 1, y: 1 }, lngLat: { lng: 36, lat: 0 } }));
    expect(pill()).toHaveTextContent("P1-B1");
    expect(screen.getByText("complete P1-B1")).toBeInTheDocument();
    expect(selData()).toEqual(["P1-B1 - MUT"]);
    const card = screen.getByRole("dialog", { name: "P1-B1 - MUT" });
    // no per-ha figures for the week: the card says so rather than showing the range's raw counts
    expect(within(card).getByText("Nothing scouted on this block that week.")).toBeInTheDocument();
    // the card can take it back out of the plan
    await userEvent.click(within(card).getByRole("button", { name: "Remove from the plan" }));
    expect(pill()).toHaveTextContent("Select blocks");
    expect(screen.queryByText("complete P1-B1")).toBeNull();
  });

  it("zoomed in, a click on a triangle joins its block to the plan and opens the triad's card", async () => {
    await renderPage();
    TRI.on = true;
    TRI.name = "P1-B1 - MUT - Hexa 2 - Triad 3";
    try {
      await act(async () => MAP.handlers.click[0]({ point: { x: 1, y: 1 }, lngLat: { lng: 36, lat: 0 } }));
    } finally {
      TRI.on = false;
    }
    expect(pill()).toHaveTextContent("P1-B1");
    expect(screen.getByText("complete P1-B1")).toBeInTheDocument();
    expect(selData()).toEqual(["P1-B1 - MUT"]);
  });

  it("a block ticked in the pill is highlighted on the map, flown to, and listed in the plan", async () => {
    await renderPage();
    await openPill();
    await userEvent.click(screen.getByRole("checkbox", { name: "P1-B2" }));
    expect(selData()).toEqual(["P1-B2 - MUT"]);
    expect(MAP.fitBounds).toHaveBeenCalled();
    expect(pill()).toHaveTextContent("P1-B2");
    expect(screen.getByText("complete P1-B2")).toBeInTheDocument();
  });

  it("plans each selected block and creates the drafts in one batch", async () => {
    const user = userEvent.setup();
    await renderPage();
    await openPill();
    await user.click(screen.getByRole("checkbox", { name: "Select all of Pivot 1" }));
    expect(pill()).toHaveTextContent("All blocks");
    await user.keyboard("{Escape}");
    expect(selData()).toEqual(["P1-B1 - MUT", "P1-B2 - MUT"]);
    const create = await screen.findByRole("button", { name: /Create 2 draft plans/ });
    expect(create).toBeDisabled();
    await user.click(screen.getByText("complete P1-B1"));
    await user.click(screen.getByText("complete P1-B2"));
    await user.click(create);
    await waitFor(() => expect(createDraftPlansBatch).toHaveBeenCalledTimes(1));
    expect(createDraftPlansBatch.mock.calls[0][0].map((p: any) => p.custom_greenhouse)).toEqual(["P1-B1 - MUT", "P1-B2 - MUT"]);
    expect(await screen.findByText(/2 draft plans created/)).toBeInTheDocument();
    expect(selData()).toEqual([]);
  });

  it("draws each trap on its unit, numbered, and a trap click flies there and opens its reading card", async () => {
    await renderPage();
    const outlines = MAP.sources.get("trap-unit-outlines").data.features;
    expect(outlines.map((f: any) => [f.properties.trap, f.geometry.type, f.properties.c])).toEqual([["Mutara - T01", "Polygon", "#3366cc"]]);
    expect(MAP.sources.get("trap-unit-labels").data.features[0].properties.label).toBe("T01");
    const marker = document.querySelector<HTMLElement>('[data-trap="Mutara - T01"]');
    expect(marker).not.toBeNull();
    await act(async () => marker!.click());
    expect(MAP.flyTo).toHaveBeenCalledWith(expect.objectContaining({ center: [36.0005, 0.0005] }));
    const card = await screen.findByRole("dialog", { name: "Trap Mutara - T01" });
    expect(within(card).getByText(/On triad 1 of hexa 1/)).toBeInTheDocument();
  });

  it("keys the contour bands as none / medium / high and the hatched unscouted part, and draws them as contour layers", async () => {
    await renderPage();
    const legend = screen.getByTestId("heat-legend");
    const tones = Array.from(legend.querySelectorAll<HTMLElement>("[data-tone] span")).map((el) => el.style.background.replace(/\s/g, ""));
    expect(tones).toEqual(["rgb(91,180,93)", "rgb(233,162,59)", "rgb(220,38,38)"]);
    expect(within(legend).getByText("Not scouted")).toBeInTheDocument();
    expect(MAP.sources.has("heat-bands")).toBe(true);
    expect(MAP.sources.has("heat-lines")).toBe(true);
    expect(MAP.sources.has("heat-unscouted")).toBe(true);
  });

  it("opens on the last scouted week: asks for that week's per-ha figures, ranks the block's pests by count per ha with the highest in red", async () => {
    vi.mocked(fetchRoundPerHa).mockResolvedValue({
      crop: "Potato", round: { start: "", end: "", days: 7, label: "" }, summary: [], no_area: [],
      blocks: [
        { block: "P1-B1 - MUT", farm: "Mutara", area_ha: 2, scouted: true, observations: [
          { block: "P1-B1 - MUT", farm: "Mutara", kind: "pest", observation: "Mites", cumulative: 4, area_ha: 2, per_ha: 2, threshold_per_ha: 10, crossed_on: null, daily: [], scouts: [] },
          { block: "P1-B1 - MUT", farm: "Mutara", kind: "pest", observation: "Thrips", cumulative: 24.8, area_ha: 2, per_ha: 12.4, threshold_per_ha: 10, crossed_on: null, daily: [], scouts: [] },
        ] },
      ],
    } as any);
    await renderPage();
    // the only scouting is on Tue 20 Oct 2026: its week (Mon 19 Oct) is the one shown
    expect(vi.mocked(fetchRoundPerHa).mock.calls[0][1]).toMatchObject({ day: "2026-10-19" });
    expect(screen.getByTestId("map-kpi-pill")).toHaveTextContent("Wk 43");
    MAP.hits = [{ layer: { id: "blocks-fill" }, properties: { block: "P1-B1 - MUT" } }];
    MAP.layers.add("blocks-fill");
    await act(async () => MAP.handlers.click[0]({ point: { x: 1, y: 1 }, lngLat: { lng: 36, lat: 0 } }));
    const card = screen.getByRole("dialog", { name: "P1-B1 - MUT" });
    expect(within(card).getByTestId("week-window")).toHaveTextContent("Wk 43");
    const rows = within(card).getAllByTestId("per-ha-row");
    expect(rows[0]).toHaveTextContent("Thrips");
    expect(rows[0]).toHaveTextContent("12.4");
    expect(within(rows[0]).getByTestId("per-ha-threshold")).toHaveTextContent(/over/);
    expect(rows[0]).toHaveAttribute("data-top", "1");
    expect(rows[1]).toHaveTextContent("Mites");
    expect(rows[1]).not.toHaveAttribute("data-top");
    // the plan column gets the same week
    expect(screen.getByTestId("plan-week")).toHaveTextContent("Wk 43");
  });

  it("paints a block red when the week's per-ha count is over the threshold and calm when under it", async () => {
    vi.mocked(fetchRoundPerHa).mockResolvedValue({
      crop: "Potato", round: { start: "", end: "", days: 7, label: "" }, summary: [], no_area: [],
      blocks: [
        { block: "P1-B1 - MUT", farm: "Mutara", area_ha: 2, scouted: true, observations: [{ block: "P1-B1 - MUT", farm: "Mutara", kind: "pest", observation: "Thrips", cumulative: 30, area_ha: 2, per_ha: 15, threshold_per_ha: 10, crossed_on: null, daily: [], scouts: [] }] },
        { block: "P1-B2 - MUT", farm: "Mutara", area_ha: 2, scouted: true, observations: [{ block: "P1-B2 - MUT", farm: "Mutara", kind: "pest", observation: "Thrips", cumulative: 12, area_ha: 2, per_ha: 6, threshold_per_ha: 10, crossed_on: null, daily: [], scouts: [] }] },
      ],
    } as any);
    await renderPage();
    await waitFor(() => {
      const painted = (MAP.states || []).filter(([t, st]: any) => t.source === "blocks" && st.w);
      expect(painted.length).toBeGreaterThanOrEqual(2);
    });
    const painted = (MAP.states as any[]).filter(([t, st]) => t.source === "blocks" && st.w);
    const byBlock = Object.fromEntries(painted.map(([t, st]) => [t.id, st.w.replace(/\s/g, "")]));
    expect(byBlock["P1-B1 - MUT"]).toMatch(/^rgba\(192,48,40/); // over: red
    expect(byBlock["P1-B2 - MUT"]).not.toMatch(/^rgba\(192,48,40/); // under: not red
  });

  it("has no 2D/3D buttons in the header, and leaves the map's own button to the map while no trees are mapped", async () => {
    await renderPage();
    const header = screen.getByTestId("page-header");
    expect(within(header).queryByRole("button", { name: "3D" })).toBeNull();
    expect(within(header).queryByRole("button", { name: "2D" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Map 3D view" })).toBeNull();
  });

  it("with trees mapped, the map's own 3D button raises the spheres and takes them away", async () => {
    vi.mocked(fetchOrchardTreeRows).mockResolvedValue({ names: ["T1"], coords: [36.0005, 0.0005] });
    await renderPage();
    const btn = await screen.findByRole("button", { name: "Map 3D view" });
    await userEvent.click(btn);
    expect(screen.getByRole("button", { name: "Map 3D view" })).toHaveAttribute("aria-pressed", "true");
    expect(MAP.easeTo).toHaveBeenCalledWith(expect.objectContaining({ pitch: 55 }));
    expect(MAP.layers.has("scouting-spheres")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Map 3D view" }));
    expect(MAP.layers.has("scouting-spheres")).toBe(false);
  });
});
