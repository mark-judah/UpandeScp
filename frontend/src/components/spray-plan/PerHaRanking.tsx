/**
 * A block's pests and diseases for one week, ranked by the cumulative count per hectare. The
 * highest is marked so the planner's eye lands on it first: red when it is at or over its
 * threshold, amber when it is the highest but still under. Any other row at or over its
 * threshold gets a red pill. Shown in the block card on the
 * Application Floor Plan map and at the top of each planned block in the plan column.
 */
import { formatPerHa, type PerHaObservation } from "@/lib/cumulative-api";
import { cn } from "@/lib/utils";

/** Highest per hectare first; a block with no area (no per-ha figure) falls back to the count. */
export function rankPerHa(figures: PerHaObservation[]): PerHaObservation[] {
  return [...figures].sort(
    (a, b) => (b.per_ha ?? -1) - (a.per_ha ?? -1) || b.cumulative - a.cumulative || a.observation.localeCompare(b.observation),
  );
}

export function PerHaRanking({
  figures,
  colorOf,
  empty = "Nothing scouted on this block that week.",
}: {
  figures: PerHaObservation[];
  /** the dot before a name: the observation's own colour */
  colorOf?: (f: PerHaObservation) => string;
  empty?: string;
}) {
  const ranked = rankPerHa(figures);
  if (!ranked.length) return <div className="text-muted-foreground">{empty}</div>;
  return (
    <ol className="flex flex-col gap-0.5" data-testid="per-ha-ranking">
      <li className="flex items-center gap-2 px-1.5 text-[0.6rem] uppercase tracking-wide text-muted-foreground" aria-hidden>
        {colorOf && <span className="w-2.5 shrink-0" />}
        <span className="flex-1">That week</span>
        <span>Seen</span>
        <span className="w-14 text-right">Per ha</span>
        <span className="w-16 text-right">Threshold</span>
      </li>
      {ranked.map((f, i) => {
        const top = i === 0 && (f.per_ha ?? f.cumulative) > 0;
        const over = f.threshold_per_ha > 0 && f.per_ha != null && f.per_ha >= f.threshold_per_ha;
        const tone = top ? (over ? "red" : "amber") : over ? "over" : undefined;
        return (
          <li
            key={`${f.kind}|${f.observation}`}
            className={cn(
              "flex items-center gap-2 rounded-md px-1.5 py-1",
              tone === "red" && "bg-red-50 dark:bg-red-950/40",
              tone === "amber" && "bg-amber-50 dark:bg-amber-950/40",
            )}
            data-testid="per-ha-row"
            data-top={top ? "1" : undefined}
            data-tone={tone}
          >
            {colorOf && (
              <span className="h-2.5 w-2.5 shrink-0 rounded-full border" style={{ background: colorOf(f) }} aria-hidden />
            )}
            <span className={cn("min-w-0 flex-1 truncate", tone === "red" && "font-semibold text-red-700 dark:text-red-400",
              tone === "amber" && "font-semibold text-amber-800 dark:text-amber-300")} title={f.observation}>
              {f.observation}
              {f.kind === "disease" && <span className="ml-1 text-[0.6rem] uppercase tracking-wide text-muted-foreground">disease</span>}
            </span>
            <span className="tabular-nums text-[0.7rem] text-muted-foreground" title="Cumulative count that week">
              {Math.round(f.cumulative * 100) / 100}
            </span>
            <span
              className={cn(
                "w-14 rounded-full px-1.5 py-0.5 text-center text-[0.7rem] font-medium tabular-nums",
                tone === "red" || tone === "over"
                  ? "bg-red-600 text-white"
                  : tone === "amber"
                    ? "bg-amber-500 text-white"
                    : "bg-muted",
              )}
              title={f.threshold_per_ha > 0 ? `Threshold ${formatPerHa(f.threshold_per_ha)} / ha${over ? ": at or over it" : ""}` : "No per-ha threshold set"}
            >
              {f.per_ha == null ? "—" : formatPerHa(f.per_ha)}
            </span>
            <span
              className={cn(
                "w-16 text-right tabular-nums text-[0.7rem]",
                over ? "font-semibold text-red-700 dark:text-red-400" : "text-muted-foreground",
              )}
              data-testid="per-ha-threshold"
            >
              {f.threshold_per_ha > 0 ? `${over ? "over " : ""}${formatPerHa(f.threshold_per_ha)}` : "none set"}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
