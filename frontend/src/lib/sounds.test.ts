import { beforeEach, describe, expect, it, vi } from "vitest";
import { _resetSoundBurst, playSound, setSoundPrefs, toastSound } from "./sounds";

const played: number[] = [];
beforeEach(() => {
  played.length = 0;
  window.localStorage.clear();
  _resetSoundBurst();
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
  vi.stubGlobal(
    "Audio",
    class {
      volume = 1;
      play() {
        played.push(this.volume);
        return Promise.resolve();
      }
    },
  );
});

describe("toast sounds", () => {
  it("maps toast kinds, with none for loading", () => {
    expect(toastSound("ok")).toBe("success");
    expect(toastSound("err")).toBe("error");
    expect(toastSound("loading")).toBeNull();
  });

  it("plays once per burst but never swallows a more serious sound", () => {
    playSound("success");
    playSound("success");
    playSound("info");
    expect(played).toHaveLength(1);
    playSound("error");
    expect(played).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    playSound("success");
    expect(played).toHaveLength(3);
  });

  it("is quiet by default and silent when switched off", () => {
    playSound("info");
    expect(played[0]).toBeLessThanOrEqual(0.35);
    vi.advanceTimersByTime(1000);
    setSoundPrefs({ on: false });
    playSound("error");
    expect(played).toHaveLength(1);
  });
});
