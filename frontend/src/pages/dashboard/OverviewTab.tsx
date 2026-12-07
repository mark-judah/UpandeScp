import type { KpiSeries } from "./Sparkline";
import { useEffect, useState } from "react";
import { isBlockGrown, useCropProfiles } from "@/lib/crop-profile";
import { cropSlug } from "@/lib/router";
import { CropChip } from "@/components/CropChip";
import {
  AreaChart,
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { RevealLTR } from "@/components/RevealLTR";
import { AvatarSkeleton, ChartSkeleton, TextSkeleton } from "@/components/Loading";
import { Kpi, KpiGrid } from "./Kpi";
import { CardRowsSkeleton } from "./slot-skeletons";
import { EmptyHint } from "./EmptyHint";
import { GreenhouseModal } from "./GreenhouseModal";
import { ReliabilityPill } from "./PrevalenceFigure";
import { Button } from "@/components/ui/button";
import { AlertActionPill, AlertLevelPill } from "@/components/AlertActionPill";
import { openHotSpotOnMap } from "@/lib/hot-spot-focus";
import { cn } from "@/lib/utils";
import {
  acknowledgeAlert,
  alertFigureLine,
  alertLevel,
  isTreeHotSpot,
  isPerHa,
  listOpenAlerts,
  type ScoutingAlert,
} from "@/lib/scouting-alerts-api";
import type { OverviewPayload } from "./overview-types";
import { weekTickFormatter } from "@/lib/iso-week";

const series: ChartConfig = {
  pests: { label: "Pests", color: "var(--sd-data-cyan)" },
  diseases: { label: "Diseases", color: "var(--sd-data-pink)" },
  traps: { label: "Traps", color: "var(--sd-data-purple)" },
};

/** The Active Alerts card shows this many (the server sends them worst first); the rest behind "Show all". */
const ALERTS_SHOWN = 50;

const STATUS_DOT: Record<string, string> = {
  good: "bg-[var(--sd-data-green)]",
  warning: "bg-[var(--sd-target)]",
  critical: "bg-[var(--sd-data-red)]",
};

export function OverviewTab({
  data,
  scoutLookup,
  fromDate,
  toDate,
  crop = "",
  crops,
  farm = "",
  greenhouse = "",
  series: kpiSeries,
  loading = false,
}: {
  data: OverviewPayload | null;
  scoutLookup: Record<string, string>;
  fromDate: string;
  toDate: string;
  crop?: string;
  /** A crop group's dashboard: every crop shown (rows then say which crop they are) */
  crops?: string[];
  farm?: string;
  greenhouse?: string;
  /** First load (no payload yet): the cards stand, their contents are skeletons. */
  /** Weekly series for the KPI sparklines (kpi_series aggregate). */
  series?: KpiSeries;
  loading?: boolean;
}) {
  const k = data?.kpis ?? { totalScouts: 0, zonesScouted: 0, greenhouseCount: 0, blockCount: 0, highAlerts: 0 };
  // Block-grown crops (stations are Blocks, per the crop profile) count Blocks;
  // the rest count Greenhouses. Fall back to data shape too, so the label tracks
  // reality while the profile is still loading.
  useCropProfiles();
  const showBlocks =
    isBlockGrown(cropSlug(crop || "")) ||
    (k.blockCount > 0 && k.greenhouseCount === 0);
  const unitLabel = showBlocks ? "Blocks" : "Greenhouses";
  const unitValue = showBlocks ? k.blockCount : k.greenhouseCount;
  const daily = data?.daily ?? [];
  const totals = data
    ? [
        { name: "pests", value: data.rangeTotals.pests },
        { name: "diseases", value: data.rangeTotals.diseases },
        { name: "traps", value: data.rangeTotals.traps },
      ]
    : [
        { name: "pests", value: 0 },
        { name: "diseases", value: 0 },
        { name: "traps", value: 0 },
      ];
  const totalsMax = Math.max(1, totals.reduce((s, t) => s + t.value, 0));
  const ghs = data?.ghHealth ?? [];
  const scouts = (data?.topScouts ?? []).map((s) => ({
    ...s,
    name: s.scoutId,
    displayName: scoutLookup[s.scoutId] || s.scoutId,
  }));
  const recent = (data?.recentActivity ?? []).map((r) => ({
    ...r,
    scout: scoutLookup[r.scoutId] || r.scoutId,
  }));
  // Active alerts are the stored Scouting Alerts (thresholds spec §5), read
  // uncached so an Acknowledge shows at once. The cached payload's
  // `activeAlerts` is no longer drawn.
  const [alerts, setAlerts] = useState<ScoutingAlert[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [acking, setAcking] = useState<string | null>(null);
  const [ackNote, setAckNote] = useState<Record<string, string>>({});
  const [showAllAlerts, setShowAllAlerts] = useState(false);
  // The open alerts of every crop shown (the server sorts them together).
  const multi = (crops?.length ?? 0) > 1;
  const alertCrop = multi ? JSON.stringify(crops) : crop;
  useEffect(() => {
    if (!alertCrop) {
      setAlerts([]);
      return;
    }
    let cancelled = false;
    setAlertsLoading(true);
    listOpenAlerts({ crop: alertCrop, farm, greenhouse })
      .then((rows) => {
        if (!cancelled) setAlerts(rows);
      })
      .catch(() => {
        if (!cancelled) setAlerts([]);
      })
      .finally(() => {
        if (!cancelled) setAlertsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [alertCrop, farm, greenhouse]);
  const acknowledge = async (name: string) => {
    setAcking(name);
    setAckNote((n) => ({ ...n, [name]: "" }));
    try {
      const r = await acknowledgeAlert(name);
      setAlerts((rows) => rows.map((a) => (a.name === name ? { ...a, status: r.status } : a)));
    } catch (e) {
      const denied =
        (e as { status?: number })?.status === 403 || /PermissionError/i.test(String((e as Error)?.message));
      setAckNote((n) => ({
        ...n,
        [name]: denied
          ? "You don't have permission to acknowledge this alert"
          : "Couldn't acknowledge — try again",
      }));
    } finally {
      setAcking(null);
    }
  };
  const scoutsDaily = data?.scoutsPerDay ?? [];
  const perf = (data?.scoutPerformance ?? []).map((p) => ({
    ...p,
    name: scoutLookup[p.scoutId] || p.scoutId,
  }));
  const [openGh, setOpenGh] = useState<string | null>(null);
  // Several crops: a house opens under its own crop (the detail is one crop's).
  const [openGhCrop, setOpenGhCrop] = useState<string>("");

  return (
    <div className="flex flex-col gap-4" aria-busy={loading || undefined}>
      <KpiGrid cols={4}>
        <Kpi
          loading={loading}
          series={kpiSeries?.scouts}
          label="Total Scouts"
          value={k.totalScouts}
          hint={
            scouts.length
              ? scouts.length > 4
                ? `${scouts.slice(0, 3).map((s) => s.displayName).join(", ")} + ${scouts.length - 3} more`
                : scouts.map((s) => s.displayName).join(", ")
              : "no scouts in range"
          }
        />
        <Kpi loading={loading} series={kpiSeries?.zones} label="Zones Scouted" value={k.zonesScouted} hint="zone visits" />
        <Kpi
          loading={loading}
          series={kpiSeries?.units}
          label={unitLabel}
          value={unitValue}
          hint="monitored"
        />
        <Kpi
          loading={loading}
          label="High Alerts"
          value={k.highAlerts}
          tone={k.highAlerts > 0 ? "critical" : "default"}
          hint={data?.perHa ? "block x pest over its / ha line this week" : "critical levels"}
        />
      </KpiGrid>

      <div className="grid grid-cols-1 lg:grid-cols-[3fr_1fr] gap-3">
        <Card className="p-4">
          <CardHeader className="p-0 pb-2">
            <CardTitle>Activity Timeline</CardTitle>
            <CardDescription>Daily observations</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <ChartSkeleton height={256} />
            ) : daily.length ? (
              <RevealLTR>
                <ChartContainer config={series} className="h-64">
                  <AreaChart data={daily} margin={{ left: 4, right: 8, top: 8 }}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="date"
                      tickLine={false}
                      axisLine={false}
                      interval={0}
                      minTickGap={0}
                      tickFormatter={weekTickFormatter}
                    />
                    <YAxis tickLine={false} axisLine={false} width={32} />
                    <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
                    <ChartLegend content={<ChartLegendContent />} />
                    <Area
                      type="monotone"
                      dataKey="pests"
                      stackId="1"
                      stroke="var(--color-pests)"
                      fill="var(--color-pests)"
                      fillOpacity={0.18}
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="diseases"
                      stackId="1"
                      stroke="var(--color-diseases)"
                      fill="var(--color-diseases)"
                      fillOpacity={0.18}
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="traps"
                      stackId="1"
                      stroke="var(--color-traps)"
                      fill="var(--color-traps)"
                      fillOpacity={0.18}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ChartContainer>
              </RevealLTR>
            ) : (
              <EmptyHint title="No timeline data" hint="No observations recorded in this range." />
            )}
          </CardContent>
        </Card>

        <Card className="p-4">
          <CardHeader className="p-0 pb-2">
            <CardTitle>Range Totals</CardTitle>
            <CardDescription>Category split</CardDescription>
          </CardHeader>
          <CardContent className="p-0 relative">
            {loading ? (
              <ChartSkeleton height={224} />
            ) : totalsMax > 1 ? (
              <>
                <RevealLTR>
                  <ChartContainer config={series} className="h-56">
                    <PieChart>
                      <ChartTooltip content={<ChartTooltipContent hideLabel />} />
                      <Pie
                        data={totals}
                        dataKey="value"
                        nameKey="name"
                        innerRadius="58%"
                        outerRadius="90%"
                        stroke="var(--sd-card)"
                        strokeWidth={2}
                        isAnimationActive={false}
                      >
                        {totals.map((t) => (
                          <Cell key={t.name} fill={`var(--color-${t.name})`} />
                        ))}
                      </Pie>
                    </PieChart>
                  </ChartContainer>
                </RevealLTR>
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="flex flex-col items-center">
                    <span className="text-[0.7rem] uppercase tracking-wide text-muted-foreground">
                      Total
                    </span>
                    <span className="text-2xl font-semibold tabular-nums">
                      {totals.reduce((s, t) => s + t.value, 0)}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <EmptyHint />
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[3fr_1fr] gap-3">
        <Card className="p-4">
          <CardHeader className="p-0 pb-2">
            <CardTitle>Scouts Active Per Day</CardTitle>
            <CardDescription>Unique scouts contributing each day</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <ChartSkeleton height={192} />
            ) : scoutsDaily.length ? (
              <RevealLTR>
                <ChartContainer
                  config={{ scouts: { label: "Scouts", color: "var(--sd-data-indigo)" } }}
                  className="h-48"
                >
                  <LineChart data={scoutsDaily} margin={{ left: 4, right: 8, top: 8 }}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="date"
                      tickLine={false}
                      axisLine={false}
                      interval={0}
                      minTickGap={0}
                      tickFormatter={weekTickFormatter}
                    />
                    <YAxis tickLine={false} axisLine={false} width={28} />
                    <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
                    <Line
                      type="monotone"
                      dataKey="scouts"
                      stroke="var(--sd-data-indigo)"
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ChartContainer>
              </RevealLTR>
            ) : (
              <EmptyHint />
            )}
          </CardContent>
        </Card>

        <Card className="p-4">
          <CardHeader className="p-0 pb-2">
            <CardTitle>Active Alerts</CardTitle>
            <CardDescription>
              {alertsLoading && !alerts.length ? (
                <TextSkeleton width="2ch" />
              ) : (
                alerts.filter((a) => a.status === "Open").length
              )}{" "}
              open · thresholds crossed in the latest scouted week
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0 flex flex-col gap-1.5" aria-busy={(alertsLoading && !alerts.length) || undefined}>
            {alertsLoading && !alerts.length ? (
              <CardRowsSkeleton rows={3} twoLine />
            ) : alerts.length ? (
              (showAllAlerts ? alerts : alerts.slice(0, ALERTS_SHOWN)).map((a) => (
                <div
                  key={a.name}
                  data-testid="active-alert"
                  className={cn(
                    "flex flex-col gap-1 px-3 py-2 rounded-md border bg-[var(--sd-bg-soft)]",
                    a.status !== "Open" && "opacity-70",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium truncate">
                      {a.observation}
                      {a.stage ? ` · ${a.stage}` : ""}
                      {multi && a.crop ? <CropChip crop={a.crop} className="ml-1.5 align-middle" /> : null}
                    </span>
                    <AlertActionPill action={a.action} />
                    {alertLevel(a) ? <AlertLevelPill level={alertLevel(a)!} /> : null}
                    {isPerHa(a.unit) || isTreeHotSpot(a) ? null : <ReliabilityPill value={a.reliability} />}
                  </div>
                  <div className="text-[0.7rem] text-muted-foreground truncate">
                    {a.warehouse}
                    {a.alert_type === "Hot spot" && a.section_label ? (
                      <span data-testid="alert-section" className="text-foreground">
                        {` · ${a.section_label}`}
                      </span>
                    ) : null}
                    {` · ${a.iso_week}`}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[0.7rem] tabular-nums">{alertFigureLine(a)}</span>
                    {isTreeHotSpot(a) ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[0.65rem]"
                        data-testid="alert-show-on-map"
                        onClick={() =>
                          openHotSpotOnMap(a.crop, { block: a.warehouse, kind: a.kind === "Disease" ? "disease" : "pest", observation: a.observation })
                        }
                      >
                        Show on map
                      </Button>
                    ) : null}
                    {a.status === "Open" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-[0.65rem]"
                        disabled={acking === a.name}
                        onClick={() => void acknowledge(a.name)}
                      >
                        Acknowledge
                      </Button>
                    ) : (
                      <span className="text-[0.65rem] text-muted-foreground">Acknowledged</span>
                    )}
                  </div>
                  {ackNote[a.name] ? (
                    <div data-testid="alert-ack-note" className="text-[0.65rem] text-muted-foreground">
                      {ackNote[a.name]}
                    </div>
                  ) : null}
                </div>
              ))
            ) : (
              <EmptyHint title="No active alerts" hint={data?.perHa ? "No block over its / ha line and no hot spot by tree this week." : "No threshold crossed in the latest scouted week."} />
            )}
            {alerts.length > ALERTS_SHOWN ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 self-start px-2 text-[0.7rem]"
                onClick={() => setShowAllAlerts((v) => !v)}
              >
                {showAllAlerts ? "Show fewer" : `Show all (${alerts.length})`}
              </Button>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Card className="p-4">
        <CardHeader className="p-0 pb-2">
          <CardTitle>Scout Performance</CardTitle>
          <CardDescription>Zones · pests · diseases per scout</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <ChartSkeleton height={256} />
          ) : perf.length ? (
            <RevealLTR>
              <ChartContainer
                config={{
                  zones: { label: "Zones", color: "var(--sd-data-cyan)" },
                  pests: { label: "Pests", color: "var(--sd-data-amber)" },
                  diseases: { label: "Diseases", color: "var(--sd-data-pink)" },
                }}
                className="h-64"
              >
                <BarChart data={perf} margin={{ left: 12, right: 12, top: 8 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis
                    dataKey="name"
                    tickLine={false}
                    axisLine={false}
                    interval={0}
                    height={48}
                    tick={{ fontSize: 10 }}
                  />
                  <YAxis tickLine={false} axisLine={false} width={32} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar isAnimationActive={false} dataKey="zones" fill="var(--sd-data-cyan)" radius={[3, 3, 0, 0]} />
                  <Bar isAnimationActive={false} dataKey="pests" fill="var(--sd-data-amber)" radius={[3, 3, 0, 0]} />
                  <Bar isAnimationActive={false} dataKey="diseases" fill="var(--sd-data-pink)" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ChartContainer>
            </RevealLTR>
          ) : (
            <EmptyHint />
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <Card className="p-4">
          <CardHeader className="p-0 pb-2">
            <CardTitle>Greenhouse Health</CardTitle>
            <CardDescription>
              {loading ? <TextSkeleton width="2ch" /> : ghs.length} monitored · click for details
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0 flex flex-col gap-1.5">
            {loading ? (
              <CardRowsSkeleton rows={6} />
            ) : ghs.length ? (
              ghs.slice(0, 12).map((g) => (
                <button
                  type="button"
                  key={`${g.crop ?? ""}|${g.name}`}
                  onClick={() => {
                    setOpenGhCrop(g.crop ?? "");
                    setOpenGh(g.name);
                  }}
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-md border bg-[var(--sd-bg-soft)] hover:bg-[var(--sd-pistachio)] transition-colors text-left"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`h-2 w-2 rounded-full ${STATUS_DOT[g.status]}`} />
                    <span className="font-medium text-sm text-foreground truncate">
                      {g.name}
                    </span>
                    {multi && g.crop ? <CropChip crop={g.crop} /> : null}
                    {g.alerts > 0 && (
                      <Badge variant="destructive" className="ml-1 text-[0.65rem]">
                        {g.alerts} alert{g.alerts !== 1 ? "s" : ""}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                    <span>{g.pests}p</span>
                    <span>{g.diseases}d</span>
                    <span>{g.traps}t</span>
                    <span>{g.scoutCount}s</span>
                  </div>
                </button>
              ))
            ) : (
              <EmptyHint title="No greenhouses" />
            )}
          </CardContent>
        </Card>

        <Card className="p-4">
          <CardHeader className="p-0 pb-2">
            <CardTitle>Recent Zone Activity</CardTitle>
            <CardDescription>Most recent zone visits</CardDescription>
          </CardHeader>
          <CardContent className="p-0 flex flex-col gap-1.5">
            {loading ? (
              <CardRowsSkeleton rows={6} twoLine />
            ) : recent.length ? (
              recent.map((r) => (
                <div
                  key={`${r.crop ?? ""}|${r.name}`}
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-md border bg-[var(--sd-bg-soft)]"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-foreground truncate">
                      {r.greenhouse}
                      {r.zone && (
                        <span className="text-muted-foreground"> · {r.zone}</span>
                      )}
                    </div>
                    <div className="text-[0.7rem] uppercase tracking-wide text-muted-foreground">
                      {r.kind}
                      {r.scout && <span className="ml-1">· {r.scout}</span>}
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground font-mono tabular-nums">
                    {r.date}
                  </div>
                </div>
              ))
            ) : (
              <EmptyHint />
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="p-4">
        <CardHeader className="p-0 pb-2">
          <CardTitle>Top Scouts</CardTitle>
          <CardDescription>By zone visits</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2" aria-hidden data-skeleton="rows">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="flex items-center gap-3 px-3 py-2 rounded-md border bg-[var(--sd-bg-soft)]">
                  <AvatarSkeleton size={28} />
                  <div className="flex flex-1 flex-col gap-1.5">
                    <TextSkeleton width="14ch" />
                    <TextSkeleton width="7ch" />
                  </div>
                </div>
              ))}
            </div>
          ) : scouts.length ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
              {scouts.map((s, i) => (
                <div
                  key={s.name}
                  className="flex items-center gap-3 px-3 py-2 rounded-md border bg-[var(--sd-bg-soft)]"
                >
                  <div
                    className={`h-7 w-7 rounded-full flex items-center justify-center text-[0.72rem] font-semibold tabular-nums ${
                      i === 0
                        ? "bg-[var(--sd-target)] text-white"
                        : i === 1
                          ? "bg-[var(--sd-data-cyan)] text-white"
                          : i === 2
                            ? "bg-[var(--sd-data-purple)] text-white"
                            : "bg-secondary text-secondary-foreground"
                    }`}
                  >
                    {i + 1}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">
                      {s.displayName}
                    </div>
                    <div className="text-[0.7rem] uppercase tracking-wide text-muted-foreground">
                      {s.entries} zones
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyHint />
          )}
        </CardContent>
      </Card>

      <GreenhouseModal
        greenhouse={openGh}
        fromDate={fromDate}
        toDate={toDate}
        crop={multi ? openGhCrop || crop : crop}
        onClose={() => setOpenGh(null)}
      />
    </div>
  );
}
