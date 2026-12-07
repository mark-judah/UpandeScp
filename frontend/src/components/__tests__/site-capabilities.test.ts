/**
 * What a site runs is configuration (Settings > Site), and the app honours it:
 * a switched-off area or crop is not in the rail (hidden, not greyed) and its
 * route refuses, whoever the user is.
 */
import { afterEach, describe, expect, it } from "vitest";

import { canOpenView, navForCrop } from "../AppSidebar";
import { cropEnabled, hasCapability, hasTraps, type SiteCapabilities } from "@/lib/frappe";

const GM = "SCP General Manager";

function site(caps: Partial<SiteCapabilities> | null, extra: Record<string, unknown> = {}) {
  window.SCP = {
    bootstrap: {
      roles: [GM, "System Manager"],
      ...(caps
        ? {
            capabilities: {
              crops: [],
              crop_slugs: [],
              features: {},
              ...caps,
            },
          }
        : {}),
      ...extra,
    },
  } as typeof window.SCP;
}

const views = (crop: string) =>
  navForCrop(crop).flatMap((s) => s.items.flatMap((i) => (i.kind === "view" ? [i.view] : [])));

afterEach(() => {
  window.SCP = undefined;
});

describe("site capabilities", () => {
  it("an older page shell (no capabilities) behaves as before: everything on", () => {
    site(null);
    expect(hasCapability("finances")).toBe(true);
    expect(cropEnabled("coffee")).toBe(true);
    expect(canOpenView("finances", "rose", [GM])).toBe(true);
    expect(views("rose")).toContain("finances");
  });

  it("an unset feature reads on, an explicit false reads off", () => {
    site({ features: { finances: false } });
    expect(hasCapability("finances")).toBe(false);
    expect(hasCapability("procurement")).toBe(true);
  });

  it("a switched-off area leaves the rail and refuses the route", () => {
    site({ features: { finances: false, procurement: false } });
    for (const crop of ["rose", "avocado", "coffee"]) {
      expect(views(crop)).not.toContain("finances");
      expect(canOpenView("finances", crop, [GM])).toBe(false);
    }
    expect(views("rose")).not.toContain("procurement");
    expect(canOpenView("procurement", "rose", [GM])).toBe(false);
    // the rest stays
    expect(views("rose")).toContain("approvals");
    expect(canOpenView("approvals", "rose", [GM])).toBe(true);
  });

  it("spraying off hides application plans and approvals everywhere", () => {
    site({ features: { spraying: false } });
    expect(views("rose")).not.toContain("application-plan");
    expect(views("avocado")).not.toContain("approvals");
    expect(canOpenView("application-plan", "avocado", [GM])).toBe(false);
  });

  it("traps off hides the page even where the crop has traps", () => {
    site({ features: { traps: false } }, { trap_crops: ["rose"] });
    expect(hasTraps("rose")).toBe(false);
    expect(views("rose")).not.toContain("traps");
    expect(canOpenView("traps", "rose", [GM])).toBe(false);
  });

  it("traps on still needs the crop to have one (intersection with trap_crops)", () => {
    site({ features: { traps: true } }, { trap_crops: ["rose"] });
    expect(views("rose")).toContain("traps");
    expect(views("coffee")).not.toContain("traps");
  });

  it("a crop the site does not run has no rail and no routes", () => {
    site({ crops: ["Rose"], crop_slugs: ["rose"] });
    expect(cropEnabled("rose")).toBe(true);
    expect(cropEnabled("avocado")).toBe(false);
    expect(navForCrop("avocado")).toEqual([]);
    expect(canOpenView("dashboard", "avocado", [GM])).toBe(false);
    expect(canOpenView("dashboard", "rose", [GM])).toBe(true);
  });

  it("an empty crop list means every crop", () => {
    site({ crops: [], crop_slugs: [] });
    expect(cropEnabled("passion-fruit")).toBe(true);
  });

  it("roles still narrow on top of the site", () => {
    site({ features: {} });
    expect(canOpenView("finances", "rose", [])).toBe(false);
  });
});
