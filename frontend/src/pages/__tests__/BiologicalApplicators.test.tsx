import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicatorRow, ApplicatorsPayload } from "@/lib/biologicals-planning-api";

function row(over: Partial<ApplicatorRow>): ApplicatorRow {
  return {
    employee: "HR-1", employee_name: "Ann Chebet", image: "", rank: 1, assigned: 5, issued: 3, pending: 1,
    on_time: 2, on_time_pct: 67, overdue: 1, quantity: 7.5, places: 2,
    place_list: [{ place: "Block A", issued: 2, quantity: 5 }, { place: "Block B", issued: 1, quantity: 2.5 }],
    farms: ["Mutara"], last_activity: "2031-10-04 10:00:00", ...over,
  };
}

const PAYLOAD: ApplicatorsPayload = {
  from_date: "2031-09-05", to_date: "2031-10-04",
  kpis: {
    assigned: 6, issued: 3, pending: 1, overdue: 2, on_time: 2, on_time_pct: 67, quantity: 7.5, places: 2,
    applicators: 2, last_activity: "2031-10-04 10:00:00",
  },
  rows: [
    row({}),
    row({
      employee: "HR-2", employee_name: "Ben Kiprop", rank: null, assigned: 1, issued: 0, pending: 0, on_time: 0,
      on_time_pct: null, overdue: 1, quantity: 0, places: 0, place_list: [], last_activity: null,
    }),
  ],
  duties: [
    { duty: "BD-1", request: "BR-1", greenhouse: "Block A", farm: "Mutara", applicator: "HR-1", applicator_name: "Ann Chebet",
      predator: "Mite", stage: null, item_name: "Phytoseiulus", quantity: 2, uom: "BOT", planned_date: "2031-10-01",
      status: "Issued", issued_at: "2031-10-01 09:00:00", on_time: true },
  ],
  farms: null,
};

const fetchApplicators = vi.fn(async (..._a: unknown[]) => PAYLOAD);
vi.mock("@/lib/biologicals-planning-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/biologicals-planning-api")>()),
  fetchApplicators: (...a: unknown[]) => fetchApplicators(...a),
}));
vi.mock("@/hooks/use-crop-farms", () => ({ useCropFarms: () => ({ farms: {}, loading: false }) }));

const { BiologicalApplicators, placeNouns, lastThirtyDays } = await import("@/pages/BiologicalApplicators");

function shell(beds: string[]) {
  window.SCP = { bootstrap: { bed_crops: beds } } as typeof window.SCP;
}

describe("Personnel ▸ Biological Applicators", () => {
  beforeEach(() => {
    fetchApplicators.mockClear();
    shell(["rose"]);
  });
  afterEach(() => {
    window.SCP = undefined;
  });

  it("asks for the page's own crop, not roses", async () => {
    render(<BiologicalApplicators initialCrop="Avocado" />);
    await waitFor(() => expect(fetchApplicators).toHaveBeenCalled());
    expect(fetchApplicators.mock.calls[0][0]).toMatchObject({ crop: "Avocado", from_date: lastThirtyDays().from, to_date: lastThirtyDays().to });
  });

  it("shows the team figures: assigned, issued, pending, overdue, quantity, places", async () => {
    render(<BiologicalApplicators initialCrop="Avocado" />);
    expect(await screen.findByText("Duties assigned")).toBeInTheDocument();
    for (const label of ["Issued", "Pending", "Overdue", "Quantity applied", "Blocks covered"]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect((await screen.findAllByText("2 applicators")).length).toBe(2);
    expect(screen.getByText("67% on time")).toBeInTheDocument();
    expect(screen.getByText("last 2031-10-04")).toBeInTheDocument();
  });

  it("ranks applicators by duties issued and sets those with none apart", async () => {
    render(<BiologicalApplicators initialCrop="Avocado" />);
    const first = await screen.findByTestId("person-HR-1");
    expect(within(first).getByText("1")).toBeInTheDocument();
    expect(within(first).getByText("issued")).toBeInTheDocument();
    expect(screen.getByText("Nothing issued yet")).toBeInTheDocument();
    expect(within(screen.getByTestId("person-HR-2")).queryByText("issued")).toBeNull();
  });

  it("opens the top applicator's record with places, duties and the portrait facts", async () => {
    render(<BiologicalApplicators initialCrop="Avocado" />);
    const record = await screen.findByTestId("applicator-record");
    expect(within(record).getByText("Block A")).toBeInTheDocument();
    expect(within(record).getByText("Block B")).toBeInTheDocument();
    expect(within(record).getByText(/Phytoseiulus · 2 BOT/)).toBeInTheDocument();
    expect(within(record).getByText("Last activity")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("person-HR-2"));
    expect(within(screen.getByTestId("applicator-record")).getByText("Nothing issued in this range.")).toBeInTheDocument();
  });

  it("calls the places greenhouses for a bed crop and blocks otherwise", () => {
    expect(placeNouns("Rose").many).toBe("Greenhouses");
    expect(placeNouns("Avocado").many).toBe("Blocks");
    expect(placeNouns("Coffee").one).toBe("block");
  });
});
