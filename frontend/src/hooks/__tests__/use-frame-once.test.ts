import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import L from "leaflet";
import { useFrameOnce } from "@/hooks/use-map-settings";

const SETTINGS = { lat: 1.02, lon: 35.0, default_zoom: 16, farms: { Lokitela: { lat: 1.02, lon: 35.0, zoom: 17 } } };

function fakeMap() {
  return { fitBounds: vi.fn(), setView: vi.fn(), flyTo: vi.fn() } as unknown as L.Map & {
    fitBounds: ReturnType<typeof vi.fn>;
    setView: ReturnType<typeof vi.fn>;
  };
}
const data = () => L.latLngBounds([[0.5, 34.5], [0.6, 34.6]]);
const empty = () => L.latLngBounds([]);

describe("useFrameOnce", () => {
  it("fits a view once; redraws for the same view leave the map alone", () => {
    const m = fakeMap();
    const { result } = renderHook(() => useFrameOnce());
    for (let i = 0; i < 5; i++) result.current(m, data(), "A|ALL|d1|d2", SETTINGS, null);
    expect(m.fitBounds).toHaveBeenCalledTimes(1);
    expect(m.setView).not.toHaveBeenCalled();
  });

  it("never throws the operator back to the default farm once the data is framed", () => {
    const m = fakeMap();
    const { result } = renderHook(() => useFrameOnce());
    result.current(m, data(), "k", SETTINGS, null);
    result.current(m, empty(), "k", SETTINGS, null); // a redraw with nothing to fit
    expect(m.setView).not.toHaveBeenCalled();
  });

  it("falls back to the farm once with no data, then fits the data when it arrives", () => {
    const m = fakeMap();
    const { result } = renderHook(() => useFrameOnce());
    result.current(m, empty(), "k", SETTINGS, "Lokitela");
    result.current(m, empty(), "k", SETTINGS, "Lokitela");
    expect(m.setView).toHaveBeenCalledTimes(1);
    result.current(m, data(), "k", SETTINGS, "Lokitela");
    result.current(m, data(), "k", SETTINGS, "Lokitela");
    expect(m.fitBounds).toHaveBeenCalledTimes(1);
  });

  it("waits for the whole view before framing, and frames again for a new view", () => {
    const m = fakeMap();
    const { result } = renderHook(() => useFrameOnce());
    result.current(m, data(), "k1", SETTINGS, null, { settled: false });
    expect(m.fitBounds).not.toHaveBeenCalled();
    result.current(m, data(), "k1", SETTINGS, null, { settled: true });
    result.current(m, data(), "k2", SETTINGS, null);
    expect(m.fitBounds).toHaveBeenCalledTimes(2);
  });
});
