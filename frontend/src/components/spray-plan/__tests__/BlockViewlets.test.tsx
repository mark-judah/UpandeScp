import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchBlockHeat = vi.fn();
// A plain function in front of the spy: the spy would track a rejected promise as unhandled.
let failing = false;
vi.mock("@/lib/block-heat-api", () => ({
  fetchBlockHeat: (...a: unknown[]) => {
    const r = fetchBlockHeat(...a);
    return failing ? new Promise((_, no) => setTimeout(() => no(new Error("offline")), 0)) : r;
  },
}));
vi.mock("@/lib/scouting-api", () => ({ fetchBlocksGeojson: vi.fn().mockResolvedValue({ type: "FeatureCollection", features: [] }) }));
vi.mock("@/lib/observation-colors", () => ({
  useObservationColors: () => ({ map: {}, pest: () => "#3366cc", disease: () => "#8b5cf6" }),
}));

import { BlockViewlets } from "@/components/spray-plan/BlockViewlets";
import type { OpenFieldBlock, OpenFieldGroup } from "@/lib/open-field";

const blk = (n: string): OpenFieldBlock => ({ name: `${n} - MUT`, label: n, farm: "Mutara", crop: "Potato", crop_label: "Potato", area_ha: 2, cost_center: null });
const groups: OpenFieldGroup[] = [
  { kind: "Pivot", name: "Pivot 1 - MUT", label: "Pivot 1", blocks: [blk("P1-B1"), blk("P1-B2"), blk("P1-B3")] },
];
const HEAT = {
  "P1-B1 - MUT": {
    visits: 4,
    obs: [{ kind: "pest", name: "Thrips", count: 9 }, { kind: "disease", name: "Rust", count: 2 }],
    locs: [[36.0005, -0.0095, 2], [36.0015, -0.0085, 2]],
    hits: [[0, 0, 1], [1, 0, 8], [1, 1, 2]],
  },
  "P1-B2 - MUT": { visits: 3, obs: [], locs: [[36.0, -0.01, 3]], hits: [] },
};

function Host({ targets }: { targets?: Record<string, string[]> }) {
  const [sel, setSel] = useState<string[]>([]);
  return (
    <>
      <BlockViewlets groups={groups} selected={sel} onChange={setSel} targets={targets} />
      <output data-testid="sel">{sel.join(",")}</output>
    </>
  );
}

beforeEach(() => {
  failing = false;
  fetchBlockHeat.mockReset().mockResolvedValue(HEAT);
});
const card = (n: string) => document.querySelector<HTMLElement>(`[data-block="${n} - MUT"]`)!;

describe("BlockViewlets", () => {
  it("asks for every block's heat in one call", async () => {
    render(<Host />);
    await waitFor(() => expect(fetchBlockHeat).toHaveBeenCalledTimes(1));
    expect(fetchBlockHeat.mock.calls[0][0]).toEqual(["P1-B1 - MUT", "P1-B2 - MUT", "P1-B3 - MUT"]);
  });

  it("shows a heat thumbnail, the top finds with counts and the level on a scouted card", async () => {
    render(<Host />);
    await waitFor(() => expect(within(card("P1-B1")).getByTestId("block-heat-thumb")).toBeInTheDocument());
    const c = within(card("P1-B1"));
    const chips = c.getAllByTestId("viewlet-chip");
    expect(chips.map((x) => x.textContent)).toEqual(["Thrips9", "Rust2"]);
    expect(c.getByTestId("viewlet-level")).toHaveTextContent("High");
    expect(c.getByTestId("block-heat-thumb")).toHaveAttribute("data-obs", "0");
  });

  it("says plainly when a block had nothing found or was not scouted", async () => {
    render(<Host />);
    await waitFor(() => expect(within(card("P1-B2")).getByText("Nothing found")).toBeInTheDocument());
    expect(within(card("P1-B3")).getByText("Not scouted lately")).toBeInTheDocument();
  });

  it("switches the card to a clicked pest or disease", async () => {
    render(<Host />);
    await waitFor(() => screen.getAllByTestId("viewlet-chip"));
    await userEvent.click(within(card("P1-B1")).getByRole("button", { name: /Rust/ }));
    expect(within(card("P1-B1")).getByTestId("block-heat-thumb")).toHaveAttribute("data-obs", "1");
  });

  it("follows the plan's target for a block and labels it", async () => {
    render(<Host targets={{ "P1-B1 - MUT": ["Rust"] }} />);
    await waitFor(() => expect(within(card("P1-B1")).getByTestId("viewlet-follows")).toBeInTheDocument());
    expect(within(card("P1-B1")).getByTestId("block-heat-thumb")).toHaveAttribute("data-obs", "1");
    expect(within(card("P1-B2")).queryByTestId("viewlet-follows")).toBeNull();
  });

  it("adds a block to the plan list from its card or its thumbnail, and removes it again", async () => {
    render(<Host />);
    await waitFor(() => screen.getAllByTestId("viewlet-chip"));
    await userEvent.click(screen.getByRole("checkbox", { name: "Plan P1-B2" }));
    await userEvent.click(within(card("P1-B1")).getByRole("button", { name: /Add P1-B1 to the plan/ }));
    expect(screen.getByTestId("sel")).toHaveTextContent("P1-B2 - MUT,P1-B1 - MUT");
    expect(card("P1-B1")).toHaveAttribute("data-selected", "true");
    await userEvent.click(within(card("P1-B1")).getByRole("button", { name: /Remove P1-B1 from the plan/ }));
    expect(screen.getByTestId("sel")).toHaveTextContent("P1-B2 - MUT");
  });

  it("selects a whole pivot and filters by search", async () => {
    render(<Host />);
    await userEvent.click(screen.getByRole("checkbox", { name: "Plan all of Pivot 1" }));
    expect(screen.getByTestId("sel").textContent).toBe("P1-B1 - MUT,P1-B2 - MUT,P1-B3 - MUT");
    await userEvent.type(screen.getByPlaceholderText(/Search blocks/), "B3");
    expect(card("P1-B1")).toBeNull();
    expect(card("P1-B3")).not.toBeNull();
  });

  it("still lists the cards when the heat call fails", async () => {
    failing = true;
    render(<Host />);
    await waitFor(() => expect(within(card("P1-B1")).getByText("Not scouted lately")).toBeInTheDocument());
    expect(card("P1-B3")).not.toBeNull();
  });
});
