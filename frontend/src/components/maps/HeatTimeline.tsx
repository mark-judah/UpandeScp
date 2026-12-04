/** Week-by-week playback of a heat field on a MapLibre map.
 *
 *  `useHeatPlayback` steps through the week frames (one move, then a hold so the
 *  week can be read; back to the first after the last); the page draws the frame
 *  at `idx` (the contour bands of that week). `HeatTimeline` is its control bar. */
import { useEffect, useMemo, useRef, useState } from "react";
import { Play } from "lucide-react";
import { HeatTimeline as SharedTimeline } from "@/components/heat/HeatTimeline";

/** How long each week stays on screen while playing (the last one twice as long). */
const STEP_MS = 1500;

export function useHeatPlayback(count: number) {
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timer = useRef<number | null>(null);
  const stop = () => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  // Fewer frames than the week we are on (another pest, another window): show the last.
  useEffect(() => {
    if (!count) {
      stop();
      setPlaying(false);
      setIdx(0);
    } else setIdx((i) => Math.min(i, count - 1));
  }, [count]);
  useEffect(() => {
    stop();
    if (!playing || count < 2) return;
    timer.current = window.setTimeout(
      () => setIdx((i) => (i + 1) % count),
      idx === count - 1 ? STEP_MS * 2 : STEP_MS,
    );
    return stop;
  }, [playing, idx, count]);
  const seek = (i: number) => setIdx(Math.max(0, Math.min(count - 1, i)));
  const play = () => {
    if (count < 2) return;
    if (idx >= count - 1) setIdx(0);
    setPlaying(true);
  };
  const pause = () => setPlaying(false);
  return { idx, playing, play, pause, seek };
}

export function HeatTimeline({
  labels,
  idx,
  playing,
  onPlay,
  onPause,
  onSeek,
  onClose,
  note,
}: {
  labels: string[];
  idx: number;
  playing: boolean;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (i: number) => void;
  onClose: () => void;
  note?: string;
}) {
  const steps = useMemo(() => labels.map((label, i) => ({ key: `${i}`, label })), [labels]);
  return (
    <SharedTimeline
      steps={steps}
      index={labels.length ? idx : null}
      onIndex={(i) => i != null && onSeek(i)}
      playing={playing}
      onPlaying={(p) => (p ? onPlay() : onPause())}
      drive={false}
      onClose={onClose}
      note={note}
      className="absolute bottom-3 left-1/2 z-[var(--z-map-panel)] w-[min(560px,calc(100%-1.5rem))] -translate-x-1/2"
    />
  );
}

/** The closed state: one pill to open the playback. */
export function HeatTimelineOpener({ onOpen, disabled }: { onOpen: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={disabled}
      data-testid="heat-timeline-open"
      className="absolute bottom-3 left-1/2 z-[var(--z-map-panel)] flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-card/95 px-3 py-1.5 text-[0.7rem] font-medium shadow-[var(--sd-shadow-1)] backdrop-blur transition-opacity hover:bg-card disabled:opacity-40"
    >
      <Play className="h-3 w-3" />
      Play week by week
    </button>
  );
}
