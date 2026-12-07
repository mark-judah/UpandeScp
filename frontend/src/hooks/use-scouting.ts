import { useEffect, useMemo, useRef, useState } from "react";
import { buildScoutingData } from "@/lib/scouting-api";
import {
  getMissingWeeks,
  hydrateRange,
  invalidateMonth,
  primeAndDelta,
  readEntries,
  refreshRecentWeeks,
} from "@/lib/scouting-sync";
import { useRealtime } from "./use-realtime";
import type {
  ProcessedData,
  RawEntry,
  ScoutingMeta,
} from "@/lib/scouting-types";

import { errorText } from "@/lib/errors";
const EMPTY_META: ScoutingMeta = {
  pestColors: {},
  diseaseColors: {},
  zonesByGreenhouse: {},
  unitsByGreenhouse: {},
  cropsScouted: [],
};

export interface UseScoutingArgs {
  from: string;
  to: string;
  /** Convenience for pages that only ever select a single greenhouse. */
  greenhouse?: string;
  /** Explicit allow-list of greenhouses — used by pages that need to
   *  express "every greenhouse on this farm" without dropping back to
   *  an unfiltered fetch. Takes precedence over ``greenhouse`` when both
   *  are set. */
  greenhouses?: string[];
  crop?: string;
  /** A crop group's selection: every crop is fetched and cached as its own
   *  slice (as on its own page) and the rows are put together. Wins over
   *  ``crop`` when set. */
  crops?: string[];
  /** False keeps the hook idle (no fetch, no IndexedDB read): the page is on another data path. */
  enabled?: boolean;
}

export interface UseScoutingResult {
  data: ProcessedData | null;
  meta: ScoutingMeta;
  loading: boolean;
  progress: number;
  weeksLoaded: number;
  weeksTotal: number;
  error: string | null;
  reload: () => void;
}

/** The crop slices to read: the group's selection when there is one (a single
 *  picked crop included), else the one crop (undefined = all). */
export function cropSlices(crop?: string, crops?: string[]): Array<string | undefined> {
  const list = (crops ?? []).filter(Boolean);
  return list.length ? Array.from(new Set(list)) : [crop || undefined];
}

async function loadAndProcess(args: UseScoutingArgs): Promise<ProcessedData> {
  const parts = await Promise.all(
    cropSlices(args.crop, args.crops).map((c) =>
      readEntries(args.from, args.to, {
        greenhouse:
          args.greenhouse && args.greenhouse !== "__all__"
            ? args.greenhouse
            : undefined,
        greenhouses: args.greenhouses,
        crop: c,
      }),
    ),
  );
  return buildScoutingData(parts.flat() as unknown as RawEntry[]);
}

export function useScouting({
  from,
  to,
  greenhouse,
  greenhouses,
  crop,
  crops,
  enabled = true,
}: UseScoutingArgs): UseScoutingResult {
  const [data, setData] = useState<ProcessedData | null>(null);
  const [meta] = useState<ScoutingMeta>(EMPTY_META);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [weeksLoaded, setWeeksLoaded] = useState(0);
  const [weeksTotal, setWeeksTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const tokenRef = useRef(0);

  // Memoise the greenhouses list so we don't re-fire the render effect every
  // render when callers spread a fresh array literal.
  const greenhousesKey = greenhouses
    ? greenhouses.slice().sort().join("|")
    : "";
  const slices = cropSlices(crop, crops);
  const slicesKey = slices.map((c) => c ?? "").join("|");

  // Shared filter+render — used by both effects below. Flips ``loading``
  // for the duration of the IDB read+rebuild so consumers see the orbit
  // overlay on every filter change, not just the first cold load.
  const buildAndSet = async (
    token: number,
    opts: { silent?: boolean } = {},
  ) => {
    if (tokenRef.current !== token) return;
    const silent = opts.silent ?? false;
    if (!silent) setLoading(true);
    try {
      const processed = await loadAndProcess({
        from,
        to,
        greenhouse,
        greenhouses,
        crop,
        crops,
      });
      if (tokenRef.current === token) setData(processed);
    } catch (e) {
      console.error("[scouting] processing failed", e);
    } finally {
      if (!silent && tokenRef.current === token) setLoading(false);
    }
  };

  // Effect A — Hydration. Runs only when the date range (or a manual reload)
  // changes. Owns loading / progress / weeks counters. Blocks ONLY on weeks
  // genuinely never loaded into IDB; recent weeks that are already cached are
  // refreshed in the background so opening a map never waits on the network
  // once the cache is warm.
  useEffect(() => {
    if (!enabled || !from || !to || from > to) return;
    const token = ++tokenRef.current;
    setError(null);
    // Every crop is fetched as its own server-side slice — Rose included — so
    // the server applies the crop's farm and pest/disease scope (spec D4/D5).
    // No crop keeps the shared all-crop path.
    // A crop group's page fetches each of its crops as that crop's own slice.
    const scopedCrops = slices;
    // Scope the fetch to a single greenhouse when the page picked exactly one
    // and isn't asking for a multi-greenhouse list — that's the all/multi
    // mode's unfiltered path, which must keep working exactly as it does
    // today (see the R7 scope boundary).
    const scopedGreenhouse =
      greenhouse && greenhouse !== "__all__" && !greenhousesKey
        ? greenhouse
        : undefined;

    let persist: (() => Promise<void>) | null = null;
    (async () => {
      // Cold weeks only — those never loaded into IDB. We deliberately do NOT
      // invalidate recent weeks up front: that used to make already-cached
      // weeks look "missing" and forced the loading overlay over an otherwise
      // instant cached paint (Effect B reads IDB on mount). Freshness for
      // recent weeks now happens in the non-blocking refresh below.
      const missingBy = await Promise.all(
        scopedCrops.map((c) => getMissingWeeks(from, to, c, scopedGreenhouse)),
      );
      if (tokenRef.current !== token) return;
      const missing = missingBy.flat();

      if (missing.length === 0) {
        // Warm cache — don't touch ``loading``. Effect B owns the IDB
        // read+rebuild and toggles loading around that, so warm-cache filter
        // changes still show the orbit for the brief rebuild window.
        setProgress(100);
        setWeeksLoaded(0);
        setWeeksTotal(0);
      } else {
        setLoading(true);
        setProgress(0);
        setWeeksLoaded(0);
        setWeeksTotal(missing.length);

        try {
          // One slice after another; progress counts every slice's weeks. Deferred:
          // draw from the downloaded weeks first, write them to IDB after (the
          // writes were most of a cold load's wait).
          const persists: Array<() => Promise<void>> = [];
          persist = async () => {
            for (const p of persists) await p();
          };
          let done = 0;
          for (let i = 0; i < scopedCrops.length; i++) {
            if (!missingBy[i].length) continue;
            const base = done;
            persists.push(
              await hydrateRange(from, to, (loaded, total, week) => {
                if (tokenRef.current !== token) return;
                done = base + loaded;
                setWeeksLoaded(done);
                setWeeksTotal(Math.max(missing.length, base + total));
                setProgress(Math.round((100 * done) / Math.max(1, missing.length)));
                console.log(`[scouting] hydrated week ${week} (${loaded}/${total})`);
              }, scopedCrops[i], scopedGreenhouse, { defer: true }),
            );
            if (tokenRef.current !== token) return;
          }
          if (tokenRef.current !== token) return;
          setProgress(100);
          // ONE rebuild, once every week is in IDB. This used to happen
          // implicitly via ``weeksLoaded`` being a dependency of Effect B,
          // which meant a full re-read and rebuild of the whole range per
          // hydrated week — up to 45 of them on the avocado map's 10-month
          // default. Effect B reads from IDB, so it must still run once here,
          // or the rows just fetched would not reach the screen until some
          // other dependency changed.
          await buildAndSet(token);
        } catch (e: any) {
          if (tokenRef.current !== token) return;
          console.error("[scouting] hydrate failed", e);
          setError(errorText(e, "Failed to load scouting data"));
          return;
        } finally {
          if (tokenRef.current === token) setLoading(false);
        }
      }

      // Background freshness — never toggles ``loading``, so the cached paint
      // stays on screen. Re-fetches the ISO weeks touching the last 14 days
      // that this range actually views (catches offline mobile rows whose
      // ``modified`` predates our delta watermark — the reason this refresh
      // exists) and advances the watermark via delta. Re-renders SILENTLY,
      // only when rows actually changed, so there's no overlay flash.
      // Write the just-fetched weeks behind the paint (even if the page moved on:
      // the rows are valid either way), then refresh the recent weeks.
      if (persist) {
        try {
          await persist();
        } catch (e) {
          console.error("[scouting] writing fetched weeks to IDB failed", e);
        }
      }
      if (tokenRef.current !== token) return;
      void Promise.all(
        scopedCrops.map((c) => refreshRecentWeeks(from, to, 7, c, scopedGreenhouse)),
      )
        .then((all) => all.some(Boolean))
        .then(async (changed) => {
          if (changed && tokenRef.current === token) {
            await buildAndSet(token, { silent: true });
          }
        })
        .catch((e) => console.error("[scouting] background refresh failed", e));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, tick, slicesKey, greenhouse, greenhousesKey, enabled]);

  // Effect B — Render. Runs whenever filters change (and also after Effect A
  // mutates IDB, because `tick` and range are shared). Pure IDB-read +
  // ProcessedData rebuild; never touches loading/progress.
  useEffect(() => {
    if (!enabled || !from || !to || from > to) return;
    const token = tokenRef.current;
    void buildAndSet(token);
    // ``weeksLoaded`` is deliberately NOT a dependency. It increments once per
    // hydrated week, so including it re-ran this whole effect per week — each
    // run re-reading the entire range out of IndexedDB and rebuilding every
    // derived structure, with the work growing as weeks accumulated. On the
    // avocado map's 10-month default that was up to 45 full rebuilds for one
    // page load. Effect A now calls ``buildAndSet`` once when hydration
    // finishes; per-week progress belongs to the overlay, not to a rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, greenhouse, greenhousesKey, slicesKey, tick, enabled]);

  // Realtime: invalidate the affected month and re-render.
  useRealtime("scp:scouting:dirty", async (payload: { months?: string[] }) => {
    const months = payload?.months || [];
    if (!months.length) {
      await invalidateMonth(null);
    } else {
      await Promise.all(months.map(invalidateMonth));
    }
    setTick((n) => n + 1);
  });

  return useMemo(
    () => ({
      data,
      meta,
      loading,
      progress,
      weeksLoaded,
      weeksTotal,
      error,
      reload: () => {
        void primeAndDelta(from, to).catch(() => {});
        setTick((n) => n + 1);
      },
    }),
    [data, meta, loading, progress, weeksLoaded, weeksTotal, error, from, to],
  );
}
