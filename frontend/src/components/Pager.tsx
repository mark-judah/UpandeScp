/**
 * The one pagination footer for lists and tables: "11-20 of 83", Prev / Next.
 * It holds no state; the page owns `page`. Pair it with `pageSlice` for a list
 * already in memory, or feed it the `total` a server-paged endpoint returns.
 */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
}

/** Clamp a page number into 1..last so a shrinking list never strands the view. */
export function clampPage(page: number, total: number, pageSize: number): number {
  return Math.min(Math.max(1, page), pageCount(total, pageSize));
}

export function pageSlice<T>(items: T[], page: number, pageSize: number): T[] {
  const p = clampPage(page, items.length, pageSize);
  return items.slice((p - 1) * pageSize, p * pageSize);
}

export function Pager({
  page,
  pageSize,
  total,
  onPage,
  loading,
  noun = "rows",
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  loading?: boolean;
  noun?: string;
}) {
  // One page or none: nothing to turn, so no footer.
  if (total <= pageSize) return null;
  const last = pageCount(total, pageSize);
  const p = clampPage(page, total, pageSize);
  const from = (p - 1) * pageSize + 1;
  const to = Math.min(total, p * pageSize);
  return (
    <nav
      aria-label="Pagination"
      className="flex items-center justify-between gap-3 border-t px-3 py-2"
    >
      <span className="text-xs text-muted-foreground tabular-nums">
        {from}-{to} of {total} {noun} · page {p} of {last}
      </span>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          onClick={() => onPage(p - 1)}
          disabled={p <= 1 || loading}
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          Prev
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          onClick={() => onPage(p + 1)}
          disabled={p >= last || loading}
        >
          Next
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </nav>
  );
}
