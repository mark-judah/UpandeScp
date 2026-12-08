import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmProvider, useConfirm } from "@/components/Confirm";

function Asker({ onAnswer }: { onAnswer: (ok: boolean) => void }) {
  const confirm = useConfirm();
  return (
    <button
      onClick={async () =>
        onAnswer(await confirm({ title: "Remove PH2-AV19B1?", body: "Its chemicals will be dropped.", action: "Remove block" }))
      }
    >
      ask
    </button>
  );
}

const setup = () => {
  const onAnswer = vi.fn();
  render(
    <ConfirmProvider>
      <Asker onAnswer={onAnswer} />
    </ConfirmProvider>,
  );
  fireEvent.click(screen.getByText("ask"));
  return onAnswer;
};

describe("ConfirmProvider", () => {
  it("names the action and resolves true on it", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const onAnswer = setup();
    expect(await screen.findByText("Remove PH2-AV19B1?")).toBeTruthy();
    expect(screen.getByText("Its chemicals will be dropped.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove block" }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(true));
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("focuses Cancel first and resolves false on it", async () => {
    const onAnswer = setup();
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(cancel);
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(false));
  });

  it("Esc answers no", async () => {
    const onAnswer = setup();
    await screen.findByTestId("confirm-dialog");
    fireEvent.keyDown(document.activeElement || document.body, { key: "Escape" });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(false));
  });

  it("falls back to window.confirm without a provider", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const onAnswer = vi.fn();
    render(<Asker onAnswer={onAnswer} />);
    fireEvent.click(screen.getByText("ask"));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(true));
    expect(confirm).toHaveBeenCalledWith("Remove PH2-AV19B1?\n\nIts chemicals will be dropped.");
    confirm.mockRestore();
  });
});
