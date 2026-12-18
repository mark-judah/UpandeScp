/**
 * Unified Spray Plan Settings page.
 *
 * Tabs, all gated to GM / System Manager:
 *   • Access            — assign Spray Plan Creators to farms (legacy).
 *   • Spray Plan        — Spray Plan Settings (Single doctype) form.
 *   • Accounts          — cost-centre attribution + the GL account overrides.
 *   • Zero tolerance    — pests/diseases that need a photo and an instant alert,
 *                         trap photo rules, confirmation rules.
 *   • Procurement       — the general stores chemicals are received into.
 *   • Notifications     — how often each notice reaches people, per crop.
 *   • Farms & Map       — Map Settings + per-farm coordinates.
 *   • Crop groups       — which crops sit together behind one section, Copy
 *                         from Production, each crop's Production link.
 *
 * The product catalogue (rates, codes, targets, retiring unused products) is not
 * configuration, so it lives on its own Chemicals page. An old ``?tab=chemicals``
 * link is sent there.
 *
 * The active tab persists via the URL hash (?tab=spray-plan), so a deep
 * link or browser back keeps the operator on the same section.
 */

import { useEffect, useState } from "react";
import {
  Accessibility,
  Bell,
  Gauge,
  Layers,
  ListOrdered,
  MapPin,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ShieldHalf,
  CalendarClock,
  ShoppingCart,
  Sliders,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/PageHeader";
import { RowsSkeleton } from "@/components/Loading";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AccessTab } from "@/components/settings/AccessTab";
import { AccountsTab } from "@/components/settings/AccountsTab";
import { BiologicalsCard } from "@/components/settings/BiologicalsCard";
import { FarmMapTab } from "@/components/settings/FarmMapTab";
import { SprayPlanTab } from "@/components/settings/SprayPlanTab";
import { ThresholdsTab } from "@/components/settings/ThresholdsTab";
import { OrderingTab } from "@/components/settings/OrderingTab";
import { ProcurementTab } from "@/components/settings/ProcurementTab";
import { ZeroToleranceTab } from "@/components/settings/ZeroToleranceTab";
import { NotificationsTab } from "@/components/settings/NotificationsTab";
import { ScheduledReportsTab } from "@/components/settings/ScheduledReportsTab";
import { parseCropsParam } from "@/lib/crop-groups";
import { cropDisplayName } from "@/lib/router";
import { CropOverridesCard } from "@/components/settings/CropOverridesCard";
import { CropGroupsTab } from "@/components/settings/CropGroupsTab";
import { fetchCropSettings, type CropSettings } from "@/lib/settings-api";
import { FrappeError, bootstrap } from "@/lib/frappe";
import { AccessibilityTab } from "@/components/settings/AccessibilityTab";
import { errorText } from "@/lib/errors";
import {
  fetchSettingsBundle,
  type SettingsBundle,
} from "@/lib/settings-api";

const TABS = [
  "access", "spray-plan", "accounts", "thresholds", "zero-tolerance", "procurement", "ordering", "notifications", "scheduled-reports", "farms", "accessibility", "crop-groups",
] as const;
type TabId = (typeof TABS)[number];

/** The roles that manage the site-wide and per-farm settings. Everyone else
 *  sees only Accessibility, which is a per-viewer preference. */
const ADMIN_ROLES = ["SCP General Manager", "System Manager", "Administrator"];
function isSettingsAdmin(): boolean {
  const roles = bootstrap().roles || [];
  return ADMIN_ROLES.some((r) => roles.includes(r));
}

/** `#/<crop>/settings?tab=chemicals` (the old tab) -> `#/<crop>/chemicals`. Returns whether it moved. */
export function redirectLegacyChemicalsTab(): boolean {
  const h = window.location.hash || "";
  if (!/[?&]tab=chemicals\b/i.test(h)) return false;
  const path = h.split("?")[0].replace(/\/settings$/, "/chemicals");
  window.location.replace(path);
  return true;
}

function getInitialTab(): TabId {
  const m = (window.location.hash || "").match(/[?&]tab=([a-z-]+)/i);
  const want = (m?.[1] || "").toLowerCase() as TabId;
  if (!isSettingsAdmin()) return "accessibility";
  return (TABS as readonly string[]).includes(want) ? want : "access";
}

function pushTabHash(tab: TabId) {
  const [base, query] = window.location.hash.split("?");
  // Keep the rest of the query (a crop group's `crops`), replace only the tab.
  const params = new URLSearchParams(query || "");
  params.set("tab", tab);
  window.location.hash = `${base || "#/settings"}?${params.toString().replace(/%2C/g, ",")}`;
}

/** A short note on a tab whose values are the same for every crop, so nobody
 *  changes one from the avocado page thinking it only affects avocado. */
function SiteWideNote() {
  return (
    <div className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">Site-wide.</span> These
      settings are shared by every crop — changing them here changes them
      everywhere.
    </div>
  );
}

/** A form tab before the settings bundle lands: its cards and their titles are
 *  drawn, the fields pending. */
function FormCardsSkeleton({ titles, columns = 2 }: { titles: string[]; columns?: 1 | 2 }) {
  return (
    <div
      className={columns === 2 ? "grid grid-cols-1 lg:grid-cols-2 gap-4" : "flex flex-col gap-4"}
      aria-busy="true"
    >
      {titles.map((t) => (
        <Card key={t}>
          <CardHeader>
            <CardTitle className="text-base">{t}</CardTitle>
          </CardHeader>
          <CardContent>
            <RowsSkeleton rows={3} />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function Settings({ initialCrop }: { initialCrop?: string } = {}) {
  const crop = (initialCrop || "").trim();
  const admin = isSettingsAdmin();
  const [tab, setTab] = useState<TabId>(getInitialTab);
  useEffect(() => {
    redirectLegacyChemicalsTab();
  }, []);
  const [cropSettings, setCropSettings] = useState<CropSettings | null>(null);
  const [bundle, setBundle] = useState<SettingsBundle | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    // Not an admin: there is nothing to load, only the Accessibility tab.
    if (!admin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    if (crop) {
      fetchCropSettings(crop)
        .then((c) => {
          if (!cancelled) setCropSettings(c);
        })
        .catch(() => {
          // A crop we cannot resolve should not take the page down — the tabs
          // fall back to every farm, which is what they showed before.
        });
    }
    fetchSettingsBundle()
      .then((b) => {
        if (!cancelled) setBundle(b);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof FrappeError) {
          setError({ status: e.status, message: e.message });
        } else {
          setError({ status: 0, message: errorText(e) });
        }
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep the URL hash in sync when the tab changes.
  const handleTab = (next: string) => {
    if (!(TABS as readonly string[]).includes(next)) return;
    setTab(next as TabId);
    pushTabHash(next as TabId);
  };

  // Listen for external hash changes (back/forward, deep link).
  useEffect(() => {
    const onChange = () => {
      if (!redirectLegacyChemicalsTab()) setTab(getInitialTab());
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  return (
    <div className="flex flex-col min-h-svh">
      <PageHeader
        title={admin ? "Spray Plan Settings" : "Settings"}
        eyebrow={admin ? "Access · Plan rules · Accounts · Maps · Accessibility" : "Accessibility"}
      />

      <section className="px-4 md:px-6 py-4">
        {!loading && error?.status === 403 && (
          <Card className="border-destructive/40">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base text-destructive">
                <ShieldAlert className="h-4 w-4" />
                Access denied
              </CardTitle>
              <CardDescription>
                This page is restricted to General Manager and System Manager.
                Ask an administrator if you believe this is incorrect.
              </CardDescription>
            </CardHeader>
          </Card>
        )}

        {!loading && error && error.status !== 403 && (
          <Card className="border-destructive/40">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base text-destructive">
                <ShieldAlert className="h-4 w-4" />
                Failed to load
              </CardTitle>
              <CardDescription>{error.message}</CardDescription>
            </CardHeader>
          </Card>
        )}

        {(!admin || (!loading && error)) && (
          <Tabs value="accessibility" className="mt-4 w-full">
            <TabsList>
              <TabsTrigger value="accessibility">
                <Accessibility />
                Accessibility
              </TabsTrigger>
            </TabsList>
            <TabsContent value="accessibility">
              <AccessibilityTab />
            </TabsContent>
          </Tabs>
        )}

        {admin && !error && (loading || bundle) && (() => {
          // Access and Farms & Map are per-FARM already, and farms belong to
          // crops — so on a crop's page they show that crop's farms rather than
          // asking someone to find theirs among twelve. Falls back to all farms
          // when the crop names none, because an empty list reads as "you have
          // no farms" when it means "nobody has said which".
          // On a crop's page these show that crop's farms and only those.
          // There is deliberately no fall back to every farm when a crop has
          // none tagged: adding the farm to the crop is what makes it appear,
          // and listing all seventeen on the avocado page put sixteen farms in
          // front of somebody who wanted one.
          // The tabs are drawn from the first paint. Access, Thresholds, Ordering
          // load their own data; the three that edit the
          // settings bundle show their cards' frames until it lands.
          const farms = !bundle
            ? []
            : crop
              ? bundle.farms.filter((f) => (cropSettings?.farms || []).includes(f))
              : bundle.farms;
          return (
          <Tabs value={tab} onValueChange={handleTab} className="w-full">
            <TabsList>
              <TabsTrigger value="access">
                <ShieldCheck />
                Access
              </TabsTrigger>
              <TabsTrigger value="spray-plan">
                <Sliders />
                Spray Plan
              </TabsTrigger>
              <TabsTrigger value="accounts">
                <Scale />
                Accounts
              </TabsTrigger>
              <TabsTrigger value="thresholds">
                <Gauge />
                Thresholds
              </TabsTrigger>
              <TabsTrigger value="zero-tolerance">
                <ShieldHalf />
                Zero tolerance
              </TabsTrigger>
              <TabsTrigger value="procurement">
                <ShoppingCart />
                Procurement
              </TabsTrigger>
              <TabsTrigger value="ordering">
                <ListOrdered />
                Ordering
              </TabsTrigger>
              <TabsTrigger value="notifications">
                <Bell />
                Notifications
              </TabsTrigger>
              <TabsTrigger value="scheduled-reports">
                <CalendarClock />
                Scheduled reports
              </TabsTrigger>
              <TabsTrigger value="farms">
                <MapPin />
                Farms & Map
              </TabsTrigger>
              <TabsTrigger value="accessibility">
                <Accessibility />
                Accessibility
              </TabsTrigger>
              <TabsTrigger value="crop-groups">
                <Layers />
                Crop groups
              </TabsTrigger>
            </TabsList>

            <TabsContent value="access">
              <AccessTab crop={crop} />
            </TabsContent>
            <TabsContent value="spray-plan">
              {crop ? <CropOverridesCard crop={crop} /> : null}
              {crop ? <div className="h-4" /> : null}
              {crop ? <SiteWideNote /> : null}
              {bundle ? (
                <SprayPlanTab
                  initial={bundle.spray_plan}
                  farms={farms}
                  onSaved={(saved) =>
                    setBundle({ ...bundle, spray_plan: saved })
                  }
                />
              ) : (
                <FormCardsSkeleton
                  titles={[
                    "Resistance rotation windows",
                    "Weather spray-friendliness thresholds",
                    "Allowed farms",
                    "Exclude keywords",
                  ]}
                />
              )}
              {/* Predators: which item group holds them. Gates the Biologicals pages. */}
              <div className="h-4" />
              <BiologicalsCard />
            </TabsContent>
            <TabsContent value="accounts">
              {crop ? <SiteWideNote /> : null}
              {bundle ? (
                <AccountsTab
                  initial={bundle.spray_plan}
                  onSaved={(saved) =>
                    setBundle({ ...bundle, spray_plan: saved })
                  }
                />
              ) : (
                <FormCardsSkeleton
                  titles={[
                    "Cost centre attribution",
                    "Material issue defaults",
                    "Stock accounting — mixing & spray",
                  ]}
                />
              )}
            </TabsContent>
            <TabsContent value="thresholds">
              <ThresholdsTab crop={crop} />
            </TabsContent>
            <TabsContent value="zero-tolerance">
              <ZeroToleranceTab
                crop={crop}
                trapPests={bundle?.spray_plan.trap_pests ?? []}
                trapRules={bundle?.spray_plan.trap_photo_rules ?? []}
                onTrapRulesSaved={(rules) =>
                  bundle && setBundle({ ...bundle, spray_plan: { ...bundle.spray_plan, trap_photo_rules: rules } })
                }
              />
            </TabsContent>
            <TabsContent value="procurement">
              <ProcurementTab />
            </TabsContent>
            <TabsContent value="ordering">
              <OrderingTab />
            </TabsContent>
            <TabsContent value="notifications">
              <NotificationsTab
                crop={crop}
                crops={parseCropsParam(window.location.hash).map(cropDisplayName)}
              />
            </TabsContent>
            <TabsContent value="scheduled-reports">
              <SiteWideNote />
              <ScheduledReportsTab />
            </TabsContent>
            <TabsContent value="farms">
              {bundle ? (
                <FarmMapTab
                  initial={bundle.map_settings}
                  farms={farms}
                  onSaved={(saved) =>
                    setBundle({ ...bundle, map_settings: saved })
                  }
                />
              ) : (
                <FormCardsSkeleton titles={["Global default", "Per-farm coordinates"]} columns={1} />
              )}
            </TabsContent>
            <TabsContent value="accessibility">
              <AccessibilityTab />
            </TabsContent>
            <TabsContent value="crop-groups">
              {crop ? <SiteWideNote /> : null}
              <CropGroupsTab />
            </TabsContent>
          </Tabs>
          );
        })()}
      </section>
    </div>
  );
}
