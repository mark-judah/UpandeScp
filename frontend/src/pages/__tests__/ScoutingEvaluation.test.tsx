import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvaluationDetail, EvaluationListRow } from "@/lib/scout-evaluation-api";

const LIST: EvaluationListRow[] = [
  {
    name: "EVAL-1", date: "2031-10-04", crop: "Rose", evaluator: "HR-9", evaluator_name: "Eve Mwangi",
    status: "Finished", entries: 12, overall_accuracy: 81.3,
    scouts: [{ scout: "HR-1", scout_name: "Ann Chebet", accuracy: 90 }, { scout: "HR-2", scout_name: "Ben Kiprop", accuracy: 70 }],
  },
];

const DETAIL: EvaluationDetail = {
  name: "EVAL-1", date: "2031-10-04", crop: "Rose", evaluator: "HR-9", evaluator_name: "Eve Mwangi",
  status: "Finished", entries: 12, overall_accuracy: 81.3,
  scouts: [
    { scout: "HR-1", scout_name: "Ann Chebet", entries_compared: 5, items_compared: 8, accuracy: 90, avg_time_gap_minutes: 125, bed_matches: 6, zone_matches: 2 },
  ],
  matches: [
    {
      scout: "HR-1", scout_name: "Ann Chebet", greenhouse_or_block: "GH 01", bed_or_row: "Bed 4", zone: "Z1",
      subject_type: "Pest", subject: "THR", subject_name: "Thrips", stage: null, scout_count: 5, evaluator_count: 3,
      match_level: "Bed", distance_m: 6, evaluator_gps_accuracy: 4, scout_gps_accuracy: 5, time_gap_minutes: 3000,
      stale: 1, outcome: "Count differs", score: 0.7,
    },
    {
      scout: "HR-1", scout_name: "Ann Chebet", greenhouse_or_block: "GH 01", bed_or_row: null, zone: "Z2",
      subject_type: "Disease", subject: "DM", subject_name: "Downy mildew", stage: null, scout_count: null, evaluator_count: 2,
      match_level: "Zone", distance_m: null, evaluator_gps_accuracy: null, scout_gps_accuracy: null, time_gap_minutes: 30,
      stale: 0, outcome: "Missed by scout", score: 0,
    },
  ],
  cells: [{ greenhouse: "GH 01", cell: "Bed 4", x: 4, y: 1, scout_value: 5, evaluator_value: 3, difference: -2, highlight: true }],
  subjects: ["Thrips", "Downy mildew"],
};

const listEvaluations = vi.fn(async (..._a: unknown[]) => LIST);
const getEvaluation = vi.fn(async (..._a: unknown[]) => DETAIL);
vi.mock("@/lib/scout-evaluation-api", () => ({
  listEvaluations: (...a: unknown[]) => listEvaluations(...a),
  getEvaluation: (...a: unknown[]) => getEvaluation(...a),
}));
vi.mock("@/components/Map3D", () => ({ Map3D: () => <div data-testid="map3d" /> }));

const { ScoutingEvaluation, gapText } = await import("@/pages/ScoutingEvaluation");

describe("Personnel ▸ Scouting evaluation", () => {
  beforeEach(() => {
    listEvaluations.mockClear();
    getEvaluation.mockClear();
  });

  it("lists evaluations with evaluator, scouts picked up and accuracy, scoped to the crop", async () => {
    render(<ScoutingEvaluation initialCrop="Rose" />);
    const row = await screen.findByTestId("evaluation-EVAL-1");
    expect(within(row).getByText("2031-10-04")).toBeInTheDocument();
    expect(within(row).getByText(/Eve Mwangi · 2 scouts · 12 entries/)).toBeInTheDocument();
    expect(within(row).getByText("81.3%")).toBeInTheDocument();
    expect(listEvaluations.mock.calls[0][0]).toMatchObject({ crop: "Rose", scout: "", evaluator: "" });
  });

  it("opens the first evaluation: scout cards, matches, stale marker, 3D", async () => {
    render(<ScoutingEvaluation initialCrop="Rose" />);
    const card = await screen.findByTestId("scout-card-HR-1");
    expect(within(card).getByText("90%")).toBeInTheDocument();
    const rows = await screen.findAllByTestId("match-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Thrips")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Bed")).toBeInTheDocument();
    expect(within(rows[0]).getByText("6 m vs ±9 m")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Stale")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Count differs")).toBeInTheDocument();
    expect(within(rows[1]).queryByText("Stale")).toBeNull();
    expect(within(rows[1]).getByText("Missed by scout")).toBeInTheDocument();
    expect(await screen.findByTestId("map3d")).toBeInTheDocument();
    expect(getEvaluation).toHaveBeenCalledWith("EVAL-1", undefined);
  });

  it("formats the time between recordings", () => {
    expect(gapText(45)).toBe("45 min");
    expect(gapText(125)).toBe("2 h 5 min");
    expect(gapText(3000)).toBe("2 d 2 h");
    expect(gapText(null)).toBe("—");
  });

  it("shows a pending frame before the list lands", () => {
    listEvaluations.mockImplementationOnce(() => new Promise(() => {}));
    const { container } = render(<ScoutingEvaluation initialCrop="Rose" />);
    expect(container.querySelectorAll("[data-skeleton]").length).toBeGreaterThan(0);
    expect(screen.getByText("Scouting evaluation")).toBeInTheDocument();
  });

  it("says so when the range holds no evaluations", async () => {
    listEvaluations.mockResolvedValueOnce([]);
    render(<ScoutingEvaluation initialCrop="Rose" />);
    expect(await screen.findByText("No evaluations in this range.")).toBeInTheDocument();
    expect(userEvent).toBeDefined();
  });
});
