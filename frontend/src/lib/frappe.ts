import { recordCall } from "./perf";
import { requestFinished, requestStarted } from "./splash";

export type CapabilityName =
  | "traps"
  | "field_structure"
  | "spraying"
  | "procurement"
  | "finances"
  | "schedule"
  | "personnel"
  | "biologicals";

export interface SiteCapabilities {
  /** Canonical names of the enabled crops. */
  crops: string[];
  /** Route slugs of the enabled crops (`rose`, `passion-fruit`). */
  crop_slugs: string[];
  features: Partial<Record<CapabilityName, boolean>>;
}

export interface ScpBootstrap {
  user: string;
  full_name: string;
  user_image: string;
  site_name: string;
  roles: string[];
  /** Slugs of the crops planned greenhouse -> bed (their farms hold Greenhouse
   *  warehouses); every other crop is planned by block. `null` when the page
   *  shell predates the field. */
  bed_crops: string[] | null;
  /** Slugs of the crops with traps on their farms (Traps page listed only for these);
   *  `null` when the page shell predates the field. */
  trap_crops: string[] | null;
  /** What this site runs, from Scouting and Crop Protection Settings > Site. `null` when
   *  the page shell predates it: the app then behaves as before (everything on). */
  capabilities: SiteCapabilities | null;
  /** Biologicals: `setup` = predators are linked to an Item Group and a predator item exists;
   *  `crop_slugs` = crops with population (a request, duty, release or predator count on
   *  their farms). `null` when the page shell predates it: the pages then stay listed. */
  biologicals: { setup: boolean; crop_slugs: string[] } | null;
  /** The user's ERP desk theme: Light, Dark or Automatic. */
  desk_theme: "Light" | "Dark" | "Automatic";
}

declare global {
  interface Window {
    SCP?: {
      csrf_token?: string;
      bootstrap?: Partial<ScpBootstrap> & Record<string, unknown>;
    };
    csrf_token?: string;
  }
}

export class FrappeError extends Error {
  status: number;
  payload: unknown;
  constructor(message: string, status: number, payload?: unknown) {
    super(message);
    this.status = status;
    this.payload = payload;
  }

  /** A stale page: the CSRF token inlined into the HTML shell no longer matches
   *  the session, or the session has gone.
   *
   *  Every `call()` is a POST carrying that token, so once it goes stale EVERY
   *  data request 403s while the shell itself (a GET) still renders. Callers
   *  that swallow errors into an empty value then show "nothing here" when the
   *  truth is "we could not ask" — the fix is a reload, and the user has to be
   *  told that rather than shown an empty page. */
  get isStaleSession(): boolean {
    if (this.status !== 403 && this.status !== 401) return false;
    const m = `${this.message}`.toLowerCase();
    return (
      m.includes("csrf") ||
      m.includes("session") ||
      m.includes("not permitted") ||
      this.status === 401
    );
  }
}

/** True when a thrown value is a Frappe error caused by a stale page/session. */
export function isStaleSession(e: unknown): boolean {
  return e instanceof FrappeError && e.isStaleSession;
}

function csrf(): string {
  return (
    window.SCP?.csrf_token ||
    window.csrf_token ||
    ""
  );
}

function parseCapabilities(raw: unknown): SiteCapabilities | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return {
    crops: Array.isArray(r.crops) ? (r.crops as string[]) : [],
    crop_slugs: Array.isArray(r.crop_slugs) ? (r.crop_slugs as string[]) : [],
    features:
      r.features && typeof r.features === "object"
        ? (r.features as SiteCapabilities["features"])
        : {},
  };
}

function parseBiologicals(raw: unknown): ScpBootstrap["biologicals"] {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return {
    setup: r.setup === true,
    crop_slugs: Array.isArray(r.crop_slugs) ? (r.crop_slugs as string[]) : [],
  };
}

export function bootstrap(): ScpBootstrap {
  const raw = window.SCP?.bootstrap || {};
  return {
    user: typeof raw.user === "string" ? raw.user : "",
    full_name: typeof raw.full_name === "string" ? raw.full_name : "",
    user_image: typeof raw.user_image === "string" ? raw.user_image : "",
    site_name: typeof raw.site_name === "string" ? raw.site_name : "",
    roles: Array.isArray(raw.roles) ? (raw.roles as string[]) : [],
    bed_crops: Array.isArray(raw.bed_crops) ? (raw.bed_crops as string[]) : null,
    trap_crops: Array.isArray(raw.trap_crops) ? (raw.trap_crops as string[]) : null,
    capabilities: parseCapabilities(raw.capabilities),
    biologicals: parseBiologicals(raw.biologicals),
    desk_theme: raw.desk_theme === "Dark" || raw.desk_theme === "Automatic" ? raw.desk_theme : "Light",
  };
}

/** Is this crop planned greenhouse -> bed (roses) rather than by block? Decided by
 *  the warehouse types of the crop's farms, sent with the page. An older page shell
 *  without the list keeps the former rule: roses only. */
export function usesBedLayout(cropSlug: string): boolean {
  const beds = bootstrap().bed_crops;
  return beds ? beds.includes(cropSlug) : cropSlug === "rose";
}

/** Does this crop have traps on any of its farms? (Its Traps page is listed only then.)
 *  A page shell without the list (older server) keeps every crop's Traps page. */
export function hasTraps(cropSlug: string): boolean {
  if (!hasCapability("traps")) return false;
  const traps = bootstrap().trap_crops;
  return traps ? traps.includes(cropSlug) : true;
}

/** Are predators set up on this site (an Item Group linked, a predator item)? Gates the
 *  Biologicals page. An older page shell without the answer keeps it listed. */
export function biologicalsSetUp(): boolean {
  if (!hasCapability("biologicals")) return false;
  const b = bootstrap().biologicals;
  return b ? b.setup : true;
}

/** Does this crop have biological population (releases, requests, duties or predator counts
 *  on its farms, whether the places are beds, trees or hexas)? Gates Biological Applicators. */
export function hasBiologicalPopulation(cropSlug: string): boolean {
  if (!biologicalsSetUp()) return false;
  const b = bootstrap().biologicals;
  return b ? b.crop_slugs.includes(cropSlug) : true;
}

/** Is this capability on for the site? Unknown or unsent reads on: an older page shell
 *  keeps every area, and the server still refuses what is off. */
export function hasCapability(cap: CapabilityName): boolean {
  return bootstrap().capabilities?.features[cap] !== false;
}

/** Does this site run the crop (route slug)? Company gating narrows per user on top. */
export function cropEnabled(cropSlug: string): boolean {
  const caps = bootstrap().capabilities;
  if (!caps || caps.crop_slugs.length === 0) return true;
  return caps.crop_slugs.includes(cropSlug);
}

/**
 * Every endpoint in the app goes through here, which is what lets the opening
 * cover know whether anything is still outstanding without a single page having
 * to report it. See lib/splash.
 */
export async function call<T = unknown>(
  method: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  requestStarted();
  try {
    return await request<T>(method, args);
  } finally {
    // `finally`, not a call after the await: a throwing request must still
    // decrement, or one failed endpoint holds the cover until the cap.
    requestFinished();
  }
}

async function request<T>(
  method: string,
  args: Record<string, unknown>,
): Promise<T> {
  const fetchStart = performance.now();
  const res = await fetch(`/api/method/${method}`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Frappe-CSRF-Token": csrf(),
      "X-Requested-With": "XMLHttpRequest",
    },
    body: JSON.stringify(args),
  });

  let body: unknown = null;
  const text = await res.text();
  const fetchMs = performance.now() - fetchStart;

  const parseStart = performance.now();
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  const parseMs = performance.now() - parseStart;

  recordCall(method, res.url, text, fetchStart, fetchMs, parseMs);

  if (!res.ok) {
    const msg =
      (body && typeof body === "object" && "exception" in body
        ? String((body as Record<string, unknown>).exception)
        : null) ||
      (body && typeof body === "object" && "message" in body
        ? String((body as Record<string, unknown>).message)
        : null) ||
      res.statusText ||
      "Request failed";
    throw new FrappeError(msg, res.status, body);
  }

  if (body && typeof body === "object" && "message" in body) {
    return (body as { message: T }).message;
  }
  return body as T;
}
