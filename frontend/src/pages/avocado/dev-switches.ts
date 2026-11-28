/** Dev switches of the hexa 3D map: scouted area, pins (with the string between them), moving marker.
 *  Remembered per viewer; every storage access is guarded. ``triads`` is the internal name of the
 *  "Scouted area" switch; the old ``pulse`` key is read as ``mover``. */
export type DevSwitches = { triads: boolean; pins: boolean; mover: boolean };

const KEY = "scp.hexa3d.dev";
export const DEV_DEFAULTS: DevSwitches = { triads: true, pins: false, mover: false };

export function loadDevSwitches(): DevSwitches {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) || "null");
    if (raw && typeof raw === "object") {
      const mover = typeof raw.mover === "boolean" ? raw.mover : typeof raw.pulse === "boolean" ? raw.pulse : DEV_DEFAULTS.mover;
      return {
        triads: typeof raw.triads === "boolean" ? raw.triads : DEV_DEFAULTS.triads,
        pins: typeof raw.pins === "boolean" ? raw.pins : DEV_DEFAULTS.pins,
        mover,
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
