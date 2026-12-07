import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, MapPin, Sparkles, RefreshCw, Gauge } from "lucide-react";
import { useDashboardAggregate } from "@/hooks/use-dashboard-aggregate";
import { DEFAULT_CROP } from "@/lib/scouting-api";
import { getThresholds, type ThresholdsBundle } from "@/lib/thresholds-api";
import { thresholdMapFromBundle } from "@/lib/threshold-measure";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/DateRangePicker";
import { LoadProgress, firstLoad } from "@/components/Loading";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/PageHeader";
import { HEADER_PILL, HeaderIconButton } from "@/components/header-controls";
import { ymd } from "@/lib/utils";
import { TreePicker } from "@/components/TreePicker";
import { ChartPanel } from "./trends/ChartPanel";
import {
  buildMatrixIndex,
  buildObsTree,
  buildStationTree,
  parseObs,
  placeWording,
  parseSelection,
} from "./trends/aggregate";
import type { TrendsPayload } from "./trends/trends-types";
import type {
  ThresholdBand,
  ThresholdLookup,
} from "./trends/ChartPanel";

function defaultRange() {
  const today = new Date();
  const from = new Date(today);
  from.setDate(today.getDate() - 30);
  return { from: ymd(from), to: ymd(today) };
}

/** `crops`: a crop group's selection. The group's crops share one scouting unit,
 *  so their counts add up on one chart (the server merges them, as for the
 *  dashboard); each crop's own threshold lines still apply to its observations. */
/** Several crops' threshold maps as one: the first map to set a key keeps it. */
export function mergeThresholdMaps<K, V>(maps: Array<Map<K, V>>): Map<K, V> {
  if (maps.length === 1) return maps[0];
  const out = new Map<K, V>();
  for (const m of maps) for (const [k, v] of m) if (!out.has(k)) out.set(k, v);
  return out;
}

export function Trends({ initialCrop, crops }: { initialCrop?: string; crops?: string[] } = {}) {
  // The crop is the route's (spec D1) — or the group's selection; the page
  // carries no crop picker of its own.
  const names = useMemo(
    () => (crops && crops.length ? crops : [initialCrop ?? DEFAULT_CROP]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [(crops ?? []).join("|"), initialCrop],
  );
  const crop = names.length > 1 ? JSON.stringify(names) : names[0];
  const [{ from, to }, setRange] = useState(defaultRange);
  const [stationChecks, setStationChecks] = useState<Set<string>>(new Set());
  const [obsChecks, setObsChecks] = useState<Set<string>>(new Set());
  const [showThresholds, setShowThresholds] = useState(true);
  const [thresholdBundles, setThresholdBundles] = useState<ThresholdsBundle[]>([]);

  const { data, loading, error, progress, reload } =
    useDashboardAggregate<TrendsPayload>(
      "trends",
      {
        from_date: from,
        to_date: to,
        crop,
      },
      true,
    );

  const stationTree = useMemo(
    () => (data ? buildStationTree(data.options.farmStations) : []),
    [data],
  );
  const obsTree = useMemo(
    () =>
      data ? buildObsTree(data.options.pests, data.options.diseases) : [],
    [data],
  );

  const selections = useMemo(
    () =>
      Array.from(stationChecks)
        .map(parseSelection)
        .filter((s): s is NonNullable<typeof s> => !!s),
    [stationChecks],
  );
  const observations = useMemo(
    () =>
      Array.from(obsChecks)
        .map(parseObs)
        .filter((o): o is NonNullable<typeof o> => !!o),
    [obsChecks],
  );

  // Load the per-stage / aggregate thresholds for the chosen crop so the
  // ChartPanel can draw the Low / Mod / High reference lines. Pass the
  // literal crop name (NOT the empty-string convention the aggregate
  // endpoint uses for the default crop) — thresholds_api keys by the
  // Crop Scouted doc name and needs the real value.
  // A group loads each crop's bundle; a crop that fails just draws no lines.
  useEffect(() => {
    const wanted = names.filter(Boolean);
    if (!wanted.length) {
      setThresholdBundles([]);
      return;
    }
    let cancelled = false;
    Promise.all(wanted.map((c) => getThresholds(c).catch(() => null)))
      .then((bs) => {
        if (!cancelled) setThresholdBundles(bs.filter((b): b is ThresholdsBundle => !!b));
      });
    return () => {
      cancelled = true;
    };
  }, [names]);

  // Flat lookup keyed by `${kind}::${name}::${stage}` (stage "" = the row), each
  // band carrying its measure and unit. Unset and misordered bands are left out,
  // as the server leaves them out (thresholds spec §5). In a group an observation
  // takes the first crop's band that sets one.
  const thresholdMap = useMemo(() => mergeThresholdMaps(thresholdBundles.map(thresholdMapFromBundle)), [thresholdBundles]);

  const thresholdLookup: ThresholdLookup = useCallback(
    (kind, name, stage) => {
      const stageBand = thresholdMap.get(`${kind}::${name}::${stage}`);
      if (stageBand) return stageBand;
      return thresholdMap.get(`${kind}::${name}::`) || null;
    },
    [thresholdMap],
  );

  // Heavy index built once per payload — every ChartPanel reuses it.
  const matrixIndex = useMemo(
    () => (data ? buildMatrixIndex(data) : null),
    [data],
  );

  const words = placeWording(data?.unitLabel);
  const stagesByObsId: Record<string, string[]> = data?.options.stagesByObs || {};
  // The pickers' options come with the payload: on the first load they stand,
  // disabled, rather than opening onto "No farms in date range".
  const first = firstLoad(loading || (!data && !error), !!data);

  return (
    <div className="flex flex-col min-h-svh">
      <PageHeader
        title="Scouting Trends"
        eyebrow={<>Across farms, {words.stations}, pests &amp; stages</>}
      >
        <TreePicker label="Farms" icon={<MapPin className="h-3.5 w-3.5" />} count={selections.length} disabled={first}
              nodes={stationTree}
              checked={stationChecks}
              onChange={setStationChecks}
              emptyHint="No farms in date range"
              searchPlaceholder={`Search farms or ${words.stations}…`}
            />

        <TreePicker label="Observations" icon={<Sparkles className="h-3.5 w-3.5" />} count={observations.length} disabled={first}
              nodes={obsTree}
              checked={obsChecks}
              onChange={setObsChecks}
              emptyHint="No observations in date range"
              searchPlaceholder="Search observations…"
            />

        <HeaderIconButton
          active={showThresholds}
          onClick={() => setShowThresholds((v) => !v)}
          title={
            showThresholds
              ? "Hide threshold reference lines"
              : "Show threshold reference lines from Settings"
          }
        >
          <Gauge className="h-4 w-4" />
        </HeaderIconButton>

        <HeaderIconButton onClick={() => reload({ force: true })} title="Reload">
          <RefreshCw className="h-4 w-4" />
        </HeaderIconButton>

        <DateRangePicker label="Trends date range" value={{ from, to }} onChange={setRange} />
      </PageHeader>

      {/* Inline under the header, not a full-screen overlay (skeleton spec K4). */}
      <div className="px-4 md:px-6">
        <LoadProgress
          active={loading}
          progress={progress?.percent ?? null}
          label={progress?.label}
        />
      </div>

      {error && (
        <div className="text-xs text-[var(--sd-data-red)]">
          Failed to load: {error}
        </div>
      )}

      <div
        className="flex-1 px-4 py-4 md:px-6 md:py-6 flex flex-col gap-4"
        aria-busy={first || undefined}
      >
        {!selections.length ? (
          <Card className="p-12 flex flex-col items-center justify-center text-center gap-2">
            <div className="h-10 w-10 rounded-full bg-[var(--sd-pistachio)] flex items-center justify-center">
              <MapPin className="h-5 w-5 text-muted-foreground" />
            </div>
            <h2 className="text-base font-semibold">Pick stations to start</h2>
            <p className="text-sm text-muted-foreground max-w-md">
              Click a farm for an aggregate line, or click individual{" "}
              {words.stations} to compare them. Add Observations to filter the
              series.
            </p>
          </Card>
        ) : data && matrixIndex ? (
          <>
            {observations.length === 0 ? (
              <ChartPanel
                payload={data}
                index={matrixIndex}
                selections={selections}
                obs={null}
                stages={[]}
                thresholdLookup={thresholdLookup}
                showThresholds={showThresholds}
              />
            ) : (
              observations.map((o) => {
                const key = `${o.kind}:${o.name}`;
                return (
                  <ChartPanel
                    key={key}
                    payload={data}
                    index={matrixIndex}
                    selections={selections}
                    obs={o}
                    stages={stagesByObsId[key] || []}
                    thresholdLookup={thresholdLookup}
                    showThresholds={showThresholds}
                  />
                );
              })
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
