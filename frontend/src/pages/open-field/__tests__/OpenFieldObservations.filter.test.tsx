import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/observation-colors", () => ({
  useObservationColors: () => ({ map: {}, pest: () => "#3366cc", disease: () => "#8b5cf6" }),
}));
vi.mock("@/lib/cumulative-api", () => ({ fetchRoundPerHa: () => Promise.resolve(null), perHaLabel: () => "" }));
vi.mock("@/lib/thresholds-api", () => ({ getThresholds: () => Promise.resolve({}) }));
vi.mock("@/lib/hot-spot-focus", () => ({ takeHotSpotFocus: () => null }));

const DATA = {
  entries: [
    { triad: "D2 1 1", pests_scouting_entry: [{ pest: "Thrips", count: 5 }], diseases_scouting_entry: [] },
    { triad: "D2 1 2", pests_scouting_entry: [{ pest: "Mites", count: 2 }], diseases_scouting_entry: [{ disease: "Rust" }] },
  ],
} as never;

// The shared map is replaced by a probe that renders the view's header controls, panel and legend.
let lastView: any = null;
vi.mock("../OpenFieldTreeMap", () => ({
  OpenFieldTreeMap: ({ view }: { view: any }) => {
    lastView = view;
    return (
      <div>
        <div data-testid="header">{view.headerControlsFor?.(DATA, false)}</div>
        <div data-testid="panel">{view.renderPanel(DATA, false)}</div>
        <div data-testid="legend">{view.renderLegend?.(DATA, false)}</div>
      </div>
    );
  },
}));

import { OpenFieldObservations } from "../OpenFieldObservations";

describe("Observations filter", () => {
  it("has no All / Pests / Diseases pill; the picker sits in the header with no Clear while on all", () => {
    render(<OpenFieldObservations crop="Coffee" />);
    expect(screen.queryByRole("button", { name: "Pests" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Diseases" })).toBeNull();
    expect(screen.getByTestId("header").querySelector('[aria-label="Pests and diseases"]')).not.toBeNull();
    expect(screen.queryByText("Clear filters")).toBeNull();
    expect(lastView.patchObservation).toBeNull();
    expect(lastView.findingFilter({ kind: "pest", name: "Thrips" })).toBe(true);
  });

  it("clicking a panel row selects only that one (single mode); again goes back to all", async () => {
    render(<OpenFieldObservations crop="Coffee" />);
    const panel = () => screen.getByTestId("panel");
    await userEvent.click(panel().querySelector('button[title^="Show only Thrips"]')!);
    expect(lastView.patchObservation).toEqual({ kind: "pest", name: "Thrips" });
    expect(lastView.findingFilter({ kind: "pest", name: "Mites" })).toBe(false);
    expect(screen.getByText("Clear filters")).toBeTruthy();
    expect(screen.getByTestId("legend").textContent).toContain("Thrips level");
    await userEvent.click(panel().querySelector('button[title="Back to all"]')!);
    expect(lastView.patchObservation).toBeNull();
    expect(screen.queryByText("Clear filters")).toBeNull();
  });

  it("several selected: dominant among them, no single-pest scale; Clear filters resets", async () => {
    render(<OpenFieldObservations crop="Coffee" />);
    await userEvent.click(screen.getByRole("button", { name: "Pests and diseases" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Thrips" }));
    expect(lastView.patchObservation).toBeNull(); // Mites + Rust left
    expect(lastView.findingFilter({ kind: "pest", name: "Thrips" })).toBe(false);
    expect(lastView.findingFilter({ kind: "pest", name: "Mites" })).toBe(true);
    // t1 only had Thrips (deselected) -> not painted; t2's dominant is Mites (2 > Rust 1)
    const paint = lastView.triadPaint.derive(DATA) as Map<string, { color: string }>;
    expect([...paint.keys()]).toEqual(["D2 1 2"]);
    await userEvent.click(screen.getByText("Clear filters"));
    expect(lastView.findingFilter({ kind: "pest", name: "Thrips" })).toBe(true);
  });
});
