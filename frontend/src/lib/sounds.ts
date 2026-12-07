/**
 * Short, quiet notification sounds for toasts. Synthesised in-house (see
 * src/assets/sounds/README.md). On by default at a low volume; the person can
 * turn them off or change the volume under Settings > Accessibility.
 *
 * Browsers refuse audio until the page has had a user gesture, and a refused
 * play() is not an error here: the sound is simply skipped. Bursts are thinned
 * so ten toasts in a second do not become ten chimes.
 */
import successUrl from "@/assets/sounds/success.wav";
import errorUrl from "@/assets/sounds/error.wav";
import warningUrl from "@/assets/sounds/warning.wav";
import infoUrl from "@/assets/sounds/info.wav";

export type SoundKind = "success" | "error" | "warning" | "info";

const URLS: Record<SoundKind, string> = {
  success: successUrl,
  error: errorUrl,
  warning: warningUrl,
  info: infoUrl,
};

/** Higher wins inside a burst: an error is never swallowed by a chime. */
const RANK: Record<SoundKind, number> = { info: 0, success: 1, warning: 2, error: 3 };

export const SOUNDS_KEY = "scp.sounds";
export const DEFAULT_VOLUME = 0.3;
/** Nothing plays within this window of the last sound unless it outranks it. */
export const BURST_MS = 600;

export interface SoundPrefs {
  on: boolean;
  /** 0..1, applied on top of the files' own (already quiet) level. */
  volume: number;
}

const listeners = new Set<() => void>();
let cached: SoundPrefs | null = null;

function clampVolume(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : DEFAULT_VOLUME;
  return Math.min(1, Math.max(0, n));
}

export function getSoundPrefs(): SoundPrefs {
  if (cached) return cached;
  let prefs: SoundPrefs = { on: true, volume: DEFAULT_VOLUME };
  try {
    const raw = window.localStorage.getItem(SOUNDS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<SoundPrefs>;
      prefs = { on: p.on !== false, volume: clampVolume(p.volume) };
    }
  } catch {
    /* blocked or corrupt: defaults */
  }
  cached = prefs;
  return prefs;
}

export function setSoundPrefs(patch: Partial<SoundPrefs>) {
  const next = { ...getSoundPrefs(), ...patch };
  next.volume = clampVolume(next.volume);
  cached = next;
  try {
    window.localStorage.setItem(SOUNDS_KEY, JSON.stringify(next));
  } catch {
    /* kept for this page only */
  }
  listeners.forEach((l) => l());
}

export function subscribeSounds(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

let lastAt = 0;
let lastKind: SoundKind | null = null;

/** Test hook. */
export function _resetSoundBurst() {
  lastAt = 0;
  lastKind = null;
  cached = null;
}

function allowed(kind: SoundKind, now: number): boolean {
  if (lastKind && now - lastAt < BURST_MS && RANK[kind] <= RANK[lastKind]) return false;
  return true;
}

function userHasGestured(): boolean {
  const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  // No API (very old browsers, jsdom): stay silent rather than guess.
  return ua ? ua.hasBeenActive : false;
}

function play(kind: SoundKind, volume: number) {
  try {
    const a = new Audio(URLS[kind]);
    a.volume = volume;
    const p = a.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch {
    /* no audio support: silence */
  }
}

/** Play the sound for an event, if sounds are on and the burst rule allows. */
export function playSound(kind: SoundKind) {
  const prefs = getSoundPrefs();
  if (!prefs.on || prefs.volume <= 0) return;
  if (!userHasGestured()) return;
  const now = Date.now();
  if (!allowed(kind, now)) return;
  lastAt = now;
  lastKind = kind;
  play(kind, prefs.volume);
}

/** Play a sample from the settings page: ignores the burst rule, still silent when off. */
export function previewSound(kind: SoundKind, volume = getSoundPrefs().volume) {
  play(kind, clampVolume(volume));
}

export const toastSound = (toastKind: string): SoundKind | null =>
  toastKind === "ok" ? "success"
  : toastKind === "err" ? "error"
  : toastKind === "warn" ? "warning"
  : toastKind === "info" ? "info"
  : null;
