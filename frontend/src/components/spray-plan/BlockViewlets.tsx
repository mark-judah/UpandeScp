/**
 * The block viewlets of the open-field plan: one small card per plannable block, grouped by
 * pivot or section, each with a heat thumbnail of the block's recent pest and disease pressure
 * (the smear the map draws, lib/block-heat), the top finds with their counts, and the block's
 * area. Picking a card adds the block to the plan list (the same selection the map, the filter
 * pill and the planning column share).
 *
 * The card's observation follows the plan: when the block's plan names a target that was seen
 * there, that is what the thumbnail shows; otherwise the most seen, or the one the planner
 * clicked on the card. One batched call (get_block_heat) feeds every card.
 */
import { useEffect, useMemo, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchInput } from "@/components/SearchInput";
import { CropChip } from "@/components/CropChip";
import { BlockHeatThumb } from "@/components/spray-plan/BlockHeatThumb";
import { fetchBlockHeat } from "@/lib/block-heat-api";
import { activeObs, followsTarget, levelOfBlock, topObs, type BlockHeat, type HeatLevel } from "@/lib/block-heat";
import { fetchBlocksGeojson } from "@/lib/scouting-api";
import { useObservationColors } from "@/lib/observation-colors";
import { groupState, toggleBlock, toggleGroup, type OpenFieldBlock, type OpenFieldGroup } from "@/lib/open-field";
import { cn } from "@/lib/utils";

const LEVEL_TEXT: Record<HeatLevel, string> = { none: "Clean", low: "Low", medium: "Medium", high: "High" };

const matches = (b: OpenFieldBlock, q: string) =>
  !q || `${b.label} ${b.name} ${b.crop_label || ""}`.toLowerCase().includes(q);

export function BlockViewlets({
  groups, selected, onChange, loading, targets, focus, days = 30,
}: {
  groups: OpenFieldGroup[];
  selected: string[];
  onChange: (next: string[]) => void;
  loading?: boolean;
  /** the targets each block's plan has chosen so far */
  targets?: Record<string, string[]>;
  focus?: string | null;
  days?: number;
}) {
  const [query, setQuery] = useState("");
  const [heat, setHeat] = useState<Record<string, BlockHeat> | null>(null);
  const [features, setFeatures] = useState<Array<{ geometry: any; properties?: any }>>([]);
  // The observation clicked on a card, per block (when the plan has no target there).
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const { pest: pestColor, disease: diseaseColor } = useObservationColors();

  const names = useMemo(() => groups.flatMap((g) => g.blocks.map((b) => b.name)), [groups]);
  const key = names.join("|");
  useEffect(() => {
    if (!names.length) return;
    let alive = true;
    setHeat(null);
    fetchBlockHeat(names, days)
      .then((r) => alive && setHeat(r || {}))
      .catch(() => alive && setHeat({}));
    fetchBlocksGeojson()
      .then((fc) => alive && setFeatures((fc?.features || []) as never))
      .catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, days]);

  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () => groups.map((g) => ({ ...g, visible: g.blocks.filter((b) => matches(b, q)) })).filter((g) => g.visible.length),
    [groups, q],
  );
  const colorOf = (kind: string, name: string) => (kind === "pest" ? pestColor(name) : diseaseColor(name));

  return (
    <div className="flex flex-col gap-2" data-testid="block-viewlets">
      <SearchInput value={query} onChange={setQuery} placeholder="Search blocks or crops…" size="md" />
      <div className="max-h-[34rem] overflow-y-auto pr-1">
        {loading ? (
          <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(11rem,1fr))]" aria-busy="true" data-skeleton="blocks">
            {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-44 w-full rounded-xl" />)}
          </div>
        ) : shown.length === 0 ? (
          <p className="px-1 py-3 text-xs text-muted-foreground">
            {groups.length ? "No block matches." : "No blocks you can plan on. You may not be rostered as a spray plan creator on the farm."}
          </p>
        ) : (
          shown.map((g) => {
            const state = groupState(selected, g.blocks);
            return (
              <section key={g.name ?? "other"} className="mb-3">
                <label className="mb-1.5 flex cursor-pointer items-center gap-2 text-[0.7rem] font-semibold uppercase tracking-wide text-muted-foreground">
                  <Checkbox
                    aria-label={`Plan all of ${g.label}`}
                    checked={state === "all" ? true : state === "some" ? "indeterminate" : false}
                    onCheckedChange={() => onChange(toggleGroup(selected, g.blocks))}
                  />
                  <span className="flex-1">{g.label}</span>
                  <span className="tabular-nums">{g.blocks.filter((b) => selected.includes(b.name)).length}/{g.blocks.length}</span>
                </label>
                <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(11rem,1fr))]">
                  {g.visible.map((b) => {
                    const h = heat?.[b.name];
                    const tg = targets?.[b.name] ?? [];
                    const obs = activeObs(h, tg, chosen[b.name]);
                    const cur = obs >= 0 ? h!.obs[obs] : null;
                    const level = levelOfBlock(h, obs);
                    const on = selected.includes(b.name);
                    const color = cur ? colorOf(cur.kind, cur.name) : "#5a5a54";
                    return (
                      <article
                        key={b.name}
                        data-block={b.name}
                        data-selected={on ? "true" : "false"}
                        className={cn(
                          "flex flex-col gap-1.5 rounded-xl border bg-card p-2 transition-shadow",
                          on ? "border-primary shadow-[var(--sd-shadow-2)] ring-1 ring-primary" : "hover:shadow-[var(--sd-shadow-1)]",
                          focus === b.name && "ring-2 ring-amber-400",
                        )}
                      >
                        <div className="flex items-center gap-1.5">
                          <Checkbox aria-label={`Plan ${b.label}`} checked={on} onCheckedChange={() => onChange(toggleBlock(selected, b.name))} />
                          <span className="flex-1 truncate text-sm font-medium" title={b.name}>{b.label}</span>
                          <CropChip crop={b.crop_label} />
                        </div>
                        <button
                          type="button"
                          aria-label={`${on ? "Remove" : "Add"} ${b.label} ${on ? "from" : "to"} the plan`}
                          onClick={() => onChange(toggleBlock(selected, b.name))}
                          className="relative overflow-hidden rounded-lg bg-muted/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          {h === undefined && heat === null ? (
                            <Skeleton className="h-[7.5rem] w-full rounded-lg" />
                          ) : (
                            <BlockHeatThumb
                              block={b.name}
                              features={features}
                              heat={h}
                              obs={obs}
                              color={color}
                              label={cur ? `${cur.name} heat on ${b.label}` : `No findings on ${b.label}`}
                            />
                          )}
                          {heat && !cur && (
                            <span className="absolute inset-0 flex items-center justify-center text-[0.7rem] text-muted-foreground">
                              {h?.visits ? "Nothing found" : "Not scouted lately"}
                            </span>
                          )}
                        </button>
                        <div className="flex items-center gap-1.5 text-[0.7rem] text-muted-foreground">
                          {cur ? (
                            <>
                              <span className="h-2 w-2 shrink-0 rounded-full border border-black/10" style={{ background: color }} aria-hidden />
                              <span className="truncate" title={cur.name}>{cur.name}</span>
                              <span data-testid="viewlet-level" className="ml-auto rounded-full bg-muted px-1.5 py-0.5 font-semibold uppercase tracking-wide">
                                {LEVEL_TEXT[level]}
                              </span>
                            </>
                          ) : (
                            <span>{b.area_ha ? `${b.area_ha} ha` : ""}</span>
                          )}
                        </div>
                        {followsTarget(h, tg) && (
                          <span className="text-[0.62rem] font-semibold uppercase tracking-wide text-primary" data-testid="viewlet-follows">
                            Plan target
                          </span>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {topObs(h, 3).map((o, i) => (
                            <button
                              key={o.name}
                              type="button"
                              aria-pressed={i === obs}
                              data-testid="viewlet-chip"
                              title={`Show ${o.name} on the map of ${b.label}`}
                              onClick={() => setChosen((c) => ({ ...c, [b.name]: o.name }))}
                              className={cn(
                                "flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-[0.65rem] leading-none",
                                i === obs ? "border-foreground/40 bg-muted" : "border-transparent bg-muted/50 hover:bg-muted",
                              )}
                            >
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: colorOf(o.kind, o.name) }} aria-hidden />
                              <span className="truncate">{o.name}</span>
                              <span className="tabular-nums text-muted-foreground">{o.count}</span>
                            </button>
                          ))}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
