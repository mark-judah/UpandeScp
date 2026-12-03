/**
 * Review unused products — the dry-run list of spray products nobody sprays any
 * more, with an Apply that retires them, and a Retired tab to put any back.
 *
 * Retiring only hides a product from the Application Plan pickers. The Item, its
 * rates and stock, and every past plan or report that names it are untouched.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { FilterSelect } from "@/components/FilterSelect";
import { TableRowsSkeleton } from "@/components/Loading";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorText } from "@/lib/errors";
import {
  applyRetireUnusedProducts, fetchRetiredProducts, restoreProducts, reviewUnusedProducts,
  type RetiredProductRow, type UnusedProductsReview,
} from "@/lib/settings-api";

const WINDOWS: Record<string, number> = { "6 months": 183, "1 year": 365, "2 years": 730 };
const DEFAULT_WINDOW = "1 year";

type TabKey = "review" | "retired";

export function UnusedProductsDialog({
  open,
  onOpenChange,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** a product was retired or restored: the catalogue behind the dialog should reload */
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<TabKey>("review");
  const [windowLabel, setWindowLabel] = useState(DEFAULT_WINDOW);
  const [review, setReview] = useState<UnusedProductsReview | null>(null);
  const [retired, setRetired] = useState<RetiredProductRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const days = WINDOWS[windowLabel] ?? 365;

  const loadReview = useCallback(() => {
    setReview(null);
    setError(null);
    reviewUnusedProducts(days)
      .then(setReview)
      .catch((e) => setError(errorText(e)));
  }, [days]);

  const loadRetired = useCallback(() => {
    setRetired(null);
    setError(null);
    fetchRetiredProducts()
      .then(setRetired)
      .catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    if (!open) return;
    if (tab === "review") loadReview();
    else loadRetired();
  }, [open, tab, loadReview, loadRetired]);

  const apply = async () => {
    if (!review?.items.length) return;
    setBusy(true);
    try {
      const done = await applyRetireUnusedProducts(days);
      toast.show(
        `Retired ${done.retired} product${done.retired === 1 ? "" : "s"}. They are out of the plan pickers; nothing was deleted.`,
        "ok",
      );
      onChanged?.();
      loadReview();
    } catch (e) {
      toast.show(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  };

  const restore = async (item: string) => {
    setBusy(true);
    try {
      await restoreProducts([item]);
      toast.show(`${item} is back in the spray products.`, "ok");
      setRetired((rows) => (rows || []).filter((r) => r.item !== item));
      onChanged?.();
    } catch (e) {
      toast.show(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  };

  const summary = useMemo(() => {
    if (!review) return null;
    const t = review.by_type;
    return `${review.to_retire} of ${review.total_active} to retire (${t.Chemical ?? 0} chemicals, ${t.Foliar ?? 0} foliars)`;
  }, [review]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>Unused spray products</DialogTitle>
          <DialogDescription>
            Products not sprayed on any farm in the window, and foliars never put on a plan, are moved
            out of the spray products. Plans, reports, rates and stock keep them; only the plan
            pickers stop offering them.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs value={tab} onValueChange={(v) => setTab(v as TabKey)}>
            <TabsList>
              <TabsTrigger value="review">Review</TabsTrigger>
              <TabsTrigger value="retired">Retired</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === "review" ? (
            <FilterSelect
              label="Not sprayed for"
              value={windowLabel}
              onChange={setWindowLabel}
              options={Object.keys(WINDOWS)}
              format={(o) => `Not sprayed for ${o}`}
            />
          ) : null}
        </div>

        {error ? <div className="text-xs text-destructive">{error}</div> : null}

        {tab === "review" ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span aria-live="polite">
                {summary ?? "Counting..."}
                {review
                  ? `. Kept: ${review.kept.used} used, ${review.kept.open_plan} on an open plan, ${review.kept.recent} new, ${review.kept.in_stock} in stock.`
                  : ""}
              </span>
              <Button size="sm" onClick={apply} disabled={busy || !review?.items.length}>
                Retire {review?.items.length ?? 0}
              </Button>
            </div>
            <div className="max-h-[50vh] overflow-auto rounded-md border">
              <Table aria-busy={!review || undefined}>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="w-24">Type</TableHead>
                    <TableHead className="w-28">Last sprayed</TableHead>
                    <TableHead>Why</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!review && <TableRowsSkeleton cols={4} rows={8} />}
                  {review?.items.map((r) => (
                    <TableRow key={r.item}>
                      <TableCell>
                        <div className="text-xs font-semibold">{r.item_name}</div>
                        <div className="font-mono text-[0.65rem] text-muted-foreground">#{r.item}</div>
                      </TableCell>
                      <TableCell className="text-xs">{r.type}</TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {r.last_used ?? "Never"}
                        {r.last_used_farm ? (
                          <div className="text-[0.65rem] text-muted-foreground">{r.last_used_farm}</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{r.reason}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {review && !review.items.length ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  Nothing to retire. Every spray product is in use.
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <div className="max-h-[55vh] overflow-auto rounded-md border">
            <Table aria-busy={!retired || undefined}>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="w-24">Type</TableHead>
                  <TableHead className="w-28">Retired on</TableHead>
                  <TableHead>Why</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {!retired && <TableRowsSkeleton cols={5} rows={6} />}
                {retired?.map((r) => (
                  <TableRow key={r.item}>
                    <TableCell>
                      <div className="text-xs font-semibold">{r.item_name}</div>
                      <div className="font-mono text-[0.65rem] text-muted-foreground">#{r.item}</div>
                    </TableCell>
                    <TableCell className="text-xs">{r.type}</TableCell>
                    <TableCell className="text-xs tabular-nums">{r.retired_on ?? ""}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.reason}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => restore(r.item)}>
                        Restore
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {retired && !retired.length ? (
              <div className="py-10 text-center text-sm text-muted-foreground">No retired products.</div>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
