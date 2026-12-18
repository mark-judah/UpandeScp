/**
 * Scheduled reports: which report goes to which company's people for which crop, and when.
 * One row per company + crop + report (a roses report is never sent to the avocado team: the
 * audience is that company's staff holding the chosen roles, the farms' rosters and extras,
 * limited to farms that grow the crop). Cadence is the report emails' own: Daily, Weekly,
 * Every N days or Monthly, on the farm clock (EAT). New reports appear here when they register
 * on the server (scheduled_reports.register). Rows are saved on their own, not with the tab.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FilterSelect } from "@/components/FilterSelect";
import { ClockTimePicker } from "@/components/settings/ClockTimePicker";
import { RowsSkeleton } from "@/components/Loading";
import { useToast } from "@/components/Toast";
import { errorText } from "@/lib/errors";
import {
  deleteSchedule, listSchedules, previewRecipients, saveSchedule, scheduleOptions, sendScheduleTest,
  type Frequency, type ScheduleDraft, type ScheduleOptions, type ScheduleRow,
} from "@/lib/risk-api";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const FREQUENCIES: Frequency[] = ["Daily", "Weekly", "Every N days", "Monthly"];

/** "Weekly on Monday at 07:00": what the row's cadence reads as. */
export function cadenceText(r: Pick<ScheduleRow, "frequency" | "weekdays" | "time" | "interval_days" | "month_day">): string {
  const at = `at ${r.time}`;
  if (r.frequency === "Daily") return `Daily ${at}`;
  if (r.frequency === "Weekly") return `Weekly on ${r.weekdays.join(", ")} ${at}`;
  if (r.frequency === "Every N days") return `Every ${r.interval_days} days ${at}`;
  return `Monthly on day ${r.month_day} ${at}`;
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "rounded-full border px-2.5 py-0.5 text-xs",
        on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}

const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

function Editor({
  opts, initial, onClose, onSaved,
}: {
  opts: ScheduleOptions;
  initial: ScheduleRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const companies = opts.companies.filter((c) => Object.keys(opts.farms[c] || {}).length);
  const [d, setD] = useState<ScheduleDraft & { weekdays: string[]; roles: string[]; farms: string[]; extra_users: string[] }>(() => ({
    name: initial?.name,
    company: initial?.company || companies[0] || "",
    crop: initial?.crop || "",
    report: initial?.report || "",
    enabled: initial?.enabled ?? 1,
    frequency: initial?.frequency || "Weekly",
    weekdays: initial?.weekdays || ["Monday"],
    time: initial?.time || "07:00",
    interval_days: initial?.interval_days || 2,
    month_day: initial?.month_day || 1,
    roles: initial?.roles || [],
    farms: initial?.farms || [],
    include_farm_rosters: initial?.include_farm_rosters ?? 1,
    extra_users: initial?.extra_users || [],
  }));
  const [preview, setPreview] = useState<{ farms: string[]; recipients: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const patch = (p: Partial<typeof d>) => { setD((x) => ({ ...x, ...p })); setPreview(null); };

  const crops = Object.keys(opts.farms[d.company] || {});
  const reports = opts.reports.filter((r) => r.crops.includes(d.crop));
  const farmChoices = opts.farms[d.company]?.[d.crop] || [];
  const valid = !!(d.company && d.crop && d.report && (d.roles.length || d.extra_users.length || d.include_farm_rosters));

  const show = async () => {
    try {
      setPreview(await previewRecipients({ ...d, include_farm_rosters: d.include_farm_rosters ?? 1 } as never));
    } catch (e) {
      toast.show(errorText(e, "Could not work out the recipients."), "err");
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      await saveSchedule(d);
      toast.show("Schedule saved.", "ok");
      onSaved();
    } catch (e) {
      toast.show(errorText(e, "Could not save the schedule."), "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl" data-testid="schedule-editor">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit scheduled report" : "New scheduled report"}</DialogTitle>
          <DialogDescription>Sent to that company&apos;s people for the crop, never to another company&apos;s.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <FilterSelect label="Company" value={d.company} disabled={!!initial} options={companies}
              onChange={(company) => patch({ company, crop: "", report: "", farms: [] })} />
            <FilterSelect label="Crop" value={d.crop} disabled={!!initial} options={crops}
              onChange={(crop) => patch({ crop, report: "", farms: [] })} />
            <FilterSelect label="Report" value={d.report} disabled={!!initial || !d.crop}
              options={reports.map((r) => r.key)}
              format={(k) => reports.find((r) => r.key === k)?.label || k}
              onChange={(report) => patch({ report })} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FilterSelect label="How often" value={d.frequency || "Weekly"} options={FREQUENCIES}
              onChange={(f) => patch({ frequency: f as Frequency })} />
            <ClockTimePicker label="Time" value={d.time || "07:00"} onChange={(time) => patch({ time })} />
            <span className="text-xs text-muted-foreground">EAT</span>
            <label className="ml-auto flex items-center gap-2 text-xs">
              <Checkbox checked={!!d.enabled} onCheckedChange={(v) => patch({ enabled: v ? 1 : 0 })} aria-label="Enabled" />
              Enabled
            </label>
          </div>
          {d.frequency === "Weekly" && (
            <div className="flex flex-wrap gap-1" role="group" aria-label="Weekdays">
              {WEEKDAYS.map((w) => (
                <Chip key={w} on={d.weekdays.includes(w)} onClick={() => {
                  const next = toggle(d.weekdays, w);
                  patch({ weekdays: next.length ? next : d.weekdays });
                }}>{w.slice(0, 3)}</Chip>
              ))}
            </div>
          )}
          {d.frequency === "Every N days" && (
            <FilterSelect label="Every N days" value={String(d.interval_days)}
              options={Array.from({ length: 29 }, (_, i) => String(i + 2))}
              format={(v) => `Every ${v} days`} onChange={(v) => patch({ interval_days: Number(v) })} />
          )}
          {d.frequency === "Monthly" && (
            <FilterSelect label="Day of month" value={String(d.month_day)}
              options={Array.from({ length: 31 }, (_, i) => String(i + 1))}
              format={(v) => `Day ${v}`} onChange={(v) => patch({ month_day: Number(v) })} />
          )}
          <div className="flex flex-col gap-1">
            <Label>Roles (employees of {d.company || "the company"})</Label>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Roles">
              {opts.roles.map((r) => (
                <Chip key={r} on={d.roles.includes(r)} onClick={() => patch({ roles: toggle(d.roles, r) })}>{r}</Chip>
              ))}
            </div>
          </div>
          {farmChoices.length > 1 && (
            <div className="flex flex-col gap-1">
              <Label>Only these farms (none picked = all {d.crop} farms)</Label>
              <div className="flex flex-wrap gap-1" role="group" aria-label="Farms">
                {farmChoices.map((f) => (
                  <Chip key={f} on={d.farms.includes(f)} onClick={() => patch({ farms: toggle(d.farms, f) })}>{f}</Chip>
                ))}
              </div>
            </div>
          )}
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={!!d.include_farm_rosters} onCheckedChange={(v) => patch({ include_farm_rosters: v ? 1 : 0 })}
              aria-label="Also people on the farms' rosters" />
            Also people on the farms&apos; rosters (spray plan creators, approvers, supervisors) and each farm&apos;s manager role
          </label>
          <div className="flex flex-col gap-1">
            <Label htmlFor="extra-users">Also these users (comma separated user ids)</Label>
            <Input id="extra-users" value={d.extra_users.join(", ")}
              onChange={(e) => patch({ extra_users: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
          </div>
          {preview && (
            <div className="rounded-lg border bg-muted/40 p-2 text-xs" data-testid="recipient-preview">
              <div className="font-medium">{preview.recipients.length} recipient{preview.recipients.length === 1 ? "" : "s"} on {preview.farms.join(", ") || "no farms"}</div>
              <div className="text-muted-foreground">{preview.recipients.join(", ") || "Nobody matches yet."}</div>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={show} disabled={!d.company || !d.crop}>Preview recipients</Button>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={!valid || busy}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ScheduledReportsTab() {
  const toast = useToast();
  const [opts, setOpts] = useState<ScheduleOptions | null>(null);
  const [rows, setRows] = useState<ScheduleRow[] | null>(null);
  const [editing, setEditing] = useState<ScheduleRow | "new" | null>(null);

  const load = useCallback(() => {
    listSchedules().then(setRows).catch((e) => { setRows([]); toast.show(errorText(e, "Could not load the schedules."), "err"); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    scheduleOptions().then(setOpts).catch(() => {});
    load();
  }, [load]);

  const canAdd = useMemo(() => !!opts && opts.reports.some((r) => r.crops.length), [opts]);

  const flip = async (r: ScheduleRow, on: boolean) => {
    try {
      await saveSchedule({ ...r, enabled: on ? 1 : 0 });
      load();
    } catch (e) {
      toast.show(errorText(e, "Could not change the schedule."), "err");
    }
  };
  const test = async (r: ScheduleRow) => {
    try {
      const res = await sendScheduleTest(r.name);
      toast.show(res.sent ? `Test sent to ${res.to}.` : `Nothing sent: ${res.reason}.`, res.sent ? "ok" : "warn");
    } catch (e) {
      toast.show(errorText(e, "Test failed."), "err");
    }
  };
  const remove = async (r: ScheduleRow) => {
    if (!window.confirm(`Delete the ${r.report_label} schedule for ${r.company}, ${r.crop}?`)) return;
    try {
      await deleteSchedule(r.name);
      load();
    } catch (e) {
      toast.show(errorText(e, "Could not delete."), "err");
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">Scheduled reports</CardTitle>
          <CardDescription>
            Which reports go to which company&apos;s people, by crop. A roses report reaches only the roses
            company&apos;s staff with the roles you pick, never the avocado team.
          </CardDescription>
        </div>
        <Button size="sm" onClick={() => setEditing("new")} disabled={!canAdd}>
          <Plus className="h-3.5 w-3.5" />Add
        </Button>
      </CardHeader>
      <CardContent>
        {rows === null ? (
          <RowsSkeleton rows={3} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No scheduled reports yet.</p>
        ) : (
          <ul className="flex flex-col divide-y" data-testid="schedule-rows">
            {rows.map((r) => (
              <li key={r.name} className="flex flex-wrap items-center gap-3 py-2" data-testid={`schedule-${r.name}`}>
                <Checkbox checked={!!r.enabled} onCheckedChange={(v) => flip(r, !!v)} aria-label={`Enable ${r.report_label} for ${r.company}`} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{r.report_label}: {r.crop}, {r.company}</div>
                  <div className="text-xs text-muted-foreground">
                    {cadenceText(r)}. {r.roles.join(", ") || "No roles"}
                    {r.farms.length ? `; ${r.farms.join(", ")}` : ""}
                    {r.next_send ? `. Next ${new Date(r.next_send).toLocaleString()}` : ""}
                  </div>
                </div>
                <Button variant="ghost" size="icon" aria-label="Send me a test" onClick={() => test(r)}><Send className="h-3.5 w-3.5" /></Button>
                <Button variant="ghost" size="icon" aria-label="Edit" onClick={() => setEditing(r)}><Pencil className="h-3.5 w-3.5" /></Button>
                <Button variant="ghost" size="icon" aria-label="Delete" onClick={() => remove(r)}><Trash2 className="h-3.5 w-3.5" /></Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {editing && opts && (
        <Editor
          opts={opts}
          initial={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      )}
    </Card>
  );
}
