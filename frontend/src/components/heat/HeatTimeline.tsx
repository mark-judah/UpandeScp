/**
 * The one timeline every heat map shares: Play / Pause, a scrubber over the weeks, the week shown,
 * and (where the page offers it) week-only vs build-up.
 *
 * Playing steps through the selectable weeks, one every `stepMs`, and stops on the last; each page
 * re-renders its heat for the step and the surface morphs under it (the block terrain and the
 * farm's blocks already ease between targets). Keys, on the track or with nothing else focused:
 * Space plays and pauses, Left / Right step, Home / End jump. Reduced motion: no Play (nothing runs
 * by itself); the step buttons, the track and the keys still move through the weeks.
 *
 * Fully controlled: the page owns `index` (null = the whole window) and `playing`, so it can pause
 * on a view change. The step list comes from `timeline-steps.ts`.
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  nearestEnabled,
  nextEnabled,
  place,
  playFrom,
  firstEnabled,
  lastEnabled,
  type TimelineMode,
  type TimelineStep,
} from "./timeline-steps";
import "./heat-timeline.css";

/** One week on screen before the next: the morph takes ~750 ms, the rest is time to read it. */
export const STEP_MS = 1500;

const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

export interface HeatTimelineProps {
  steps: TimelineStep[];
  /** the step shown; null = the whole window (nothing chosen) */
  index: number | null;
  onIndex: (i: number | null) => void;
  playing: boolean;
  onPlaying: (p: boolean) => void;
  /** shown when index is null, e.g. "All 13 weeks" */
  allLabel?: string;
  mode?: TimelineMode;
  onMode?: (m: TimelineMode) => void;
  stepMs?: number;
  /** false when the page runs playback itself (a frame blender): the timeline then only reports
   *  Play / Pause and seeks, and never steps on its own. Default true. */
  drive?: boolean;
  /** a close button at the end (for a timeline that opens on demand) */
  onClose?: () => void;
  /** a short note beside the position, e.g. "cumulative" */
  note?: string;
  /** offer "All" (back to the whole window); false for a timeline that always has a week (default true) */
  allowAll?: boolean;
  /** listen for Space / arrows on the page when nothing else has focus (default true) */
  globalKeys?: boolean;
  className?: string;
}

const isEditable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable;
};

export function HeatTimeline({
  steps,
  index,
  onIndex,
  playing,
  onPlaying,
  allLabel = "All weeks",
  mode,
  onMode,
  stepMs = STEP_MS,
  drive = true,
  allowAll = true,
  onClose,
  note,
  globalKeys = true,
  className,
}: HeatTimelineProps) {
  const n = steps.length;
  const reduced = reducedMotion();
  const { n: selectable, at } = place(steps, index);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState(false);

  // ---- play: one step every stepMs, stop on the last
  useEffect(() => {
    if (!playing || reduced || !drive) return;
    const id = window.setTimeout(() => {
      const nx = nextEnabled(steps, index, 1);
      if (nx == null) onPlaying(false);
      else onIndex(nx);
    }, stepMs);
    return () => window.clearTimeout(id);
  }, [playing, reduced, drive, steps, index, stepMs, onIndex, onPlaying]);
  // nothing left to play
  useEffect(() => {
    if (playing && selectable < 2) onPlaying(false);
  }, [playing, selectable, onPlaying]);

  const toggle = () => {
    if (playing) return onPlaying(false);
    if (!drive) return onPlaying(true);
    const from = playFrom(steps, index);
    if (from == null) return;
    if (from !== index) onIndex(from);
    onPlaying(true);
  };
  const go = (to: number | null) => {
    if (to == null) return;
    onPlaying(false);
    onIndex(to);
  };
  const step = (dir: 1 | -1) => go(nextEnabled(steps, index, dir));

  // ---- keys
  const onKey = (e: KeyboardEvent | React.KeyboardEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (isEditable(t)) return;
    const inside = !!t && !!rootRef.current?.contains(t);
    const onTrack = !!t && t === trackRef.current;
    const loose = !t || t === document.body;
    if (!inside && !loose) return;
    switch (e.key) {
      case " ":
        if (!(onTrack || loose)) return; // a focused button handles Space itself
        if (reduced) return;
        e.preventDefault();
        toggle();
        return;
      case "ArrowRight":
        e.preventDefault();
        step(1);
        return;
      case "ArrowLeft":
        e.preventDefault();
        step(-1);
        return;
      case "Home":
        if (!inside) return;
        e.preventDefault();
        go(firstEnabled(steps));
        return;
      case "End":
        if (!inside) return;
        e.preventDefault();
        go(lastEnabled(steps));
    }
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    if (!globalKeys) return;
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [globalKeys]);

  // ---- pointer: click or drag on the track
  const indexAt = (clientX: number): number | null => {
    const r = trackRef.current?.getBoundingClientRect();
    if (!r || !r.width || !n) return null;
    const i = Math.min(n - 1, Math.max(0, Math.floor(((clientX - r.left) / r.width) * n)));
    return nearestEnabled(steps, i);
  };
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-node]")) return;
    const i = indexAt(e.clientX);
    if (i == null) return;
    onPlaying(false);
    setDrag(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    trackRef.current?.focus({ preventScroll: true });
    if (i !== index) onIndex(i);
  };
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const i = indexAt(e.clientX);
    if (i != null && i !== index) onIndex(i);
  };
  const up = (e: RPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    setDrag(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  const shown = index != null ? steps[index] : null;
  const cumulative = mode === "build";
  const vars = { "--n": Math.max(1, n), "--i": index ?? 0, "--fill": index == null ? 0 : (index + 1) / Math.max(1, n) } as CSSProperties;
  const canPlay = selectable >= 2;

  const labelText = shown ? (cumulative ? `Up to ${shortLabel(shown.label)}` : shortLabel(shown.label)) : allLabel;
  const countText = selectable && index != null ? `${note ? `${note} · ` : ""}${at} of ${selectable}` : note ?? "";

  // One line: play, the week, the track, the count, then the controls. The track is what gives way.
  return (
    <div
      ref={rootRef}
      role="group"
      aria-label="Heat timeline"
      data-testid="heat-timeline"
      className={cn(
        "flex flex-nowrap items-center gap-2.5 rounded-full border border-border bg-card/95 py-1 pl-1 pr-2 text-xs shadow-[var(--sd-shadow-1)] backdrop-blur-sm",
        className,
      )}
    >
      {reduced ? (
        <div className="flex shrink-0 items-center gap-0.5">
          <StepButton label="Previous week" onClick={() => step(-1)} disabled={nextEnabled(steps, index, -1) == null}>
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </StepButton>
          <StepButton label="Next week" onClick={() => step(1)} disabled={nextEnabled(steps, index, 1) == null}>
            <ChevronRight className="h-4 w-4" aria-hidden />
          </StepButton>
        </div>
      ) : (
        <button
          type="button"
          onClick={toggle}
          disabled={!canPlay}
          aria-label={playing ? "Pause" : "Play through the weeks"}
          aria-keyshortcuts="Space"
          data-testid="heat-timeline-play"
          className="ht-play relative h-10 w-10 shrink-0 rounded-full bg-foreground text-background focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground disabled:opacity-40"
        >
          <span className="ht-ico" data-on={!playing} aria-hidden>
            <Play className="ml-0.5 h-4 w-4 fill-current" />
          </span>
          <span className="ht-ico" data-on={playing} aria-hidden>
            <Pause className="h-4 w-4 fill-current" />
          </span>
        </button>
      )}

      <span
        className="max-w-[8.5rem] shrink-0 truncate font-medium tabular-nums"
        aria-live="polite"
        title={shown?.label}
        data-testid="heat-timeline-label"
      >
        {labelText}
      </span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Week"
        aria-valuemin={1}
        aria-valuemax={Math.max(1, selectable)}
        aria-valuenow={at || undefined}
        aria-valuetext={shown?.label ?? allLabel}
        data-drag={drag}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        style={vars}
        className="ht-track relative h-8 min-w-[4.5rem] flex-1 cursor-pointer touch-none select-none rounded-lg bg-[var(--sd-bg-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
      >
        {cumulative && index != null ? <div className="ht-fill rounded-lg bg-foreground/10" aria-hidden /> : null}
        {index != null ? <div className="ht-head p-px" aria-hidden><div className="h-full w-full rounded-md bg-foreground/12 ring-1 ring-foreground/30" /></div> : null}
        <div className="absolute inset-0 flex items-end">
          {steps.map((s, i) => {
            const on = i === index;
            const past = cumulative && index != null && i < index && !s.disabled;
            const h = s.disabled ? 3 : 7 + Math.round((s.weight ?? 0.4) * 14);
            return (
              <div key={s.key} className="relative flex h-full flex-1 items-end justify-center pb-1" title={s.title ?? s.label}>
                <span
                  className={cn(
                    "ht-bar block w-[min(60%,10px)] rounded-full",
                    s.disabled
                      ? "bg-muted-foreground/25"
                      : on
                        ? "bg-foreground"
                        : s.partial
                          ? "bg-[var(--sd-data-amber)]/60"
                          : past
                            ? "bg-foreground/55"
                            : "bg-muted-foreground/60",
                  )}
                  style={{ height: h }}
                  aria-hidden
                />
                {s.node ? (
                  <button
                    type="button"
                    data-node
                    data-testid={s.node.testId}
                    onClick={s.node.onClick}
                    aria-label={s.node.label}
                    title={s.node.title}
                    className={cn(
                      "absolute right-0 top-0.5 h-2.5 w-2.5 translate-x-1/2 rounded-full border-2 border-foreground bg-background",
                      s.node.active && "bg-foreground",
                    )}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      {countText ? (
        <span className="shrink-0 tabular-nums text-muted-foreground" data-testid="heat-timeline-count">
          {countText}
        </span>
      ) : null}

      <div className="flex shrink-0 items-center gap-1.5">
        {onMode ? (
          <div role="radiogroup" aria-label="What each week shows" className="inline-flex rounded-full bg-[var(--sd-bg-soft)] p-0.5">
            {(
              [
                ["week", "Week", "Only the visits of this week"],
                ["build", "Build-up", "Everything from the start of the window up to this week"],
              ] as const
            ).map(([m, label, title]) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                title={title}
                onClick={() => onMode(m)}
                className={cn(
                  "ht-hit relative h-8 rounded-full px-3 text-[0.7rem] font-medium transition-colors",
                  mode === m ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {index != null && allowAll ? (
          <button
            type="button"
            onClick={() => {
              onPlaying(false);
              onIndex(null);
            }}
            data-testid="heat-timeline-all"
            className="ht-hit relative h-8 rounded-full bg-[var(--sd-bg-soft)] px-3 text-[0.7rem] font-medium text-muted-foreground hover:text-foreground"
          >
            All
          </button>
        ) : null}
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close the weekly playback"
            className="ht-hit relative grid h-8 w-8 place-items-center rounded-full text-muted-foreground hover:bg-muted"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function StepButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="grid h-10 w-10 place-items-center rounded-full bg-foreground text-background disabled:opacity-30"
    >
      {children}
    </button>
  );
}

/** "Wk 44 · 27 Oct – 2 Nov" -> "Wk 44": the dates stay in the tooltip, so the pill fits one line. */
const shortLabel = (l: string) => l.split(" · ")[0];
