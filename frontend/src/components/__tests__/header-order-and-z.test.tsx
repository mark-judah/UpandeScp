import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PageToolbar } from "@/components/PageToolbar";
import { Z_LAYERS } from "@/lib/z-layers";

describe("header order", () => {
  it("renders date-keyed filters after the other filters and the tools", () => {
    render(
      <PageToolbar
        filters={[
          { key: "date-range", node: <span>DATE</span> },
          { key: "place", node: <span>PLACE</span> },
          { key: "obs", node: <span>OBS</span> },
        ]}
      >
        <span>TOOLS</span>
      </PageToolbar>,
    );
    const text = screen.getByTestId("page-toolbar").textContent;
    expect(text).toBe("PLACEOBSTOOLSDATE");
  });

  it("sorts a data-header-date control last among the tools by CSS", () => {
    render(
      <PageToolbar>
        <button data-header-date="">date</button>
        <button>reload</button>
      </PageToolbar>,
    );
    const tools = screen.getByTestId("page-toolbar").querySelector('[data-slot="tools"]')!;
    expect(tools.className).toContain("[&>[data-header-date]]:order-last");
  });
});

describe("z-index scale", () => {
  const css = readFileSync(resolve(__dirname, "../../index.css"), "utf8");
  const val = (name: string) => Number(new RegExp(`--z-${name}:\\s*(\\d+)`).exec(css)?.[1]);

  it("defines every layer, strictly ascending", () => {
    const order = ["map-layer", "map-panel", "map-control", "header", "sidebar", "overlay", "dialog", "viewer", "popover", "tooltip", "toast"];
    expect([...Z_LAYERS]).toEqual(order);
    const vals = order.map(val);
    vals.forEach((v) => expect(Number.isFinite(v)).toBe(true));
    for (let i = 1; i < vals.length; i++) expect(vals[i]).toBeGreaterThan(vals[i - 1]);
  });

  it("puts popovers (the date picker) above every map tier", () => {
    expect(val("popover")).toBeGreaterThan(val("map-control"));
    expect(val("popover")).toBeGreaterThan(1000); // Leaflet controls
  });

  it("popover content uses the token", () => {
    const src = readFileSync(resolve(__dirname, "../ui/popover.tsx"), "utf8");
    expect(src).toContain("z-[var(--z-popover)]");
  });
});

describe("crop picks its own farms", () => {
  it("PlaceMultiPicker offers only the route crop's farms", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    vi.doMock("@/hooks/use-crop-farm-names", () => ({ useCropFarmNames: () => new Set(["Endebess"]) }));
    const { PlaceMultiPicker } = await import("@/components/PlaceMultiPicker");
    render(
      <PlaceMultiPicker farms={["Endebess", "Lokitela"]} crop="Coffee" value={{ farms: [], greenhouses: [] }} onChange={() => {}} remember={false} />,
    );
    // one farm left, no greenhouses: the fixed label, never Lokitela
    expect(screen.getByText("Endebess")).toBeInTheDocument();
    expect(screen.queryByText("Lokitela")).toBeNull();
    vi.doUnmock("@/hooks/use-crop-farm-names");
  });
});
