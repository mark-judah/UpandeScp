/**
 * The colour theme: ERP mode (the default), Light or Dark.
 *
 * ERP mode follows what the user already chose in the ERP (the User record's
 * `desk_theme`: Light, Dark or Automatic). Automatic follows the operating
 * system's colour scheme and reacts live when it changes. The page shell
 * (www/scp_app.html) sends `desk_theme` with the bootstrap and runs the same
 * rule in a tiny inline script before first paint, so a dark user never sees a
 * light flash; this module keeps it right afterwards.
 *
 * The pick is per viewer and lives in localStorage (guarded: it can throw or
 * come back empty in private windows). The result is written onto <html> as
 * `data-theme` and the `dark` class, which the CSS tokens and Tailwind's
 * `dark:` variant both key on.
 */

export type ThemePref = "erp" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";
export type DeskTheme = "Light" | "Dark" | "Automatic";

export const THEME_KEY = "scp.theme";
export const THEME_PREFS: readonly ThemePref[] = ["erp", "light", "dark"];

export function readPref(): ThemePref {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    if (v === "erp" || v === "light" || v === "dark") return v;
  } catch {
    /* storage blocked: fall through to the default */
  }
  return "erp";
}

function writePref(pref: ThemePref) {
  try {
    window.localStorage.setItem(THEME_KEY, pref);
  } catch {
    /* not persisted; still applies for this page */
  }
}

/** The user's ERP desk theme, as sent with the page. A shell that predates the
 *  field falls back to Frappe's own boot data, then to Frappe's default (Light). */
export function deskTheme(): DeskTheme {
  const w = window as unknown as {
    SCP?: { bootstrap?: { desk_theme?: unknown } };
    frappe?: { boot?: { user?: { desk_theme?: unknown } } };
  };
  const raw = w.SCP?.bootstrap?.desk_theme ?? w.frappe?.boot?.user?.desk_theme;
  return raw === "Dark" || raw === "Automatic" ? raw : "Light";
}

export function systemPrefersDark(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/** Pure rule: which theme to draw. */
export function resolveTheme(pref: ThemePref, desk: DeskTheme, systemDark: boolean): ResolvedTheme {
  if (pref === "light" || pref === "dark") return pref;
  if (desk === "Dark") return "dark";
  if (desk === "Automatic") return systemDark ? "dark" : "light";
  return "light";
}

/** Whether the resolved theme depends on the operating system (so we must listen). */
export function followsSystem(pref: ThemePref, desk: DeskTheme): boolean {
  return pref === "erp" && desk === "Automatic";
}

const listeners = new Set<() => void>();
let current: ResolvedTheme = "light";
let pref: ThemePref = "light" as ThemePref;
let started = false;

function paint(next: ResolvedTheme) {
  current = next;
  const root = document.documentElement;
  root.classList.toggle("dark", next === "dark");
  root.setAttribute("data-theme", next);
  root.style.colorScheme = next;
}

function recompute() {
  const next = resolveTheme(pref, deskTheme(), systemPrefersDark());
  if (next !== current) {
    paint(next);
  }
  listeners.forEach((l) => l());
}

/**
 * Call once at startup. Re-applies the theme (the inline script has already done
 * the first paint) and follows the operating system while in Automatic.
 */
export function initTheme() {
  if (started) return;
  started = true;
  pref = readPref();
  paint(resolveTheme(pref, deskTheme(), systemPrefersDark()));
  try {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (followsSystem(pref, deskTheme())) recompute();
    };
    mq.addEventListener("change", onChange);
  } catch {
    /* no matchMedia: static theme */
  }
  listeners.forEach((l) => l());
}

export function getPref(): ThemePref {
  if (!started) initTheme();
  return pref;
}

export function getResolved(): ResolvedTheme {
  if (!started) initTheme();
  return current;
}

/**
 * Pick a theme. The switch is a hard cut: transitions are suppressed for one
 * frame so no colour fades fire across the page (they would trail the toggle
 * and flash mixed light/dark surfaces).
 */
export function setPref(next: ThemePref) {
  if (!started) initTheme();
  pref = next;
  writePref(next);
  const resolved = resolveTheme(next, deskTheme(), systemPrefersDark());
  if (resolved === current) {
    listeners.forEach((l) => l());
    return;
  }
  const root = document.documentElement;
  root.setAttribute("data-theme-switching", "");
  paint(resolved);
  listeners.forEach((l) => l());
  // Two frames: the style recalculation must happen before transitions return.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => root.removeAttribute("data-theme-switching")),
  );
}

export function subscribeTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
