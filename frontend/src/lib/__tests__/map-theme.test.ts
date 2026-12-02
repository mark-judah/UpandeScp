import { describe, expect, it } from "vitest";
import { darkenColor, mapColors, parseColor, rgbToHsl } from "../map-theme";

const lightness = (c: string) => {
  const p = parseColor(c)!;
  return rgbToHsl(p[0], p[1], p[2])[2];
};

describe("map theme colour maths", () => {
  it("parses hex, rgb and hsl", () => {
    expect(parseColor("#fff")).toEqual([255, 255, 255, 1]);
    expect(parseColor("rgba(10, 20, 30, 0.5)")).toEqual([10, 20, 30, 0.5]);
    const h = parseColor("hsl(47, 26%, 88%)")!;
    expect(h[0]).toBeGreaterThan(220);
    expect(parseColor("not-a-colour")).toBeNull();
  });

  it("sinks light land and water into a charcoal band", () => {
    expect(lightness(darkenColor("hsl(47,26%,88%)", "ground"))).toBeLessThan(0.16);
    expect(lightness(darkenColor("hsl(205,56%,73%)", "ground"))).toBeLessThan(0.2);
  });

  it("lifts roads above the land and keeps text readable but dim", () => {
    const land = lightness(darkenColor("#efeae0", "ground"));
    expect(lightness(darkenColor("#ffffff", "road"))).toBeGreaterThan(land + 0.15);
    const text = lightness(darkenColor("#333333", "text"));
    expect(text).toBeGreaterThan(0.5);
    expect(text).toBeLessThan(0.75);
  });

  it("keeps alpha and recolours inside expressions, leaving literals and names alone", () => {
    expect(parseColor(darkenColor("rgba(255,255,255,0.4)", "ground"))![3]).toBe(0.4);
    const expr = ["interpolate", ["linear"], ["zoom"], 5, "#ffffff", 10, "#000000"];
    const out = mapColors(expr, (c) => darkenColor(c, "ground")) as unknown[];
    expect(out[0]).toBe("interpolate");
    expect(out[3]).toBe(5);
    expect(String(out[4])).toMatch(/^rgba\(/);
    expect(mapColors(["literal", ["#fff"]], () => "x")).toEqual(["literal", ["#fff"]]);
    expect(mapColors({ stops: [[1, "#fff"]] }, () => "x")).toEqual({ stops: [[1, "x"]] });
  });
});
