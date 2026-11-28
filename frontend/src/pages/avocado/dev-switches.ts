/** Dev switches of the hexa 3D map: raised triads, pins (with the string between them), pulse.
 *  Remembered per viewer; every storage access is guarded. */
export type DevSwitches = { triads: boolean; pins: boolean; pulse: boolean };

const KEY = "scp.hexa3d.dev";
export const DEV_DEFAULTS: DevSwitches = { triads: true, pins: false, pulse: false };

export function loadDevSwitches(): DevSwitches {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) || "null");
    if (raw && typeof raw === "object")
      return {
        triads: typeof raw.triads === "boolean" ? raw.triads : DEV_DEFAULTS.triads,
        pins: typeof raw.pins === "boolean" ? raw.pins : DEV_DEFAULTS.pins,
        pulse: typeof raw.pulse === "boolean" ? raw.pulse : DEV_DEFAULTS.pulse,
      };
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
