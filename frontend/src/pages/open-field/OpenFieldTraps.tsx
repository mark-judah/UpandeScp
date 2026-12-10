import { useEffect, useMemo, useState } from "react";
import { RowsSkeleton } from "@/components/Loading";
import { fetchTrapLocations, type TrapLocations } from "@/lib/scouting-api";
import { OpenFieldTreeMap } from "./OpenFieldTreeMap";
import type { TreeMapView, MapUnitKind } from "./tree-map-types";
import { deriveTrapMarkers, pestTotals } from "./derive-traps";
import { MapControlPanel } from "@/components/maps/MapControlPanel";
import { useObservationColors } from "@/lib/observation-colors";
import { TrapReadingCard } from "@/components/traps/TrapReadingCard";
import { trapPlacement } from "@/lib/trap-units";
import { TrapPicker } from "@/components/traps/TrapPicker";
import { TrapsEmptyNote } from "@/components/traps/TrapsEmpty";
import { trapShown, type TrapPick, type TrapRef } from "@/components/traps/trap-tree";
import { useCropFarms } from "@/hooks/use-crop-farms";
import { farmOf, shortHouse } from "@/lib/places";

/** Traps on a block-grown crop's farms (avocado, coffee). `crop` is the route's: the map, the farm
 *  picker and the traps all belong to that crop, never another's. `crops`: a crop group's
 *  selection (several crops): their traps on one map. */
export function OpenFieldTraps({ crop, crops }: { crop: string; crops?: string[] }) {
  // Fixed trap locations (Trap.geojson); traps without one fall back to the
  // average of their entries' coordinates.
  const [fixed, setFixed] = useState<TrapLocations>({});
  useEffect(() => {
    let cancelled = false;
    fetchTrapLocations().then((r) => {
      if (!cancelled) setFixed(r);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const { pest: pestColor } = useObservationColors();
  const cropFarms = useCropFarms(crop ?? "");
  const farmNames = useMemo(() => Object.keys(cropFarms.farms), [cropFarms.farms]);
  // The Traps picker's choice: null = every trap.
  const [pick, setPick] = useState<TrapPick>(null);

  const view = useMemo<TreeMapView>(() => {
    const all = (data: Parameters<typeof deriveTrapMarkers>[0]) => deriveTrapMarkers(data, fixed, pestColor);
    const shown = (data: Parameters<typeof deriveTrapMarkers>[0]) => all(data).filter((m) => trapShown(pick, m.label ?? ""));
    return {
      title: "Traps",
      subtitle: "Orchard trees · colour = pest · size, pulse and sides = catches",
      subtitleFor: (unit: MapUnitKind | null) =>
        `${unit === "trees" ? "Orchard trees" : "Blocks"} · colour = pest · size, pulse and sides = catches`,
      // Trees stay plain (unscouted colour); trap catches are the signal.
      deriveColors: () => new Map<string, string>(),
      deriveMarkers: shown,
      trapUnits: fixed,
      headerControlsFor: (data, loading) => (
        <TrapPicker
          disabled={loading}
          pick={pick}
          onPick={setPick}
          traps={all(data).flatMap<TrapRef>((m) =>
            m.label
              ? [{ trap: m.label, farm: farmOf(m.house, cropFarms.farms), house: shortHouse(m.house ?? ""), count: m.count }]
              : [],
          )}
        />
      ),
      markerCard: (m, range, onClose) =>
        m.label ? (
          <TrapReadingCard
            key={m.label}
            trap={m.label}
            from={range.from}
            to={range.to}
            local={m.latest}
            details={[
              { label: "Catches in range", value: m.count },
              {
                label: "Placement",
                value: trapPlacement(fixed[m.label]),
              },
            ]}
            onClose={onClose}
          />
        ) : null,
      renderLegend: (data, loading) => {
        const totals = pestTotals(shown(data));
        if (!loading && all(data).length === 0) return null;
        return (
          <MapControlPanel
            title="Pests in view"
            count={loading ? undefined : totals.length}
          >
            {loading ? (
              <RowsSkeleton rows={4} />
            ) : totals.length === 0 ? (
              <div className="text-[0.72rem] text-muted-foreground">No pest data</div>
            ) : (
              <div className="flex flex-col gap-1">
                {totals.map((t) => (
                  <div key={t.pest} className="flex items-center gap-2 text-[0.72rem] text-foreground/80">
                    <span className="h-3.5 w-3.5 shrink-0 rounded-full border" style={{ background: pestColor(t.pest) }} />
                    <span className="flex-1 truncate">{t.pest}</span>
                    <span className="tabular-nums text-muted-foreground">{t.count}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-3 border-t pt-2 text-[0.65rem] text-muted-foreground">
              Size and pulse show how many were caught; sides, the biggest single catch.
            </div>
          </MapControlPanel>
        );
      },
      panelTitle: "Selected traps",
      renderPanel: (data, loading) => {
        const traps = shown(data);
        if (!loading && all(data).length === 0) {
          return <TrapsEmptyNote farms={farmNames} />;
        }
        return (
          <div className="space-y-0.5">
            {loading ? (
              <RowsSkeleton rows={6} />
            ) : traps.length ? (
              traps.map((t) => (
                <div key={t.label} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full border" style={{ background: t.count > 0 ? t.color : undefined }} aria-hidden />
                  <span className="flex-1 truncate" title={t.label}>{t.label}</span>
                  <span className="tabular-nums text-muted-foreground">{t.count}</span>
                </div>
              ))
            ) : (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">No traps selected</div>
            )}
          </div>
        );
      },
    };
  }, [fixed, pestColor, pick, cropFarms.farms, farmNames]);

  return <OpenFieldTreeMap key={crops?.join(",") ?? crop} view={view} crop={crop} crops={crops} />;
}
