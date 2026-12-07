import { render, screen } from "@testing-library/react";
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/AppSidebar";

function withRoles(roles: string[], extra: Record<string, unknown> = {}): void {
  (window as unknown as { SCP?: Record<string, unknown> }).SCP = {
    bootstrap: { user: "u@example.com", roles, ...extra },
  };
}

function clearRoles(): void {
  delete (window as unknown as { SCP?: unknown }).SCP;
}

function renderSidebar(crop: string) {
  return render(
    <SidebarProvider>
      <AppSidebar crop={crop} view="dashboard" onNavigate={() => {}} />
    </SidebarProvider>,
  );
}

describe("AppSidebar crop-scoped nav", () => {
  beforeEach(() => clearRoles());
  afterEach(() => clearRoles());

  // NOTE (2026-08-10): this whole file had never executed — vitest.config.ts
  // restricted collection to `src/**/*.test.ts` with `environment: "node"`, so
  // every .test.tsx was silently skipped. Enabling .tsx collection surfaced the
  // two expectations below as stale. Left skipped rather than rewritten to match
  // the code, because only a human can say which side is wrong:
  //
  //   * "Rose Scouting" — ROSE_NAV labels this item plain "Scouting" (renamed).
  //     Probably just a stale string in the test.
  //   * "Job Sheets"    — appears nowhere in the codebase. AVOCADO_NAV has no
  //     such item, so this test was written ahead of a feature that never
  //     landed. Un-skip it when the avocado job-sheet nav ships.
  it.skip("shows the rose nav (Rose Scouting) for the rose crop", () => {
    withRoles(["SCP General Manager"]);
    renderSidebar("rose");
    expect(screen.getByText("Rose Scouting")).toBeInTheDocument();
    expect(screen.queryByText("Job Sheets")).toBeNull();
  });

  it.skip("shows the avocado nav (Job Sheets) for the avocado crop", () => {
    withRoles(["SCP General Manager"]);
    renderSidebar("avocado");
    expect(screen.getByText("Job Sheets")).toBeInTheDocument();
    expect(screen.queryByText("Rose Scouting")).toBeNull();
  });

  // The behaviour both skipped tests were reaching for, asserted against the
  // nav as it actually is today — so crop-scoped nav stays covered meanwhile.
  it("gives rose and avocado their own crop-scoped navs", () => {
    withRoles(["SCP General Manager"]);
    const rose = renderSidebar("rose");
    expect(screen.getByText("Spraying")).toBeInTheDocument();
    rose.unmount();

    renderSidebar("avocado");
    expect(screen.getByText("Scouting Map")).toBeInTheDocument();
    expect(screen.queryByText("Spraying")).toBeNull();
  });

  it("falls back to a generic scouting nav for an unknown crop", () => {
    withRoles(["SCP General Manager"]);
    renderSidebar("macadamia");
    expect(screen.getByText("Scouting Map")).toBeInTheDocument();
    // No crop-specific extras (job sheets) for a new crop.
    expect(screen.queryByText("Job Sheets")).toBeNull();
  });
});

describe("Personnel group and Coverage (personnel spec P1–P3)", () => {
  beforeEach(() => clearRoles());
  afterEach(() => clearRoles());

  const personnel = () => screen.queryByText("Personnel");

  it("shows all three pages to a general manager, on every crop", () => {
    for (const crop of ["rose", "avocado", "coffee", "macadamia"]) {
      withRoles(["SCP General Manager"]);
      const r = renderSidebar(crop);
      expect(personnel()).toBeInTheDocument();
      for (const label of ["Scouts", "Sprayers", "Teams", "Coverage"]) {
        expect(screen.getByText(label)).toBeInTheDocument();
      }
      expect(screen.queryByText("Teams & KPIs")).toBeNull();
      r.unmount();
    }
  });

  it("gives a spray plan creator Sprayers and Teams but not Scouts", () => {
    withRoles(["SCP Spray Plan Creator"]);
    renderSidebar("rose");
    expect(personnel()).toBeInTheDocument();
    expect(screen.getByText("Sprayers")).toBeInTheDocument();
    expect(screen.getByText("Teams")).toBeInTheDocument();
    expect(screen.queryByText("Scouts")).toBeNull();
  });

  it("gives a scouting user Scouts only", () => {
    withRoles(["SCP Scouting User"]);
    renderSidebar("rose");
    expect(screen.getByText("Scouts")).toBeInTheDocument();
    expect(screen.queryByText("Sprayers")).toBeNull();
    expect(screen.queryByText("Teams")).toBeNull();
  });

  it("hides the group from someone with none of its roles", () => {
    withRoles(["SCP Scout"]);
    renderSidebar("rose");
    expect(personnel()).toBeNull();
  });

  it("shows an approver only the biological applicators, whose requests they decide", () => {
    withRoles(["SCP Spray Plan Approver"], { biologicals: { setup: true, crop_slugs: ["rose"] } });
    renderSidebar("rose");
    expect(personnel()).toBeInTheDocument();
    expect(screen.getByText("Biological Applicators")).toBeInTheDocument();
    expect(screen.queryByText("Scouts")).toBeNull();
    expect(screen.queryByText("Sprayers")).toBeNull();
    expect(screen.queryByText("Teams")).toBeNull();
    expect(screen.getByText("Coverage")).toBeInTheDocument();
  });

  describe("Biological pages follow the predator setup and the crop's population", () => {
    const GM = ["SCP General Manager"];

    it("hides both when predators are not set up, whatever the roles", () => {
      withRoles(GM, { biologicals: { setup: false, crop_slugs: [] } });
      renderSidebar("rose");
      expect(screen.queryByText("Biological Applicators")).toBeNull();
      expect(screen.queryByText("Biologicals")).toBeNull();
    });

    it("lists Biologicals once set up, Applicators only for crops with population", () => {
      const bio = { setup: true, crop_slugs: ["avocado"] };
      withRoles(GM, { biologicals: bio });
      const rose = renderSidebar("rose");
      expect(screen.getByText("Biologicals")).toBeInTheDocument();
      expect(screen.queryByText("Biological Applicators")).toBeNull();
      rose.unmount();
      withRoles(GM, { biologicals: bio });
      renderSidebar("avocado");
      expect(screen.getByText("Biological Applicators")).toBeInTheDocument();
    });

    it("hides them when the site switched the biologicals capability off", () => {
      withRoles(GM, {
        biologicals: { setup: true, crop_slugs: ["rose"] },
        capabilities: { crops: [], crop_slugs: [], features: { biologicals: false } },
      });
      renderSidebar("rose");
      expect(screen.queryByText("Biological Applicators")).toBeNull();
    });
  });

  it("lists Approvals under every crop for an approver, and for nobody else", () => {
    for (const crop of ["rose", "avocado", "coffee", "potato", "passion-fruit"]) {
      withRoles(["SCP Spray Plan Approver"]);
      const r = renderSidebar(crop);
      expect(screen.getByText("Approvals")).toBeInTheDocument();
      r.unmount();
      withRoles(["SCP Spray Plan Creator"]);
      const c = renderSidebar(crop);
      expect(screen.queryByText("Approvals")).toBeNull();
      c.unmount();
    }
  });

  it("lists an application plan under every crop", () => {
    withRoles(["SCP Spray Plan Creator"]);
    for (const [crop, label] of [
      ["rose", "Application Floor Plan"],
      ["avocado", "Application Floor Plan"],
      ["coffee", "Application Floor Plan"],
      ["potato", "Application Floor Plan"],
    ]) {
      const r = renderSidebar(crop);
      expect(screen.getByText(label)).toBeInTheDocument();
      r.unmount();
    }
  });
});

describe("Chemicals page", () => {
  beforeEach(() => clearRoles());
  afterEach(() => clearRoles());

  it("is under Crop Protection on every crop for a general manager", () => {
    for (const crop of ["rose", "avocado", "coffee", "potato"]) {
      withRoles(["SCP General Manager"]);
      const r = renderSidebar(crop);
      const link = screen.getByText("Chemicals").closest("a, button");
      expect(link).not.toBeNull();
      r.unmount();
    }
  });

  it("is hidden from the roles that could not open the old Settings tab", () => {
    for (const roles of [["SCP Spray Plan Creator"], ["SCP Spray Plan Approver"], ["SCP Chemical Store Keeper"]]) {
      withRoles(roles);
      const r = renderSidebar("rose");
      expect(screen.queryByText("Chemicals")).toBeNull();
      r.unmount();
    }
  });

  it("sits above the Settings links, not among them", () => {
    withRoles(["SCP General Manager", "System Manager"]);
    const { container } = renderSidebar("rose");
    const links = Array.from(container.querySelectorAll("a, button")).map((el) => el.textContent?.trim() ?? "");
    expect(links.indexOf("Chemicals")).toBeGreaterThan(-1);
    expect(links.indexOf("Chemicals")).toBeLessThan(links.indexOf("Settings"));
  });
});

describe("Settings sits at the very bottom", () => {
  beforeEach(() => clearRoles());
  afterEach(() => clearRoles());

  it.each(["rose", "avocado", "coffee", "macadamia"])("on %s: the last links are the settings ones", (crop) => {
    withRoles(["SCP General Manager", "System Manager"]);
    const { container } = renderSidebar(crop);
    const all = Array.from(container.querySelectorAll("a, button"))
      .map((el) => el.textContent?.trim() ?? "")
      .filter(Boolean);
    // the nav links only: the footer (Notifications, Back to Desk) is not part of the rail's sections
    const footer = all.findIndex((l) => l === "Notifications" || l === "Back to Desk");
    const links = footer >= 0 ? all.slice(0, footer) : all;
    const SETTINGS = ["Settings", "Farm access", "Farm structure"];
    const settingsAt = links.findIndex((l) => SETTINGS.includes(l));
    expect(settingsAt).toBeGreaterThan(0);
    for (const label of links.slice(settingsAt)) expect(SETTINGS).toContain(label);
    expect(links.indexOf("IT monitor")).toBeLessThan(settingsAt);
  });
});
