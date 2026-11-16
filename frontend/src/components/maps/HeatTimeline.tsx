/** Week-by-week playback of a heat field on a MapLibre map.
 *
 *  `useHeatPlayback` draws the week frames into a canvas source laid over the
 *  field's grid and eases each week into the next (cubic in-out), so the patches
 *  appear to drift rather than jump. `HeatTimeline` is its control bar. */
import { useCallback, useEffect, useRef, useState } from "react";
import type maplibregl from "maplibre-gl";
import { Pause, Play, X } from "lucide-react";
import { blendFrames, easeInOutCubic } from "@/lib/heat-weeks";
import { cn } from "@/lib/utils";

export interface PlaybackGrid {
  cols: number;
  rows: number;
  west: number;
  east: number;
  north: number;
  south: number;
}

/** One week's move, then a pause on it so it can be read. */
const MOVE_MS = 1100;
const HOLD_MS = 700;
const SRC = "heat-play";

const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function useHeatPlayback(
  map: maplibregl.Map | null,
  mapReady: boolean,
  frames: Uint8ClampedArray[] | null,
  grid: PlaybackGrid | null,
  /** the layer the frames sit under (the tree dots) and the field they replace */
  opts: { below?: string; replaces?: string },
) {
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bufRef = useRef<ImageData | null>(null);
  // The move under way: from frame `from` to frame `to`, started at t0.
  const anim = useRef({ from: 0, to: 0, t0: 0, holdUntil: 0 });
  const raf = useRef<number | null>(null);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const playingRef = useRef(playing);
  playingRef.current = playing;

  const active = !!(map && mapReady && frames && frames.length && grid);

  const draw = useCallback((from: number, to: number, t: number) => {
    const fs = framesRef.current;
    const c = canvasRef.current;
    const img = bufRef.current;
    if (!fs || !c || !img || !fs[from] || !fs[to]) return;
    if (t <= 0) img.data.set(fs[from]);
    else if (t >= 1) img.data.set(fs[to]);
    else blendFrames(fs[from], fs[to], easeInOutCubic(t), img.data);
    c.getContext("2d")?.putImageData(img, 0, 0);
  }, []);

  const stop = () => {
    if (raf.current != null) cancelAnimationFrame(raf.current);
    raf.current = null;
  };

  const tick = useCallback(
    (now: number) => {
      const fs = framesRef.current;
      if (!fs || !fs.length) return stop();
      const a = anim.current;
      const move = reducedMotion() ? 0 : MOVE_MS;
      const t = move ? (now - a.t0) / move : 1;
      if (t < 1) {
        draw(a.from, a.to, t);
        raf.current = requestAnimationFrame(tick);
        return;
      }
      draw(a.to, a.to, 1);
      if (!playingRef.current) return stop();
      // Arrived: hold on this week, then move on to the next (back to the first after the last).
      if (!a.holdUntil) a.holdUntil = now + (a.to === fs.length - 1 ? HOLD_MS * 2 : HOLD_MS);
      if (now >= a.holdUntil) {
        const next = (a.to + 1) % fs.length;
        anim.current = { from: a.to, to: next, t0: now, holdUntil: 0 };
        setIdx(next);
      }
      raf.current = requestAnimationFrame(tick);
    },
    [draw],
  );

  const kick = () => {
    if (raf.current == null) raf.current = requestAnimationFrame(tick);
  };

  /** Ease from the week shown now to week i. */
  const seek = (i: number) => {
    const fs = framesRef.current;
    if (!fs || !fs.length) return;
    const to = Math.max(0, Math.min(fs.length - 1, i));
    anim.current = { from: anim.current.to, to, t0: performance.now(), holdUntil: 0 };
    setIdx(to);
    kick();
  };
  const play = () => {
    const fs = framesRef.current;
    if (!fs || fs.length < 2) return;
    setPlaying(true);
    playingRef.current = true;
    // From the last week, start again at the first.
    if (anim.current.to >= fs.length - 1) seek(0);
    else {
      anim.current.holdUntil = 0;
      kick();
    }
  };
  const pause = () => {
    setPlaying(false);
    playingRef.current = false;
  };

  // The canvas source and its layer: added once, shown while playback is on.
  useEffect(() => {
    if (!map || !mapReady) return;
    const vis = (id: string | undefined, on: boolean) => {
      if (id && map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    };
    if (!active || !grid) {
      vis(SRC, false);
      vis(opts.replaces, true);
      return;
    }
    if (!canvasRef.current) canvasRef.current = document.createElement("canvas");
    const c = canvasRef.current;
    if (c.width !== grid.cols || c.height !== grid.rows || !bufRef.current) {
      c.width = grid.cols;
      c.height = grid.rows;
      bufRef.current = new ImageData(grid.cols, grid.rows);
    }
    const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [
      [grid.west, grid.north],
      [grid.east, grid.north],
      [grid.east, grid.south],
      [grid.west, grid.south],
    ];
    const src = map.getSource(SRC) as maplibregl.CanvasSource | undefined;
    if (!src) {
      map.addSource(SRC, { type: "canvas", canvas: c, coordinates, animate: true });
      map.addLayer(
        {
          id: SRC,
          type: "raster",
          source: SRC,
          paint: { "raster-opacity": 1, "raster-fade-duration": 0, "raster-resampling": "linear" },
        },
        opts.below && map.getLayer(opts.below) ? opts.below : undefined,
      );
    } else {
      src.setCoordinates(coordinates);
    }
    vis(SRC, true);
    vis(opts.replaces, false);
    // New frames (another pest, another window): show the week we are on, or the last.
    const n = frames!.length;
    const at = Math.min(anim.current.to, n - 1);
    anim.current = { from: at, to: at, t0: 0, holdUntil: 0 };
    setIdx(at);
    draw(at, at, 1);
    if (playingRef.current) kick();
  }, [map, mapReady, active, frames, grid, opts.below, opts.replaces, draw]); // eslint-disable-line react-hooks/exhaustive-deps

  // Off: stop the loop and the playing flag.
  useEffect(() => {
    if (!active) {
      stop();
      setPlaying(false);
      playingRef.current = false;
    }
  }, [active]);
  useEffect(() => stop, []);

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
  const n = labels.length;
  return (
    <div
      data-testid="heat-timeline"
      className="absolute bottom-3 left-1/2 z-[1000] flex w-[min(560px,calc(100%-1.5rem))] -translate-x-1/2 items-center gap-3 rounded-full border bg-card/95 py-1.5 pl-1.5 pr-2 shadow-[var(--sd-shadow-2)] backdrop-blur"
    >
      <button
        type="button"
        onClick={playing ? onPause : onPlay}
        disabled={n < 2}
        aria-label={playing ? "Pause" : "Play week by week"}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--sd-accent)] text-white transition-opacity disabled:opacity-40"
      >
        {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-3.5 w-3.5" />}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-baseline justify-between gap-2 text-[0.7rem]">
          <span className="truncate font-medium tabular-nums" aria-live="polite">
            {labels[idx] ?? ""}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {note ? `${note} · ` : ""}
            {n ? `${idx + 1} / ${n}` : ""}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={Math.max(0, n - 1)}
          step={1}
          value={idx}
          onChange={(e) => {
            onPause();
            onSeek(Number(e.target.value));
          }}
          aria-label="Week"
          className={cn("h-1.5 w-full cursor-pointer accent-[var(--sd-accent)]")}
        />
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close the weekly playback"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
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
      className="absolute bottom-3 left-1/2 z-[1000] flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-card/95 px-3 py-1.5 text-[0.7rem] font-medium shadow-[var(--sd-shadow-1)] backdrop-blur transition-opacity hover:bg-card disabled:opacity-40"
    >
      <Play className="h-3 w-3" />
      Play week by week
    </button>
  );
}
