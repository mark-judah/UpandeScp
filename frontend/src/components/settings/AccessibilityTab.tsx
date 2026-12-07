/**
 * Settings > Accessibility: how SCP looks and sounds for THIS viewer. Everything
 * here is a per-viewer preference kept in the browser (lib/theme, lib/sounds),
 * so every user can reach it, not only the roles that edit site settings.
 */
import { useSyncExternalStore } from "react";
import { Check, Volume2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TogglePill } from "@/components/TogglePill";
import { cn } from "@/lib/utils";
import {
  deskTheme,
  getPref,
  getResolved,
  setPref,
  subscribeTheme,
  type ThemePref,
} from "@/lib/theme";
import {
  getSoundPrefs,
  previewSound,
  setSoundPrefs,
  subscribeSounds,
  type SoundKind,
} from "@/lib/sounds";

const DESK_WORDS = {
  Light: "light",
  Dark: "dark",
  Automatic: "automatic, following your device",
} as const;

/** The swatches draw the theme they name, so they use fixed colours, not tokens. */
const SWATCH = {
  light: { bg: "#f4f3ef", card: "#ffffff", ink: "#0a0a0a", line: "rgba(10,10,10,0.12)" },
  dark: { bg: "#11110f", card: "#1a1a17", ink: "#f4f3ef", line: "rgba(250,250,246,0.16)" },
} as const;

function Swatch({ mode }: { mode: "light" | "dark" | "split" }) {
  const half = (m: "light" | "dark") => {
    const c = SWATCH[m];
    return (
      <div className="flex-1 p-2" style={{ background: c.bg }}>
        <div className="h-full rounded-md p-1.5" style={{ background: c.card, border: `1px solid ${c.line}` }}>
          <div className="mb-1 h-1.5 w-8 rounded-full" style={{ background: c.ink }} />
          <div className="h-1 w-12 rounded-full" style={{ background: c.line }} />
          <div className="mt-1 h-1 w-9 rounded-full" style={{ background: c.line }} />
        </div>
      </div>
    );
  };
  return (
    <div
      aria-hidden
      className="flex h-16 w-full overflow-hidden rounded-lg border border-border"
    >
      {mode === "split" ? (
        <>
          {half("light")}
          {half("dark")}
        </>
      ) : (
        half(mode)
      )}
    </div>
  );
}

const THEME_OPTIONS: { id: ThemePref; label: string; mode: "light" | "dark" | "split" }[] = [
  { id: "erp", label: "ERP mode", mode: "split" },
  { id: "light", label: "Light", mode: "light" },
  { id: "dark", label: "Dark", mode: "dark" },
];

const SAMPLES: { kind: SoundKind; label: string }[] = [
  { kind: "success", label: "Success" },
  { kind: "info", label: "Information" },
  { kind: "warning", label: "Warning" },
  { kind: "error", label: "Error" },
];

export function AccessibilityTab() {
  const pref = useSyncExternalStore(subscribeTheme, getPref);
  const resolved = useSyncExternalStore(subscribeTheme, getResolved);
  const sounds = useSyncExternalStore(subscribeSounds, getSoundPrefs);
  const desk = deskTheme();

  const describe = (id: ThemePref): string =>
    id === "erp"
      ? `Follows your ERP setting, which is ${DESK_WORDS[desk]}. It is ${resolved} right now.`
      : id === "light"
        ? "Always light, whatever the ERP uses."
        : "Always dark, whatever the ERP uses.";

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Theme</CardTitle>
          <CardDescription>
            Choose how SCP looks. This is saved on this device for you only.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div role="radiogroup" aria-label="Theme" className="grid gap-3 sm:grid-cols-3">
            {THEME_OPTIONS.map((o) => {
              const on = pref === o.id;
              return (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setPref(o.id)}
                  className={cn(
                    "flex flex-col gap-2 rounded-[var(--sd-radius-lg)] border p-2.5 text-left",
                    "transition-colors duration-150 ease-out hover:bg-accent active:bg-[var(--sd-bg-soft)]",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    on ? "border-foreground/40 bg-[var(--sd-bg-soft)]" : "border-border",
                  )}
                >
                  <Swatch mode={o.mode} />
                  <span className="flex items-center gap-1.5 text-sm font-semibold">
                    {o.label}
                    {on ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
                  </span>
                  <span className="text-xs leading-snug text-muted-foreground">{describe(o.id)}</span>
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sounds</CardTitle>
          <CardDescription>
            A short, quiet sound when something succeeds, fails or needs your attention.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <TogglePill
              pressed={sounds.on}
              onPressedChange={(on) => setSoundPrefs({ on })}
              aria-label="Notification sounds"
            >
              {sounds.on ? "Sounds on" : "Sounds off"}
            </TogglePill>
            <label
              className={cn(
                "flex min-w-[12rem] flex-1 items-center gap-2 text-xs text-muted-foreground transition-opacity duration-150",
                !sounds.on && "opacity-50",
              )}
            >
              <Volume2 className="h-4 w-4 shrink-0" aria-hidden />
              <span className="sr-only">Volume</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(sounds.volume * 100)}
                disabled={!sounds.on}
                onChange={(e) => setSoundPrefs({ volume: Number(e.target.value) / 100 })}
                onPointerUp={() => previewSound("info")}
                onKeyUp={() => previewSound("info")}
                className="h-1.5 w-full cursor-pointer accent-[var(--sd-target)]"
              />
              <span className="w-9 text-right tabular-nums">{Math.round(sounds.volume * 100)}%</span>
            </label>
          </div>
          <div>
            <p className="mb-2 text-xs text-muted-foreground">Hear each one</p>
            <div className="flex flex-wrap gap-2">
              {SAMPLES.map((s) => (
                <button
                  key={s.kind}
                  type="button"
                  onClick={() => previewSound(s.kind)}
                  className="h-8 rounded-full border border-border bg-card px-3.5 text-xs font-medium transition-[transform,background-color] duration-150 ease-out hover:bg-accent active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:active:scale-100"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
