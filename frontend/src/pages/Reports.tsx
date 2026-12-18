import { useEffect, useMemo, useRef, useState } from "react";
import { PlaceMultiPicker } from "@/components/PlaceMultiPicker";
import { EMPTY_PLACE_SET, encodeNames, isEmptyPlaceSet, type PlaceSet } from "@/lib/places";
import {
  Mail,
  Download,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ListTree,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/PageHeader";
import { BlockWeeklyReport } from "./BlockWeeklyReport";
import { WeeklyEmailCards } from "@/components/WeeklyEmailCards";
import { RiskProfileCard } from "@/components/risk/RiskProfileCard";
import { WeeklyScoutingPdfCard } from "@/components/WeeklyScoutingPdfCard";
import { LoadingStrip } from "@/components/LoadingStrip";
import { TextSkeleton } from "@/components/Loading";
import { call } from "@/lib/frappe";
import { cropProfile, useCropProfiles } from "@/lib/crop-profile";
import { cropSlug } from "@/lib/router";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

/** One download per farm: a plain navigation would keep only the last, so each goes
 *  through its own hidden link a moment apart. */
function downloadEach(farms: string[], url: (farm: string) => string) {
  if (farms.length === 1) {
    window.location.href = url(farms[0]);
    return;
  }
  farms.forEach((f, i) =>
    window.setTimeout(() => {
      const a = document.createElement("a");
      a.href = url(f);
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, i * 700),
  );
}

type Status = { kind: "ok" | "err"; text: string } | null;

interface FarmOption {
  farm: string;
  display: string;
  kephis_farm_id?: string;
  abbreviation?: string;
}

interface WeekOption {
  week: number;
  label: string;
  from?: string;
  to?: string;
}

interface ReportSpec {
  key: string;
  title: string;
  description: string;
  emailMethod: string;
  /** When set, downloads via window.location to a streaming endpoint. */
  downloadUrl?: (args: { farm?: string; week?: string }) => string;
  /** When set, page renders a farm picker before enabling actions. */
  needsFarm?: boolean;
  /**
   * Optional second download offered under the primary one. The KEPHIS
   * workbook used to carry the per-observation audit trail as a 7th sheet;
   * it is now this separate, week-scoped file so the submission itself stays
   * small and fast.
   */
  extraDownload?: {
    label: string;
    hint: string;
    url: (args: { farm?: string; week?: string }) => string;
  };
}

const REPORTS: ReportSpec[] = [
  {
    key: "daily",
    title: "Daily Scouting Summary",
    description:
      "Yesterday's scouting roll-up emailed to recipients configured in Scouting & Crop Protection settings.",
    emailMethod:
      "upande_scp.serverscripts.reports.send_daily_scouting_report.trigger_daily_email",
    downloadUrl: () =>
      "/api/method/upande_scp.serverscripts.reports.send_daily_scouting_report.download_daily_pdf",
  },
  {
    key: "weekly_trap",
    title: "Weekly Trap Report",
    description:
      "Aggregated trap counts for the prior week — emailed every Monday morning, or trigger now.",
    emailMethod:
      "upande_scp.serverscripts.reports.send_weekly_trap_report.trigger_weekly_email",
    downloadUrl: () =>
      "/api/method/upande_scp.serverscripts.reports.send_weekly_trap_report.download_weekly_pdf",
  },
  {
    key: "weekly_coverage",
    title: "Weekly Greenhouse Coverage",
    description:
      "Last week, house by house: was it scouted, on which days, and by whom. Unscouted houses are listed first — emailed every Monday morning, or trigger now.",
    emailMethod:
      "upande_scp.serverscripts.reports.send_weekly_coverage_report.trigger_coverage_email",
    downloadUrl: () =>
      "/api/method/upande_scp.serverscripts.reports.send_weekly_coverage_report.download_coverage_pdf",
  },
  {
    key: "fcm",
    title: "KEPHIS FCM Weekly",
    description:
      "Per-farm FCM monitoring template for KEPHIS submission. Pick a farm and week; the per-observation records download separately below.",
    emailMethod:
      "upande_scp.serverscripts.reports.send_fcm_weekly_excel_report.trigger_fcm_email",
    downloadUrl: ({ farm, week }) =>
      `/api/method/upande_scp.serverscripts.reports.send_fcm_weekly_excel_report.download_fcm_xlsx?farm=${encodeURIComponent(farm || "")}&week=${encodeURIComponent(week || "")}`,
    needsFarm: true,
    extraDownload: {
      label: "Scouting Entries",
      hint: "Every observation behind the selected week's totals.",
      url: ({ farm, week }) =>
        `/api/method/upande_scp.serverscripts.reports.send_fcm_weekly_excel_report.download_scouting_entries_xlsx?farm=${encodeURIComponent(farm || "")}&week=${encodeURIComponent(week || "")}`,
    },
  },
];

/** Crops grown on blocks rather than beds (read from the crop's stations, never its
 *  name). They are not FCM-reportable, so the KEPHIS workbook and the rose daily/trap
 *  reports do not apply to them at all — they get the plain weekly block sheet. */
export function Reports({ initialCrop }: { initialCrop?: string } = {}) {
  useCropProfiles();
  const profile = cropProfile(cropSlug(initialCrop || ""));
  if (profile?.block_grown) {
    return (
      <>
        <BlockWeeklyReport crop={profile.crop} />
        <div className="px-4 pb-4 md:px-6">
          <WeeklyScoutingPdfCard crop={profile.crop} />
        </div>
        <WeeklyEmailCards show={profile.slug === "avocado" ? ["spray_records", "avocado_scout"] : ["spray_records"]} />
        <RiskReports crop={profile.crop} />
      </>
    );
  }
  return (
    <>
      <GreenhouseReports />
      <WeeklyEmailCards show={["spray_records"]} />
      <RiskReports crop={profile?.crop || ""} />
    </>
  );
}

/** Risk profiles set up for the crop (none = nothing drawn). */
function RiskReports({ crop }: { crop: string }) {
  if (!crop) return null;
  return (
    <div className="px-4 md:px-6 pb-6 grid grid-cols-1 lg:grid-cols-3 gap-4">
      <RiskProfileCard crop={crop} />
    </div>
  );
}

function GreenhouseReports() {
  const [farms, setFarms] = useState<FarmOption[]>([]);
  // The pickers stand from the first paint, disabled, with a placeholder bar
  // while their options load — never "No weeks with data" before we know.
  const [farmsLoading, setFarmsLoading] = useState(true);
  const [weeksLoading, setWeeksLoading] = useState(false);
  // Every farm has its own workbook, so a report for several farms is one per farm.
  const [places, setPlaces] = useState<PlaceSet>(EMPTY_PLACE_SET);
  const picked = useRef(false);
  const farmNames = useMemo(() => farms.map((f) => f.farm), [farms]);
  const selFarms = useMemo(
    () => (isEmptyPlaceSet(places) ? farmNames : farmNames.filter((f) => places.farms.includes(f))),
    [places, farmNames],
  );
  const farm = encodeNames(selFarms);
  const [weeks, setWeeks] = useState<WeekOption[]>([]);
  const [week, setWeek] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(null);

  useEffect(() => {
    call<FarmOption[]>(
      "upande_scp.serverscripts.reports.send_fcm_weekly_excel_report.list_farms_with_data",
      {},
    )
      .then((r: any) => {
        const arr: FarmOption[] = Array.isArray(r) ? r : Array.isArray(r?.message) ? r.message : [];
        setFarms(arr);
        // Open on the first farm; Select all picks every one.
        if (arr.length && !picked.current) setPlaces({ farms: [arr[0].farm], greenhouses: [] });
      })
      .catch(() => {})
      .finally(() => setFarmsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load the weeks that have data whenever the selected farm changes.
  useEffect(() => {
    if (!farm) {
      setWeeks([]);
      setWeek("");
      return;
    }
    setWeeksLoading(true);
    call<WeekOption[]>(
      "upande_scp.serverscripts.reports.send_fcm_weekly_excel_report.list_report_weeks",
      { farm },
    )
      .then((r: any) => {
        const arr: WeekOption[] = Array.isArray(r) ? r : Array.isArray(r?.message) ? r.message : [];
        setWeeks(arr);
        setWeek(arr.length ? String(arr[0].week) : "");
      })
      .catch(() => {
        setWeeks([]);
        setWeek("");
      })
      .finally(() => setWeeksLoading(false));
  }, [farm]);

  const sendEmail = async (spec: ReportSpec) => {
    if (spec.needsFarm && !farm) {
      setStatus({ kind: "err", text: "Pick a farm first." });
      return;
    }
    setBusy(`${spec.key}:email`);
    setStatus(null);
    try {
      if (spec.needsFarm) {
        for (const f of selFarms) await call(spec.emailMethod, { farm: f, week });
      } else {
        await call(spec.emailMethod, {});
      }
      setStatus({ kind: "ok", text: `${spec.title} emailed.` });
    } catch (e: any) {
      setStatus({ kind: "err", text: errorText(e, "Email failed.") });
    } finally {
      setBusy(null);
    }
  };

  const download = (spec: ReportSpec) => {
    if (spec.needsFarm && !farm) {
      setStatus({ kind: "err", text: "Pick a farm first." });
      return;
    }
    if (!spec.downloadUrl) return;
    downloadEach(selFarms, (f) => spec.downloadUrl!({ farm: f, week }));
    setStatus({ kind: "ok", text: `${spec.title} download started.` });
  };

  const downloadExtra = (spec: ReportSpec) => {
    if (!spec.extraDownload) return;
    if (spec.needsFarm && !farm) {
      setStatus({ kind: "err", text: "Pick a farm first." });
      return;
    }
    if (!week) {
      // The entries file is one week wide, so an unset week has no meaning
      // here even though the KEPHIS workbook would fall back to last week.
      setStatus({ kind: "err", text: "Pick a week first." });
      return;
    }
    downloadEach(selFarms, (f) => spec.extraDownload!.url({ farm: f, week }));
    setStatus({
      kind: "ok",
      text: `${spec.extraDownload.label} download started.`,
    });
  };

  return (
    <div className="flex flex-col min-h-svh">
      <PageHeader
        title="Reports"
        eyebrow="Email or download scouting summaries"
      />

      {status && (
        <div
          className={cn(
            "px-4 md:px-6 py-2 text-xs flex items-center gap-2 border-b",
            status.kind === "ok"
              ? "bg-[var(--sd-data-green)]/8 text-[var(--sd-data-green)]"
              : "bg-[var(--sd-data-red)]/8 text-[var(--sd-data-red)]",
          )}
        >
          {status.kind === "ok" ? (
            <CheckCircle2 className="h-3.5 w-3.5" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5" />
          )}
          {status.text}
          <button
            type="button"
            className="ml-auto text-[0.7rem] underline"
            onClick={() => setStatus(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex-1 px-4 md:px-6 py-6 grid grid-cols-1 lg:grid-cols-3 gap-4">
        {REPORTS.map((r) => (
          <Card key={r.key} className="p-4 flex flex-col gap-3">
            <CardHeader className="p-0">
              <CardTitle>{r.title}</CardTitle>
              <CardDescription>{r.description}</CardDescription>
            </CardHeader>
            <CardContent className="p-0 flex flex-col gap-2 mt-auto">
              {r.needsFarm && (
                <div className="contents" aria-busy={farmsLoading || weeksLoading || undefined}>
                  <div className="flex flex-col gap-1">
                    <Label>Farm</Label>
                    <PlaceMultiPicker
                      remember={false}
                      farms={farmNames}
                      label={`${r.title} farm`}
                      value={places}
                      onChange={(p) => {
                        picked.current = true;
                        setPlaces(p);
                      }}
                      disabled={!farms.length}
                    />
                    {(() => {
                      const k = selFarms.length === 1 ? farms.find((f) => f.farm === selFarms[0])?.kephis_farm_id : "";
                      return k ? (
                        <span className="text-xs text-muted-foreground">KEPHIS farm ID {k}</span>
                      ) : null;
                    })()}
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label>ISO week (Mon–Sun)</Label>
                    <Select
                      value={week}
                      onValueChange={setWeek}
                      disabled={!weeks.length}
                    >
                      <SelectTrigger className="h-9">
                        <SelectValue
                          placeholder={
                            farmsLoading || weeksLoading
                              ? <TextSkeleton width="14ch" />
                              : !farm
                              ? "Pick a farm first"
                              : weeks.length
                                ? "Pick a week"
                                : "No weeks with data"
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {weeks.map((w) => (
                          <SelectItem key={w.week} value={String(w.week)}>
                            {w.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
              <div className="flex gap-2">
                <Button
                  size="sm"
                  className="flex-1"
                  onClick={() => sendEmail(r)}
                  disabled={busy === `${r.key}:email`}
                >
                  {busy === `${r.key}:email` ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Mail className="h-3.5 w-3.5" />
                  )}
                  Email
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => download(r)}
                  disabled={!r.downloadUrl}
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </Button>
              </div>
              {r.extraDownload && (
                <div className="flex flex-col gap-1 pt-2 border-t">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="w-full"
                    onClick={() => downloadExtra(r)}
                  >
                    <ListTree className="h-3.5 w-3.5" />
                    {r.extraDownload.label}
                  </Button>
                  <p className="text-[0.7rem] text-muted-foreground">
                    {r.extraDownload.hint}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      <p className="px-4 md:px-6 pb-4 text-[0.7rem] text-muted-foreground">
        Daily scouting · scheduled 17:00 EAT &nbsp;·&nbsp; Weekly trap report ·
        Mondays 08:00 EAT &nbsp;·&nbsp; FCM weekly · Mondays 06:00 EAT.
      </p>

      <LoadingStrip active={busy != null} />
    </div>
  );
}
