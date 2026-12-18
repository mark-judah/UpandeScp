import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/frappe", () => ({
  call: vi.fn(async () => ({ ready: [{ farm: "Lokitela", blocks: 78 }], blocked: [] })),
}));

import { WeeklyScoutingPdfCard, lastWeek, weeklyPdfUrl } from "../WeeklyScoutingPdfCard";

describe("WeeklyScoutingPdfCard", () => {
  beforeEach(() => vi.clearAllMocks());

  it("builds the download url for the crop, week and farm", () => {
    const u = weeklyPdfUrl("Avocado", "2026-10-12", "Lokitela");
    expect(u).toContain("notify.weekly_pdf.download_weekly_scouting_pdf");
    expect(u).toContain("crop=Avocado");
    expect(u).toContain("week_day=2026-10-12");
    expect(u).toContain("farm=Lokitela");
  });

  it("defaults to the Monday of the week just ended", () => {
    expect(lastWeek(new Date(2026, 11, 18))).toEqual({ from: "2026-12-07", to: "2026-12-13" });
  });

  it("offers a Download PDF button with farm and week pills, no native controls", async () => {
    const { container } = render(<WeeklyScoutingPdfCard crop="Avocado" />);
    expect(screen.getByRole("button", { name: /download pdf/i })).toBeTruthy();
    expect(screen.getByLabelText("Farm")).toBeTruthy();
    expect(screen.getByLabelText("Week")).toBeTruthy();
    expect(container.querySelector("select, input[type=date]")).toBeNull();
    await waitFor(() => expect(screen.getByLabelText("Farm")).toBeTruthy());
  });

  it("navigates to the pdf endpoint on click", () => {
    const loc = { href: "" };
    Object.defineProperty(window, "location", { value: loc, writable: true });
    render(<WeeklyScoutingPdfCard crop="Avocado" />);
    fireEvent.click(screen.getByRole("button", { name: /download pdf/i }));
    expect(loc.href).toContain("download_weekly_scouting_pdf");
    expect(loc.href).toContain("crop=Avocado");
  });
});
