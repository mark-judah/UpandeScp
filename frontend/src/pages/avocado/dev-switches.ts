/** Dev switches of the hexa 3D map: scouted area, pins (with the string between them), moving marker.
 *  Remembered per viewer; every storage access is guarded. ``triads`` is the internal name of the
 *  "Scouted area" switch; the old ``pulse`` key is read as ``mover``. */
export type DevSwitches = {
  triads: boolean;
  pins: boolean;
  mover: boolean;
  /** MapLibre's own 3D terrain, plain (a test of what it costs) — off by default */
  terrain: boolean;
  /** our block surface (hexas, scouted colours) */
  ground: boolean;
};

// v2: pins became the default (the scouted area is flat now); older saved choices are not carried over
const KEY = "scp.hexa3d.dev.v2";
export const DEV_DEFAULTS: DevSwitches = { triads: true, pins: true, mover: false, terrain: false, ground: true };

export function loadDevSwitches(): DevSwitches {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) || "null");
    if (raw && typeof raw === "object") {
      const mover = typeof raw.mover === "boolean" ? raw.mover : typeof raw.pulse === "boolean" ? raw.pulse : DEV_DEFAULTS.mover;
      return {
        triads: typeof raw.triads === "boolean" ? raw.triads : DEV_DEFAULTS.triads,
        pins: typeof raw.pins === "boolean" ? raw.pins : DEV_DEFAULTS.pins,
        mover,
        terrain: typeof raw.terrain === "boolean" ? raw.terrain : DEV_DEFAULTS.terrain,
        ground: typeof raw.ground === "boolean" ? raw.ground : DEV_DEFAULTS.ground,
      };
    }
  } catch {
    /* no storage */
  }
  return { ...DEV_DEFAULTS };
}

export function saveDevSwitches(v: DevSwitches) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* no storage */
  }
}

/** Coverage radius choices (metres) for the "Coverage" pill: 0 lights only the triad a scout stood
 *  on; a radius also credits the triads around each station (drawn and in "Area visited"). */
export const COVER_RADII = [0, 5, 7.5, 10] as const;
const RADIUS_KEY = "scp.hexa3d.coverRadius";

export function loadCoverRadius(): number {
  try {
    const v = Number(window.localStorage.getItem(RADIUS_KEY));
    if ((COVER_RADII as readonly number[]).includes(v)) return v;
  } catch {
    /* no storage */
  }
  return 0;
}

export function saveCoverRadius(v: number) {
  try {
    window.localStorage.setItem(RADIUS_KEY, String(v));
  } catch {
    /* no storage */
  }
}
