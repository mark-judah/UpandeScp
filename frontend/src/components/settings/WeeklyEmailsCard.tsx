/**
 * Report emails: when each one goes out. One row per SCP report email with an
 * on/off switch and three pills: how often (Daily, Weekly, Every N days,
 * Monthly), which day, and the time on the farm clock (EAT, 15-minute steps).
 * A single scheduler job reads these every 15 minutes, so a change applies at
 * once. The server fills the defaults (the old fixed schedule), so a row the GM
 * never touched keeps sending when it always did. Saved with the rest of the tab.
 * "Send test" mails the report to the signed-in user only.
 */
import { useState } from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { FilterSelect } from "@/components/FilterSelect";
import { useToast } from "@/components/Toast";
import { errorText } from "@/lib/errors";
import { sendReportTest } from "@/lib/weekly-emails-api";
import type { ReportFrequency, ReportSchedule } from "@/lib/settings-api";

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const FREQUENCIES: ReportFrequency[] = ["Daily", "Weekly", "Every N days", "Monthly"];

/** "00:00" .. "23:45" in 15-minute steps (the dispatcher ticks every 15 minutes). */
export const TIMES = Array.from({ length: 96 }, (_, i) => {
  const h = String(Math.floor(i / 4)).padStart(2, "0");
  const m = String((i % 4) * 15).padStart(2, "0");
  return `${h}:${m}`;
});

const INTERVALS = Array.from({ length: 29 }, (_, i) => String(i + 2)); // 2..30 days
const MONTH_DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1));

export interface ReportEmailsValue {
  report_email_schedule?: Record<string, ReportSchedule>;
  report_email_last_sent?: Record<string, string>;
  report_email_next?: Record<string, string | null>;
}

export const REPORT_ROWS: { key: string; title: string; hint: string; test: boolean }[] = [
  {
    key: "daily_scouting",
    title: "Daily scouting summary",
    hint: "The day's scouting and crop protection figures across the farms.",
    test: true,
  },
  {
    key: "weekly_trap",
    title: "Weekly trap report",
    hint: "Trap catches for the week and how they compare with the week before.",
    test: true,
  },
  {
    key: "weekly_coverage",
    title: "Weekly greenhouse coverage",
    hint: "Was every greenhouse scouted last week, and by whom.",
    test: true,
  },
  {
    key: "block_weekly",
    title: "Weekly block report",
    hint: "Block-grown crops: cumulative pest counts per hectare against threshold, with the block workbook.",
    test: true,
  },
  {
    key: "spray_records",
    title: "Weekly spray records",
    hint: "Per farm: each location, active ingredient and product sprayed last week, with a workbook. To the farm managers and the GM.",
    test: true,
  },
  {
    key: "avocado_scout",
    title: "Weekly avocado scout coverage",
    hint: "To the avocado teams: per scout the trees scouted, entries, blocks, active days and distance walked.",
    test: true,
  },
  {
    key: "fcm_weekly",
    title: "KEPHIS FCM weekly workbook",
    hint: "One Excel monitoring report per farm with data, for KEPHIS.",
    test: false,
  },
];

const FALLBACK: ReportSchedule = {
  enabled: 1,
  frequency: "Weekly",
  weekdays: ["Monday"],
  time: "08:00",
  interval_days: 2,
  month_day: 1,
};

function nextText(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `Next ${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "Africa/Nairobi" })} ${iso.slice(11, 16)}`;
}

export function WeeklyEmailsCard({
  value,
  onChange,
}: {
  value: ReportEmailsValue;
  onChange: (patch: Partial<ReportEmailsValue>) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const schedule = value.report_email_schedule ?? {};

  const patchRow = (key: string, patch: Partial<ReportSchedule>) =>
    onChange({
      report_email_schedule: {
        ...schedule,
        [key]: { ...FALLBACK, ...(schedule[key] ?? {}), ...patch },
      },
    });

  const test = async (key: string, title: string) => {
    setBusy(key);
    try {
      const r = await sendReportTest(key);
      if (r.sent === false) toast.show(r.reason || `${title} was not sent.`, "warn");
      else toast.show(`${title} sent to ${r.to ?? "you"}.`, "ok");
    } catch (e) {
      toast.show(errorText(e, `Could not send ${title}.`), "err");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle className="text-base">Report emails</CardTitle>
        <CardDescription>
          When each report goes out, on the farm clock (EAT). Weekly reports cover the week just ended. Save
          to apply; the scheduler checks every 15 minutes and sends each report once.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {REPORT_ROWS.map((r) => {
          const s = { ...FALLBACK, ...(schedule[r.key] ?? {}) };
          const on = !!s.enabled;
          const id = `report_${r.key}_enabled`;
          return (
            <div
              key={r.key}
              data-testid={`report-row-${r.key}`}
              className="flex flex-col gap-2 rounded-lg border bg-card p-3 md:flex-row md:items-center md:justify-between"
            >
              <div className="flex items-start gap-3 md:max-w-[46%]">
                <Checkbox
                  id={id}
                  checked={on}
                  onCheckedChange={(c) => patchRow(r.key, { enabled: c ? 1 : 0 })}
                />
                <div className="flex flex-col gap-1">
                  <Label htmlFor={id} className="text-xs font-semibold cursor-pointer">
                    {r.title}
                  </Label>
                  <p className="text-[0.65rem] text-muted-foreground leading-snug">{r.hint}</p>
                  {on && nextText(value.report_email_next?.[r.key]) && (
                    <p className="text-[0.65rem] text-muted-foreground">{nextText(value.report_email_next?.[r.key])}</p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-7 md:pl-0">
                <FilterSelect
                  label={`${r.title} frequency`}
                  value={s.frequency}
                  onChange={(f) => patchRow(r.key, { frequency: f as ReportFrequency })}
                  options={FREQUENCIES}
                  disabled={!on}
                />
                {s.frequency === "Weekly" && (
                  <FilterSelect
                    label={`${r.title} day`}
                    value={s.weekdays[0] ?? "Monday"}
                    onChange={(d) => patchRow(r.key, { weekdays: [d] })}
                    options={WEEKDAYS}
                    disabled={!on}
                  />
                )}
                {s.frequency === "Every N days" && (
                  <FilterSelect
                    label={`${r.title} interval`}
                    value={String(s.interval_days)}
                    onChange={(n) => patchRow(r.key, { interval_days: Number(n) })}
                    options={INTERVALS}
                    format={(n) => `Every ${n} days`}
                    disabled={!on}
                  />
                )}
                {s.frequency === "Monthly" && (
                  <FilterSelect
                    label={`${r.title} day of month`}
                    value={String(s.month_day)}
                    onChange={(n) => patchRow(r.key, { month_day: Number(n) })}
                    options={MONTH_DAYS}
                    format={(n) => `Day ${n}`}
                    disabled={!on}
                  />
                )}
                <FilterSelect
                  label={`${r.title} time`}
                  value={TIMES.includes(s.time) ? s.time : "08:00"}
                  onChange={(t) => patchRow(r.key, { time: t })}
                  options={TIMES}
                  disabled={!on}
                />
                {r.test && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1 text-xs"
                    disabled={busy !== null}
                    onClick={() => test(r.key, r.title)}
                    aria-label={`Send test of ${r.title}`}
                  >
                    <Send className="h-3 w-3" />
                    {busy === r.key ? "Sending..." : "Send test"}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
