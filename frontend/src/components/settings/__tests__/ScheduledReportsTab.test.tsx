import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ScheduledReportsTab, cadenceText } from "@/components/settings/ScheduledReportsTab";
import type { ScheduleOptions, ScheduleRow } from "@/lib/risk-api";

const api = vi.hoisted(() => ({
  scheduleOptions: vi.fn(),
  listSchedules: vi.fn(),
  saveSchedule: vi.fn(),
  deleteSchedule: vi.fn(),
  sendScheduleTest: vi.fn(),
  previewRecipients: vi.fn(),
}));
vi.mock("@/lib/risk-api", async (orig) => ({ ...(await orig<typeof import("@/lib/risk-api")>()), ...api }));

const OPTS: ScheduleOptions = {
  companies: ["Karen Roses", "Kaitet Ltd."],
  crops: ["Rose", "Avocado"],
  farms: { "Karen Roses": { Rose: ["Torongo", "Karen"] }, "Kaitet Ltd.": { Avocado: ["Lokitela"] } },
  reports: [{ key: "risk_profile", label: "Greenhouse risk profile", description: "", crops: ["Rose"] }],
  roles: ["SCP General Manager", "SCP Farm Manager"],
};
const ROW: ScheduleRow = {
  name: "risk_profile-Rose-Karen Roses", company: "Karen Roses", crop: "Rose", report: "risk_profile",
  report_label: "Greenhouse risk profile", enabled: 1, frequency: "Weekly", weekdays: ["Monday"], time: "07:00",
  interval_days: 2, month_day: 1, roles: ["SCP General Manager"], farms: [], include_farm_rosters: 1, extra_users: [],
  last_sent: null, next_send: null,
};

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.scheduleOptions.mockResolvedValue(OPTS);
  api.listSchedules.mockResolvedValue([ROW]);
  api.saveSchedule.mockImplementation(async (d) => ({ ...ROW, ...d }));
});

describe("cadenceText", () => {
  it("reads each cadence", () => {
    expect(cadenceText(ROW)).toBe("Weekly on Monday at 07:00");
    expect(cadenceText({ ...ROW, frequency: "Daily" })).toBe("Daily at 07:00");
    expect(cadenceText({ ...ROW, frequency: "Every N days", interval_days: 3 })).toBe("Every 3 days at 07:00");
    expect(cadenceText({ ...ROW, frequency: "Monthly", month_day: 5 })).toBe("Monthly on day 5 at 07:00");
  });
});

describe("ScheduledReportsTab", () => {
  it("lists schedules with company, crop and roles, and turns one off", async () => {
    render(<ScheduledReportsTab />);
    const row = await screen.findByTestId(`schedule-${ROW.name}`);
    expect(row.textContent).toContain("Greenhouse risk profile: Rose, Karen Roses");
    expect(row.textContent).toContain("Weekly on Monday at 07:00");
    expect(row.textContent).toContain("SCP General Manager");
    await userEvent.click(within(row).getByRole("checkbox"));
    await waitFor(() => expect(api.saveSchedule).toHaveBeenCalledWith(expect.objectContaining({ name: ROW.name, enabled: 0 })));
  });

  it("creates a schedule only for a crop the company grows and a report that fits it", async () => {
    api.listSchedules.mockResolvedValue([]);
    render(<ScheduledReportsTab />);
    await screen.findByText("No scheduled reports yet.");
    await userEvent.click(screen.getByRole("button", { name: /Add/ }));
    const ed = await screen.findByTestId("schedule-editor");
    expect((within(ed).getByRole("combobox", { name: "Report" }) as HTMLButtonElement).disabled).toBe(true); // no crop yet
    await userEvent.click(within(ed).getByRole("combobox", { name: "Crop" }));
    expect(screen.queryByRole("option", { name: "Avocado" })).toBeNull(); // Karen Roses grows no avocado
    await userEvent.click(await screen.findByRole("option", { name: "Rose" }));
    await userEvent.click(within(ed).getByRole("combobox", { name: "Report" }));
    await userEvent.click(await screen.findByRole("option", { name: "Greenhouse risk profile" }));
    // roster default is on, so the schedule is valid even before a role is picked
    await userEvent.click(within(ed).getByRole("button", { name: "SCP General Manager" }));
    await userEvent.click(within(ed).getByRole("button", { name: "Tue" }));
    api.previewRecipients.mockResolvedValue({ farms: ["Torongo", "Karen"], recipients: ["gm@karen.test"] });
    await userEvent.click(within(ed).getByRole("button", { name: "Preview recipients" }));
    expect((await screen.findByTestId("recipient-preview")).textContent).toContain("gm@karen.test");
    await userEvent.click(within(ed).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.saveSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          company: "Karen Roses", crop: "Rose", report: "risk_profile", frequency: "Weekly",
          weekdays: ["Monday", "Tuesday"], roles: ["SCP General Manager"], time: "07:00",
        }),
      ),
    );
  });

  it("uses no native selects or date inputs", async () => {
    render(<ScheduledReportsTab />);
    await screen.findByTestId("schedule-rows");
    expect(document.querySelector("select, input[type=date], input[type=time]")).toBeNull();
  });
});
