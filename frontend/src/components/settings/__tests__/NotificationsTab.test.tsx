import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { LevelRow } from "@/lib/notification-levels-api";

const row = (type: string, label: string, over: Partial<LevelRow> = {}): LevelRow => ({
  crop: "Avocado", notification_type: type, label,
  instant: 0, hourly: 0, daily: 0, daily_time: "18:00",
  weekly: 0, weekly_day: "Monday", weekly_time: "07:00",
  monthly: 0, monthly_day: "1", monthly_time: "07:00",
  email: 1, text: 0, whatsapp: 0, ...over,
});
const GRID = () => [
  row("reentry_cleared", "Safe to re-enter", { instant: 1 }),
  row("sprayed", "Sprayed", { daily: 1, daily_time: "18:00" }),
  row("per_ha_alert", "Per-hectare alerts", { weekly: 1 }),
];

const fetchLevels = vi.fn();
const saveLevels = vi.fn();
vi.mock("@/lib/notification-levels-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/notification-levels-api")>()),
  fetchNotificationLevels: (c: string) => fetchLevels(c),
  saveNotificationLevels: (c: string, r: LevelRow[]) => saveLevels(c, r),
}));
const show = vi.fn();
vi.mock("@/components/Toast", () => ({ useToast: () => ({ show }) }));

import { NotificationsTab, patchRow } from "@/components/settings/NotificationsTab";

beforeEach(() => {
  fetchLevels.mockReset().mockImplementation(async () => GRID());
  saveLevels.mockReset().mockImplementation(async (_c: string, r: LevelRow[]) => r);
  show.mockReset();
});

describe("Settings > Notifications grid", () => {
  it("patches one row only", () => {
    const out = patchRow(GRID(), "sprayed", { hourly: 1 });
    expect(out.map((r) => r.hourly)).toEqual([0, 1, 0]);
  });

  it("shows types by levels with the saved ticks and pickers only beside ticked boxes", async () => {
    render(<NotificationsTab crop="Avocado" />);
    expect(await screen.findByText("Sprayed")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Safe to re-enter Instant" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sprayed Daily" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sprayed Weekly" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Sprayed Daily time" })).toHaveTextContent("6:00 PM");
    expect(screen.queryByRole("combobox", { name: "Sprayed Weekly day" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Per-hectare alerts Weekly day" })).toHaveTextContent("Monday");
  });

  it("disables Text and WhatsApp, leaves Email live", async () => {
    render(<NotificationsTab crop="Avocado" />);
    await screen.findByText("Sprayed");
    expect(screen.getByRole("button", { name: /Sprayed Text/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Sprayed WhatsApp/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sprayed Email" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sprayed Email" })).toHaveAttribute("aria-pressed", "true");
  });

  it("saves only after a change, sends the edited rows and toasts", async () => {
    const user = userEvent.setup();
    render(<NotificationsTab crop="Avocado" />);
    const save = await screen.findByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Sprayed Hourly" }));
    expect(save).toBeEnabled();
    await user.click(screen.getByRole("checkbox", { name: "Sprayed Monthly" }));
    expect(screen.getByRole("combobox", { name: "Sprayed Monthly day of month" })).toHaveTextContent("Day 1");
    await user.click(save);
    await waitFor(() => expect(saveLevels).toHaveBeenCalledTimes(1));
    const [crop, sent] = saveLevels.mock.calls[0];
    expect(crop).toBe("Avocado");
    const sprayed = (sent as LevelRow[]).find((r) => r.notification_type === "sprayed")!;
    expect([sprayed.hourly, sprayed.monthly, sprayed.daily]).toEqual([1, 1, 1]);
    await waitFor(() => expect(show).toHaveBeenCalledWith(expect.stringMatching(/saved/), "ok"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeDisabled());
  });

  it("toasts the server's message when the save is refused", async () => {
    saveLevels.mockRejectedValueOnce(new Error("Monthly day must be 1 to 28"));
    const user = userEvent.setup();
    render(<NotificationsTab crop="Avocado" />);
    await user.click(await screen.findByRole("checkbox", { name: "Sprayed Hourly" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(show).toHaveBeenCalledWith(expect.stringMatching(/Monthly day/), "err"));
  });

  it("draws one grid per crop of a group, and a skeleton while loading", async () => {
    let release: (r: LevelRow[]) => void = () => {};
    fetchLevels.mockImplementation((c: string) =>
      c === "Avocado" ? new Promise<LevelRow[]>((res) => (release = res)) : Promise.resolve(GRID()),
    );
    const { container } = render(<NotificationsTab crop="Avocado" crops={["Avocado", "Coffee"]} />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.getByText(/Notifications · Avocado/)).toBeInTheDocument();
    expect(screen.getByText(/Notifications · Coffee/)).toBeInTheDocument();
    release(GRID());
    await waitFor(() => expect(container.querySelector('[aria-busy="true"]')).toBeNull());
    expect(within(container).getAllByText("Sprayed")).toHaveLength(2);
  });
});
