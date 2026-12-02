import type { TreeNode } from "@/pages/trends/trends-types";

/** A trap as the picker sees it: where it hangs (farm → block/greenhouse) and what it caught. */
export interface TrapRef {
  trap: string;
  farm: string;
  house: string;
  count?: number;
}

const OTHER_FARM = "Other traps";
const NO_HOUSE = "No block";

/** Farm → block/greenhouse → trap, for the Traps picker (cascade mode: `checked` holds trap names,
 *  the group rows follow their traps). Counts are catches in the window. */
export function buildTrapTree(traps: readonly TrapRef[]): TreeNode[] {
  const farms = new Map<string, Map<string, TrapRef[]>>();
  for (const t of traps) {
    const farm = t.farm || OTHER_FARM;
    const house = t.house || NO_HOUSE;
    let houses = farms.get(farm);
    if (!houses) farms.set(farm, (houses = new Map()));
    const list = houses.get(house);
    if (list) list.push(t);
    else houses.set(house, [t]);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const sum = (ts: readonly TrapRef[]) => ts.reduce((s, t) => s + (t.count || 0), 0);
  return [...farms.keys()].sort(byName).map((farm) => {
    const houses = farms.get(farm)!;
    const all = [...houses.values()].flat();
    return {
      id: `farm:${farm}`,
      label: farm,
      count: sum(all),
      children: [...houses.keys()].sort(byName).map((house) => {
        const ts = houses.get(house)!;
        return {
          id: `house:${farm}|${house}`,
          label: house,
          search: `${farm} ${house}`,
          count: sum(ts),
          children: [...ts]
            .sort((a, b) => byName(a.trap, b.trap))
            .map((t) => ({ id: t.trap, label: t.trap, search: `${farm} ${house} ${t.trap}`, count: t.count || 0 })),
        };
      }),
    };
  });
}

/** The picked traps as the pages hold them: null = every trap (the default, so new traps that
 *  arrive with a new date range show up); otherwise the explicit set. */
export type TrapPick = Set<string> | null;

/** A picker change as the page stores it: picking everything is the same as no filter. */
export function normalizeTrapPick(next: ReadonlySet<string>, allIds: readonly string[]): TrapPick {
  return allIds.length > 0 && allIds.every((id) => next.has(id)) ? null : new Set(next);
}

/** What the picker shows as ticked. */
export function checkedTraps(pick: TrapPick, allIds: readonly string[]): Set<string> {
  return pick ? new Set(allIds.filter((id) => pick.has(id))) : new Set(allIds);
}

export const trapShown = (pick: TrapPick, trap: string) => !pick || pick.has(trap);
