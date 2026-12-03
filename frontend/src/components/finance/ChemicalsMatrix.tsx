/**
 * Finance ▸ Chemicals: item x greenhouse (block, for crops that have no
 * greenhouses). Rows are every chemical and foliar that left the store in the
 * period, columns are where it went, and the last column, Unaccounted, is stock
 * that could not be tied to a greenhouse (no work order, or a plan with no pest
 * or disease). Cost is the stock entry valuation, the same figure every other
 * Finance view uses, so the grand total here is the page's total.
 *
 * Rows are paged on the server; column totals and the grand total always cover
 * every row. Hover a cell for the quantity behind it.
 */
import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { LoadProgress, TableRowsSkeleton, TextSkeleton } from "@/components/Loading";
import { FilterSelect } from "@/components/FilterSelect";
import { PageToolbar } from "@/components/PageToolbar";
import { SearchInput } from "@/components/SearchInput";
import { Pager } from "@/components/Pager";
import { UNACCOUNTED_KEY, fetchChemicalMatrix, type ChemicalMatrix, type MatrixCell } from "@/lib/finance-api";
import { errorText } from "@/lib/errors";
import { UnaccountedTransfers } from "./UnaccountedTransfers";
import { makeMoney } from "./format";

export const MATRIX_PAGE_SIZE = 25;
const STICKY = "sticky left-0 z-20 bg-card after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-border";

/** What a column is called: only the rose crop has greenhouses. */
export function placeNoun(crop?: string): string {
  return !crop || crop.toLowerCase().startsWith("rose") ? "Greenhouse" : "Block";
}

function Qty({ cell, uom, children }: { cell: MatrixCell; uom?: string | null; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help">{children}</span>
      </TooltipTrigger>
      <TooltipContent>
        <span className="tabular-nums">
          {new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(cell.qty)} {uom || ""}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

export function ChemicalsMatrix({ from, to, crop }: { from: string; to: string; crop?: string }) {
  const [farm, setFarm] = useState("");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ChemicalMatrix | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [farms, setFarms] = useState<string[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => setPage(1), [from, to, crop, farm, debounced]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fetchChemicalMatrix(from, to, { crop, farm, page, pageSize: MATRIX_PAGE_SIZE, query: debounced })
      .then((d) => {
        if (!alive) return;
        setData(d);
        // The picker keeps every farm even while one is chosen.
        setFarms(d.farm_options);
      })
      .catch((e) => alive && setError(errorText(e, "Could not load the chemicals matrix")))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [from, to, crop, farm, page, debounced]);

  const money = makeMoney(data?.currency);
  const noun = placeNoun(crop);
  const pending = !data && !error;

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex min-w-0 flex-col gap-4">
        <PageToolbar
          left={
            <SearchInput
              size="md"
              className="w-64"
              value={query}
              onChange={setQuery}
              placeholder="Search chemical or foliar"
              aria-label="Search chemicals"
            />
          }
        >
          <FilterSelect
            label="Farm"
            value={farm}
            onChange={setFarm}
            options={farms}
            allLabel="All farms"
          />
        </PageToolbar>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span>
            Total spend:{" "}
            {data ? (
              <span className="font-semibold tabular-nums text-foreground">{money(data.grand_total)}</span>
            ) : (
              <TextSkeleton width="10ch" />
            )}
          </span>
          {data && data.unaccounted_total > 0 && (
            <span>
              Unaccounted:{" "}
              <span className="font-medium tabular-nums text-foreground">{money(data.unaccounted_total)}</span>
            </span>
          )}
          <span>
            {from} → {to}
          </span>
        </div>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Chemicals and foliars by {noun.toLowerCase()}</CardTitle>
            <CardDescription>
              What was spent, on which {noun.toLowerCase()}, and the totals. Unaccounted is stock moved
              with no {noun.toLowerCase()} to put it against. Hover a figure for the quantity.
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 p-0">
            <LoadProgress active={loading && !!data} />
            {error ? (
              <p className="px-4 py-8 text-center text-sm text-destructive">{error}</p>
            ) : (
              <div className="overflow-x-auto">
                <Table aria-label="Chemicals matrix" className="text-sm">
                  <TableHeader>
                    <TableRow>
                      <TableHead className={`${STICKY} text-left`}>Chemical / foliar</TableHead>
                      {(data?.columns || []).map((c) => (
                        <TableHead
                          key={c.key}
                          className={
                            c.key === UNACCOUNTED_KEY
                              ? "whitespace-nowrap text-right text-amber-700 dark:text-amber-500"
                              : "whitespace-nowrap text-right"
                          }
                          title={c.farm || undefined}
                        >
                          {c.label}
                        </TableHead>
                      ))}
                      <TableHead className="whitespace-nowrap text-right font-semibold">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pending ? (
                      <TableRowsSkeleton cols={5} rows={6} />
                    ) : !data?.rows.length ? (
                      <TableRow>
                        <TableCell
                          colSpan={(data?.columns.length || 0) + 2}
                          className="py-8 text-center text-sm text-muted-foreground"
                        >
                          No chemical or foliar left the store in this period.
                        </TableCell>
                      </TableRow>
                    ) : (
                      data.rows.map((r) => (
                        <TableRow key={r.item_code}>
                          <TableCell className={`${STICKY} whitespace-nowrap font-medium`}>
                            {r.item_name}{" "}
                            <span className="tabular-nums text-xs font-normal text-muted-foreground">
                              {r.item_code}
                            </span>
                            {r.kind === "foliar" && (
                              <span className="ml-1.5 rounded-full bg-[var(--sd-bg-soft)] px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                Foliar
                              </span>
                            )}
                          </TableCell>
                          {data.columns.map((c) => {
                            const cell = r.cells[c.key];
                            return (
                              <TableCell key={c.key} className="text-right tabular-nums">
                                {cell ? (
                                  <Qty cell={cell} uom={r.uom}>
                                    {cell.value ? money(cell.value) : "0"}
                                  </Qty>
                                ) : (
                                  <span className="text-muted-foreground/40">—</span>
                                )}
                              </TableCell>
                            );
                          })}
                          <TableCell className="text-right font-semibold tabular-nums">
                            <Qty cell={r} uom={r.uom}>
                              {money(r.value)}
                            </Qty>
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                  {data && !!data.rows.length && (
                    <tfoot className="border-t-2">
                      <TableRow className="font-semibold">
                        <TableCell className={STICKY}>Total, all products</TableCell>
                        {data.columns.map((c) => (
                          <TableCell key={c.key} className="text-right tabular-nums">
                            {money(c.value)}
                          </TableCell>
                        ))}
                        <TableCell className="text-right tabular-nums">{money(data.grand_total)}</TableCell>
                      </TableRow>
                    </tfoot>
                  )}
                </Table>
              </div>
            )}
            {data && (
              <Pager
                page={page}
                pageSize={MATRIX_PAGE_SIZE}
                total={data.total_rows}
                onPage={setPage}
                loading={loading}
                noun="products"
              />
            )}
          </CardContent>
        </Card>

        <UnaccountedTransfers
          from={from}
          to={to}
          crop={crop}
          farm={farm || undefined}
          currency={data?.currency}
        />
      </div>
    </TooltipProvider>
  );
}
