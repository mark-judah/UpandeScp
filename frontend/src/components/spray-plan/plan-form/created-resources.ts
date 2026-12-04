/**
 * Spray teams and kits made from the plan form's "+" buttons this session.
 *
 * The planning data (the page's bootstrap) is fetched once, so a team or kit made in
 * one block's form would otherwise be missing from the next block's picker until a
 * reload. The form merges these in, so every block of the farm (and the roses form)
 * sees it at once, whichever page owns the bootstrap. A page that refetches its
 * bootstrap simply returns the same records, which the merge de-duplicates.
 */
import { useSyncExternalStore } from "react";
import type { CreatorKit, CreatorSprayTeam } from "@/lib/spray-plan-creator-api";

interface Created {
  teams: CreatorSprayTeam[];
  kits: CreatorKit[];
}

let state: Created = { teams: [], kits: [] };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function addCreatedTeam(t: CreatorSprayTeam) {
  state = { ...state, teams: [...state.teams.filter((x) => x.name !== t.name), t] };
  emit();
}

export function addCreatedKit(k: CreatorKit) {
  state = { ...state, kits: [...state.kits.filter((x) => x.kit !== k.kit), k] };
  emit();
}

/** For tests. */
export function resetCreatedResources() {
  state = { teams: [], kits: [] };
  emit();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useCreatedResources(): Created {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/** `base` plus the created records of `farm` that it does not already hold. */
export function mergeTeams(base: CreatorSprayTeam[], created: CreatorSprayTeam[], farm?: string) {
  const have = new Set(base.map((t) => t.name));
  return [...base, ...created.filter((t) => !have.has(t.name) && (!farm || !t.custom_farm || t.custom_farm === farm))];
}

export function mergeKits<K extends { kit: string; warehouse?: string | null; custom_farm?: string }>(
  base: K[],
  created: CreatorKit[],
  farm?: string,
): K[] {
  const have = new Set(base.map((k) => k.kit));
  return [
    ...base,
    ...(created.filter((k) => !have.has(k.kit) && (!farm || !k.custom_farm || k.custom_farm === farm)) as unknown as K[]),
  ];
}
