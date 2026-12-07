import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const useDashboardAggregate = vi.fn();
const fetchCrops = vi.fn();

vi.mock("@/hooks/use-dashboard-aggregate", () => ({
  useDashboardAggregate: (...a: unknown[]) => useDashboardAggregate(...a),
}));
vi.mock("@/lib/scouting-api", () => ({
  fetchCrops: (...a: unknown[]) => fetchCrops(...a),
  DEFAULT_CROP: "Rose",
}));
const getThresholds = vi.fn();
vi.mock("@/lib/thresholds-api", () => ({
  getThresholds: (...a: unknown[]) => getThresholds(...a),
}));
vi.mock("@/components/TreePicker", () => ({ TreePicker: () => null }));
vi.mock("@/pages/trends/ChartPanel", () => ({ ChartPanel: () => null }));
vi.mock("@/components/LoadingOverlay", () => ({ LoadingOverlay: () => null }));

import { Trends, mergeThresholdMaps } from "@/pages/Trends";
import { waitFor } from "@testing-library/react";

beforeEach(() => {
  useDashboardAggregate.mockReset().mockReturnValue({
    data: null, loading: false, error: null, progress: null, reload: vi.fn(),
  });
  fetchCrops.mockReset().mockResolvedValue([]);
  getThresholds.mockReset().mockResolvedValue({ crop: "Rose", pests: [], diseases: [] });
});

describe("Trends follows the route crop", () => {
  it.each(["Rose", "Coffee"])("asks for %s trends and shows no crop picker", (crop) => {
    render(<Trends initialCrop={crop} />);
    expect(useDashboardAggregate).toHaveBeenCalledWith(
      "trends", expect.objectContaining({ crop }), true,
    );
    expect(fetchCrops).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Crop")).toBeNull();
  });
});

describe("Trends over a crop group", () => {
  it("asks for every crop of the selection and loads each crop's thresholds", async () => {
    render(<Trends initialCrop="Onion" crops={["Onion", "Potato"]} />);
    expect(useDashboardAggregate).toHaveBeenCalledWith(
      "trends", expect.objectContaining({ crop: JSON.stringify(["Onion", "Potato"]) }), true,
    );
    await waitFor(() => expect(getThresholds).toHaveBeenCalledTimes(2));
    expect(getThresholds).toHaveBeenCalledWith("Potato");
  });

  it("one picked crop asks for that crop alone", () => {
    render(<Trends initialCrop="Onion" crops={["Potato"]} />);
    expect(useDashboardAggregate).toHaveBeenCalledWith(
      "trends", expect.objectContaining({ crop: "Potato" }), true,
    );
  });

  it("the first crop to set a threshold keeps it", () => {
    const a = new Map([["pest::Thrips::", 1]]);
    const b = new Map([["pest::Thrips::", 2], ["pest::Aphids::", 3]]);
    const m = mergeThresholdMaps([a, b]);
    expect(m.get("pest::Thrips::")).toBe(1);
    expect(m.get("pest::Aphids::")).toBe(3);
    expect(mergeThresholdMaps([])).toEqual(new Map());
  });
});
