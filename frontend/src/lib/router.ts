import { useEffect, useState, useCallback } from "react";

/**
 * Crop-namespaced hash router.
 *
 * The crop is the first path segment, the page is the second:
 *   #/rose/dashboard          rose · dashboard
 *   #/avocado/traps           avocado · traps
 *
 * The crop scopes everything downstream (sidebar + page data), so adding a
 * new scouted crop needs no new view ids — it reuses the same pages under a
 * new crop slug. Legacy single-segment links (#/dashboard) fall back to the
 * default crop so old bookmarks keep working.
 */

export type View =
  | "dashboard"
  | "trends"
  | "observations"
  | "traps"
  | "heatmaps"
  | "gallery"
  | "confirmations"
  | "scouting-map"
  | "spraying"
  | "varieties"
  | "reports"
  | "tank-mixes"
  | "historical"
  | "approvals"
  | "settings"
  | "structure"
  | "spray-plan-access"
  | "application-plan"
  | "chemical-dashboard"
  | "spray-plan-transfers"
  | "labels"
  | "creator-stock"
  | "chemical-progress"
  | "chemical-loaning"
  | "procurement"
  | "postponements"
  | "schedule"
  | "notifications"
  | "finances"
  | "coverage"
  | "dew-point"
  | "scouts"
  | "scouting-evaluation"
  | "sprayers"
  | "supervisors"
  | "teams"
  | "biologicals"
  | "chemicals"
  | "biological-applicators"
  | "reentry"
  | "it";

const KNOWN_VIEWS: ReadonlySet<View> = new Set<View>([
  "notifications",
  "procurement",
  "postponements",
  "schedule",
  "dashboard",
  "trends",
  "observations",
  "traps",
  "heatmaps",
  "gallery",
  "confirmations",
  "scouting-map",
  "spraying",
  "varieties",
  "reports",
  "tank-mixes",
  "historical",
  "approvals",
  "settings",
  "structure",
  "spray-plan-access",
  "application-plan",
  "chemical-dashboard",
  "spray-plan-transfers",
  "labels",
  "creator-stock",
  "chemical-progress",
  "chemical-loaning",
  "finances",
  "coverage",
  "dew-point",
  "scouts",
  "scouting-evaluation",
  "sprayers",
  "supervisors",
  "teams",
  "biologicals",
  "chemicals",
  "biological-applicators",
  "reentry",
  "it",
]);

export const DEFAULT_CROP_SLUG = "rose";
const DEFAULT_VIEW: View = "dashboard";

/** `crop` is the first route segment: a crop slug, or a crop group's slug
 *  (lib/crop-groups). `crops` is the group's crop selection (`?crops=onion,potato`,
 *  slugs; empty = every crop of the group). */
export type Route = { crop: string; view: View; crops?: string[] };

/** Display name -> URL slug: "Passion Fruit" -> "passion-fruit". */
export function cropSlug(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
}

/** URL slug -> crop display name (what the page's crop filter expects):
 *  "rose" -> "Rose", "passion-fruit" -> "Passion Fruit". */
export function cropDisplayName(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(" ");
}

/** Retired routes and where they live now: the open-field Spray Plan merged into the
 *  avocado Application Floor Plan. */
export const VIEW_ALIASES: Readonly<Record<string, View>> = {
  "open-field-plan": "application-plan",
};

function isKnownView(v: string): v is View {
  return (KNOWN_VIEWS as Set<string>).has(v);
}

/** `?crops=` of a hash, as slugs. */
function cropsOf(hash: string): string[] {
  const q = hash.split("?")[1];
  if (!q) return [];
  const raw = new URLSearchParams(q).get("crops") || "";
  return [...new Set(raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

function parseHash(): Route {
  const hash = window.location.hash || "";
  const raw = hash.replace(/^#\/?/, "");
  const parts = raw.split("?")[0].split("/").filter(Boolean);
  const crops = cropsOf(hash);

  if (parts.length >= 2) {
    const rawView = parts[1].toLowerCase();
    const view = VIEW_ALIASES[rawView] ?? rawView;
    return {
      crop: cropSlug(parts[0]),
      view: isKnownView(view) ? view : DEFAULT_VIEW,
      ...(crops.length ? { crops } : {}),
    };
  }
  if (parts.length === 1) {
    const only = parts[0].toLowerCase();
    // Legacy single-segment view (#/dashboard) keeps working on the default
    // crop; anything else is read as a bare crop landing on its default page.
    if (isKnownView(only)) return { crop: DEFAULT_CROP_SLUG, view: only };
    return { crop: cropSlug(only), view: DEFAULT_VIEW };
  }
  return { crop: DEFAULT_CROP_SLUG, view: DEFAULT_VIEW };
}

/** Maps a route to the crop slug a page shows. lib/crop-groups installs one that
 *  reads a group route as its selected crop; by default the segment is the crop. */
let routeCropSlug: (route: Route) => string = (r) => r.crop;

export function setRouteCropResolver(fn: (route: Route) => string) {
  routeCropSlug = fn;
}

/** The current route's crop display name ("Rose"), read from the live hash —
 *  for components that live on crop-less pages but keep per-crop state. Inside a
 *  crop group: the crop the page shows (its first selected crop). */
export function routeCrop(): string {
  return cropDisplayName(routeCropSlug(parseHash()));
}

/** Views that are not crop-scoped: their hash carries no crop segment (#/it). */
const CROPLESS_VIEWS: ReadonlySet<View> = new Set<View>(["it"]);

export function routeHash(route: Route): string {
  if (CROPLESS_VIEWS.has(route.view)) return `#/${route.view}`;
  const crops = (route.crops ?? []).filter(Boolean);
  return `#/${route.crop}/${route.view}${crops.length ? `?crops=${crops.join(",")}` : ""}`;
}

export function useRoute(): [Route, (next: Partial<Route>) => void] {
  const [route, setRoute] = useState<Route>(parseHash);

  useEffect(() => {
    // A retired route's link lands on its new page, and the address bar says so.
    const canonical = () => {
      const h = routeHash(parseHash());
      const raw = (window.location.hash || "").split("?")[0];
      if (raw !== h.split("?")[0] && Object.keys(VIEW_ALIASES).some((a) => raw.toLowerCase().endsWith(`/${a}`)))
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${h}`);
    };
    canonical();
    const onChange = () => {
      canonical();
      setRoute(parseHash());
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  // Read the live hash (not closed-over state) so a partial navigate always
  // merges onto the current route. The hashchange listener syncs state.
  const navigate = useCallback((next: Partial<Route>) => {
    const merged = { ...parseHash(), ...next };
    const h = routeHash(merged);
    if (window.location.hash !== h) window.location.hash = h;
  }, []);

  return [route, navigate];
}
