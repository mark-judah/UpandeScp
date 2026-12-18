/**
 * The General Manager's buttons for the cycle's current step. Which ones exist,
 * and why one cannot run yet, is decided by `actionsFor` (pure, tested); each
 * runs behind the in-app Confirm and says why when it is disabled.
 */
import { useState } from "react";
import {
  ArrowRightLeft,
  CheckCircle2,
  FileText,
  Lock,
  PackageCheck,
  Trash2,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fmtQty } from "@/lib/uom";
import { useConfirm } from "@/components/Confirm";
import {
  closeCollecting,
  cancelOrder,
  closeCycle,
  createMaterialRequest,
  describeDeleted,
  endPractice,
  isSimulatedOrder,
  isSimulatedTransfer,
  markReceived,
  publishAllocation,
  reopenCollecting,
  simulateDelivery,
  transferAllocation,
  type CycleLine,
  type CycleStatus,
  type MaterialRequestPreview,
  type SimulatedTransferEntry,
} from "@/lib/procurement-api";

export type ActionKey =
  | "close_collecting"
  | "reopen_collecting"
  | "raise_order"
  | "mark_received"
  | "simulate_delivery"
  | "cancel_order"
  | "end_practice"
  | "publish"
  | "transfer"
  | "close_cycle";

export interface StageAction {
  key: ActionKey;
  label: string;
  primary: boolean;
  /** Present when the action cannot run now; shown beside the button. */
  disabledReason?: string;
  confirm: { title: string; body: string; action: string };
  destructive?: boolean;
  done: string;
}

export function actionsFor(
  status: CycleStatus,
  o: { singleStore: boolean; blockers: string[]; hasMaterialRequest?: boolean; practice?: boolean },
): StageAction[] {
  const acts = stepActions(status, o);
  if (status === "Ordered")
    acts.push({
      key: "cancel_order",
      label: "Take back order",
      primary: false,
      confirm: {
        title: "Take back this order?",
        body: "Purchasing won't buy this order? It returns to Consolidation so you can adjust and raise it again. A draft Material Request is deleted.",
        action: "Take back order",
      },
      done: "Order taken back",
    });
  return o.practice
    ? [
        ...acts,
        {
          key: "end_practice",
          label: "End practice",
          primary: false,
          confirm: {
            title: "End this practice run?",
            body: "Deletes this practice cycle and everything recorded in it.",
            action: "End practice",
          },
          destructive: true,
          done: "Practice ended",
        },
      ]
    : acts;
}

function stepActions(
  status: CycleStatus,
  o: { singleStore: boolean; blockers: string[]; hasMaterialRequest?: boolean; practice?: boolean },
): StageAction[] {
  const why = o.blockers.length ? o.blockers.join(" ") : undefined;
  const closeAction = (): StageAction => ({
    key: "close_cycle",
    label: "Close cycle",
    primary: true,
    disabledReason: why,
    confirm: {
      title: "Close this cycle?",
      body: "A closed cycle is read only. Consumption is then measured against what was allocated.",
      action: "Close cycle",
    },
    done: "Cycle closed",
  });
  switch (status) {
    case "Collecting":
      return [
        {
          key: "close_collecting",
          label: "Close collecting",
          primary: true,
          disabledReason: why,
          confirm: {
            title: "Close collecting?",
            body: "Farms can no longer add or change a requirement. Drafts are left out and their planners told.",
            action: "Close collecting",
          },
          done: "Collecting closed",
        },
      ];
    case "Consolidation":
      return [
        {
          key: "reopen_collecting",
          label: "Reopen collecting",
          primary: false,
          disabledReason: o.hasMaterialRequest ? "An order has already been raised." : undefined,
          confirm: {
            title: "Reopen collecting?",
            body: "Farms can change their requirements again. You will consolidate again afterwards.",
            action: "Reopen collecting",
          },
          done: "Collecting reopened",
        },
        {
          key: "raise_order",
          label: "Raise order",
          primary: true,
          disabledReason: why,
          confirm: {
            title: "Raise the order?",
            body: "One Material Request is drafted for the approved quantities. Purchasing submits it.",
            action: "Raise order",
          },
          done: "Order raised",
        },
      ];
    case "Ordered":
      if (o.practice)
        return [
          {
            key: "simulate_delivery",
            label: "Simulate delivery",
            primary: true,
            disabledReason: why,
            confirm: { title: "", body: "", action: "Simulate delivery" },
            done: "Delivery simulated",
          },
        ];
      return [
        {
          key: "mark_received",
          label: "Mark received",
          primary: true,
          disabledReason: why,
          confirm: {
            title: "Mark the order as received?",
            body: "This normally happens when the first Purchase Receipt is submitted. Do it by hand only if the stock is already in.",
            action: "Mark received",
          },
          done: "Marked received",
        },
      ];
    case "Received":
      return o.singleStore
        ? [
            {
              key: "publish",
              label: "Publish allocation",
              primary: true,
              disabledReason: why,
              confirm: {
                title: "Publish the allocation?",
                body: "Each farm is told its share of what was received.",
                action: "Publish allocation",
              },
              done: "Allocation published, farms notified",
            },
          ]
        : [closeAction()];
    case "Allocated":
      return [
        {
          key: "publish",
          label: "Publish again",
          primary: false,
          confirm: {
            title: "Publish the allocation again?",
            body: "Allowed until the first transfer. Farms are told the new figures.",
            action: "Publish allocation",
          },
          done: "Allocation published, farms notified",
        },
        {
          key: "transfer",
          label: "Transfer to farm stores",
          primary: true,
          disabledReason: why,
          confirm: {
            title: "Transfer to the farm stores?",
            body: "One Stock Entry per farm and store kind moves the stock out of the general store.",
            action: "Transfer",
          },
          done: "Transferred",
        },
      ];
    case "Transferred":
      return [closeAction()];
    default:
      return [];
  }
}

const ICONS: Record<ActionKey, typeof Lock> = {
  close_collecting: Lock,
  reopen_collecting: Undo2,
  raise_order: FileText,
  mark_received: PackageCheck,
  simulate_delivery: PackageCheck,
  end_practice: Trash2,
  cancel_order: Undo2,
  publish: CheckCircle2,
  transfer: ArrowRightLeft,
  close_cycle: Lock,
};

type Sim =
  | { kind: "order"; preview: MaterialRequestPreview }
  | { kind: "transfer"; entries: SimulatedTransferEntry[] };

export function StageActions({
  cycle,
  status,
  singleStore,
  blockers,
  hasMaterialRequest,
  practice = false,
  lines = [],
  busy,
  setBusy,
  push,
  onChanged,
  transferOnly = false,
}: {
  cycle: string;
  status: CycleStatus;
  singleStore: boolean;
  blockers: string[];
  hasMaterialRequest: boolean;
  practice?: boolean;
  /** The cycle's lines, for the simulated delivery's quantities. */
  lines?: CycleLine[];
  busy: boolean;
  setBusy: (b: boolean) => void;
  push: (m: string, v?: "ok" | "err" | "info") => void;
  onChanged: () => void | Promise<void>;
  /** The store keeper: only the distribution step (Transfer) is theirs. */
  transferOnly?: boolean;
}) {
  const confirm = useConfirm();
  const [running, setRunning] = useState<ActionKey | null>(null);
  const [sim, setSim] = useState<Sim | null>(null);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const all = actionsFor(status, { singleStore, blockers, hasMaterialRequest, practice });
  const actions = transferOnly ? all.filter((a) => a.key === "transfer") : all;
  if (!actions.length) return null;

  const runners: Record<ActionKey, () => Promise<unknown>> = {
    close_collecting: () => closeCollecting(cycle),
    reopen_collecting: () => reopenCollecting(cycle),
    raise_order: () => createMaterialRequest(cycle),
    mark_received: () => markReceived(cycle),
    simulate_delivery: () => simulateDelivery(cycle),
    end_practice: () => endPractice(cycle),
    cancel_order: () => cancelOrder(cycle),
    publish: () => publishAllocation(cycle),
    transfer: () => transferAllocation(cycle),
    close_cycle: () => closeCycle(cycle),
  };

  async function run(a: StageAction) {
    if (a.key === "simulate_delivery") {
      setDeliveryOpen(true);
      return;
    }
    if (!(await confirm({ ...a.confirm, destructive: !!a.destructive }))) return;
    setBusy(true);
    setRunning(a.key);
    try {
      const out = await runners[a.key]();
      if (a.key === "end_practice") {
        push(`Practice ended. Deleted ${describeDeleted((out as { deleted: Record<string, number> }).deleted)}`, "ok");
        setSim(null);
        await onChanged();
        return;
      }
      if (isSimulatedOrder(out)) {
        setSim({ kind: "order", preview: out.preview });
        push("Order simulated, nothing was created", "ok");
        await onChanged();
        return;
      }
      if (isSimulatedTransfer(out)) {
        setSim({ kind: "transfer", entries: out.entries });
        push("Transfer simulated, nothing was moved", "ok");
        await onChanged();
        return;
      }
      setSim(null);
      const skipped = (out as { skipped?: unknown[] } | null)?.skipped?.length || 0;
      push(skipped ? `${a.done}, ${skipped} skipped` : typeof out === "string" ? `${a.done}: ${out}` : a.done, skipped ? "err" : "ok");
      await onChanged();
    } catch (e) {
      push((e as Error).message || "That did not work", "err");
    } finally {
      setRunning(null);
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-4" data-testid="stage-actions">
        {actions.map((a) => {
          const Icon = ICONS[a.key];
          const blocked = !!a.disabledReason;
          return (
            <div key={a.key} className="flex flex-col gap-1">
              <Button
                variant={a.primary ? "default" : "outline"}
                disabled={busy || blocked}
                aria-busy={running === a.key || undefined}
                onClick={() => void run(a)}
              >
                <Icon className="mr-1 size-4" /> {a.label}
              </Button>
              {blocked && (
                <span className="max-w-xs text-xs text-muted-foreground">{a.disabledReason}</span>
              )}
            </div>
          );
        })}
      </div>
      {sim && <SimulationPanel sim={sim} />}
      <SimulateDeliveryDialog
        open={deliveryOpen}
        onOpenChange={setDeliveryOpen}
        lines={lines}
        onSubmit={async (received) => {
          setBusy(true);
          try {
            await simulateDelivery(cycle, received);
            push("Delivery simulated", "ok");
            setDeliveryOpen(false);
            await onChanged();
          } catch (e) {
            push((e as Error).message || "That did not work", "err");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

export function PracticePill({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={className} data-testid="practice-pill">
      Practice
    </Badge>
  );
}

/** What the practice step would have done, drawn so it cannot be mistaken for a record. */
function SimulationPanel({ sim }: { sim: Sim }) {
  if (sim.kind === "order") {
    const p = sim.preview;
    return (
      <section aria-label="Simulated order" className="rounded-lg border bg-card p-4 text-sm">
        <h3 className="font-medium">This is the order that would be raised — nothing was created</h3>
        <p className="mt-1 text-muted-foreground">
          Material Request rows, with the store they deliver to and the cost centre they are charged to.
        </p>
        <table className="mt-3 w-full">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-1 font-normal">Chemical</th>
              <th className="py-1 font-normal">Store</th>
              <th className="py-1 font-normal">Cost centre</th>
              <th className="py-1 text-right font-normal">Qty</th>
              <th className="py-1 text-right font-normal">Value</th>
            </tr>
          </thead>
          <tbody>
            {p.rows.map((r, i) => (
              <tr key={`${r.item_code}-${r.farm || ""}-${i}`} className="border-t">
                <td className="py-1">{r.item_name || r.item_code}</td>
                <td className="py-1">{r.warehouse || r.farm || "General store"}</td>
                <td className="py-1">{r.cost_center || "—"}</td>
                <td className="py-1 text-right tabular-nums">
                  {fmtQty(r.qty)} {r.uom}
                </td>
                <td className="py-1 text-right tabular-nums">{fmtQty(r.amount)}</td>
              </tr>
            ))}
            <tr className="border-t font-medium">
              <td className="py-1" colSpan={4}>
                Total
              </td>
              <td className="py-1 text-right tabular-nums">{fmtQty(p.total)}</td>
            </tr>
          </tbody>
        </table>
      </section>
    );
  }
  return (
    <section aria-label="Simulated transfers" className="rounded-lg border bg-card p-4 text-sm">
      <h3 className="font-medium">These transfers would be posted — nothing was moved</h3>
      {sim.entries.length === 0 && <p className="mt-2 text-muted-foreground">No farm had anything to move.</p>}
      <ul className="mt-2 flex flex-col gap-3">
        {sim.entries.map((e, i) => (
          <li key={`${e.farm}-${e.to_warehouse}-${i}`}>
            <p className="font-medium">{e.farm}</p>
            <p className="text-muted-foreground">
              {e.from_warehouse} to {e.to_warehouse}
            </p>
            <p className="tabular-nums">
              {e.items.map((it) => `${it.item_code} ${fmtQty(it.qty)}${it.uom ? ` ${it.uom}` : ""}`).join(", ")}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SimulateDeliveryDialog({
  open,
  onOpenChange,
  lines,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  lines: CycleLine[];
  onSubmit: (received: Record<string, number>) => Promise<void>;
}) {
  const ordered = lines.filter((l) => l.approved_qty > 0);
  const [qty, setQty] = useState<Record<string, string>>({});
  const value = (l: CycleLine) => qty[l.item_code] ?? String(l.approved_qty);
  const bad = ordered.some((l) => {
    const n = Number(value(l));
    return !Number.isFinite(n) || n < 0;
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Simulate delivery</DialogTitle>
          <DialogDescription>
            Each chemical arrives as ordered. Lower a quantity to practise a short delivery.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-2">
          {ordered.map((l) => (
            <li key={l.item_code} className="flex items-center justify-between gap-3 text-sm">
              <div>
                <div className="font-medium">{l.item_name || l.item_code}</div>
                <div className="text-xs text-muted-foreground">
                  Ordered {fmtQty(l.approved_qty)} {l.uom}
                </div>
              </div>
              <Input
                aria-label={`Received ${l.item_name || l.item_code}`}
                className="w-28 text-right tabular-nums"
                inputMode="decimal"
                value={value(l)}
                onChange={(e) => setQty((q) => ({ ...q, [l.item_code]: e.target.value }))}
              />
            </li>
          ))}
        </ul>
        <Button
          disabled={bad || ordered.length === 0}
          onClick={() =>
            void onSubmit(Object.fromEntries(ordered.map((l) => [l.item_code, Number(value(l))])))
          }
        >
          Receive
        </Button>
      </DialogContent>
    </Dialog>
  );
}
