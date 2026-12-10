import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PerHaRanking, rankPerHa } from "../PerHaRanking";
import type { PerHaObservation } from "@/lib/cumulative-api";

const fig = (observation: string, per_ha: number | null, cumulative: number, kind: "pest" | "disease" = "pest") =>
  ({ block: "B", farm: "F", kind, observation, cumulative, area_ha: per_ha == null ? null : 2, per_ha, threshold_per_ha: 10, crossed_on: null, daily: [], scouts: [] }) as PerHaObservation;

describe("PerHaRanking", () => {
  it("ranks by count per hectare, the highest first", () => {
    expect(rankPerHa([fig("Mites", 2, 4), fig("Thrips", 12.4, 24.8), fig("Scale", 0.5, 1)]).map((f) => f.observation)).toEqual([
      "Thrips",
      "Mites",
      "Scale",
    ]);
  });

  it("falls back to the count where the block has no area", () => {
    expect(rankPerHa([fig("Mites", null, 3), fig("Thrips", null, 9)]).map((f) => f.observation)).toEqual(["Thrips", "Mites"]);
  });

  it("marks the highest in red when it is at or over its threshold", () => {
    render(<PerHaRanking figures={[fig("Mites", 2, 4), fig("Thrips", 12.4, 24.8)]} />);
    const rows = screen.getAllByTestId("per-ha-row");
    expect(rows[0]).toHaveTextContent("Thrips");
    expect(rows[0]).toHaveAttribute("data-top", "1");
    expect(rows[0]).toHaveAttribute("data-tone", "red");
    expect(rows[1]).not.toHaveAttribute("data-top");
    expect(rows[1]).not.toHaveAttribute("data-tone");
  });

  it("marks the highest in amber when it is still under its threshold", () => {
    render(<PerHaRanking figures={[fig("Mites", 2, 4), fig("Thrips", 9.9, 19.8)]} />);
    const rows = screen.getAllByTestId("per-ha-row");
    expect(rows[0]).toHaveAttribute("data-top", "1");
    expect(rows[0]).toHaveAttribute("data-tone", "amber");
  });

  it("gives a lower row a red pill when it is over its threshold too", () => {
    render(<PerHaRanking figures={[fig("Mites", 10, 20), fig("Thrips", 12.4, 24.8)]} />);
    const rows = screen.getAllByTestId("per-ha-row");
    expect(rows[0]).toHaveAttribute("data-tone", "red");
    expect(rows[1]).toHaveAttribute("data-tone", "over");
  });

  it("shows each row's threshold for the week beside its figure, and says when one is over", () => {
    const none = { ...fig("Scale", 1, 2), threshold_per_ha: 0 };
    render(<PerHaRanking figures={[fig("Thrips", 12.4, 24.8), fig("Mites", 2, 4), none]} />);
    const cells = screen.getAllByTestId("per-ha-threshold").map((c) => c.textContent);
    expect(cells[0]).toMatch(/^over 10/);
    expect(cells[1]).toMatch(/^10/);
    expect(cells[2]).toBe("none set");
  });

  it("says so when nothing was scouted", () => {
    render(<PerHaRanking figures={[]} />);
    expect(screen.getByText("Nothing scouted on this block that week.")).toBeInTheDocument();
  });
});
