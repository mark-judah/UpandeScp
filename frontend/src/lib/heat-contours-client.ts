/**
 * The contours of a heat field, worked out in a Web Worker so the page stays responsive while a big
 * farm (Endebess, 21 observations) is contoured; done in place where there are no workers (tests).
 * `useHeatContours` keeps showing the last result until the new one arrives, and drops answers to
 * superseded requests.
 */
import { useEffect, useState } from "react";
import { heatContours, paletteColorOf, type BandPalette, type HeatContourInput, type HeatContours } from "./heat-contours";

let worker: Worker | null | undefined;
let nextId = 1;
const waiting = new Map<number, { resolve: (r: HeatContours) => void; reject: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === "undefined" ? null : new Worker(new URL("./heat-contours.worker.ts", import.meta.url), { type: "module" });
  } catch {
    worker = null;
  }
  worker?.addEventListener("message", (e: MessageEvent<{ id: number; result?: HeatContours; error?: string }>) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    if (e.data.result) w.resolve(e.data.result);
    else w.reject(new Error(e.data.error || "contours failed"));
  });
  worker?.addEventListener("error", () => {
    // the worker could not start (e.g. blocked): fall back to the main thread from now on
    worker = null;
    for (const [, w] of waiting) w.reject(new Error("worker failed"));
    waiting.clear();
  });
  return worker;
}

/** The input without what the worker does not need (the per-block summaries are not sent). */
const slim = (h: HeatContourInput): HeatContourInput => ({
  grid: h.grid, polys: h.polys, cuts: h.cuts, field: h.field, channels: h.channels, radiusM: h.radiusM,
});

export function contoursAsync(input: HeatContourInput, palette: BandPalette): Promise<HeatContours> {
  const w = getWorker();
  if (!w) return Promise.resolve(heatContours(input, paletteColorOf(palette)));
  const id = nextId++;
  return new Promise<HeatContours>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    w.postMessage({ id, input: slim(input), palette });
  }).catch(() => heatContours(input, paletteColorOf(palette)));
}

/** The contours of `input` (null = none); recomputed only when `input` or `palette` change. */
export function useHeatContours(input: HeatContourInput | null, palette: BandPalette): HeatContours | null {
  const [out, setOut] = useState<HeatContours | null>(null);
  useEffect(() => {
    if (!input) {
      setOut(null);
      return;
    }
    let live = true;
    void contoursAsync(input, palette).then((r) => live && setOut(r));
    return () => {
      live = false;
    };
  }, [input, palette]);
  return out;
}
