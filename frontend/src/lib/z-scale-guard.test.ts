import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** Every layer that must clear a map uses the --z-* scale from index.css. A raw number (z-50,
 *  z-[1000]) let map cards and buttons paint over dialogs on the map pages. */
const SRC = resolve(__dirname, "..");
const RAW = /(?<![\w-])z-(?:30|40|50|\[\d{2,}\])(?![\w\]-])/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "__tests__" || n === "node_modules" ? [] : files(p);
    return /\.(tsx|ts)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}

const tokens = (css: string) =>
  Object.fromEntries([...css.matchAll(/--z-([a-z-]+):\s*(\d+)/g)].map((m) => [m[1], Number(m[2])]));

describe("z-index scale guard", () => {
  it("no component uses a raw high z-index (comments aside)", () => {
    const hits: string[] = [];
    for (const f of files(SRC)) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      for (const m of code.matchAll(RAW)) hits.push(`${relative(SRC, f)}: ${m[0]}`);
    }
    expect(hits).toEqual([]);
  });

  it("dialogs, popovers, tooltips and toasts sit above every map tier", () => {
    const z = tokens(readFileSync(join(SRC, "index.css"), "utf8"));
    const mapTop = Math.max(z["map-layer"], z["map-panel"], z["map-control"]);
    for (const k of ["dialog", "popover", "tooltip", "toast"]) expect(z[k]).toBeGreaterThan(mapTop);
    expect(z.popover).toBeGreaterThan(z.dialog);
  });

  it("the dialog uses the dialog layer", () => {
    expect(readFileSync(join(SRC, "components/ui/dialog.tsx"), "utf8")).toContain("z-[var(--z-dialog)]");
  });
});
