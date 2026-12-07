import { useEffect, useState } from "react";
import { fetchFarmsAndWarehousesResult } from "@/lib/scouting-api";

const cache = new Map<string, Set<string>>();

/** The farm names the route crop is grown on (server-narrowed, and scoped to the
 *  user), or null while unknown / for a crop-less page / when the request failed.
 *  Pickers intersect their own option list with it, so a page whose farm list
 *  is built from its rows (spray plans, work orders) still never offers a farm
 *  of another crop. */
export function useCropFarmNames(crop: string): Set<string> | null {
  const [names, setNames] = useState<Set<string> | null>(() => (crop ? cache.get(crop) ?? null : null));
  useEffect(() => {
    if (!crop) {
      setNames(null);
      return;
    }
    const hit = cache.get(crop);
    if (hit) {
      setNames(hit);
      return;
    }
    setNames(null);
    let cancelled = false;
    fetchFarmsAndWarehousesResult(crop)
      .then((r) => {
        if (r.error || !Object.keys(r.farms).length) return; // unknown, not "no farms": never empty a picker on a blank answer
        const s = new Set(Object.keys(r.farms));
        cache.set(crop, s);
        if (!cancelled) setNames(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [crop]);
  return names;
}
