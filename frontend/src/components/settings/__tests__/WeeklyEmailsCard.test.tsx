import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { REPORT_ROWS, TIMES, WeeklyEmailsCard, type ReportEmailsValue } from "@/components/settings/WeeklyEmailsCard";
import type { ReportSchedule } from "@/lib/settings-api";

const sendReportTest = vi.fn();
vi.mock("@/lib/weekly-emails-api", () => ({
  sendReportTest: (k: string) => sendReportTest(k),
}));

const WEEKLY: ReportSchedule = {
  enabled: 1,
  frequency: "Weekly",
  weekdays: ["Monday"],
  time: "07:30",
  interval_days: 2,
  month_day: 1,
};

function Host({ spy }: { spy: (v: ReportEmailsValue) => void }) {
  const [v, setV] = useState<ReportEmailsValue>({
    report_email_schedule: Object.fromEntries(REPORT_ROWS.map((r) => [r.key, { ...WEEKLY }])),
  });
  return (
    <WeeklyEmailsCard
      value={v}
      onChange={(p) => {
        const next = { ...v, ...p };
        setV(next);
        spy(next);
      }}
    />
  );
}

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
  sendReportTest.mockReset().mockResolvedValue({ sent: true, to: "gm@x.test" });
});

describe("WeeklyEmailsCard", () => {
  it("lists every report email, with a 15-minute time list", () => {
    render(<Host spy={vi.fn()} />);
    expect(screen.getAllByTestId(/report-row-/)).toHaveLength(REPORT_ROWS.length);
    expect(TIMES).toHaveLength(96);
    expect(TIMES[1]).toBe("00:15");
    expect(TIMES[95]).toBe("23:45");
  });

  it("changes the time of one report only", async () => {
    const spy = vi.fn();
    render(<Host spy={spy} />);
    const row = screen.getByTestId("report-row-spray_records");
    await userEvent.click(within(row).getByRole("combobox", { name: /time/ }));
    await userEvent.click(await screen.findByRole("option", { name: "18:45" }));
    const sched = spy.mock.calls.at(-1)![0].report_email_schedule;
    expect(sched.spray_records.time).toBe("18:45");
    expect(sched.avocado_scout.time).toBe("07:30");
  });

  it("swaps the day pill for a day of month when the frequency changes", async () => {
    const spy = vi.fn();
    render(<Host spy={spy} />);
    const row = screen.getByTestId("report-row-weekly_trap");
    expect(within(row).getByRole("combobox", { name: /report day$/ })).toBeTruthy();
    await userEvent.click(within(row).getByRole("combobox", { name: /frequency/ }));
    await userEvent.click(await screen.findByRole("option", { name: "Monthly" }));
    expect(spy.mock.calls.at(-1)![0].report_email_schedule.weekly_trap.frequency).toBe("Monthly");
    expect(within(row).getByRole("combobox", { name: /day of month/ })).toBeTruthy();
    expect(within(row).queryByRole("combobox", { name: /report day$/ })).toBeNull();
  });

  it("turns a report off and disables its pills", async () => {
    const spy = vi.fn();
    render(<Host spy={spy} />);
    const row = screen.getByTestId("report-row-fcm_weekly");
    await userEvent.click(within(row).getByRole("checkbox"));
    expect(spy.mock.calls.at(-1)![0].report_email_schedule.fcm_weekly.enabled).toBe(0);
    expect(within(row).getByRole("combobox", { name: /time/ }).hasAttribute("disabled")).toBe(true);
  });

  it("sends a test to the user, and offers none for the FCM workbook", async () => {
    render(<Host spy={vi.fn()} />);
    const row = screen.getByTestId("report-row-daily_scouting");
    await userEvent.click(within(row).getByRole("button", { name: /Send test/ }));
    expect(sendReportTest).toHaveBeenCalledWith("daily_scouting");
    expect(within(screen.getByTestId("report-row-fcm_weekly")).queryByRole("button")).toBeNull();
  });
});
