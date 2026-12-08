/**
 * In-app confirmation, replacing the browser's window.confirm (which shows the site's
 * address as its title, can't be styled, and blocks the whole tab).
 *
 *   const confirm = useConfirm();
 *   if (!(await confirm({ title: "Remove PH2-AV19B1?", body: "…", action: "Remove block" }))) return;
 *
 * The button names the action rather than "OK". A destructive confirmation focuses
 * Cancel first, so a stray Enter never deletes anything. Esc, the overlay and the
 * close button all answer false. Without a provider (unit tests that render one
 * component), it falls back to window.confirm, so existing spies keep working.
 */

import { createContext, useCallback, useContext, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export interface ConfirmOptions {
  title: string;
  body?: string;
  /** The verb on the confirming button, e.g. "Remove block". */
  action: string;
  cancel?: string;
  /** Red action button, Cancel focused first. Default true. */
  destructive?: boolean;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;

const fallback: ConfirmFn = async (o) =>
  window.confirm(o.body ? `${o.title}\n\n${o.body}` : o.title);

const ConfirmContext = createContext<ConfirmFn>(fallback);

export function useConfirm(): ConfirmFn {
  return useContext(ConfirmContext);
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);

  const confirm = useCallback<ConfirmFn>(
    (o) =>
      new Promise<boolean>((resolve) => {
        // A second ask while one is open answers the first with "no".
        resolver.current?.(false);
        resolver.current = resolve;
        setOpts(o);
      }),
    [],
  );

  const answer = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOpts(null);
  };

  const destructive = opts?.destructive ?? true;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog open={!!opts} onOpenChange={(open) => !open && answer(false)}>
        <DialogContent
          className="max-w-sm"
          data-testid="confirm-dialog"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (destructive ? cancelRef : actionRef).current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="pr-6 leading-snug">{opts?.title}</DialogTitle>
            {opts?.body ? (
              <DialogDescription className="text-sm text-muted-foreground">{opts.body}</DialogDescription>
            ) : (
              <DialogDescription className="sr-only">Confirm or cancel.</DialogDescription>
            )}
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button ref={cancelRef} variant="outline" onClick={() => answer(false)}>
              {opts?.cancel ?? "Cancel"}
            </Button>
            <Button
              ref={actionRef}
              variant={destructive ? "destructive" : "default"}
              onClick={() => answer(true)}
              data-testid="confirm-action"
            >
              {opts?.action}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ConfirmContext.Provider>
  );
}
