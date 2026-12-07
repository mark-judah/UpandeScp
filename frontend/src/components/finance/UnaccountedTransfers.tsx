/**
 * The unaccounted stock entries, one row each, paged on the server. Click a
 * row to open the stock entry (what moved out, and when). Spend with no work
 * order target has nothing else to show for itself, so this is how it is traced.
 */
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LoadProgress, TableRowsSkeleton } from "@/components/Loading";
import { Pager } from "@/components/Pager";
import { NONE_KEY, fetchUnaccountedTransfers, type UnaccountedTransfers as Payload } from "@/lib/finance-api";
import { errorText } from "@/lib/errors";
import { StockEntryModal } from "./StockEntryModal";
import { makeMoney } from "./format";

export const TRANSFERS_PAGE_SIZE = 20;

export function UnaccountedTransfers({
  from,
  to,
  crop,
  farm,
  materialRequest,
  issuedBy,
  currency,
  onClearFilter,
  title = "Unaccounted transfers",
}: {
  from: string;
  to: string;
  crop?: string;
  farm?: string;
  /** narrow to one request (NONE_KEY: no request recorded) */
  materialRequest?: string;
  /** narrow to one issuer (NONE_KEY: none recorded) */
  issuedBy?: string;
  currency?: string;
  onClearFilter?: () => void;
  title?: string;
}) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  // A new filter or period starts again at the first page.
  useEffect(() => setPage(1), [from, to, crop, farm, materialRequest, issuedBy]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fetchUnaccountedTransfers(from, to, { crop, farm, materialRequest, issuedBy, page, pageSize: TRANSFERS_PAGE_SIZE })
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(errorText(e, "Could not load the transfers")))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [from, to, crop, farm, materialRequest, issuedBy, page]);

  const money = makeMoney(currency);
  const pending = !data && !error;
  const narrowed = materialRequest || issuedBy;
  const label = (v?: string) => (v === NONE_KEY ? "none recorded" : v);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <span>
            Stock entries that could not be tied to a greenhouse. Click one to see what moved out
            and when.
          </span>
          {narrowed && (
            <button
              type="button"
              onClick={onClearFilter}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--sd-bg-soft)] px-2.5 py-0.5 text-xs font-medium text-foreground"
              aria-label="Clear transfer filter"
            >
              {materialRequest ? `Request: ${label(materialRequest)}` : `Issued by: ${label(issuedBy)}`}
              <X className="h-3 w-3" />
            </button>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="min-w-0 p-0">
        <LoadProgress active={loading && !!data} />
        {error ? (
          <p className="px-4 py-6 text-center text-sm text-destructive">{error}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table aria-label="Unaccounted transfers" className="text-sm">
              <TableHeader>
                <TableRow>
                  <TableHead>Stock entry</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>Material request</TableHead>
                  <TableHead>Issued by</TableHead>
                  <TableHead className="text-right">Items</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pending ? (
                  <TableRowsSkeleton cols={7} rows={5} />
                ) : !data?.rows.length ? (
                  <TableRow>
                    <TableCell colSpan={7} className="py-6 text-center text-xs text-muted-foreground">
                      No unaccounted transfers in this period.
                    </TableCell>
                  </TableRow>
                ) : (
                  data.rows.map((r) => (
                    <TableRow
                      key={r.stock_entry}
                      className="cursor-pointer"
                      tabIndex={0}
                      onClick={() => setOpen(r.stock_entry)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setOpen(r.stock_entry);
                        }
                      }}
                    >
                      <TableCell className="whitespace-nowrap tabular-nums text-xs font-medium">
                        {r.stock_entry}
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">{r.posting_date}</TableCell>
                      <TableCell>{r.from_warehouse || "—"}</TableCell>
                      <TableCell>{r.material_request || "—"}</TableCell>
                      <TableCell>{r.issued_by_name || r.issued_by || "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.items}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(r.value)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        )}
        {data && (
          <Pager
            page={page}
            pageSize={TRANSFERS_PAGE_SIZE}
            total={data.total}
            onPage={setPage}
            loading={loading}
            noun="transfers"
          />
        )}
      </CardContent>
      <StockEntryModal name={open} currency={currency} onClose={() => setOpen(null)} />
    </Card>
  );
}
