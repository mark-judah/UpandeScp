/**
 * Send-back: the approver's note dialog, its button on the action bar, and the
 * planner's "Sent back" section with the note on the returned draft.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const listMyDraftPlans = vi.fn();
vi.mock("@/lib/spray-plan-creator-api", () => ({
  listMyDraftPlans: () => listMyDraftPlans(),
  fetchDraftPlan: vi.fn(),
  deleteDraftPlan: vi.fn(),
  submitDraftsForApproval: vi.fn(),
}));

const { SendBackDialog } = await import("@/components/spray-plan/SendBackDialog");
const { ApprovalActionBar } = await import("@/components/spray-plan/ApprovalActionBar");
const { DraftBatchPanel } = await import("@/components/spray-plan/DraftBatchPanel");

const noop = () => {};

describe("SendBackDialog", () => {
  it("needs a note, names the count, and sends the trimmed note", async () => {
    const onSend = vi.fn();
    render(<SendBackDialog open count={2} busy={false} onCancel={noop} onSend={onSend} />);
    const action = screen.getByTestId("send-back-action");
    expect(action).toHaveTextContent("Send back 2 plans");
    expect(action).toBeDisabled();

    await userEvent.type(screen.getByLabelText("Note for the planner"), "   ");
    expect(action).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Note for the planner"), "Lower the rate  ");
    expect(action).toBeEnabled();
    await userEvent.click(action);
    expect(onSend).toHaveBeenCalledWith("Lower the rate");
  });

  it("cancels without sending", async () => {
    const onSend = vi.fn();
    const onCancel = vi.fn();
    render(<SendBackDialog open count={1} busy={false} onCancel={onCancel} onSend={onSend} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("ApprovalActionBar send back", () => {
  const bar = (onSendBack?: () => void) => (
    <ApprovalActionBar count={1} busy={false} bulkBusy={false} stopConfirm={false}
      onApprove={noop} onQuick={noop} onStop={noop} onConfirmStop={noop} onCancelStop={noop}
      onSendBack={onSendBack} />
  );

  it("offers Send back only where it applies", async () => {
    const onSendBack = vi.fn();
    const { rerender } = render(bar());
    expect(screen.queryByText("Send back")).toBeNull();
    rerender(bar(onSendBack));
    await userEvent.click(await screen.findByText("Send back"));
    expect(onSendBack).toHaveBeenCalled();
  });
});

describe("DraftBatchPanel sent back section", () => {
  const draft = (name: string, sent_back: any = null) => ({
    name, greenhouse: `GH ${name}`, classification: "Curative", targets: [],
    scheduled_date: "2026-12-20", chemical_count: 2, total_water_volume: 0,
    has_warnings: false, sent_back,
  });

  it("puts returned plans first, with the approver's note", async () => {
    listMyDraftPlans.mockResolvedValue([
      draft("WO-1"),
      draft("WO-2", { note: "Use the lower rate.", by: "fm@x.com", by_name: "Farm Manager", on: "2026-12-08 10:15:00" }),
    ]);
    render(<DraftBatchPanel onToast={() => 0} onDismiss={noop} />);
    const section = await screen.findByTestId("sent-back-section");
    expect(section).toHaveTextContent("Sent back · 1");
    expect(section).toHaveTextContent("GH WO-2");
    expect(section).not.toHaveTextContent("GH WO-1");
    const note = screen.getByTestId("sent-back-note");
    expect(note).toHaveTextContent("Farm Manager · 2026-12-08 10:15");
    expect(note).toHaveTextContent("Use the lower rate.");
    expect(screen.getByText("Drafts · 1")).toBeInTheDocument();
  });

  it("shows no section when nothing was sent back", async () => {
    listMyDraftPlans.mockResolvedValue([draft("WO-1")]);
    render(<DraftBatchPanel onToast={() => 0} onDismiss={noop} />);
    await waitFor(() => expect(screen.getByText("GH WO-1")).toBeInTheDocument());
    expect(screen.queryByTestId("sent-back-section")).toBeNull();
    expect(screen.queryByText(/Drafts ·/)).toBeNull();
  });
});
