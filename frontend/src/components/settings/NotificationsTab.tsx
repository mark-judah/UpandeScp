/**
 * Settings → Notifications: how often each notice reaches people, per crop.
 *
 * One grid per crop. Rows are notification types; columns are the levels a
 * manager ticks (Instant, Hourly, Daily, Weekly, Monthly). A ticked Daily,
 * Weekly or Monthly shows its time (and weekday / day of month) beside it.
 * Channel pills on the right: Email works; Text and WhatsApp are shown, off and
 * disabled until a provider is connected. Saved per crop through one endpoint
 * that validates times, weekdays and days of month.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { RowsSkeleton } from "@/components/Loading";
import { FilterSelect } from "@/components/FilterSelect";
import { ClockTimePicker } from "@/components/settings/ClockTimePicker";
import { useToast } from "@/components/Toast";
import {
  CHANNEL_KEYS,
  LEVEL_KEYS,
  WEEKDAYS,
  fetchNotificationLevels,
  saveNotificationLevels,
  type ChannelKey,
  type LevelKey,
  type LevelRow,
} from "@/lib/notification-levels-api";
import { errorText } from "@/lib/errors";

const LEVEL_LABEL: Record<LevelKey, string> = {
  instant: "Instant", hourly: "Hourly", daily: "Daily", weekly: "Weekly", monthly: "Monthly",
};
const CHANNEL_LABEL: Record<ChannelKey, string> = { email: "Email", text: "Text", whatsapp: "WhatsApp" };
const NOT_CONNECTED: ChannelKey[] = ["text", "whatsapp"];

export const DAY_OF_MONTH_OPTIONS: string[] = [...Array.from({ length: 28 }, (_, i) => String(i + 1)), "last"];
const dayLabel = (d: string) => (d === "last" ? "Last day" : `Day ${d}`);

export function patchRow(rows: LevelRow[], type: string, patch: Partial<LevelRow>): LevelRow[] {
  return rows.map((r) => (r.notification_type === type ? { ...r, ...patch } : r));
}

export function sameRows(a: LevelRow[], b: LevelRow[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function Picker({ label, value, options, onChange, format }: {
  label: string; value: string; options: string[]; onChange: (v: string) => void; format?: (o: string) => string;
}) {
  return (
    <FilterSelect label={label} value={value} onChange={(v) => v && onChange(v)} options={options} format={format}
      className="h-7 min-w-0 px-3" />
  );
}

function LevelCell({ row, level, onChange }: {
  row: LevelRow; level: LevelKey; onChange: (patch: Partial<LevelRow>) => void;
}) {
  const on = !!row[level];
  const name = `${row.label || row.notification_type} ${LEVEL_LABEL[level]}`;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Checkbox
        aria-label={name}
        checked={on}
        onCheckedChange={(c) => onChange({ [level]: c === true ? 1 : 0 } as Partial<LevelRow>)}
      />
      {on && level === "daily" && (
        <ClockTimePicker label={`${name} time`} value={row.daily_time} onChange={(v) => onChange({ daily_time: v })} />
      )}
      {on && level === "weekly" && (
        <>
          <Picker label={`${name} day`} value={row.weekly_day} options={[...WEEKDAYS]}
            onChange={(v) => onChange({ weekly_day: v })} />
          <ClockTimePicker label={`${name} time`} value={row.weekly_time} onChange={(v) => onChange({ weekly_time: v })} />
        </>
      )}
      {on && level === "monthly" && (
        <>
          <Picker label={`${name} day of month`} value={row.monthly_day} options={DAY_OF_MONTH_OPTIONS}
            format={dayLabel} onChange={(v) => onChange({ monthly_day: v })} />
          <ClockTimePicker label={`${name} time`} value={row.monthly_time} onChange={(v) => onChange({ monthly_time: v })} />
        </>
      )}
    </div>
  );
}

function ChannelPills({ row, onChange }: { row: LevelRow; onChange: (patch: Partial<LevelRow>) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {CHANNEL_KEYS.map((c) => {
        const off = NOT_CONNECTED.includes(c);
        const on = !off && !!row[c];
        return (
          <button
            key={c}
            type="button"
            disabled={off}
            aria-pressed={on}
            aria-label={`${row.label || row.notification_type} ${CHANNEL_LABEL[c]}${off ? " (not connected yet)" : ""}`}
            title={off ? "not connected yet" : undefined}
            onClick={() => onChange({ [c]: on ? 0 : 1 } as Partial<LevelRow>)}
            className={
              "rounded-full px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed " +
              (on
                ? "bg-primary text-primary-foreground"
                : off
                  ? "bg-muted text-muted-foreground/60"
                  : "bg-muted text-muted-foreground hover:text-foreground")
            }
          >
            {CHANNEL_LABEL[c]}
          </button>
        );
      })}
    </div>
  );
}

export function LevelsGrid({ rows, onChange }: { rows: LevelRow[]; onChange: (next: LevelRow[]) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[56rem] text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="py-2 pr-3 font-medium">Notice</th>
            {LEVEL_KEYS.map((l) => (
              <th key={l} className="px-3 py-2 font-medium">{LEVEL_LABEL[l]}</th>
            ))}
            <th className="py-2 pl-3 font-medium">
              Channels <span className="font-normal">(Text and WhatsApp: not connected yet)</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const patch = (p: Partial<LevelRow>) => onChange(patchRow(rows, r.notification_type, p));
            return (
              <tr key={r.notification_type} className="border-t border-border align-top">
                <td className="py-3 pr-3 font-medium">{r.label || r.notification_type}</td>
                {LEVEL_KEYS.map((l) => (
                  <td key={l} className="px-3 py-3">
                    <LevelCell row={r} level={l} onChange={patch} />
                  </td>
                ))}
                <td className="py-3 pl-3"><ChannelPills row={r} onChange={patch} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CropGrid({ crop }: { crop: string }) {
  const toast = useToast();
  const [saved, setSaved] = useState<LevelRow[] | null>(null);
  const [rows, setRows] = useState<LevelRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    setSaved(null);
    setError("");
    fetchNotificationLevels(crop)
      .then((r) => {
        if (!live) return;
        setSaved(r);
        setRows(r);
      })
      .catch((e) => live && setError(errorText(e, "Failed to load notification settings")));
    return () => {
      live = false;
    };
  }, [crop]);

  const dirty = useMemo(() => saved !== null && !sameRows(saved, rows), [saved, rows]);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      const r = await saveNotificationLevels(crop, rows);
      setSaved(r);
      setRows(r);
      toast.show(`Notification settings saved for ${crop}`, "ok");
    } catch (e) {
      toast.show(errorText(e, "Could not save notification settings"), "err");
    } finally {
      setSaving(false);
    }
  }, [crop, rows, toast]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div>
          <CardTitle className="text-base">Notifications · {crop}</CardTitle>
          <CardDescription>
            Tick how often each notice reaches people. Each level lists everything in its period, including
            what already went out instantly, so a summary is complete even when a lower level is off.
          </CardDescription>
        </div>
        <Button size="sm" onClick={save} disabled={!dirty || saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Save
        </Button>
      </CardHeader>
      <CardContent>
        {error ? (
          <div role="alert" className="text-sm text-destructive">{error}</div>
        ) : saved === null ? (
          <div aria-busy="true"><RowsSkeleton rows={8} /></div>
        ) : (
          <LevelsGrid rows={rows} onChange={setRows} />
        )}
      </CardContent>
    </Card>
  );
}

/** `crops` is every crop a group's settings page covers; alone, the route crop. */
export function NotificationsTab({ crop, crops }: { crop: string; crops?: string[] }) {
  const list = (crops && crops.length ? crops : crop ? [crop] : []).filter(Boolean);
  if (!list.length) {
    return (
      <p className="text-sm text-muted-foreground">
        Open Settings from a crop's section to edit its notifications.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {list.map((c) => (
        <CropGrid key={c} crop={c} />
      ))}
    </div>
  );
}
