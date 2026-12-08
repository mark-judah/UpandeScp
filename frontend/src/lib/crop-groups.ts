import { useEffect, useState } from "react";
import { call, cropEnabled } from "@/lib/frappe";
import { cropSlug, setRouteCropResolver, type View } from "@/lib/router";
import { cropProfile, type CropProfile } from "@/lib/crop-profile";

/**
 * User-defined crop groups (server: common/crop_groups.py, doctype SCP Crop Group).
 *
 * With at least one enabled group, the first route segment may be a group's slug
 * (`#/pivots/dashboard?crops=onion,potato`). A crop in no group keeps its own route,
 * and with no groups nothing changes: `#/onion/dashboard` works exactly as before.
 * An old crop link to a crop that now sits in a group is moved onto the group with
 * that crop selected (`canonicalGroupRoute`), so bookmarks keep working.
 *
 * Group slug and crop slug clash (a group called "Onion"): the group wins — it is
 * what the switcher lists.
 *
 * The groups are kept in localStorage like the crop profiles, so a return visit
 * resolves the route on its first frame; the fetch then refreshes them.
 */

export interface CropGroup {
  name: string;
  group_name: string;
  slug: string;
  enabled: number;
  sort_order: number;
  source: "Manual" | "Production Section" | "Production Crop Group";
  source_name: string;
  /** How spray chemicals are dosed; blank/absent = the farm rule (blocks by area, greenhouses by water) */
  rate_basis?: "Hectarage" | "Water" | null;
  /** Crop Scouted names, only those this user may see */
  crops: string[];
  /** with_settings only: the unit the group's crops share ("" when none is known) */
  unit?: string;
}

/**
 * Views that show several crops at once inside a group. A group's crops share one
 * scouting unit, so unit-based figures add up. Every other view shows one crop at a
 * time (the crop dropdown in single-select mode, the group's first crop by default)
 * until it moves here.
 */
export const MULTI_CROP_VIEWS: ReadonlySet<View> = new Set<View>(["dashboard", "trends", "traps"]);

export function supportsMultiCrop(view: View): boolean {
  return MULTI_CROP_VIEWS.has(view);
}

const STORE_KEY = "scp.cropGroups.v1";
const METHOD = "upande_scp.serverscripts.common.crop_groups.get_crop_groups";

let groups: CropGroup[] | null = null;
let started = false;
const listeners = new Set<() => void>();

function readCache(): CropGroup[] | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as CropGroup[]) : null;
  } catch {
    return null;
  }
}

function publish(next: CropGroup[]) {
  groups = next;
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: the in-memory copy still serves this session */
  }
  listeners.forEach((l) => l());
}

function init() {
  if (started) return;
  started = true;
  groups = readCache();
  refreshCropGroups();
}

/** Fetch the groups again (after Settings changed them). */
export function refreshCropGroups(): Promise<void> {
  return call<{ groups?: CropGroup[] }>(METHOD, {})
    .then((r) => publish(Array.isArray(r?.groups) ? r.groups : []))
    .catch(() => {
      groups = groups ?? [];
      listeners.forEach((l) => l());
    });
}

/** Test hook: seed or clear the store without a network call. */
export function __setCropGroups(rows: CropGroup[] | null) {
  started = true;
  groups = rows;
  listeners.forEach((l) => l());
}

export function cropGroups(): CropGroup[] {
  return (groups ?? []).filter((g) => g.enabled && g.crops.length);
}

export function cropGroupsReady(): boolean {
  return groups !== null;
}

/** Subscribe a component to the group store; kicks off the one-time fetch. */
export function useCropGroups(): CropGroup[] {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    init();
    return () => {
      listeners.delete(l);
    };
  }, []);
  init();
  return cropGroups();
}

// ─────────────────────────────── pure helpers ────────────────────────────────

/** One crop of a group, as the route and the picker see it. */
export interface GroupCrop {
  /** Crop Scouted name ("Passion Fruit") — what the pages and the server take */
  name: string;
  slug: string;
  label: string;
  /** primary scouting unit from the crop profile ("" when unknown) */
  unit: string;
}

export type RouteScope =
  | { kind: "crop"; crop: string }
  | {
      kind: "group";
      group: CropGroup;
      crops: GroupCrop[];
      /** slugs the page shows; never empty */
      selected: string[];
      /** true when every crop of the group is shown */
      all: boolean;
      /** this view shows several crops at once */
      multi: boolean;
      /** the crop slug whose nav and pages the group uses (see `navCropFor`) */
      navCrop: string;
    };

type ProfileOf = (slug: string) => CropProfile | null;

export function groupCrops(group: CropGroup, profileOf: ProfileOf = cropProfile): GroupCrop[] {
  // Only the crops this site runs: the server sends no other (get_crop_groups), and a list
  // cached before a crop was switched off must not make it the group's nav crop.
  return group.crops.filter((name) => cropEnabled(cropSlug(name))).map((name) => {
    const slug = cropSlug(name);
    const p = profileOf(slug);
    return { name, slug, label: p?.label || name, unit: p?.primary_unit || "" };
  });
}

/**
 * The crop whose sidebar and pages a group uses. A group's crops share one scouting
 * unit (the server refuses mixed units), so the first crop with a known unit decides
 * — a group of pivot crops on triads gets the block nav. A crop whose unit is not
 * known yet cannot decide it; only when none is known does the first crop decide.
 */
export function navCropFor(crops: GroupCrop[]): string {
  return (crops.find((c) => c.unit) ?? crops[0])?.slug ?? "";
}

/** `?crops=` read from a hash: slugs, in order, no blanks. */
export function parseCropsParam(hash: string): string[] {
  const q = hash.split("?")[1];
  if (!q) return [];
  const raw = new URLSearchParams(q).get("crops") || "";
  return [...new Set(raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

export function groupBySlug(slug: string, list: CropGroup[]): CropGroup | null {
  return list.find((g) => g.slug === slug) ?? null;
}

/** Where the route's first segment points, and what the page shows. Pure. */
export function resolveScope(
  segment: string,
  cropsParam: string[],
  view: View,
  list: CropGroup[],
  profileOf: ProfileOf = cropProfile,
): RouteScope {
  const group = groupBySlug(segment, list);
  if (!group) return { kind: "crop", crop: segment };
  const crops = groupCrops(group, profileOf);
  const known = new Set(crops.map((c) => c.slug));
  const wanted = cropsParam.filter((s) => known.has(s));
  const multi = supportsMultiCrop(view);
  let selected: string[];
  if (multi) selected = wanted.length ? crops.filter((c) => wanted.includes(c.slug)).map((c) => c.slug) : crops.map((c) => c.slug);
  else selected = [wanted[0] ?? crops[0]?.slug].filter(Boolean) as string[];
  return {
    kind: "group",
    group,
    crops,
    selected,
    all: selected.length === crops.length,
    multi,
    navCrop: multi || !selected[0] ? navCropFor(crops) : selected[0],
  };
}

/**
 * An old crop link (`#/onion/dashboard`) to a crop that now sits in a group: the
 * group route with that crop selected, or null when the segment is a group, a crop
 * in no group, or there are no groups. The first group (by order) holding the crop
 * wins. Pure.
 */
export function canonicalGroupRoute(
  segment: string,
  list: CropGroup[],
): { group: string; crops: string[] } | null {
  if (!segment || groupBySlug(segment, list)) return null;
  const g = list.find((x) => x.crops.some((c) => cropSlug(c) === segment));
  return g ? { group: g.slug, crops: [segment] } : null;
}

// Components that read the route crop on their own (`routeCrop()`) see a group
// route as the crop it shows, never as a crop called "Pivots".
setRouteCropResolver((r) => {
  const scope = resolveScope(r.crop, r.crops ?? [], r.view, cropGroups());
  return scope.kind === "group" ? (scope.selected[0] ?? r.crop) : r.crop;
});

// ─────────────────────────────── settings ────────────────────────────────────

/** One scouted crop as the Settings card sees it. */
export interface SettingsCrop {
  crop: string;
  label: string;
  slug: string;
  primary_unit: string;
  block_grown: boolean;
  production_field_crop: string;
  /** The enabled group this crop is in ("" for none): a crop is in one group only. */
  group?: string;
}

export interface CropGroupSettings {
  groups: CropGroup[];
  production_available: boolean;
  can_manage: boolean;
  crops: SettingsCrop[];
  field_crops: string[];
}

export type CopySource = "Production Section" | "Production Crop Group";

export interface CopyPlanGroup {
  action: "create" | "update" | "unchanged" | "conflict";
  name: string | null;
  group_name: string;
  source_name: string;
  crops: string[];
  unit: string;
  added: string[];
  removed: string[];
  note: string;
}

export interface CopyPlan {
  source: CopySource;
  production_available: boolean;
  groups: CopyPlanGroup[];
  unmapped: Array<{ source_name: string; field_crops: string[] }>;
  stale: Array<{ name: string; group_name: string; source_name: string }>;
  /** Crops left where they are: another group already holds them. */
  skipped?: Array<{ crop: string; group_name: string; source_name: string }>;
  autolinked: Record<string, string>;
  applied: boolean;
}

const API = "upande_scp.serverscripts.common.crop_groups";

export const cropGroupsApi = {
  load: () =>
    call<CropGroupSettings>(`${API}.get_crop_groups`, { include_disabled: 1, with_settings: 1 }),
  save: (args: { name?: string | null; group_name: string; crops: string[]; enabled: boolean; sort_order?: number; rate_basis?: "" | "Hectarage" | "Water" }) =>
    call<{ name: string }>(`${API}.save_crop_group`, {
      name: args.name || undefined,
      group_name: args.group_name,
      crops: args.crops,
      enabled: args.enabled ? 1 : 0,
      sort_order: args.sort_order,
      rate_basis: args.rate_basis,
    }),
  reorder: (names: string[]) => call(`${API}.reorder_crop_groups`, { names }),
  remove: (name: string) => call(`${API}.delete_crop_group`, { name }),
  setProductionCrop: (crop: string, field_crop: string) =>
    call(`${API}.set_production_crop`, { crop, field_crop: field_crop || undefined }),
  copy: (source: CopySource, apply: boolean) =>
    call<CopyPlan>(`${API}.copy_from_production`, { source, apply: apply ? 1 : 0 }),
};

/** "triads" for "Triad"; "" stays "". */
export function unitWord(unit: string): string {
  return unit ? `${unit.toLowerCase()}s` : "";
}

/**
 * Why a crop cannot join a group whose crops are `chosen`, or null when it can.
 * A group's crops share one scouting unit; a crop whose unit is not known yet may
 * join any group, and so may any crop while no chosen crop has a known unit. Pure.
 */
export function unitBlockReason(crop: SettingsCrop, chosen: SettingsCrop[]): string | null {
  if (!crop.primary_unit || chosen.some((c) => c.crop === crop.crop)) return null;
  const groupUnit = chosen.find((c) => c.primary_unit)?.primary_unit;
  if (!groupUnit || groupUnit === crop.primary_unit) return null;
  return `${crop.label} is scouted by ${unitWord(crop.primary_unit).slice(0, -1)}; this group's crops are scouted by ${unitWord(groupUnit).slice(0, -1)}. Crops on different units cannot share a group.`;
}

/**
 * Why a crop cannot join the group called `groupName` (null for a new group):
 * it is already in another enabled group. A crop is in one group only. Pure.
 */
export function groupBlockReason(crop: SettingsCrop, groupName: string | null, chosen: string[]): string | null {
  if (!crop.group || crop.group === groupName || chosen.includes(crop.crop)) return null;
  return `${crop.label} is already in ${crop.group}. A crop can be in only one group: take it out of ${crop.group} first.`;
}

/** The first reason a crop cannot join: another group holds it, or its unit differs. Pure. */
export function cropBlockReason(
  crop: SettingsCrop,
  chosen: SettingsCrop[],
  groupName: string | null,
): string | null {
  return groupBlockReason(crop, groupName, chosen.map((c) => c.crop)) ?? unitBlockReason(crop, chosen);
}
