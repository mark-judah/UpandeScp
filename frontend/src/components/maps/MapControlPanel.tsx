/**
 * A compact floating control on a map (bottom-right, inside MapPanelDock): where a page's legend / layer toggles / show-hide list lives now
 * that maps are full width with no docked rail. Collapses to its title row.
 * Place inside the map's `relative` container.
 */
import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useInMapPanelDock } from "./MapPanelDock";

export function MapControlPanel({
  title,
  count,
  children,
  defaultOpen = true,
  className,
  testId = "map-control-panel",
  forceClosed = false,
}: {
  title: ReactNode;
  count?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  /** Override the position (default sits under Leaflet's zoom + basemap
   *  buttons; MapLibre maps keep their zoom at top-right, so pass `top-3`). */
  className?: string;
  testId?: string;
  /** Fold to the title row while something else (a detail card) needs the room; the panel reopens as it was. */
  forceClosed?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const docked = useInMapPanelDock();
  return (
    <div
      data-testid={testId}
      className={cn(
        docked ? "relative w-[min(240px,calc(100vw-1rem))]" : "absolute left-3 top-[9.5rem] z-[var(--z-map-panel)] w-[min(240px,calc(100%-5rem))]",
        "rounded-2xl border bg-card/95 shadow-[var(--sd-shadow-1)] backdrop-blur",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open && !forceClosed}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[0.7rem] font-semibold uppercase tracking-wide text-muted-foreground"
      >
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {count != null ? <span className="tabular-nums font-normal">{count}</span> : null}
        <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && !forceClosed ? <div className="max-h-[min(30vh,18rem)] overflow-auto border-t p-2">{children}</div> : null}
    </div>
  );
}
