import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StepBar, isSingleStore, visibleSteps } from "../StepBar";
import type { CycleStage } from "@/lib/procurement-api";

const keys = ["collecting", "consolidation", "ordered", "received", "allocated", "transferred", "closed"];
const labels = ["Collecting", "Consolidation", "Ordered", "Received", "Allocated", "Transferred", "Closed"];

function stage(current: number, over: Partial<CycleStage> = {}): CycleStage {
  return {
    status: "Consolidation",
    steps: keys.map((key, i) => ({
      key,
      label: labels[i],
      state: i < current ? "done" : i === current ? "current" : "todo",
    })),
    waiting_on: "the General Manager",
    next_action: "Lock every line, then raise the order",
    blockers: [],
    ...over,
  };
}

describe("StepBar", () => {
  it("marks done, current and to-do steps", () => {
    render(<StepBar stage={stage(1)} />);
    const items = screen.getAllByRole("listitem");
    expect(items.map((i) => i.getAttribute("data-state"))).toEqual([
      "done", "current", "todo", "todo", "todo", "todo", "todo",
    ]);
    expect(within(items[1]).getByText("Consolidation").closest("[aria-current]")).toHaveAttribute("aria-current", "step");
  });

  it("says who the current step waits on and what comes next", () => {
    render(<StepBar stage={stage(1)} />);
    expect(screen.getByText("the General Manager")).toBeInTheDocument();
    expect(screen.getByText(/Lock every line, then raise the order/)).toBeInTheDocument();
  });

  it("lists blockers", () => {
    render(<StepBar stage={stage(1, { blockers: ["Lock every line first (3 open)"] })} />);
    expect(screen.getByRole("list", { name: "What is in the way" })).toHaveTextContent("Lock every line first (3 open)");
  });

  it("hides Allocated and Transferred when no general store receives the stock", () => {
    render(<StepBar stage={stage(1)} singleStore={false} />);
    expect(screen.queryByText("Allocated")).toBeNull();
    expect(screen.queryByText("Transferred")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
  });

  it("draws no coloured left border strip", () => {
    const { container } = render(<StepBar stage={stage(0)} />);
    expect(container.innerHTML).not.toMatch(/border-l-/);
  });
});

describe("store-mode helpers", () => {
  it("reads the flag as 0/1 or boolean, defaulting to one store", () => {
    expect(isSingleStore(1)).toBe(true);
    expect(isSingleStore(0)).toBe(false);
    expect(isSingleStore(false)).toBe(false);
    expect(isSingleStore(undefined)).toBe(true);
  });
  it("filters steps by mode", () => {
    expect(visibleSteps(stage(0).steps, true)).toHaveLength(7);
    expect(visibleSteps(stage(0).steps, false).map((s) => s.key)).not.toContain("allocated");
  });
});

describe("StepBar practice", () => {
  it("shows the Practice pill only on a practice cycle", () => {
    const { rerender } = render(<StepBar stage={stage(2)} />);
    expect(screen.queryByTestId("practice-pill")).toBeNull();
    rerender(<StepBar stage={stage(2)} practice />);
    expect(screen.getByTestId("practice-pill")).toHaveTextContent("Practice");
  });
});
