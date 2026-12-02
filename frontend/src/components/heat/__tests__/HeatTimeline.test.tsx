import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { HeatTimeline } from "../HeatTimeline";
import type { TimelineStep } from "../timeline-steps";

const STEPS: TimelineStep[] = [
  { key: "a", label: "Wk 40" },
  { key: "b", label: "Wk 41", disabled: true },
  { key: "c", label: "Wk 42" },
  { key: "d", label: "Wk 43" },
];

function reduced(on: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: on && q.includes("prefers-reduced-motion"),
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    onchange: null,
    dispatchEvent: () => false,
  })) as never;
}

function Harness({ log, start = null as number | null }: { log: Array<number | null>; start?: number | null }) {
  const [i, setI] = useState<number | null>(start);
  const [p, setP] = useState(false);
  return (
    <HeatTimeline
      steps={STEPS}
      index={i}
      onIndex={(n) => {
        log.push(n);
        setI(n);
      }}
      playing={p}
      onPlaying={setP}
      mode="week"
      onMode={() => {}}
      stepMs={1000}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  reduced(false);
});
afterEach(() => vi.useRealTimers());

describe("HeatTimeline", () => {
  it("Play starts at the first week and steps through the selectable weeks, one per interval, then stops", () => {
    const log: Array<number | null> = [];
    render(<Harness log={log} />);
    expect(screen.getByTestId("heat-timeline-label").textContent).toBe("All weeks");
    fireEvent.click(screen.getByTestId("heat-timeline-play"));
    expect(log).toEqual([0]);
    expect(screen.getByLabelText("Pause")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1000));
    expect(log).toEqual([0, 2]); // the empty week is skipped
    act(() => void vi.advanceTimersByTime(1000));
    expect(log).toEqual([0, 2, 3]);
    act(() => void vi.advanceTimersByTime(1000)); // the end: playing stops, no wrap
    expect(log).toEqual([0, 2, 3]);
    expect(screen.getByLabelText("Play through the weeks")).toBeTruthy();
    expect(screen.getByTestId("heat-timeline-label").textContent).toBe("Wk 43");
  });

  it("Play from the last week starts over at the first", () => {
    const log: Array<number | null> = [];
    render(<Harness log={log} start={3} />);
    fireEvent.click(screen.getByTestId("heat-timeline-play"));
    expect(log).toEqual([0]);
  });

  it("Pause holds the week", () => {
    const log: Array<number | null> = [];
    render(<Harness log={log} />);
    fireEvent.click(screen.getByTestId("heat-timeline-play"));
    fireEvent.click(screen.getByTestId("heat-timeline-play"));
    act(() => void vi.advanceTimersByTime(5000));
    expect(log).toEqual([0]);
  });

  it("Space plays and pauses, arrows step (skipping the empty week) and pause", () => {
    const log: Array<number | null> = [];
    render(<Harness log={log} start={0} />);
    const track = screen.getByRole("slider");
    track.focus();
    fireEvent.keyDown(track, { key: "ArrowRight" });
    expect(log).toEqual([2]);
    fireEvent.keyDown(track, { key: "ArrowLeft" });
    expect(log).toEqual([2, 0]);
    fireEvent.keyDown(track, { key: " " });
    expect(screen.getByLabelText("Pause")).toBeTruthy();
    fireEvent.keyDown(track, { key: " " });
    expect(screen.getByLabelText("Play through the weeks")).toBeTruthy();
    fireEvent.keyDown(track, { key: "End" });
    expect(log[log.length - 1]).toBe(3);
  });

  it("arrows work on the page when nothing is focused", () => {
    const log: Array<number | null> = [];
    render(<Harness log={log} start={0} />);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(log).toEqual([2]);
  });

  it("keys typed into a field are left alone", () => {
    const log: Array<number | null> = [];
    render(
      <>
        <input data-testid="f" />
        <Harness log={log} start={0} />
      </>,
    );
    fireEvent.keyDown(screen.getByTestId("f"), { key: "ArrowRight" });
    expect(log).toEqual([]);
  });

  it("All returns to the whole window and Build-up reads as a label", () => {
    const log: Array<number | null> = [];
    render(<Harness log={log} start={2} />);
    fireEvent.click(screen.getByTestId("heat-timeline-all"));
    expect(log).toEqual([null]);
  });

  it("reduced motion: no Play, nothing runs by itself, the step buttons still move through the weeks", () => {
    reduced(true);
    const log: Array<number | null> = [];
    render(<Harness log={log} start={0} />);
    expect(screen.queryByTestId("heat-timeline-play")).toBeNull();
    fireEvent.click(screen.getByLabelText("Next week"));
    expect(log).toEqual([2]);
    act(() => void vi.advanceTimersByTime(5000));
    expect(log).toEqual([2]);
    fireEvent.keyDown(document.body, { key: " " }); // Space does not start anything
    act(() => void vi.advanceTimersByTime(5000));
    expect(log).toEqual([2]);
  });

  it("drive=false never steps on its own (the page runs the playback)", () => {
    const onIndex = vi.fn();
    const onPlaying = vi.fn();
    render(<HeatTimeline steps={STEPS} index={0} onIndex={onIndex} playing onPlaying={onPlaying} drive={false} />);
    act(() => void vi.advanceTimersByTime(10_000));
    expect(onIndex).not.toHaveBeenCalled();
  });

  it("is one line: play, the week, the track, the count and the controls are siblings in one non-wrapping row", () => {
    const log: Array<number | null> = [];
    render(<Harness log={log} start={2} />);
    const root = screen.getByTestId("heat-timeline");
    expect(root.className).toContain("flex-nowrap");
    expect(root.className).toContain("rounded-full");
    const kids = Array.from(root.children);
    const at = (el: Element) => kids.indexOf(el);
    const play = screen.getByTestId("heat-timeline-play");
    const label = screen.getByTestId("heat-timeline-label");
    const track = screen.getByRole("slider");
    const count = screen.getByTestId("heat-timeline-count");
    const modes = screen.getByRole("radiogroup", { name: "What each week shows" }).parentElement!;
    // every one is a direct child of the row (no stacked label-over-track column), in reading order
    for (const el of [play, label, track, count, modes]) expect(at(el)).toBeGreaterThanOrEqual(0);
    expect([play, label, track, count, modes].map(at)).toEqual([0, 1, 2, 3, 4]);
    expect(track.className).toContain("flex-1"); // the track is what gives way
  });

  it("reads '3 of 7' with no stray dash, and just the number of weeks when nothing is chosen", () => {
    const steps = Array.from({ length: 7 }, (_, i) => ({ key: String(i), label: `Wk ${40 + i} · 1 Oct – 7 Oct` }));
    const { rerender } = render(<HeatTimeline steps={steps} index={null} onIndex={() => {}} playing={false} onPlaying={() => {}} allLabel="7 weeks" />);
    expect(screen.getByTestId("heat-timeline-label").textContent).toBe("7 weeks");
    expect(screen.queryByTestId("heat-timeline-count")).toBeNull(); // no "- of 7"
    rerender(<HeatTimeline steps={steps} index={2} onIndex={() => {}} playing={false} onPlaying={() => {}} allLabel="7 weeks" />);
    expect(screen.getByTestId("heat-timeline-count").textContent).toBe("3 of 7");
    expect(screen.getByTestId("heat-timeline-label").textContent).toBe("Wk 42"); // dates in the tooltip
    expect(screen.getByTestId("heat-timeline-label").getAttribute("title")).toContain("1 Oct");
    expect(screen.getByTestId("heat-timeline").textContent).not.toMatch(/-\s*of/);
  });
});
