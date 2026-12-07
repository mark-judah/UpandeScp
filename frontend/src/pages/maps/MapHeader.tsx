import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { HeaderIconButton } from "@/components/header-controls";
import { PlaceMultiPicker } from "@/components/PlaceMultiPicker";
import { parseNames, placeSetFromFilter, placeSetToFilter } from "@/lib/places";
import { DateRangePicker } from "@/components/DateRangePicker";
import { useCropFarms } from "@/hooks/use-crop-farms";
import { CropChip } from "@/components/CropChip";
import { isBlockGrown, useCropProfiles } from "@/lib/crop-profile";
import { fetchBlockCrops, type BlockCrop } from "@/lib/open-field-api";
import { cropSlug } from "@/lib/router";

export const ALL = "__all__";
const fromAll = (v: string) => (v === ALL ? "" : v);

export interface MapFilterValue {
  crop: string;
  farm: string; // ALL or farm name
  greenhouse: string; // ALL or greenhouse name
  from: string;
  to: string;
}

export interface MapHeaderProps {
  title: string;
  subtitle: string;
  value: MapFilterValue;
  onChange: (next: MapFilterValue) => void;
  onReload?: () => void;
  showGreenhouse?: boolean;
  /** Hide the crop picker — the crop is fixed by the route (one crop per
   *  section), so the picker would be redundant. */
  /** When true, the farm picker only includes farms whose warehouses are
   *  block-typed (avocado-style); used by the Avocado map. */
  blocksOnly?: boolean;
  rightSlot?: React.ReactNode;
  /** Controls placed before the date-range picker (after the place pill). */
  beforeDate?: React.ReactNode;
  /** Show the farm pill only when the crop has more than one farm to choose from. */
  hideSingleFarm?: boolean;
}

/**
 * Shared header for every scouting map page.
 *
 * Filters always reuse the cached reference data (crops, farms, greenhouses)
 * — no map page hits these endpoints directly. The crop / farm / greenhouse
 * selections cascade exactly the way the dashboard does.
 */
export function MapHeader({
  title,
  subtitle,
  value,
  onChange,
  onReload,
  showGreenhouse = true,
  rightSlot,
  beforeDate,
  hideSingleFarm = false,
}: MapHeaderProps) {
  // Farms for the route crop only, narrowed on the server (spec D3).
  const { farms, loading } = useCropFarms(value.crop);
  const farmList = Object.keys(farms);

  // On block-grown crops (a pivot's blocks) the crop each block is growing is named
  // beside the block in the picker, highlighted.
  useCropProfiles();
  const blockGrown = showGreenhouse && isBlockGrown(cropSlug(value.crop));
  const houseKey = useMemo(() => Object.values(farms).flat().join("|"), [farms]);
  const [blockCrops, setBlockCrops] = useState<Record<string, BlockCrop>>({});
  useEffect(() => {
    if (!blockGrown || !houseKey) return;
    let alive = true;
    fetchBlockCrops(houseKey.split("|"))
      .then((r) => alive && setBlockCrops(r || {}))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [blockGrown, houseKey]);

  // Single-farm crop (e.g. avocado → Lokitela): auto-select that farm on load
  // instead of leaving it on "All farms" — several map layers (orchard trees,
  // per-farm geometry) only load once a specific farm is chosen. Done once, and
  // only while the picker is still untouched (ALL), so it never fights the user.
  const autoSelectedRef = useRef(false);
  useEffect(() => {
    if (autoSelectedRef.current) return;
    if (value.farm === ALL && farmList.length === 1) {
      autoSelectedRef.current = true;
      onChange({ ...value, farm: farmList[0], greenhouse: ALL });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [farmList.length]);

  // A farm carried over from another crop (page state, a deep link) is not one
  // of this crop's farms: drop it once the crop's own list is in, falling back to
  // the crop's only farm, or to all of them.
  useEffect(() => {
    if (loading || !farmList.length || value.farm === ALL) return;
    const named = parseNames(value.farm);
    if (named.every((f) => farmList.includes(f))) return;
    onChange({ ...value, farm: farmList.length === 1 ? farmList[0] : ALL, greenhouse: ALL });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, farmList.join("|"), value.farm]);

  // The pill is the multi-select tree; the page value keeps ALL as "all" and
  // carries several names as a JSON list (lib/places encodeNames).
  const pickerFarms = useMemo(
    () => (showGreenhouse ? farms : Object.fromEntries(Object.keys(farms).map((f) => [f, [] as string[]]))),
    [farms, showGreenhouse],
  );
  const places = useMemo(
    () => placeSetFromFilter(fromAll(value.farm), showGreenhouse ? fromAll(value.greenhouse) : "", pickerFarms),
    [value.farm, value.greenhouse, pickerFarms, showGreenhouse],
  );

  return (
    <PageHeader title={title} eyebrow={subtitle}>
      {hideSingleFarm && farmList.length <= 1 ? null : <PlaceMultiPicker
        farms={pickerFarms}
        crop={value.crop}
        value={places}
        onChange={(set) => {
          const p = placeSetToFilter(set, pickerFarms);
          onChange({ ...value, farm: p.farm || ALL, greenhouse: p.greenhouse || ALL });
        }}
        disabled={loading}
        houseExtra={blockGrown ? (h) => <CropChip crop={blockCrops[h]?.crop_label} /> : undefined}
      />}

      {beforeDate}

      {/* Header order, every page: place, then the page's own filters (the
          pest / disease Observations picker, toggles), then tools, then the
          date range LAST at the far end. */}
      {rightSlot}

      {onReload && (
        <HeaderIconButton onClick={onReload} title="Reload">
          <RefreshCw className="h-4 w-4" />
        </HeaderIconButton>
      )}

      <DateRangePicker
        label="Date range"
        value={{ from: value.from, to: value.to }}
        onChange={(r) => onChange({ ...value, from: r.from, to: r.to })}
      />
    </PageHeader>
  );
}
