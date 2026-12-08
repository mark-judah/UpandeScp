/**
 * The approver's note when sending plans back to their creator.
 *
 * The note is required: it is what the planner reads (on the draft, in the bell
 * and in the email) to know what to change. One note goes with every selected
 * plan. The action button names the count, and stays off until there is a note.
 */

import { useEffect, useState } from "react";
import { Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

const plans = (n: number) => `${n} plan${n === 1 ? "" : "s"}`;

export function SendBackDialog({
  open,
  count,
  busy,
  onCancel,
  onSend,
}: {
  open: boolean;
  count: number;
  busy: boolean;
  onCancel: () => void;
  onSend: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  // A fresh note for every opening: one plan's reason never rides on the next.
  useEffect(() => {
    if (open) setNote("");
  }, [open]);
  const ready = note.trim().length > 0 && !busy;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onCancel()}>
      <DialogContent className="max-w-md" data-testid="send-back-dialog">
        <DialogHeader>
          <DialogTitle className="text-sm">Send back {plans(count)}?</DialogTitle>
          <DialogDescription className="text-xs">
            {count === 1 ? "It returns" : "They return"} to the planner's drafts under
            Sent back. The planner gets your note by email and in their notifications.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) onSend(note.trim());
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-medium">
            What should the planner change?
            <Textarea
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Movento rate is above the label; use 0.75 L per 1000 L."
              className="min-h-[96px] text-xs font-normal"
              aria-label="Note for the planner"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) {
                  e.preventDefault();
                  onSend(note.trim());
                }
              }}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!ready} data-testid="send-back-action">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
              Send back {plans(count)}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
