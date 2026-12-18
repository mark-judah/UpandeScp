/**
 * Route-level access, not just link-level.
 *
 * The sidebar hid Approvals from anyone without an approver role, but typing
 * `#/rose/approvals` into the address bar still rendered the page — it merely
 * looked empty because the server refused the data. `canOpenView` reads the
 * same nav definition the sidebar does, so App.tsx can gate the route without
 * a second copy of the rule that drifts from the first.
 */
import { describe, expect, it } from "vitest";

import { canOpenView } from "../AppSidebar";

const APPROVER = "SCP Spray Plan Approver";
const GM = "SCP General Manager";
const CREATOR = "SCP Spray Plan Creator";
const STORE_KEEPER = "SCP Chemical Store Keeper";

describe("canOpenView", () => {
  it("opens finances to a general manager on every crop, and to nobody else", () => {
    for (const crop of ["rose", "avocado", "coffee", "passion-fruit"]) {
      expect(canOpenView("finances", crop, [GM])).toBe(true);
      expect(canOpenView("finances", crop, ["System Manager"])).toBe(true);
      expect(canOpenView("finances", crop, [CREATOR, APPROVER])).toBe(false);
      expect(canOpenView("finances", crop, [])).toBe(false);
    }
  });

  it("denies approvals to a creator — the reported hole", () => {
    expect(canOpenView("approvals", "rose", [CREATOR])).toBe(false);
  });

  it("denies approvals to someone with no roles at all", () => {
    expect(canOpenView("approvals", "rose", [])).toBe(false);
  });

  it("allows approvals to an approver", () => {
    expect(canOpenView("approvals", "rose", [APPROVER])).toBe(true);
  });

  it("allows approvals to a general manager", () => {
    expect(canOpenView("approvals", "rose", [GM])).toBe(true);
  });

  it("allows an unrestricted view to anyone", () => {
    expect(canOpenView("historical", "rose", [])).toBe(true);
  });

  it("holds across crops that expose the same view", () => {
    for (const crop of ["rose", "avocado", "coffee"]) {
      expect(canOpenView("approvals", crop, [CREATOR])).toBe(false);
      expect(canOpenView("approvals", crop, [APPROVER])).toBe(true);
    }
  });

  it("a store keeper is locked out of the sections hidden from them", () => {
    // Store-Keeper-exclusive lockdown: holding ONLY that role trims the
    // sidebar to its two pages, and the router must agree.
    expect(canOpenView("approvals", "rose", [STORE_KEEPER])).toBe(false);
  });

  it("but a store keeper who is also a GM keeps full access", () => {
    expect(canOpenView("approvals", "rose", [STORE_KEEPER, GM])).toBe(true);
  });

  it("an unknown view is not denied", () => {
    // Plenty of routes are reached by drill-down rather than a sidebar link;
    // defaulting those to denied would break navigation whenever a page is
    // added without a nav entry.
    expect(canOpenView("settings" as never, "rose", [GM])).toBe(true);
  });
});

describe("canOpenView — Personnel", () => {
  it("routes match the sidebar roles", () => {
    expect(canOpenView("teams", "rose", ["SCP Spray Plan Creator"])).toBe(true);
    expect(canOpenView("sprayers", "avocado", ["SCP Spray Supervisor"])).toBe(true);
    expect(canOpenView("supervisors", "rose", ["SCP Spray Supervisor"])).toBe(true);
    expect(canOpenView("supervisors", "rose", ["SCP Scouting User"])).toBe(false);
    expect(canOpenView("scouts", "rose", ["SCP Scouting User"])).toBe(true);
    expect(canOpenView("scouts", "rose", ["SCP Spray Plan Creator"])).toBe(false);
    expect(canOpenView("teams", "rose", ["SCP Scouting User"])).toBe(false);
    expect(canOpenView("coverage", "rose", [])).toBe(true);
  });

  it("Scouting evaluation is for the evaluator and the General Manager only", () => {
    expect(canOpenView("scouting-evaluation", "rose", ["SCP Scouting Evaluator"])).toBe(true);
    expect(canOpenView("scouting-evaluation", "avocado", ["SCP General Manager"])).toBe(true);
    expect(canOpenView("scouting-evaluation", "rose", ["SCP Scouting User"])).toBe(false);
    expect(canOpenView("scouting-evaluation", "rose", ["SCP Spray Plan Creator"])).toBe(false);
  });
});

describe("canOpenView — Re-entry", () => {
  it("is open to production and the spray roles on every crop, and to nobody else", () => {
    for (const crop of ["rose", "avocado", "coffee", "passion-fruit"]) {
      expect(canOpenView("reentry", crop, ["SCP Production Supervisor"])).toBe(true);
      expect(canOpenView("reentry", crop, ["SCP Spray Supervisor"])).toBe(true);
      expect(canOpenView("reentry", crop, ["SCP Scout"])).toBe(false);
      expect(canOpenView("reentry", crop, [])).toBe(false);
    }
  });

  it("opens chemical progress to keeper, GM and creator, not to a bare user", () => {
    for (const r of [STORE_KEEPER, GM, CREATOR]) {
      expect(canOpenView("chemical-progress", "rose", [r])).toBe(true);
    }
    expect(canOpenView("chemical-progress", "rose", [])).toBe(false);
  });
  it("opens procurement to the GM, creator and keeper on every crop — Stores' listing must not lock the others out", () => {
    for (const crop of ["rose", "avocado", "coffee", "passion-fruit"]) {
      for (const r of [GM, CREATOR, STORE_KEEPER]) {
        expect(canOpenView("procurement", crop, [r])).toBe(true);
      }
      expect(canOpenView("procurement", crop, ["SCP Scout"])).toBe(false);
      expect(canOpenView("procurement", crop, [])).toBe(false);
    }
  });
});
