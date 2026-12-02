import { useEffect, useMemo, useState } from "react";
import { AvocadoTreeMap } from "./AvocadoTreeMap";
import type { AvocadoView } from "./tree-map-types";
import { deriveObservationRoster } from "./derive-observations";
import {
  SCALE_COLORS, SCALE_LABELS, UNSCOUTED_TONE, deriveMultiColors, deriveMultiPaint, deriveSingleColors, deriveSinglePaint, obsId, peakOf, scaleCuts, type Obs,
} from "./pest-colour";
import { ObservationMultiPicker } from "@/components/ObservationMultiPicker";
import { useObservationColors, type ObsKind } from "@/lib/observation-colors";
import { observationOptions } from "@/lib/pest-heat";
import { takeHotSpotFocus } from "@/lib/hot-spot-focus";
import { getThresholds } from "@/lib/thresholds-api";
import { thresholdMapFromBundle, type MeasuredBand } from "@/lib/threshold-measure";
import { ClearFiltersPill } from "@/components/ClearFiltersPill";
import { SPREAD_RADIUS_M } from "./hexa-3d";
import { MapControlPanel } from "@/components/maps/MapControlPanel";
import { RowsSkeleton } from "@/components/Loading";
import { fetchRoundPerHa, perHaLabel, type PerHaSummary, type RoundPerHa } from "@/lib/cumulative-api";

const parseKey = (key: string): Obs => {
  const i = key.indexOf("|");
  return { kind: key.slice(0, i) as ObsKind, name: key.slice(i + 1) };
};

/** Block-grown crops' observations map (avocado orchards, coffee's Hexa -> Triad blocks): the
 *  Scouting map's layout and controls, coloured by what was found. */
export function AvocadoObservations({ crop = "Avocado" }: { crop?: string } = {}) {
  // Arriving from a hot spot's "Show on map": its observation is picked and its block focused.
  const [focus] = useState(() => takeHotSpotFocus());
  /** The pests / diseases shown (`kind|name`); null = all of them. Exactly one = that observation
   *  from low to high (green -> red); several or all = each unit in the colour of its dominant one. */
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(
    focus ? new Set([obsId({ kind: focus.kind, name: focus.observation })]) : null,
  );
  const picked = useMemo<Obs | null>(() => (selected && selected.size === 1 ? parseKey([...selected][0]) : null), [selected]);
  const { pest: pestColor, disease: diseaseColor } = useObservationColors();
  // Cumulative per hectare over the current scouting round: the figure an
  // orchard block is judged on (the tree counts below are only the sample).
  const [round, setRound] = useState<RoundPerHa | null>(null);
  useEffect(() => {
    let live = true;
    fetchRoundPerHa(crop)
      .then((r) => live && setRound(r))
      .catch(() => live && setRound(null));
    return () => {
      live = false;
    };
  }, [crop]);
  const perHa = useMemo(() => {
    const m = new Map<string, PerHaSummary>();
    for (const row of round?.summary ?? []) m.set(`${row.kind}|${row.observation}`, row);
    return m;
  }, [round]);
  const [bands, setBands] = useState<Map<string, MeasuredBand>>(new Map());

  useEffect(() => {
    let off = false;
    getThresholds(crop)
      .then((b) => !off && setBands(thresholdMapFromBundle(b)))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [crop]);

  const view = useMemo<AvocadoView>(() => {
    const colorOf = (o: Obs) => (o.kind === "disease" ? diseaseColor(o.name) : pestColor(o.name));
    const bandOf = (o: Obs) => bands.get(`${o.kind}::${o.name}::`) ?? null;
    const include = selected ? (id: string) => selected.has(id) : undefined;
    // click a row: show only that one; click it again: back to all
    const pick = (o: Obs) => setSelected((p) => (p && p.size === 1 && p.has(obsId(o)) ? null : new Set([obsId(o)])));
    return {
      title: "Observations",
      // no eyebrow line, as on the Scouting map: the legend panels say what the colours mean
      subtitle: "",
      deriveColors: (data) =>
        picked ? deriveSingleColors(data, picked, bandOf(picked)) : deriveMultiColors(data, colorOf, include),
      // Hexa farms: every scouted triad in the colour of what was found there, and the triads around
      // it in a lighter shade of the same (the more severe wins where two overlap). No scout walk
      // strings: colour here means a finding, and a line per scout only adds noise.
      triadPaint: {
        derive: (data) => (picked ? deriveSinglePaint(data, picked, bandOf(picked)) : deriveMultiPaint(data, colorOf, include)),
        neutral: picked ? SCALE_COLORS[0] : UNSCOUTED_TONE,
        spreadM: SPREAD_RADIUS_M,
      },
      showStrings: false,
      patchObservation: picked,
      findingFilter: (o) => !selected || selected.has(obsId(o)),
      focusBlock: focus?.block ?? null,
      headerControlsFor: (data) => {
        const options = observationOptions(data?.entries || []);
        const value = new Set(selected ?? options.map(obsId));
        return (
          <>
            <ObservationMultiPicker
              options={options}
              value={value}
              onChange={(next) => setSelected(options.length && options.every((o) => next.has(obsId(o))) ? null : next)}
            />
            <ClearFiltersPill active={!!selected} onClear={() => setSelected(null)} label="Clear filters" />
          </>
        );
      },
      panelTitle: "Pests and diseases",
      renderPanel: (data, loading) => {
        const rows = (["pest", "disease"] as ObsKind[])
          .flatMap((k) => deriveObservationRoster(data, k).map((r) => ({ ...r, kind: k })))
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        return (
          <div className="space-y-0.5">
            {loading ? (
              <RowsSkeleton rows={6} />
            ) : rows.length ? (
              rows.map((o) => {
                const inSel = !selected || selected.has(obsId(o));
                const on = !!picked && obsId(picked) === obsId(o);
                return (
                  <button
                    key={obsId(o)}
                    type="button"
                    aria-pressed={on}
                    title={on ? "Back to all" : `Show only ${o.name}, low to high`}
                    onClick={() => pick(o)}
                    className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-muted ${on ? "bg-muted ring-1 ring-foreground/20" : ""} ${inSel ? "" : "opacity-45"}`}
                  >
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full border" style={{ background: colorOf(o) }} aria-hidden />
                    <span className="flex-1 truncate" title={o.name}>{o.name}</span>
                    <span className="text-[0.6rem] uppercase tracking-wide text-muted-foreground">{o.kind}</span>
                    <span className="tabular-nums text-muted-foreground">{o.count}</span>
                  </button>
                );
              })
            ) : (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">No observations in this range</div>
            )}
          </div>
        );
      },
      renderLegend: (data, loading) => {
        if (loading) return null;
        const onTriads = !!data?.entries.some((e) => e.triad && !e.tree);
        if (!picked) {
          if (!onTriads) return null;
          return (
            <MapControlPanel title="Triads">
              <div className="text-[0.72rem] text-foreground/80">
                The triad stood on takes the colour of its main pest or disease; the triads around it, a lighter shade of it.
              </div>
            </MapControlPanel>
          );
        }
        const cuts = scaleCuts(peakOf(data, picked), bandOf(picked));
        const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
        const ranges = [`below ${fmt(cuts.moderate)}`, `${fmt(cuts.moderate)} to ${fmt(cuts.high)}`, `${fmt(cuts.high)} and above`];
        return (
          <MapControlPanel title={`${picked.name} level`}>
            <div className="flex flex-col gap-1">
              {SCALE_LABELS.map((l, i) => (
                <div key={l} className="flex items-center gap-2 text-[0.72rem] text-foreground/80">
                  <span className="h-3.5 w-3.5 shrink-0 rounded-full border" style={{ background: SCALE_COLORS[i] }} aria-hidden />
                  <span className="flex-1">{l}</span>
                  <span className="tabular-nums text-muted-foreground">{ranges[i]}</span>
                </div>
              ))}
              <div className="text-[0.65rem] text-muted-foreground">
                {`Counts per ${onTriads ? "triad" : "tree"}, ${cuts.fromThreshold ? "from this pest's thresholds" : `thirds of the highest ${onTriads ? "triad" : "tree"}`}`}
                {onTriads ? ". The triads around it show a lighter shade; the higher level wins where two overlap." : ""}
              </div>
            </div>
          </MapControlPanel>
        );
      },
    };
  }, [selected, picked, bands, pestColor, diseaseColor, focus]);

  return <AvocadoTreeMap key={crop} view={view} crop={crop} />;
}
