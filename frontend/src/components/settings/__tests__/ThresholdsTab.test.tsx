import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getThresholds = vi.fn();
const saveThresholds = vi.fn();
const listCrops = vi.fn();
vi.mock("@/lib/thresholds-api", () => ({
  getThresholds: (...a: unknown[]) => getThresholds(...a),
  saveThresholds: (...a: unknown[]) => saveThresholds(...a),
  listCrops: (...a: unknown[]) => listCrops(...a),
}));

import { ThresholdsTab } from "@/components/settings/ThresholdsTab";

beforeEach(() => {
  getThresholds.mockReset().mockImplementation(async (crop: string) => ({ crop, pests: [], diseases: [] }));
  saveThresholds.mockReset().mockResolvedValue({ ok: true });
  listCrops.mockReset().mockResolvedValue(["Avocado", "Coffee", "Rose"]);
});

describe("ThresholdsTab", () => {
  it("loads the route crop and has no crop picker", async () => {
    render(<ThresholdsTab crop="Avocado" />);
    await waitFor(() => expect(getThresholds).toHaveBeenCalledWith("Avocado"));
    expect(listCrops).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Crop")).toBeNull();
  });

  it("follows the prop when the route crop changes", async () => {
    const { rerender } = render(<ThresholdsTab crop="Avocado" />);
    await waitFor(() => expect(getThresholds).toHaveBeenCalledWith("Avocado"));
    rerender(<ThresholdsTab crop="Coffee" />);
    await waitFor(() => expect(getThresholds).toHaveBeenLastCalledWith("Coffee"));
  });

  it("saves under the route crop", async () => {
    render(<ThresholdsTab crop="Avocado" />);
    const save = await screen.findByRole("button", { name: /save/i });
    await waitFor(() => expect(save).not.toBeDisabled());
    await userEvent.click(save);
    expect(saveThresholds).toHaveBeenCalledWith("Avocado", { crop: "Avocado", pests: [], diseases: [] });
  });

  const rose = {
    crop: "Rose",
    station: "zone",
    pests: [
      {
        row: "p1", pest: "Thrips", measure: "Count", count_allowed: true, invalid: false,
        low: 0, moderate: 1, high: 2,
        stages: [
          { row: "s1", stage: "Adult", reading_type: "Count", low: 0, moderate: 0, high: 0, invalid: false,
            role: "Life stage", weight: 0, master_weight: 1 },
          { row: "s2", stage: "Damages", reading_type: "Checkbox", low: 0, moderate: 0, high: 0, invalid: false,
            role: "Sign", weight: 0, master_weight: 1 },
        ],
      },
      { row: "p2", pest: "Scale Insects", measure: "Percentage", count_allowed: false, invalid: false,
        low: 0, moderate: 10, high: 30, stages: [] },
    ],
    diseases: [
      { row: "d1", disease: "Downy Mildew", measure: "Percentage", count_allowed: false, invalid: false,
        low: 0, moderate: 0, high: 0,
        stages: [{ row: "ds1", stage: "Active", reading_type: "Range", low: 0, moderate: 0, high: 0, invalid: false }] },
    ],
  };
  const misordered = {
    row: "p3", pest: "Aphids", measure: "Percentage", count_allowed: true, invalid: true,
    low: 1, moderate: 0.4, high: 2, stages: [],
  };

  it("offers Count only where scouts record a number, with a hint", async () => {
    getThresholds.mockResolvedValue(rose);
    render(<ThresholdsTab crop="Rose" />);
    const scale = await screen.findByTestId("threshold-row-p2");
    expect(within(scale).getByRole("radio", { name: "Count" })).toBeDisabled();
    expect(within(scale).getByTestId("count-hint-p2")).toHaveTextContent("Count needs a stage scouts record as a number");
    expect(within(screen.getByTestId("threshold-row-p1")).getByRole("radio", { name: "Count" })).not.toBeDisabled();
  });

  it("suffixes bands in the measure's unit; a tick-box stage under Count reads %", async () => {
    getThresholds.mockResolvedValue(rose);
    render(<ThresholdsTab crop="Rose" />);
    const thrips = await screen.findByTestId("threshold-row-p1");
    expect(within(thrips).getAllByText("per zone")).toHaveLength(6);   // row + Adult
    expect(within(thrips).getAllByText("%")).toHaveLength(3);          // Damages
    await userEvent.click(within(thrips).getByRole("radio", { name: "Percentage" }));
    expect(within(thrips).queryAllByText("per zone")).toHaveLength(0);
    expect(within(thrips).getAllByText("%")).toHaveLength(9);
  });

  it("flags misordered bands inline and holds Save until they rise", async () => {
    getThresholds.mockResolvedValue({ ...rose, pests: [...rose.pests, misordered] });
    render(<ThresholdsTab crop="Rose" />);
    expect(await screen.findByTestId("band-error-p3")).toHaveTextContent("must rise");
    expect(screen.getByTestId("band-save-note")).toBeTruthy();
    expect(screen.getByTestId("threshold-row-p3")).toHaveAttribute("data-invalid", "true");
    const save = screen.getByRole("button", { name: /save/i });
    expect(save).toBeDisabled();
    await userEvent.clear(within(screen.getByTestId("threshold-row-p3")).getByLabelText("Low"));
    expect(screen.queryByTestId("band-error-p3")).toBeNull();
    expect(save).not.toBeDisabled();
  });

  it("sends the chosen measure on save", async () => {
    getThresholds.mockResolvedValue(rose);
    render(<ThresholdsTab crop="Rose" />);
    const thrips = await screen.findByTestId("threshold-row-p1");
    await userEvent.click(within(thrips).getByRole("radio", { name: "Percentage" }));
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(saveThresholds.mock.calls[0][1].pests[0].measure).toBe("Percentage");
  });

  it("shows each pest stage's role and its crop weight, the stage's own weight as placeholder", async () => {
    getThresholds.mockResolvedValue({
      ...rose,
      pests: [{ ...rose.pests[0], stages: [{ ...rose.pests[0].stages[0], weight: 0.5 }, rose.pests[0].stages[1]] }, rose.pests[1]],
    });
    render(<ThresholdsTab crop="Rose" />);
    const thrips = await screen.findByTestId("threshold-row-p1");
    expect(within(thrips).getByTestId("stage-role-s1")).toHaveTextContent("Life stage");
    expect(within(thrips).getByTestId("stage-role-s2")).toHaveTextContent("Sign");
    expect(within(thrips).getByLabelText("Weight for Adult")).toHaveValue("0.5");
    const adult = within(thrips).getByLabelText("Weight for Adult");
    expect(adult).toHaveAttribute("placeholder", "1");
    expect(thrips.innerHTML).not.toMatch(/border-l-|border-left/);
  });

  it("shows no role or weight on a disease stage", async () => {
    getThresholds.mockResolvedValue(rose);
    render(<ThresholdsTab crop="Rose" />);
    const downy = await screen.findByTestId("threshold-row-d1");
    expect(within(downy).queryByTestId("stage-role-ds1")).toBeNull();
    expect(within(downy).queryByLabelText("Weight for Active")).toBeNull();
  });

  it("sends a weight override on save, and an emptied weight as 0", async () => {
    getThresholds.mockResolvedValue(rose);
    render(<ThresholdsTab crop="Rose" />);
    const thrips = await screen.findByTestId("threshold-row-p1");
    fireEvent.change(within(thrips).getByLabelText("Weight for Adult"), { target: { value: "0.5" } });
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(saveThresholds.mock.calls[0][1].pests[0].stages[0].weight).toBe(0.5);
    fireEvent.change(within(thrips).getByLabelText("Weight for Adult"), { target: { value: "" } });
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(saveThresholds.mock.calls[1][1].pests[0].stages[0].weight).toBe(0);
  });

  it("flags an out-of-range weight inline instead of clamping it", async () => {
    getThresholds.mockResolvedValue(rose);
    render(<ThresholdsTab crop="Rose" />);
    const thrips = await screen.findByTestId("threshold-row-p1");
    fireEvent.change(within(thrips).getByLabelText("Weight for Adult"), { target: { value: "101" } });
    expect(within(thrips).getByTestId("weight-error-Adult")).toHaveTextContent("0 to 100");
    fireEvent.change(within(thrips).getByLabelText("Weight for Adult"), { target: { value: "100" } });
    expect(within(thrips).queryByTestId("weight-error-Adult")).toBeNull();
  });

  it("blocks Save while a weight is invalid, and frees it once fixed", async () => {
    getThresholds.mockResolvedValue(rose);
    render(<ThresholdsTab crop="Rose" />);
    const thrips = await screen.findByTestId("threshold-row-p1");
    const weight = within(thrips).getByLabelText("Weight for Adult");
    const save = screen.getByRole("button", { name: /save/i });
    for (const bad of ["abc", "-1", "101", "Infinity"]) {
      fireEvent.change(weight, { target: { value: bad } });
      expect(save).toBeDisabled();
      expect(screen.getByTestId("weight-save-note")).toBeInTheDocument();
    }
    await userEvent.click(save);
    expect(saveThresholds).not.toHaveBeenCalled();
    fireEvent.change(weight, { target: { value: "0.5" } });
    expect(save).not.toBeDisabled();
    expect(screen.queryByTestId("weight-save-note")).toBeNull();
  });

  it("an invalid weight stops blocking Save once its field is hidden", async () => {
    getThresholds.mockResolvedValue(rose);
    render(<ThresholdsTab crop="Rose" />);
    const thrips = await screen.findByTestId("threshold-row-p1");
    fireEvent.change(within(thrips).getByLabelText("Weight for Adult"), { target: { value: "101" } });
    expect(screen.getByRole("button", { name: /save/i })).toBeDisabled();
    await userEvent.click(within(thrips).getByRole("radio", { name: "Percentage" }));
    expect(within(thrips).queryByLabelText("Weight for Adult")).toBeNull();
    expect(screen.getByRole("button", { name: /save/i })).not.toBeDisabled();
  });

  it("shows a weight only on a counted Life stage or Form of a Count pest row", async () => {
    const thrips = rose.pests[0];
    getThresholds.mockResolvedValue({
      ...rose,
      pests: [
        { ...thrips, stages: [
          ...thrips.stages,
          { row: "s3", stage: "Motiles", reading_type: "Count", low: 0, moderate: 0, high: 0, invalid: false,
            role: "Form", weight: 0, master_weight: 1 },
          { row: "s4", stage: "Eggs", reading_type: "Checkbox", low: 0, moderate: 0, high: 0, invalid: false,
            role: "Life stage", weight: 0, master_weight: 1 },
        ] },
        { ...thrips, row: "p9", pest: "Mites", measure: "Percentage", stages: [
          { ...thrips.stages[0], row: "m1", stage: "Larvae" },
        ] },
      ],
    });
    render(<ThresholdsTab crop="Rose" />);
    const count = await screen.findByTestId("threshold-row-p1");
    expect(within(count).getByLabelText("Weight for Adult")).toBeInTheDocument();     // Life stage, counted
    expect(within(count).getByLabelText("Weight for Motiles")).toBeInTheDocument();   // Form, counted
    expect(within(count).queryByLabelText("Weight for Damages")).toBeNull();          // Sign
    expect(within(count).queryByLabelText("Weight for Eggs")).toBeNull();             // tick-box stage
    expect(within(screen.getByTestId("threshold-row-p9")).queryByLabelText("Weight for Larvae")).toBeNull();  // Percentage row
  });
});

describe("ThresholdsTab cumulative per ha", () => {
  const row = (extra = {}) => ({
    row: "p1", pest: "Mosquito Bugs", measure: "Count", count_allowed: true, invalid: false,
    low: 0, moderate: 1, high: 2, stages: [], ...extra,
  });
  const avocado = {
    crop: "Avocado", station: "tree", per_ha: true, tree_hot_spots: true,
    pests: [row({ cumulative_per_ha: 4, week_per_ha: 4.4 })],
    diseases: [{ row: "d1", disease: "Anthracnose", measure: "Percentage", count_allowed: false, invalid: false,
      low: 0, moderate: 0, high: 0, cumulative_per_ha: 0, week_per_ha: null, stages: [] }],
  };

  it("shows the per-ha field on every pest and disease of a block crop, with the explanation", async () => {
    getThresholds.mockResolvedValue(avocado);
    render(<ThresholdsTab crop="Avocado" />);
    expect(await screen.findByLabelText("Cumulative per ha for Mosquito Bugs")).toHaveValue(4);
    expect(screen.getByLabelText("Cumulative per ha for Anthracnose")).toHaveValue(0);
    expect(screen.getByTestId("per-ha-week-p1")).toHaveTextContent("4.40 / ha");
    expect(screen.queryByTestId("per-ha-week-d1")).toBeNull();
    expect(screen.getByTestId("per-ha-note")).toHaveTextContent(/first time a block/);
  });

  it("titles the two levels side by side on a block crop, each with its explanation", async () => {
    getThresholds.mockResolvedValue(avocado);
    render(<ThresholdsTab crop="Avocado" />);
    expect(await screen.findByTestId("per-tree-label-p1")).toHaveTextContent("Per tree (hot spots)");
    expect(screen.getByTestId("per-ha-p1")).toHaveTextContent("Per hectare, this week (block alert)");
    expect(screen.getByTestId("per-tree-note")).toHaveTextContent(/neighbouring trees at Moderate or above/);
    expect(screen.getByTestId("per-ha-note")).toHaveTextContent(/Both levels run together/);
  });

  it("keeps only the per-ha level for a block crop with no mapped trees (a pivot)", async () => {
    getThresholds.mockResolvedValue({ ...avocado, tree_hot_spots: false });
    render(<ThresholdsTab crop="Avocado" />);
    await screen.findByTestId("per-ha-p1");
    expect(screen.queryByTestId("per-tree-label-p1")).toBeNull();
    expect(screen.queryByTestId("per-tree-note")).toBeNull();
    expect(screen.getByTestId("per-ha-note")).not.toHaveTextContent(/Both levels/);
  });

  it("leaves a greenhouse crop's bands unlabelled by level", async () => {
    getThresholds.mockResolvedValue({ ...avocado, crop: "Rose", station: "zone", per_ha: false, tree_hot_spots: false,
      pests: [row()], diseases: [] });
    render(<ThresholdsTab crop="Rose" />);
    await screen.findByTestId("threshold-row-p1");
    expect(screen.queryByTestId("per-tree-label-p1")).toBeNull();
    expect(screen.queryByTestId("per-tree-note")).toBeNull();
  });

  it("hides it for a crop that is not block-grown", async () => {
    getThresholds.mockResolvedValue({ ...avocado, crop: "Rose", station: "zone", per_ha: false, tree_hot_spots: false,
      pests: [row()], diseases: [] });
    render(<ThresholdsTab crop="Rose" />);
    await screen.findByTestId("threshold-row-p1");
    expect(screen.queryByLabelText(/Cumulative per ha for/)).toBeNull();
    expect(screen.queryByTestId("per-ha-note")).toBeNull();
  });

  it("saves the edited line", async () => {
    getThresholds.mockResolvedValue(avocado);
    render(<ThresholdsTab crop="Avocado" />);
    const input = await screen.findByLabelText("Cumulative per ha for Mosquito Bugs");
    fireEvent.change(input, { target: { value: "6.5" } });
    const save = screen.getByRole("button", { name: /save/i });
    await waitFor(() => expect(save).not.toBeDisabled());
    await userEvent.click(save);
    const sent = saveThresholds.mock.calls[0][1];
    expect(sent.pests[0].cumulative_per_ha).toBe(6.5);
    expect(sent.diseases[0].cumulative_per_ha).toBe(0);
  });

  describe("band switches", () => {
    const scale = { row: "p2", pest: "Scale Insects", measure: "Percentage", count_allowed: false, invalid: false,
      low: 0, moderate: 10, high: 30, stages: [] };
    const misordered = { row: "p3", pest: "Aphids", measure: "Percentage", count_allowed: true, invalid: false,
      low: 1, moderate: 5, high: 2, stages: [] };
    const rose = { crop: "Rose", station: "zone", pests: [scale], diseases: [] };
    it("a switched-off band keeps its value, is disabled, and is sent as off", async () => {
      getThresholds.mockResolvedValue(rose);
      render(<ThresholdsTab crop="Rose" />);
      const r = await screen.findByTestId("threshold-row-p2");
      const mod = within(r).getByLabelText("Moderate");
      expect(mod).not.toBeDisabled();
      await userEvent.click(within(r).getByRole("checkbox", { name: "Moderate band on" }));
      expect(within(r).getByLabelText("Moderate")).toBeDisabled();
      expect(within(r).getByLabelText("Moderate")).toHaveValue(10);
      await userEvent.click(screen.getByRole("button", { name: /save/i }));
      const sent = saveThresholds.mock.calls[0][1];
      expect(sent.pests[0].moderate_on).toBe(false);
      expect(sent.pests[0].moderate).toBe(10);
    });

    it("a misordered band stops being an error once it is switched off", async () => {
      getThresholds.mockResolvedValue({ ...rose, pests: [misordered] });
      render(<ThresholdsTab crop="Rose" />);
      const r = await screen.findByTestId("threshold-row-p3");
      expect(within(r).getByTestId("band-error-p3")).toBeInTheDocument();
      await userEvent.click(within(r).getByRole("checkbox", { name: "Moderate band on" }));
      expect(within(r).queryByTestId("band-error-p3")).toBeNull();
    });

    it("every band is on when the server sends no switches", async () => {
      getThresholds.mockResolvedValue(rose);
      render(<ThresholdsTab crop="Rose" />);
      const r = await screen.findByTestId("threshold-row-p2");
      for (const b of ["Low", "Moderate", "High"])
        expect(within(r).getByRole("checkbox", { name: `${b} band on` })).toBeChecked();
    });

    it("per ha shows Low and Moderate (off by default) beside the High line, each switchable", async () => {
      getThresholds.mockResolvedValue(avocado);
      render(<ThresholdsTab crop="Avocado" />);
      const ha = await screen.findByTestId("per-ha-p1");
      expect(within(ha).getByRole("checkbox", { name: "Per ha Low for Mosquito Bugs band on" })).not.toBeChecked();
      expect(within(ha).getByRole("checkbox", { name: "Per ha Moderate for Mosquito Bugs band on" })).not.toBeChecked();
      expect(within(ha).getByRole("checkbox", { name: "Cumulative per ha for Mosquito Bugs band on" })).toBeChecked();
      await userEvent.click(within(ha).getByRole("checkbox", { name: "Per ha Moderate for Mosquito Bugs band on" }));
      fireEvent.change(within(ha).getByLabelText("Per ha Moderate for Mosquito Bugs"), { target: { value: "2" } });
      await userEvent.click(screen.getByRole("button", { name: /save/i }));
      const sent = saveThresholds.mock.calls[0][1].pests[0];
      expect(sent.per_ha_moderate_on).toBe(true);
      expect(sent.per_ha_moderate).toBe(2);
      expect(sent.cumulative_per_ha).toBe(4);
    });

    it("flags per ha bands that do not rise and lets the top band be switched off", async () => {
      getThresholds.mockResolvedValue({ ...avocado, pests: [row({ cumulative_per_ha: 4, per_ha_moderate: 9, per_ha_moderate_on: true })] });
      render(<ThresholdsTab crop="Avocado" />);
      const ha = await screen.findByTestId("per-ha-p1");
      expect(within(ha).getByTestId("per-ha-error-p1")).toBeInTheDocument();
      await userEvent.click(within(ha).getByRole("checkbox", { name: "Cumulative per ha for Mosquito Bugs band on" }));
      expect(within(ha).queryByTestId("per-ha-error-p1")).toBeNull();
    });
  });
});
