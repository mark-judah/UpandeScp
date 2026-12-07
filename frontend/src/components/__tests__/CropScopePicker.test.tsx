import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CropScopePicker, scopePillText, toggleCrop } from "@/components/CropScopePicker";
import { GroupScopeProvider } from "@/components/group-scope";
import { PageToolbar } from "@/components/PageToolbar";
import type { GroupCrop } from "@/lib/crop-groups";

const CROPS: GroupCrop[] = [
  { name: "Onion", slug: "onion", label: "Onion", unit: "Triad" },
  { name: "Potato", slug: "potato", label: "Potato", unit: "Triad" },
  { name: "Cabbage", slug: "cabbage", label: "Cabbage", unit: "" },
];

describe("crop scope picker", () => {
  it("reads All / one / several", () => {
    expect(scopePillText(CROPS, [], true)).toBe("All 3 crops");
    expect(scopePillText(CROPS, ["potato"], true)).toBe("Potato");
    expect(scopePillText(CROPS, ["onion", "potato"], true)).toBe("2 crops");
    expect(scopePillText(CROPS, ["potato"], false)).toBe("Potato");
  });

  it("ticking keeps group order; none or every crop means all", () => {
    expect(toggleCrop(CROPS, [], "potato")).toEqual(["onion", "cabbage"]);
    expect(toggleCrop(CROPS, ["potato"], "onion")).toEqual(["onion", "potato"]);
    expect(toggleCrop(CROPS, ["potato"], "potato")).toEqual([]);
    expect(toggleCrop(CROPS, ["onion", "potato"], "cabbage")).toEqual([]);
  });

  it("multi mode offers All crops and each crop's unit", () => {
    const onChange = vi.fn();
    render(<CropScopePicker groupLabel="Pivots" crops={CROPS} selected={["onion"]} multi onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Pivots crops" }));
    expect(screen.getByText("All crops")).toBeTruthy();
    expect(screen.getAllByText("triads").length).toBe(2);
    fireEvent.click(screen.getByText("Potato"));
    expect(onChange).toHaveBeenCalledWith(["onion", "potato"]);
  });

  it("single mode picks one crop and says the page shows one at a time", () => {
    const onChange = vi.fn();
    render(<CropScopePicker groupLabel="Pivots" crops={CROPS} selected={["onion"]} multi={false} onChange={onChange} />);
    expect(screen.getByTestId("single-crop-note")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pivots crops" }));
    expect(screen.queryByText("All crops")).toBeNull();
    expect(screen.getByText(/one crop at a time for now/)).toBeTruthy();
    fireEvent.click(screen.getByText("Cabbage"));
    expect(onChange).toHaveBeenCalledWith(["cabbage"]);
  });

  it("the first toolbar of a group page draws the picker, a second one does not", () => {
    render(
      <GroupScopeProvider node={<span data-testid="picker">crops</span>}>
        <PageToolbar>
          <span>a</span>
        </PageToolbar>
        <PageToolbar>
          <span>b</span>
        </PageToolbar>
      </GroupScopeProvider>,
    );
    expect(screen.getAllByTestId("picker")).toHaveLength(1);
  });

  it("outside a group the toolbar has no picker", () => {
    render(
      <PageToolbar>
        <span>a</span>
      </PageToolbar>,
    );
    expect(screen.queryByTestId("crop-scope-picker")).toBeNull();
  });
});
