import { afterEach, describe, expect, it } from "vitest";
import {
  __setCropGroups,
  canonicalGroupRoute,
  navCropFor,
  parseCropsParam,
  resolveScope,
  supportsMultiCrop,
  cropBlockReason,
  groupBlockReason,
  unitBlockReason,
  type CropGroup,
  type SettingsCrop,
} from "./crop-groups";
import { __setCropProfiles, type CropProfile } from "./crop-profile";
import { routeCrop, routeHash } from "./router";

const profile = (crop: string, unit: string, block_grown = true): CropProfile => ({
  crop,
  label: crop,
  slug: crop.toLowerCase().replace(/\s+/g, "-"),
  station_type: block_grown ? "Block" : "Greenhouse",
  block_grown,
  level_labels: [],
  primary_unit: unit,
});

const group = (group_name: string, crops: string[], extra: Partial<CropGroup> = {}): CropGroup => ({
  name: group_name,
  group_name,
  slug: group_name.toLowerCase().replace(/\s+/g, "-"),
  enabled: 1,
  sort_order: 0,
  source: "Manual",
  source_name: "",
  crops,
  ...extra,
});

const PIVOTS = group("Pivots", ["Onion", "Potato", "Passion Fruit"]);
const GROUPS = [group("Phases", ["Avocado"]), PIVOTS];

describe("crop group routes", () => {
  afterEach(() => {
    __setCropProfiles(null);
    __setCropGroups(null);
    window.location.hash = "";
  });

  it("a crop segment stays a crop; with no groups nothing changes", () => {
    expect(resolveScope("onion", [], "dashboard", [])).toEqual({ kind: "crop", crop: "onion" });
    expect(canonicalGroupRoute("onion", [])).toBeNull();
  });

  it("the dashboard shows every crop of the group by default, or the selection", () => {
    const all = resolveScope("pivots", [], "dashboard", GROUPS);
    expect(all.kind).toBe("group");
    if (all.kind !== "group") return;
    expect(all.multi).toBe(true);
    expect(all.all).toBe(true);
    expect(all.selected).toEqual(["onion", "potato", "passion-fruit"]);
    const two = resolveScope("pivots", ["potato", "onion", "rose"], "dashboard", GROUPS);
    if (two.kind !== "group") throw new Error("group");
    // group order, unknown slugs dropped
    expect(two.selected).toEqual(["onion", "potato"]);
    expect(two.all).toBe(false);
  });

  it("Trends and Traps show the group's crops together, like the dashboard", () => {
    for (const view of ["trends", "traps"] as const) {
      expect(supportsMultiCrop(view)).toBe(true);
      const s = resolveScope("pivots", [], view, GROUPS);
      if (s.kind !== "group") throw new Error("group");
      expect(s.multi).toBe(true);
      expect(s.selected).toEqual(["onion", "potato", "passion-fruit"]);
    }
  });

  it("a page that is not multi-crop yet shows one crop, the first by default", () => {
    expect(supportsMultiCrop("observations")).toBe(false);
    const s = resolveScope("pivots", [], "observations", GROUPS);
    if (s.kind !== "group") throw new Error("group");
    expect(s.multi).toBe(false);
    expect(s.selected).toEqual(["onion"]);
    expect(s.navCrop).toBe("onion");
    const picked = resolveScope("pivots", ["potato", "onion"], "observations", GROUPS);
    if (picked.kind !== "group") throw new Error("group");
    expect(picked.selected).toEqual(["potato"]);
    expect(picked.navCrop).toBe("potato");
  });

  it("the group nav follows the first crop with a known unit", () => {
    __setCropProfiles([profile("Onion", ""), profile("Potato", "Triad")]);
    const s = resolveScope("pivots", [], "dashboard", GROUPS);
    if (s.kind !== "group") throw new Error("group");
    expect(s.navCrop).toBe("potato");
    expect(navCropFor([])).toBe("");
  });

  it("an old crop link moves onto its group with that crop selected", () => {
    expect(canonicalGroupRoute("potato", GROUPS)).toEqual({ group: "pivots", crops: ["potato"] });
    expect(canonicalGroupRoute("pivots", GROUPS)).toBeNull();
    expect(canonicalGroupRoute("rose", GROUPS)).toBeNull();
  });

  it("a group named like a crop wins its address", () => {
    const groups = [group("Onion", ["Onion", "Potato"])];
    expect(resolveScope("onion", [], "dashboard", groups).kind).toBe("group");
    expect(canonicalGroupRoute("onion", groups)).toBeNull();
  });

  it("the selection rides in the hash", () => {
    expect(routeHash({ crop: "pivots", view: "dashboard", crops: ["onion", "potato"] })).toBe(
      "#/pivots/dashboard?crops=onion,potato",
    );
    expect(routeHash({ crop: "pivots", view: "dashboard", crops: [] })).toBe("#/pivots/dashboard");
    expect(parseCropsParam("#/pivots/dashboard?tab=pests&crops=Onion,,potato")).toEqual(["onion", "potato"]);
  });

  it("routeCrop reads a group route as the crop it shows", () => {
    __setCropGroups(GROUPS);
    window.location.hash = "#/pivots/observations?crops=potato";
    expect(routeCrop()).toBe("Potato");
    window.location.hash = "#/rose/dashboard";
    expect(routeCrop()).toBe("Rose");
  });
});

describe("one scouting unit per group", () => {
  const c = (crop: string, unit: string): SettingsCrop => ({
    crop,
    label: crop,
    slug: crop.toLowerCase(),
    primary_unit: unit,
    block_grown: unit !== "Zone",
    production_field_crop: "",
  });

  it("a crop on another unit is refused, saying why", () => {
    const reason = unitBlockReason(c("Rose", "Zone"), [c("Onion", "Triad")]);
    expect(reason).toContain("Rose is scouted by zone");
    expect(reason).toContain("scouted by triad");
  });

  it("same unit, unknown unit, or a group with no known unit yet are allowed", () => {
    expect(unitBlockReason(c("Potato", "Triad"), [c("Onion", "Triad")])).toBeNull();
    expect(unitBlockReason(c("New", ""), [c("Onion", "Triad")])).toBeNull();
    expect(unitBlockReason(c("Rose", "Zone"), [c("New", "")])).toBeNull();
    expect(unitBlockReason(c("Rose", "Zone"), [])).toBeNull();
  });
});

describe("one group per crop", () => {
  const c = (crop: string, group = "", unit = "Triad"): SettingsCrop => ({
    crop,
    label: crop,
    slug: crop.toLowerCase(),
    primary_unit: unit,
    block_grown: true,
    production_field_crop: "",
    group,
  });

  it("a crop another group holds is refused, naming that group", () => {
    const reason = groupBlockReason(c("Onion", "Pivots"), "Veg", []);
    expect(reason).toContain("Onion is already in Pivots");
    expect(reason).toContain("only one group");
    expect(groupBlockReason(c("Onion", "Pivots"), null, [])).toContain("Pivots");
  });

  it("its own group, no group, or a crop already picked stay open", () => {
    expect(groupBlockReason(c("Onion", "Pivots"), "Pivots", [])).toBeNull();
    expect(groupBlockReason(c("Onion"), "Veg", [])).toBeNull();
    expect(groupBlockReason(c("Onion", "Pivots"), "Veg", ["Onion"])).toBeNull();
  });

  it("the group rule is checked before the unit rule", () => {
    expect(cropBlockReason(c("Rose", "Roses", "Zone"), [c("Onion")], "Veg")).toContain("already in Roses");
    expect(cropBlockReason(c("Rose", "", "Zone"), [c("Onion")], "Veg")).toContain("scouted by zone");
  });
});
