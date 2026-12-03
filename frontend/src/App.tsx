import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useRoute, cropDisplayName, type View } from "@/lib/router";
import { AppSidebar, canOpenView, viewNavMeta } from "@/components/AppSidebar";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import {
  Bar,
  ChartSkeleton,
  MapPageSkeleton,
  PageSkeleton,
  RowsSkeleton,
} from "@/components/Loading";
import { PageHeader } from "@/components/PageHeader";
import { PerfClock } from "@/components/PerfClock";
import {
  primeBedsAndZones,
  primeMapSettings,
  primeAvocadoGeo,
} from "@/lib/scouting-api";
import { loadObservationColors } from "@/lib/observation-colors";
import { bootstrap, usesBedLayout } from "@/lib/frappe";

const STORE_KEEPER_ROLE = "SCP Chemical Store Keeper";

// Each page imports its own heavy deps (recharts, leaflet, react-day-picker).
// React.lazy + Suspense splits them into separate bundles so first paint of
// any single page never pulls every library at once.
const Dashboard = lazy(() =>
  import("@/pages/Dashboard").then((m) => ({ default: m.Dashboard })),
);
const Notifications = lazy(() =>
  import("@/pages/Notifications").then((m) => ({ default: m.Notifications })),
);
const Trends = lazy(() =>
  import("@/pages/Trends").then((m) => ({ default: m.Trends })),
);
const Observations = lazy(() =>
  import("@/pages/Observations").then((m) => ({ default: m.Observations })),
);
const TrapsMap = lazy(() =>
  import("@/pages/TrapsMap").then((m) => ({ default: m.TrapsMap })),
);
const Confirmations = lazy(() =>
  import("@/pages/Confirmations").then((m) => ({ default: m.Confirmations })),
);
const Gallery = lazy(() =>
  import("@/pages/Gallery").then((m) => ({ default: m.Gallery })),
);
const Heatmaps = lazy(() =>
  import("@/pages/Heatmaps").then((m) => ({ default: m.Heatmaps })),
);
const RoseScouting = lazy(() =>
  import("@/pages/RoseScouting").then((m) => ({ default: m.RoseScouting })),
);
const Spraying = lazy(() =>
  import("@/pages/Spraying").then((m) => ({ default: m.Spraying })),
);
const AvocadoScouting = lazy(() =>
  import("@/pages/avocado/AvocadoScouting").then((m) => ({
    default: m.AvocadoScouting,
  })),
);
const AvocadoObservations = lazy(() =>
  import("@/pages/avocado/AvocadoObservations").then((m) => ({
    default: m.AvocadoObservations,
  })),
);
const AvocadoTraps = lazy(() =>
  import("@/pages/avocado/AvocadoTraps").then((m) => ({
    default: m.AvocadoTraps,
  })),
);
const AvocadoHeatMap = lazy(() =>
  import("@/pages/avocado/AvocadoHeatMap").then((m) => ({
    default: m.AvocadoHeatMap,
  })),
);
const BlockHeatMap = lazy(() =>
  import("@/pages/heat/BlockHeatMap").then((m) => ({
    default: m.BlockHeatMap,
  })),
);
const Varieties = lazy(() =>
  import("@/pages/Varieties").then((m) => ({ default: m.Varieties })),
);
const Reports = lazy(() =>
  import("@/pages/Reports").then((m) => ({ default: m.Reports })),
);
const TankMixes = lazy(() =>
  import("@/pages/TankMixes").then((m) => ({ default: m.TankMixes })),
);
const Historical = lazy(() =>
  import("@/pages/Historical").then((m) => ({ default: m.Historical })),
);
const Approvals = lazy(() =>
  import("@/pages/Approvals").then((m) => ({ default: m.Approvals })),
);
const SprayPlanAccess = lazy(() =>
  import("@/pages/SprayPlanAccess").then((m) => ({ default: m.SprayPlanAccess })),
);
const Settings = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.Settings })),
);
const FarmStructure = lazy(() =>
  import("@/pages/FarmStructure").then((m) => ({ default: m.FarmStructure })),
);
const ApplicationPlan = lazy(() =>
  import("@/pages/ApplicationPlan").then((m) => ({ default: m.ApplicationPlan })),
);
const ChemicalDashboard = lazy(() =>
  import("@/pages/ChemicalDashboard").then((m) => ({
    default: m.ChemicalDashboard,
  })),
);
const SprayPlanTransfers = lazy(() =>
  import("@/pages/SprayPlanTransfers").then((m) => ({
    default: m.SprayPlanTransfers,
  })),
);
const Labels = lazy(() =>
  import("@/pages/Labels").then((m) => ({ default: m.Labels })),
);
const CreatorStock = lazy(() =>
  import("@/pages/CreatorStock").then((m) => ({ default: m.CreatorStock })),
);
const ChemicalProgress = lazy(() =>
  import("@/pages/ChemicalProgress").then((m) => ({
    default: m.ChemicalProgress,
  })),
);
const Procurement = lazy(() =>
  import("@/pages/Procurement").then((m) => ({ default: m.Procurement })),
);
const Postponements = lazy(() =>
  import("@/pages/Postponements").then((m) => ({ default: m.Postponements })),
);
const Schedule = lazy(() =>
  import("@/pages/Schedule").then((m) => ({ default: m.Schedule })),
);
const ChemicalLoaning = lazy(() =>
  import("@/pages/ChemicalLoaning").then((m) => ({
    default: m.ChemicalLoaning,
  })),
);
const Finance = lazy(() =>
  import("@/pages/Finance").then((m) => ({ default: m.Finance })),
);
const Reentry = lazy(() =>
  import("@/pages/Reentry").then((m) => ({ default: m.Reentry })),
);
const Teams = lazy(() =>
  import("@/pages/Teams").then((m) => ({ default: m.Teams })),
);
const Sprayers = lazy(() =>
  import("@/pages/Sprayers").then((m) => ({ default: m.Sprayers })),
);
const Supervisors = lazy(() =>
  import("@/pages/Supervisors").then((m) => ({ default: m.Supervisors })),
);
const Scouts = lazy(() =>
  import("@/pages/Scouts").then((m) => ({ default: m.Scouts })),
);
const Chemicals = lazy(() =>
  import("@/pages/Chemicals").then((m) => ({ default: m.Chemicals })),
);
const Biologicals = lazy(() =>
  import("@/pages/Biologicals").then((m) => ({ default: m.Biologicals })),
);
const BiologicalApplicators = lazy(() =>
  import("@/pages/BiologicalApplicators").then((m) => ({ default: m.BiologicalApplicators })),
);
const DewPoint = lazy(() =>
  import("@/pages/DewPoint").then((m) => ({ default: m.DewPoint })),
);
const Coverage = lazy(() =>
  import("@/pages/Coverage").then((m) => ({ default: m.Coverage })),
);
const ITMonitor = lazy(() =>
  import("@/pages/ITMonitor").then((m) => ({ default: m.ITMonitor })),
);
// Throwaway POC route — gated on a hash that the normal router doesn't
// recognise so it never appears in the sidebar. Open with
// ``#/poc-heatmap?gh=<Greenhouse>&obs=<Name>&kind=pest|disease``.
const HeatmapPoc = lazy(() =>
  import("@/pages/HeatmapPoc").then((m) => ({ default: m.HeatmapPoc })),
);

// Route chunks to warm after first paint. Prefetching them means navigating
// never shows the Suspense chunk loader — you land on the page and only its
// data loads. Vite dedupes these to the same chunks as the lazy() imports.
const PREFETCH: Array<() => Promise<unknown>> = [
  () => import("@/pages/Dashboard"),
  () => import("@/pages/Trends"),
  () => import("@/pages/Observations"),
  () => import("@/pages/TrapsMap"),
  () => import("@/pages/Heatmaps"),
  () => import("@/pages/Gallery"),
  () => import("@/pages/RoseScouting"),
  () => import("@/pages/avocado/AvocadoScouting"),
  () => import("@/pages/avocado/AvocadoObservations"),
  () => import("@/pages/avocado/AvocadoTraps"),
  () => import("@/pages/avocado/AvocadoHeatMap"),
  () => import("@/pages/heat/BlockHeatMap"),
  () => import("@/pages/Spraying"),
  () => import("@/pages/Varieties"),
  () => import("@/pages/Reports"),
  () => import("@/pages/TankMixes"),
  () => import("@/pages/Historical"),
  () => import("@/pages/Approvals"),
  () => import("@/pages/SprayPlanAccess"),
  () => import("@/pages/Settings"),
  () => import("@/pages/ApplicationPlan"),
  () => import("@/pages/ChemicalDashboard"),
  () => import("@/pages/SprayPlanTransfers"),
  () => import("@/pages/Labels"),
  () => import("@/pages/CreatorStock"),
  () => import("@/pages/ChemicalProgress"),
  () => import("@/pages/ChemicalLoaning"),
  () => import("@/pages/Procurement"),
  () => import("@/pages/Postponements"),
  () => import("@/pages/Schedule"),
  () => import("@/pages/Finance"),
  () => import("@/pages/Reentry"),
  () => import("@/pages/Teams"),
  () => import("@/pages/Sprayers"),
  () => import("@/pages/Scouts"),
  () => import("@/pages/Supervisors"),
  () => import("@/pages/Coverage"),
  () => import("@/pages/DewPoint"),
  () => import("@/pages/Chemicals"),
  () => import("@/pages/Biologicals"),
  () => import("@/pages/BiologicalApplicators"),
  // Last: only IT staff ever open it.
  () => import("@/pages/ITMonitor"),
];

/**
 * Keep-alive wrapper: a visited section mounts once and stays mounted, hidden
 * with ``display:none`` when inactive instead of being unmounted. Revisiting is
 * instant and only the page's data refetches — the maps' ResizeObservers
 * (Map3D / MapBase) refire when the container is re-shown, so they repaint at
 * the right size. ``display:contents`` when active keeps the page a layout-
 * transparent child of SidebarInset (identical layout to rendering it directly).
 */
function KeepAlive({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  return <div style={{ display: active ? "contents" : "none" }}>{children}</div>;
}

/** The page component for a given crop + view. Crop is fixed per keep-alive
 *  entry, so ``initialCrop`` is stable for the life of the mounted page. */
/** Shown instead of a page the user's roles don't permit. */
function NotPermitted({ view }: { view: View }) {
  return (
    <div className="p-8 max-w-lg">
      <h2 className="text-base font-semibold">You don't have access to this page</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Your roles don't include access to <span className="font-mono">{view}</span>.
        If you think this is wrong, ask the SCP General Manager to review your
        roles under Settings → Access.
      </p>
    </div>
  );
}

function renderView(crop: string, view: View): ReactNode {
  const cropName = cropDisplayName(crop);

  // Gate the ROUTE, not just the sidebar link. Hiding a link is presentation,
  // not access control — `#/rose/approvals` typed into the address bar rendered
  // the Approvals page for anyone, and only looked empty because the server
  // refused the data. `canOpenView` reads the same nav definition the sidebar
  // does, so the two cannot drift apart.
  if (!canOpenView(view, crop, bootstrap().roles || [])) {
    return <NotPermitted view={view} />;
  }

  switch (view) {
    case "trends":
      return <Trends initialCrop={cropName} />;
    case "observations":
      return crop === "rose" ? (
        <Observations initialCrop={cropName} />
      ) : (
        <AvocadoObservations key={cropName} crop={cropName} />
      );
    case "traps":
      return crop === "rose" ? (
        <TrapsMap initialCrop={cropName} />
      ) : (
        <AvocadoTraps key={cropName} crop={cropName} />
      );
    case "heatmaps":
      // Block-grown crops: the farm's blocks by pressure, then one block as a terrain.
      return crop === "rose" ? (
        <Heatmaps initialCrop={cropName} />
      ) : (
        <BlockHeatMap key={cropName} initialCrop={cropName} />
      );
    case "gallery":
      return <Gallery initialCrop={cropName} />;
    case "confirmations":
      return <Confirmations />;
    case "scouting-map":
      return crop === "rose" ? (
        <RoseScouting />
      ) : crop === "coffee" ? (
        // Endebess blocks are surveyed into Hexa -> Triad (5 m): the block-grown
        // scouting map draws them from field_geo. The AOI tessellation harness
        // (CoffeeTriadMap) stays in the tree, unrouted.
        <AvocadoScouting crop="Coffee" />
      ) : (
        <AvocadoScouting />
      );
    case "spraying":
      return <Spraying initialCrop={cropName} />;
    case "varieties":
      return <Varieties />;
    case "reports":
      // Block-grown crops get the plain weekly block sheet; roses keep the KEPHIS
      // workbook and the daily/trap reports, which are rose-specific.
      return <Reports initialCrop={cropName} />;
    case "tank-mixes":
      return <TankMixes />;
    case "historical":
      return <Historical />;
    case "approvals":
      return <Approvals initialCrop={cropName} />;
    case "settings":
      // Crop-scoped: the page shows what this crop overrides and scopes the
      // per-farm tabs to its farms. Site-wide tabs are shown and marked.
      return <Settings initialCrop={cropName} />;
    case "structure":
      return <FarmStructure initialCrop={cropName} />;
    case "spray-plan-access":
      return <SprayPlanAccess />;
    case "application-plan":
      // Block-grown crops (avocado, coffee) plan on the heat-map page (it kept that
      // component when the Jobsheet was renamed); greenhouse crops use the bed plan.
      return usesBedLayout(crop) ? (
        <ApplicationPlan initialCrop={cropName} />
      ) : (
        <AvocadoHeatMap initialCrop={cropName} />
      );
    case "chemical-dashboard":
      return <ChemicalDashboard key={cropName} initialCrop={cropName} />;
    case "spray-plan-transfers":
      return <SprayPlanTransfers key={cropName} initialCrop={cropName} />;
    case "labels":
      return <Labels key={cropName} initialCrop={cropName} />;
    case "creator-stock":
      return <CreatorStock />;
    case "chemical-progress":
      return <ChemicalProgress />;
    case "chemical-loaning":
      return <ChemicalLoaning />;
    case "procurement":
      return <Procurement initialCrop={cropName} />;
    case "postponements":
      return <Postponements />;
    case "chemicals":
      return <Chemicals initialCrop={cropName} />;
    case "biologicals":
      return <Biologicals initialCrop={cropName} />;
    case "reentry":
      return <Reentry initialCrop={cropName} />;
    case "schedule":
      return <Schedule initialCrop={cropName} />;
    case "finances":
      // Crop-scoped: the route crop limits the farms the report reads.
      return <Finance initialCrop={cropName} />;
    // Personnel (crop-scoped): scouts, the sprayer register, spray teams.
    case "teams":
      return <Teams initialCrop={cropName} />;
    case "sprayers":
      return <Sprayers initialCrop={cropName} />;
    case "scouts":
      return <Scouts initialCrop={cropName} />;
    case "biological-applicators":
      return <BiologicalApplicators initialCrop={cropName} />;
    case "supervisors":
      return <Supervisors initialCrop={cropName} />;
    // Scouting ▸ Dew point: greenhouse sensors, condensation (downy mildew) risk.
    case "dew-point":
      return <DewPoint initialCrop={cropName} />;
    // Reports ▸ Coverage: the scouting data-quality view.
    case "coverage":
      return <Coverage initialCrop={cropName} />;
    // Not crop-scoped: the phone fleet (#/it).
    case "it":
      return <ITMonitor />;
    // Not crop-scoped: reached from the header bell, not a crop sidebar.
    case "notifications":
      return <Notifications />;
    default:
      return <Dashboard initialCrop={cropName} />;
  }
}

/* The route fallback. This used to be a sweeping progress bar on an empty
 * surface: honest about having no fraction to report, but silent about what is
 * arriving, so every first visit to a screen flashed a blank and then reflowed
 * into a layout. A skeleton is the same wait with the shape already in place —
 * and the heading is real: the page's sidebar label as the title and its
 * section as the eyebrow, from the same nav definition the sidebar draws. */
export function routeHeading(
  crop: string,
  view: View,
): { title: string; eyebrow?: string } {
  const meta = viewNavMeta(view, crop);
  if (meta) return { title: meta.label, eyebrow: meta.section };
  // Not in any sidebar (Notifications, drill-downs): the slug, in words.
  const words = view.replace(/-/g, " ");
  return { title: words.charAt(0).toUpperCase() + words.slice(1) };
}

export function PageFallback({ crop, view }: { crop?: string; view?: View }) {
  if (!view) return <PageSkeleton />;
  const { title, eyebrow } = routeHeading(crop ?? "", view);
  return MAP_VIEWS.has(view) ? (
    <MapPageSkeleton title={title} eyebrow={eyebrow} />
  ) : (
    <PageSkeleton title={title} eyebrow={eyebrow} />
  );
}

/* Full-bleed map pages do not have KPI cards, so PageSkeleton would draw the
 * wrong silhouette and reflow on arrival. */
const MAP_VIEWS = new Set<View>([
  "application-plan",
  "scouting-map",
  "observations",
  "traps",
  "heatmaps",
]);

/* Page-shaped skeleton for ApplicationPlan: the real header and the two step
 * headings in the page's own words, with only the pickers and panels pending,
 * while the heavy chunk (recharts, leaflet, the 1500-line module) parses. */
export function ApplicationPlanSkeleton() {
  const step = (n: number, title: string, hint: string) => (
    <div className="flex items-center gap-3">
      <div className="h-7 w-7 rounded-full bg-[var(--sd-accent)] text-white flex items-center justify-center text-xs font-semibold">
        {n}
      </div>
      <div>
        <div className="text-sm font-semibold">{title}</div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </div>
    </div>
  );
  return (
    <div
      className="flex flex-col min-h-svh"
      aria-busy="true"
      aria-label="Loading the page"
    >
      <PageHeader
        title="New Application Floor Plan"
        eyebrow="Diagnose · Prescribe · Submit for approval"
      >
        <a
          href="/scp_app#/historical"
          className="text-xs text-muted-foreground underline"
        >
          View past plans →
        </a>
      </PageHeader>
      <section className="px-4 md:px-6 py-4 flex flex-col gap-3">
        {step(1, "Diagnose", "Pick a greenhouse, review the heatmap, choose what to filter.")}
        <div className="flex flex-wrap items-end gap-2" aria-hidden>
          <div className="flex flex-col gap-1 min-w-56">
            <span className="text-sm font-medium">Greenhouse</span>
            <Bar className="h-9 w-56" />
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4" aria-hidden>
          <div className="lg:col-span-2">
            <ChartSkeleton height={288} />
          </div>
          <div className="rounded-md border bg-card p-3">
            <RowsSkeleton rows={6} />
          </div>
        </div>
      </section>
      <section className="px-4 md:px-6 py-4 border-t flex flex-col gap-3">
        {step(2, "Prescribe", "Set the application details and pick the BOM, then submit.")}
      </section>
    </div>
  );
}

function usePocHashMatch(): boolean {
  const [match, setMatch] = useState(() =>
    (window.location.hash || "").startsWith("#/poc-heatmap"),
  );
  useEffect(() => {
    const onHash = () =>
      setMatch((window.location.hash || "").startsWith("#/poc-heatmap"));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return match;
}

export function App() {
  const [{ crop, view }, navigate] = useRoute();
  const isPoc = usePocHashMatch();

  // Sections mount once and stay mounted (keep-alive), so revisiting is instant
  // and only data reloads. Track which crop/view pairs have been opened.
  const activeKey = `${crop}/${view}`;
  const [mountedKeys, setMountedKeys] = useState<string[]>([activeKey]);
  useEffect(() => {
    setMountedKeys((keys) =>
      keys.includes(activeKey) ? keys : [...keys, activeKey],
    );
  }, [activeKey]);

  // Prefetch route chunks on idle so the Suspense chunk loader never shows on
  // navigation (see PREFETCH above). By the time anybody clicks, the code is in
  // cache and the only thing left to wait for is the data — which is what the
  // skeletons are for.
  //
  // Strictly one at a time, chained on completion rather than merely scheduled
  // on the next idle: a farm connection asked for twenty-eight chunks at once
  // serves the one the operator is actually waiting for last. Waiting for each
  // import to settle keeps exactly one prefetch in flight.
  useEffect(() => {
    let cancelled = false;
    const ric: (fn: () => void) => void =
      (window as unknown as { requestIdleCallback?: (fn: () => void) => void })
        .requestIdleCallback || ((fn) => window.setTimeout(fn, 200));
    ric(() => {
      if (cancelled) return;
      void PREFETCH.reduce(
        (queue, load) =>
          queue.then(() =>
            cancelled ? undefined : load().then(
              () => undefined,
              () => undefined,
            ),
          ),
        Promise.resolve<void>(undefined),
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Warm the small, crop-agnostic reference caches once per session. Both are
  // a few KB and every section reads them, so they are unconditional. The
  // bed/zone payload used to be primed here too and is not — see below.
  useEffect(() => {
    primeMapSettings();
    void loadObservationColors();
  }, []);

  // Bed/zone geometry is 5.2 MB raw (1.09 MB on the wire) and is read only by
  // rose pages — Heatmaps, the Application Plan diagnose plot, Varieties. It
  // used to be primed unconditionally on mount, so every avocado page paid for
  // geometry it can never draw: avocado is blocks/rows/trees and has its own
  // payloads. Measured on kaitetv16 it was 5,231 KB of the dashboard's 5,252 KB
  // — 99.6% of the bytes — re-fetched on every load, because the IndexedDB hit
  // still fires a stale-while-revalidate refresh behind it.
  useEffect(() => {
    if (crop !== "avocado") primeBedsAndZones();
  }, [crop]);

  // Warm the avocado 3D-map geometry as soon as the user is in the avocado
  // section, so the map's own fetch finds it cached (or shares the in-flight
  // request) instead of a cold round-trip on open.
  useEffect(() => {
    if (crop === "avocado") primeAvocadoGeo();
  }, [crop]);

  // Store Keepers land on Spray Plan Transfers (not the scouting
  // Dashboard they don't have access to anyway). Only redirect when
  // Store Keeper is the user's *exclusive* elevated role — a System
  // Manager who happens to also hold Store Keeper still lands on the
  // normal dashboard. Only redirect once, on the first mount when no
  // explicit hash was set.
  useEffect(() => {
    const roles = bootstrap().roles || [];
    const elevated = ["System Manager", "Administrator", "SCP General Manager"];
    const exclusive =
      roles.includes(STORE_KEEPER_ROLE) &&
      !elevated.some((r) => roles.includes(r));
    if (!exclusive) return;
    const hash = window.location.hash || "";
    if (
      !hash ||
      hash === "#" ||
      hash === "#/" ||
      hash === "#/dashboard" ||
      hash === "#/rose/dashboard"
    ) {
      navigate({ view: "spray-plan-transfers" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <SidebarProvider>
      <AppSidebar
        crop={crop}
        view={view}
        onNavigate={(v) => navigate({ view: v })}
      />
      <SidebarInset>
        {isPoc ? (
          <Suspense fallback={<PageFallback />}>
            <HeatmapPoc />
          </Suspense>
        ) : (
          mountedKeys.map((k) => {
            const sep = k.indexOf("/");
            const kCrop = k.slice(0, sep);
            const kView = k.slice(sep + 1) as View;
            const active = k === activeKey;
            const fallback =
              kView === "application-plan" && usesBedLayout(kCrop) ? (
                <ApplicationPlanSkeleton />
              ) : (
                <PageFallback crop={kCrop} view={kView} />
              );
            return (
              <KeepAlive key={k} active={active}>
                <Suspense fallback={active ? fallback : null}>
                  {renderView(kCrop, kView)}
                </Suspense>
              </KeepAlive>
            );
          })
        )}
      </SidebarInset>
      <PerfClock />
    </SidebarProvider>
  );
}
