import { useEffect, useMemo, useState } from "react";
import { AvocadoTreeMap } from "./AvocadoTreeMap";
import type { AvocadoView, MapUnitKind } from "./tree-map-types";
import { deriveScoutColors, deriveScoutRoster } from "./derive-scouts";
import { fetchScoutLookup } from "@/lib/scouting-api";
import { RowsSkeleton } from "@/components/Loading";

const UNIT_WORDS: Record<MapUnitKind, string> = {
  trees: "Orchard trees",
  triads: "Hexas and triangles",
  blocks: "Blocks",
};

export function AvocadoScouting({ crop = "Avocado" }: { crop?: string } = {}) {
  const [scoutNames, setScoutNames] = useState<Record<string, string>>({});
  useEffect(() => {
    fetchScoutLookup().then(setScoutNames);
  }, []);
  const nameOf = (k: string) => scoutNames[k] || k;

  const view = useMemo<AvocadoView>(
    () => ({
      title: "Scouting Map",
      subtitle: "Orchard trees · per-scout coloring · click a block to fly in",
      subtitleFor: (unit) =>
        unit ? `${UNIT_WORDS[unit]} · per-scout coloring · click a block to fly in` : "Per-scout coloring · click a block to fly in",
      showTracks: true,
      deriveColors: deriveScoutColors,
      panelTitle: "Scouts",
      renderPanel: (data, loading, scout) => {
        const roster = deriveScoutRoster(data);
        return (
          <>
            <div className="space-y-0.5">
              {loading ? (
                <RowsSkeleton rows={6} />
              ) : roster.length ? (
                roster.map((s) => (
                  <button
                    type="button"
                    key={s.key}
                    aria-pressed={scout?.selectedScout === s.key}
                    onClick={() => scout?.onSelectScout(s.key)}
                    className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-muted ${scout?.selectedScout === s.key ? "bg-muted ring-1 ring-foreground/20" : ""}`}
                  >
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full border" style={{ background: s.color }} aria-hidden />
                    <span className="flex-1 truncate" title={nameOf(s.key)}>{nameOf(s.key)}</span>
                    <span className="tabular-nums text-muted-foreground">{s.trees}</span>
                  </button>
                ))
              ) : (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">No scouting this week</div>
              )}
            </div>
          </>
        );
      },
    }),
    [scoutNames],
  );

  return <AvocadoTreeMap view={view} crop={crop} />;
}
