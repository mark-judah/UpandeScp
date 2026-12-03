/**
 * Biological planning in the app: the year-to-date line on an active ingredient, the Biological
 * Applicators page in the Personnel group right under Scouts (gated by the biologicals capability),
 * and the hot-spot suggestion wording.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { canOpenView, navForCrop } from "@/components/AppSidebar";
import { ActiveIngredients } from "@/components/spray-plan/ActiveIngredients";
import { statusTone, suggestionTitle } from "@/components/biologicals/BiologicalPlanner";
import type { BioSuggestion } from "@/lib/biologicals-planning-api";
import type { MixIngredient } from "@/lib/spray-compliance-api";

const GM = "SCP General Manager";

const ing = (over: Partial<MixIngredient> = {}): MixIngredient => ({
  name: "Abamectin", codes: [], concentration: 18, concentration_unit: "g/L", concentration_label: "18 g/L",
  status: "ok", amount: 54, amount_unit: "g", per_ha: null, ...over,
});

function site(features: Record<string, boolean>) {
  window.SCP = {
    bootstrap: { roles: [GM], capabilities: { crops: [], crop_slugs: [], features } },
  } as typeof window.SCP;
}

afterEach(() => {
  window.SCP = undefined;
});

describe("year to date on an active ingredient", () => {
  it("shows what the greenhouse has used this year", () => {
    render(<ActiveIngredients items={[ing({ ytd: { amount: 5887.5, unit: "g", sprays: 9, unknown: 0 } })]} />);
    const t = screen.getByTestId("ingredient-ytd").textContent;
    expect(t).toContain("Used here this year 5.89 kg in 9 sprays");
  });

  it("says so when it was not used, and when the amount could not be worked out", () => {
    const { rerender } = render(<ActiveIngredients items={[ing({ ytd: null })]} />);
    expect(screen.getByTestId("ingredient-ytd").textContent).toContain("Not used here this year");
    rerender(<ActiveIngredients items={[ing({ ytd: { amount: 0, unit: null, sprays: 0, unknown: 2 } })]} />);
    expect(screen.getByTestId("ingredient-ytd").textContent).toContain("amount not worked out");
  });

  it("draws nothing when no greenhouse was asked about", () => {
    render(<ActiveIngredients items={[ing()]} />);
    expect(screen.queryByTestId("ingredient-ytd")).toBeNull();
  });
});

describe("Biological Applicators in the rail", () => {
  const personnel = () => navForCrop("rose").find((s) => s.label === "Personnel")!;

  it("sits directly below Scouts", () => {
    site({});
    const views = personnel().items.map((i) => (i.kind === "view" ? i.view : ""));
    expect(views.indexOf("biological-applicators")).toBe(views.indexOf("scouts") + 1);
  });

  it("leaves the rail and refuses the route when biologicals is off", () => {
    site({ biologicals: false });
    const views = navForCrop("rose").flatMap((s) => s.items.map((i) => (i.kind === "view" ? i.view : "")));
    expect(views).not.toContain("biological-applicators");
    expect(canOpenView("biological-applicators", "rose", [GM])).toBe(false);
  });

  it("opens for planners and approvers, not for a scout alone", () => {
    site({});
    expect(canOpenView("biological-applicators", "rose", ["SCP Spray Plan Creator"])).toBe(true);
    expect(canOpenView("biological-applicators", "rose", ["SCP Spray Plan Approver"])).toBe(true);
    expect(canOpenView("biological-applicators", "rose", ["SCP Scout"])).toBe(false);
  });
});

describe("suggestions", () => {
  const s = (over: Partial<BioSuggestion> = {}): BioSuggestion => ({
    alert: "SA-1", greenhouse: "GH 12", farm: "F", observation: "Spidermites", stage: "", alert_type: "Hot spot",
    section_label: "Bed 3", action: null, band: null, value: null, unit: null, predators: [], requested_on: null, ...over,
  });

  it("names the pest and the spot", () => {
    expect(suggestionTitle(s())).toBe("Spidermites in GH 12, Bed 3");
    expect(suggestionTitle(s({ section_label: "", stage: "Adult" }))).toBe("Spidermites (Adult) in GH 12");
  });

  it("tones a request by where it stands", () => {
    expect(statusTone("Pending Approval")).toBe("secondary");
    expect(statusTone("Rejected")).toBe("destructive");
    expect(statusTone("Transferred")).toBe("outline");
  });
});
