/**
 * A stock entry opened from the unaccounted views: what moved out, when, and
 * who moved it. Unaccounted spend has only the stock entry and its price to go
 * on, so this shows both in full. Loads the entry when opened.
 */
import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableRowsSkeleton, TextSkeleton } from "@/components/Loading";
import { fetchStockEntryDetail, type StockEntryDetail } from "@/lib/finance-api";
import { errorText } from "@/lib/errors";
import { makeMoney } from "./format";

/** posting date + time as one readable stamp; the time is dropped when absent. */
export function movedOutAt(date: string, time: string): string {
  const t = (time || "").split(".")[0].slice(0, 5);
  return t ? `${date} ${t}` : date;
}

export function StockEntryModal({
  name,
  currency,
  onClose,
}: {
  /** the stock entry to show; null keeps the modal closed */
  name: string | null;
  currency?: string;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<StockEntryDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!name) return;
    let alive = true;
    setDetail(null);
    setError(null);
    fetchStockEntryDetail(name)
      .then((d) => alive && setDetail(d))
      .catch((e) => alive && setError(errorText(e, "Could not load this stock entry")));
    return () => {
      alive = false;
    };
  }, [name]);

  const money = makeMoney(detail?.currency || currency);
  const num = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });

  return (
    <Dialog open={!!name} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="tabular-nums text-base">{name}</DialogTitle>
          <DialogDescription>
            {detail
              ? `${detail.stock_entry_type || detail.purpose || "Stock entry"} · moved out ${movedOutAt(detail.posting_date, detail.posting_time)}`
              : "What this stock entry moved out, and when."}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <p className="py-6 text-center text-sm text-destructive">{error}</p>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <Field label="Moved out">
                {detail ? movedOutAt(detail.posting_date, detail.posting_time) : <TextSkeleton width="14ch" />}
              </Field>
              <Field label="Made by">
                {detail ? (
                  <>
                    {detail.made_by_name}
                    {detail.made_by_name !== detail.made_by && (
                      <span className="ml-1 text-xs text-muted-foreground">{detail.made_by}</span>
                    )}
                  </>
                ) : (
                  <TextSkeleton width="14ch" />
                )}
              </Field>
              <Field label="From">
                {detail ? detail.from_warehouse || "—" : <TextSkeleton width="18ch" />}
              </Field>
              <Field label="To">
                {detail ? detail.to_warehouse || "—" : <TextSkeleton width="18ch" />}
              </Field>
              <Field label="Material request">
                {detail ? (
                  detail.material_requests.length ? (
                    detail.material_requests.join(", ")
                  ) : (
                    <span className="text-muted-foreground">None linked</span>
                  )
                ) : (
                  <TextSkeleton width="16ch" />
                )}
              </Field>
              <Field label="Work order">
                {detail ? detail.work_order || <span className="text-muted-foreground">None</span> : <TextSkeleton width="12ch" />}
              </Field>
            </dl>
            {detail?.remarks ? (
              <p className="text-xs text-muted-foreground">{detail.remarks}</p>
            ) : null}

            <div className="max-h-[50vh] overflow-auto rounded-md border">
              <Table aria-label="Items moved" className="text-sm">
                <TableHeader className="sticky top-0 bg-card">
                  <TableRow>
                    <TableHead>Item</TableHead>
                    <TableHead className="text-right">Qty</TableHead>
                    <TableHead>UOM</TableHead>
                    <TableHead className="text-right">Rate</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail ? (
                    detail.items.map((i, idx) => (
                      <TableRow key={`${i.item_code}-${idx}`}>
                        <TableCell>
                          <span className="font-medium">{i.item_name || i.item_code}</span>{" "}
                          <span className="tabular-nums text-xs text-muted-foreground">{i.item_code}</span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{num.format(i.qty)}</TableCell>
                        <TableCell>{i.uom || ""}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(i.rate)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(i.amount)}</TableCell>
                      </TableRow>
                    ))
                  ) : (
                    <TableRowsSkeleton cols={5} rows={3} />
                  )}
                </TableBody>
              </Table>
            </div>
            {detail && (
              <p className="text-right text-sm">
                Total{" "}
                <span className="font-semibold tabular-nums">{money(detail.total)}</span>
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-[0.7rem] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
