import { describe, expect, it } from "vitest";
import { STANDARD_SCOUTING_VIEWS, canOpenView, navForCrop } from "@/components/AppSidebar";
import { placeWording } from "@/pages/trends/aggregate";
import type { View } from "@/lib/router";

const viewsOf = (crop: string): View[] =>
  navForCrop(crop).flatMap((s) => s.items.flatMap((i) => (i.kind === "view" ? [i.view] : [])));

describe("standard pages in every crop's nav", () => {
  // rose = zones/beds, avocado = trees, coffee = triads, "tea" = a crop with no bespoke nav.
  for (const crop of ["rose", "avocado", "coffee", "tea"]) {
    it(`${crop} carries every standard scouting page`, () => {
      const views = viewsOf(crop);
      for (const v of STANDARD_SCOUTING_VIEWS) expect(views).toContain(v);
    });

    it(`${crop} lets a General Manager open each standard page`, () => {
      for (const v of STANDARD_SCOUTING_VIEWS) {
        expect(canOpenView(v, crop, ["SCP General Manager"])).toBe(true);
      }
    });

    it(`${crop} keeps Settings as the last section`, () => {
      const nav = navForCrop(crop);
      expect(nav[nav.length - 1].label).toBe("Settings");
    });
  }

  it("lists the pages once per rail", () => {
    // Stores is the store keeper's whole rail and every other section hides from
    // them, so a page may appear once in Stores and once in the rest (Procurement).
    const viewsIn = (crop: string, stores: boolean): View[] =>
      navForCrop(crop)
        .filter((s) => (s.label === "Stores") === stores)
        .flatMap((s) => s.items.flatMap((i) => (i.kind === "view" ? [i.view] : [])));
    for (const crop of ["rose", "avocado", "coffee", "tea"]) {
      for (const stores of [true, false]) {
        const views = viewsIn(crop, stores);
        expect(new Set(views).size).toBe(views.length);
      }
    }
  });

  it("lists Scouting evaluation in Personnel for every crop", () => {
    for (const crop of ["rose", "avocado", "coffee", "tea"]) {
      const personnel = navForCrop(crop).find((s) => s.label === "Personnel");
      const labels = personnel?.items.map((i) => (i.kind === "view" ? i.view : "")) ?? [];
      expect(labels).toContain("scouting-evaluation");
      expect(labels.indexOf("scouting-evaluation")).toBeGreaterThan(labels.indexOf("scouts"));
    }
  });

  it("keeps the rose extras on top of the standard set", () => {
    expect(viewsOf("rose")).toEqual(expect.arrayContaining(["spraying", "dew-point"]));
    expect(viewsOf("coffee")).not.toContain("spraying");
  });
});

describe("Trends wording follows the mapping pattern", () => {
  it("names the station above the scouting unit", () => {
    expect(placeWording("zone").stations).toBe("greenhouses");
    expect(placeWording("tree").stations).toBe("blocks");
    expect(placeWording("triad").stations).toBe("blocks");
    expect(placeWording(undefined).stations).toBe("places");
  });
});

describe("Traps is listed only for crops with traps", () => {
  const views = (crop: string) =>
    navForCrop(crop).flatMap((s) => s.items).filter((i) => i.kind === "view").map((i) => (i as { view: View }).view);
  const withShell = (trap_crops: string[] | undefined, fn: () => void) => {
    const w = window as unknown as { SCP?: { bootstrap?: Record<string, unknown> } };
    const prev = w.SCP;
    w.SCP = { ...(prev || {}), bootstrap: { ...(prev?.bootstrap || {}), trap_crops } };
    try {
      fn();
    } finally {
      w.SCP = prev;
    }
  };

  it("drops Traps from the menu of a crop whose farms have none", () => {
    withShell(["rose", "avocado"], () => {
      expect(views("coffee")).not.toContain("traps");
      expect(views("avocado")).toContain("traps");
      expect(views("rose")).toContain("traps");
    });
  });

  it("lists Traps for every crop when the page shell has no trap list", () => {
    withShell(undefined, () => expect(views("coffee")).toContain("traps"));
  });
});
