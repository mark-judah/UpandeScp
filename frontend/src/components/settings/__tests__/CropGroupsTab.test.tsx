import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const call = vi.fn();
vi.mock("@/lib/frappe", async (orig) => ({
  ...(await orig<typeof import("@/lib/frappe")>()),
  call: (...a: unknown[]) => call(...a),
}));

import { CropGroupsTab, CopyPreview } from "@/components/settings/CropGroupsTab";
import type { CopyPlan, CropGroupSettings } from "@/lib/crop-groups";

const crop = (c: string, unit: string, link = "", group = "") => ({
  crop: c, label: c, slug: c.toLowerCase(), primary_unit: unit, block_grown: unit !== "Zone",
  production_field_crop: link, group,
});

const SETTINGS = (production: boolean): CropGroupSettings => ({
  groups: [
    {
      name: "Pivots", group_name: "Pivots", slug: "pivots", enabled: 1, sort_order: 1,
      source: "Production Section", source_name: "Pivots", crops: ["Onion"], unit: "Triad",
    },
  ],
  production_available: production,
  can_manage: true,
  crops: [
    crop("Onion", "Triad", "Onion", "Pivots"), crop("Potato", "Triad"), crop("Rose", "Zone"), crop("New", ""),
    crop("Cabbage", "Triad", "", "Veg"),
  ],
  field_crops: production ? ["Onion", "Maize"] : [],
});

describe("Settings ▸ Crop groups", () => {
  beforeEach(() => {
    call.mockReset();
    // jsdom lacks what Radix Select calls when it opens
    const proto = Element.prototype as unknown as Record<string, unknown>;
    proto.hasPointerCapture ??= () => false;
    proto.setPointerCapture ??= () => {};
    proto.releasePointerCapture ??= () => {};
    proto.scrollIntoView ??= () => {};
  });

  it("a crop on another unit is disabled with the reason; unknown units stay open", async () => {
    call.mockResolvedValue(SETTINGS(true));
    render(<CropGroupsTab />);
    await waitFor(() => screen.getByTestId("crop-group-row"));
    fireEvent.click(screen.getByRole("button", { name: "Crops in this group" }));
    const rose = screen.getByTestId("group-crop-rose");
    expect(rose.getAttribute("aria-disabled")).toBe("true");
    expect(rose.getAttribute("title")).toContain("cannot share a group");
    expect(screen.getByTestId("group-crop-new").getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByTestId("group-crop-potato").getAttribute("aria-disabled")).toBeNull();
  });

  it("a crop in another group is disabled, naming the group; the group's own crops stay open", async () => {
    call.mockResolvedValue(SETTINGS(true));
    render(<CropGroupsTab />);
    await waitFor(() => screen.getByTestId("crop-group-row"));
    fireEvent.click(screen.getByRole("button", { name: "Crops in this group" }));
    const cabbage = screen.getByTestId("group-crop-cabbage");
    expect(cabbage.getAttribute("aria-disabled")).toBe("true");
    expect(cabbage.getAttribute("title")).toContain("already in Veg");
    expect(cabbage.textContent).toContain("in Veg");
    expect(screen.getByTestId("group-crop-onion").getAttribute("aria-disabled")).toBeNull();
  });

  it("shows and saves the dose basis", async () => {
    call.mockResolvedValue(SETTINGS(true));
    render(<CropGroupsTab />);
    await waitFor(() => screen.getByTestId("crop-group-row"));
    const sel = screen.getByRole("combobox", { name: "Dose chemicals by" });
    expect(sel.textContent).toContain("Farm rule (blocks by area, greenhouses by water)");
    await userEvent.click(sel);
    expect(
      (await screen.findAllByRole("option")).map((o) => o.textContent),
    ).toEqual(["Farm rule (blocks by area, greenhouses by water)", "Area", "Water"]);
    await userEvent.click(screen.getByRole("option", { name: "Area" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Dose chemicals by" }).textContent).toBe("Area"));
    call.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith(
        expect.stringContaining("save_crop_group"),
        expect.objectContaining({ name: "Pivots", rate_basis: "Hectarage" }),
      ),
    );
  });

  it("Copy from Production only shows where production is installed", async () => {
    call.mockResolvedValue(SETTINGS(false));
    const { unmount } = render(<CropGroupsTab />);
    await waitFor(() => screen.getByTestId("crop-group-row"));
    expect(screen.queryByText("Copy from Production")).toBeNull();
    unmount();
    call.mockResolvedValue(SETTINGS(true));
    render(<CropGroupsTab />);
    await waitFor(() => screen.getByText("Copy from Production"));
  });

  it("the preview names splits, unmapped Production crops and skipped groups", () => {
    const plan: CopyPlan = {
      source: "Production Section", production_available: true, applied: false, autolinked: { Corn: "Maize" },
      stale: [],
      skipped: [{ crop: "Potato", group_name: "Roots", source_name: "Pivots" }],
      unmapped: [{ source_name: "Pivots", field_crops: ["Lettuce"] }],
      groups: [
        { action: "create", name: null, group_name: "Pivots · Triads", source_name: "Pivots", crops: ["Onion"], unit: "Triad", added: ["Onion"], removed: [], note: "Pivots mixes scouting units; these are its triads crops." },
        { action: "conflict", name: "Phases", group_name: "Phases", source_name: "Phases", crops: ["Avocado"], unit: "", added: [], removed: [], note: "A Manual group is already called Phases; it is left alone." },
      ],
    };
    render(<CopyPreview plan={plan} labelOf={(c) => c} />);
    expect(screen.getByText("Pivots · Triads")).toBeTruthy();
    expect(screen.getByText(/mixes scouting units/)).toBeTruthy();
    expect(screen.getByText(/Pivots: Lettuce/)).toBeTruthy();
    expect(screen.getByText("Skipped")).toBeTruthy();
    expect(screen.getByText(/Corn → Maize/)).toBeTruthy();
    expect(screen.getByTestId("copy-skipped").textContent).toContain("Potato in Roots");
  });
});
