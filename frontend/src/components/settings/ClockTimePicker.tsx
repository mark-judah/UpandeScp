/**
 * A send time picked on a clock face: the twelve hours round a dial, the minute on the
 * quarter hour, and AM / PM. The pill shows the time as people say it ("6:00 PM"); the
 * value stays the 24-hour "HH:MM" the server stores and the farms' clock (EAT) runs on.
 */
import { useState } from "react";
import { HEADER_PILL } from "@/components/header-controls";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export const MINUTES = ["00", "15", "30", "45"] as const;

export interface Clock12 { hour: number; minute: string; pm: boolean }

/** "18:05" → { hour: 6, minute: "05", pm: true }; "00:00" is 12 AM, "12:00" is 12 PM. */
export function to12(value: string): Clock12 {
  const [h, m] = (value || "00:00").split(":");
  const h24 = Math.min(23, Math.max(0, Number(h) || 0));
  return { hour: h24 % 12 === 0 ? 12 : h24 % 12, minute: (m ?? "00").padStart(2, "0").slice(0, 2), pm: h24 >= 12 };
}

export function to24({ hour, minute, pm }: Clock12): string {
  const h24 = (hour % 12) + (pm ? 12 : 0);
  return `${String(h24).padStart(2, "0")}:${minute}`;
}

export function label12(value: string): string {
  const c = to12(value);
  return `${c.hour}:${c.minute} ${c.pm ? "PM" : "AM"}`;
}

const DIAL = 132;
const R = 50;

export function ClockTimePicker({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const c = to12(value);
  const set = (patch: Partial<Clock12>) => onChange(to24({ ...c, ...patch }));
  const hand = ((c.hour % 12) / 12) * 2 * Math.PI;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} className={cn(HEADER_PILL, "h-7 min-w-0 px-3 tabular-nums")}>
          {label12(value)}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-3" align="start">
        <div className="flex flex-col items-center gap-3" role="group" aria-label={`${label} clock`}>
          <div className="relative rounded-full border bg-muted/40" style={{ width: DIAL, height: DIAL }}>
            <svg className="pointer-events-none absolute inset-0" width={DIAL} height={DIAL} aria-hidden>
              <line
                x1={DIAL / 2} y1={DIAL / 2}
                x2={DIAL / 2 + Math.sin(hand) * (R - 12)} y2={DIAL / 2 - Math.cos(hand) * (R - 12)}
                className="stroke-primary" strokeWidth={2} strokeLinecap="round"
              />
              <circle cx={DIAL / 2} cy={DIAL / 2} r={3} className="fill-primary" />
            </svg>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => {
              const a = ((h % 12) / 12) * 2 * Math.PI;
              const on = h === c.hour;
              return (
                <button
                  key={h}
                  type="button"
                  aria-label={`${h} o'clock`}
                  aria-pressed={on}
                  onClick={() => set({ hour: h })}
                  className={cn(
                    "absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-xs tabular-nums",
                    on ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                  )}
                  style={{ left: DIAL / 2 + Math.sin(a) * R, top: DIAL / 2 - Math.cos(a) * R }}
                >
                  {h}
                </button>
              );
            })}
          </div>
          <div className="flex gap-1" role="group" aria-label="Minutes">
            {MINUTES.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={c.minute === m}
                onClick={() => set({ minute: m })}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-xs tabular-nums",
                  c.minute === m ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
                )}
              >
                :{m}
              </button>
            ))}
          </div>
          <div className="flex gap-1" role="group" aria-label="AM or PM">
            {(["AM", "PM"] as const).map((p) => {
              const on = (p === "PM") === c.pm;
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ pm: p === "PM" })}
                  className={cn(
                    "rounded-full border px-3 py-0.5 text-xs font-medium",
                    on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
                  )}
                >
                  {p}
                </button>
              );
            })}
          </div>
          <div className="text-[0.7rem] text-muted-foreground">Farm time (EAT)</div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
