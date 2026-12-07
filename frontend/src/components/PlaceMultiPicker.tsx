/**
 * Multi-select farm and greenhouse picker for list and report pages. Renders the
 * shared TreePicker (the Trends look): a pill with a map-pin, a searchable tree
 * of farms → greenhouses with circular check dots, one header row with
 * "N selected", expand/collapse-all and Select all / Deselect all. A farm row
 * follows its greenhouses (all = ticked, some = half) and toggles them all.
 *
 * `value` is a `PlaceSet` (empty = every farm, so every house shows ticked).
 * Deselect all leaves the panel empty until a pick is made, while the page keeps
 * the "every farm" meaning of an empty set. The last set is remembered per crop
 * under `scp.placeset.<crop>`; an old single `scp.place.<crop>` reads as a
 * one-item set. Pages turn the set into request params with `placeSetParams`.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MapPin } from "lucide-react";
import { TreePicker } from "@/components/TreePicker";
import { HEADER_PILL } from "@/components/header-controls";
import {
  EMPTY_PLACE_SET, isEmptyPlaceSet, normalizePlaceSet, placeSetLabel,
  placeSetLeaves, readPlaceSet, shortHouse, writePlaceSet, type FarmHouses, type PlaceSet,
} from "@/lib/places";
import { routeCrop } from "@/lib/router";
import { useCropFarmNames } from "@/hooks/use-crop-farm-names";
import { cn } from "@/lib/utils";
import type { TreeNode } from "@/pages/trends/trends-types";

export interface PlaceMultiPickerProps {
  /** farm → greenhouses, or a farm list (farms only) */
  farms: FarmHouses | string[];
  value: PlaceSet;
  onChange: (next: PlaceSet) => void;
  crop?: string;
  /** false opts out of remembering */
  remember?: boolean;
  disabled?: boolean;
  label?: string;
  /** pill text when set; by default the pill reads like Trends: "Farms" and the
   *  number of places ticked */
  allLabel?: string;
  /** figures shown at the end of rows: by greenhouse name (or by farm name for a
   *  farm-only list); a farm without its own figure shows its houses' sum.
   *  Omit where the page has no count. */
  counts?: Record<string, number>;
  /** drawn at the end of each greenhouse / block row (e.g. the crop a block grows) */
  houseExtra?: (house: string) => ReactNode;
  className?: string;
}

export function PlaceMultiPicker({
  farms,
  value,
  onChange,
  crop: cropProp,
  remember = true,
  disabled,
  label = "Farms and greenhouses",
  allLabel,
  counts,
  houseExtra,
  className,
}: PlaceMultiPickerProps) {
  const crop = cropProp ?? routeCrop();
  // Deselect all: the panel shows nothing ticked while the page keeps the empty
  // set (= every farm). Cleared on the next pick and when the popover closes.
  const [none, setNone] = useState(false);

  // Only the route crop's farms are ever offered, whatever list the page built.
  const cropFarms = useCropFarmNames(crop);
  const farmMap = useMemo<FarmHouses>(() => {
    const all: FarmHouses = Array.isArray(farms)
      ? Object.fromEntries(farms.filter(Boolean).map((f) => [f, []]))
      : farms;
    if (!cropFarms) return all;
    return Object.fromEntries(Object.entries(all).filter(([f]) => cropFarms.has(f)));
  }, [farms, cropFarms]);
  const farmNames = useMemo(() => Object.keys(farmMap).filter(Boolean), [farmMap]);
  const leavesOf = (f: string) => (farmMap[f]?.length ? farmMap[f].map((h) => `h:${h}`) : [`f:${f}`]);
  const allLeaves = useMemo(() => farmNames.flatMap(leavesOf), [farmNames, farmMap]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = useMemo(() => placeSetLeaves(value, farmMap), [value, farmMap]);
  const checked = useMemo(
    () => (none && isEmptyPlaceSet(value) ? new Set<string>() : selected),
    [none, value, selected],
  );

  const nodes = useMemo<TreeNode[]>(
    () =>
      farmNames.map((f) => {
        const houses = farmMap[f] || [];
        if (!houses.length) {
          return { id: `f:${f}`, label: f, count: counts?.[f] };
        }
        const figures = houses.map((h) => counts?.[h]);
        const sum = counts && figures.some((n) => typeof n === "number")
          ? figures.reduce<number>((t, n) => t + (n ?? 0), 0)
          : undefined;
        return {
          id: `f:${f}`,
          label: f,
          count: counts?.[f] ?? sum,
          children: houses.map((h, i) => ({
            id: `h:${h}`,
            label: shortHouse(h, f),
            search: `${f} ${h}`,
            title: h,
            count: figures[i],
            ...(houseExtra ? { extra: houseExtra(h) } : {}),
          })),
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [farmMap, farmNames, counts, houseExtra],
  );

  const commit = (next: PlaceSet) => {
    onChange(next);
    if (remember) writePlaceSet(crop, next);
  };

  function pick(next: Set<string>) {
    const leaves = new Set([...next].filter((k) => allLeaves.includes(k)));
    setNone(leaves.size === 0);
    // Everything ticked, or nothing ticked, is the empty set: every farm.
    commit(leaves.size === allLeaves.length || leaves.size === 0 ? EMPTY_PLACE_SET : normalizePlaceSet(leaves, farmMap));
  }

  // ── Restore the remembered set once, when the options are in ────────────
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const restoredFor = useRef<string | null>(null);
  const ready = !disabled && farmNames.length > 0;
  useEffect(() => {
    if (!remember || !ready || restoredFor.current === crop) return;
    restoredFor.current = crop;
    if (!isEmptyPlaceSet(latest.current.value)) return; // the page already holds one
    const saved = readPlaceSet(crop);
    if (!saved || isEmptyPlaceSet(saved)) return;
    // Keep only what this page offers.
    const farmsOk = saved.farms.filter((f) => farmNames.includes(f));
    const housesOk = saved.greenhouses.filter((h) => farmNames.some((f) => farmMap[f]?.includes(h)));
    if (!farmsOk.length && !housesOk.length) return;
    latest.current.onChange({ farms: farmsOk, greenhouses: housesOk });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remember, ready, crop]);

  // One farm with nothing to choose between: a fixed label.
  if (farmNames.length === 1 && !farmMap[farmNames[0]]?.length) {
    return (
      <div role="group" aria-label={label} className={cn("inline-flex items-center border", HEADER_PILL, className)}>
        <span className="truncate">{farmNames[0]}</span>
      </div>
    );
  }

  return (
    <TreePicker
      label="Farms"
      ariaLabel={label}
      valueText={allLabel ? placeSetLabel(value, allLabel) : undefined}
      count={checked.size}
      icon={<MapPin className="h-3.5 w-3.5 shrink-0" />}
      disabled={disabled}
      className={className}
      nodes={nodes}
      checked={checked}
      cascade
      onChange={pick}
      onOpenChange={(o) => !o && setNone(false)}
      emptyHint="No farms"
      searchPlaceholder="Search farm or greenhouse"
    />
  );
}
