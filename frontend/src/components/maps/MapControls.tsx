/**
 * The map's own controls, top right, in place of MapLibre's: a zoom pill (+ / −), and under it two
 * round buttons — the 2D / 3D view and the basemap (Layers).
 *
 * Motion (charles-ux-animation): map controls are pressed many times a session, so they don't
 * scale on press, they darken at once; hover only where a real pointer hovers. The 2D / 3D label
 * cross-fades into the next one (icon swap). The basemap menu grows out of its button
 * (160 ms in, 120 ms out, from 0.95). Every target is 40 px (mouse) and labelled for screen readers.
 */
import { useState, useSyncExternalStore } from "react";
import { Box, Check, Layers, Minus, Plus, Square } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { BASEMAPS, swatchFor, type BasemapId } from "@/pages/maps/basemaps";
import { getResolved, subscribeTheme } from "@/lib/theme";
import "./map-controls.css";

export interface MapControlsProps {
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** the view is tilted (3D); omitted = no 2D / 3D button */
  is3d?: boolean;
  onToggle3d?: () => void;
  /** Fade the 2D / 3D button out and make it inert (a page with its own view switcher, e.g. an open block). Its place is kept. */
  hide3d?: boolean;
  basemap: BasemapId;
  onBasemap: (id: BasemapId) => void;
}

const ROUND = "scp-map-ctl grid h-10 w-10 place-items-center rounded-full border border-border bg-card/95 text-foreground shadow-[var(--sd-shadow-1)] backdrop-blur-sm";

export function MapControls({ onZoomIn, onZoomOut, is3d, onToggle3d, hide3d, basemap, onBasemap }: MapControlsProps) {
  const [open, setOpen] = useState(false);
  const dark = useSyncExternalStore(subscribeTheme, () => getResolved() === "dark");
  return (
    <div className="pointer-events-none absolute right-3 top-3 z-[var(--z-map-control)] flex flex-col items-center gap-2" data-testid="map-controls">
      <div
        role="group"
        aria-label="Zoom"
        className="pointer-events-auto flex w-10 flex-col overflow-hidden rounded-full border border-border bg-card/95 shadow-[var(--sd-shadow-1)] backdrop-blur-sm"
      >
        <button type="button" className="scp-map-ctl grid h-10 w-10 place-items-center text-foreground" aria-label="Zoom in" title="Zoom in" onClick={onZoomIn}>
          <Plus className="h-4 w-4" />
        </button>
        <span aria-hidden className="mx-2.5 h-px bg-border" />
        <button type="button" className="scp-map-ctl grid h-10 w-10 place-items-center text-foreground" aria-label="Zoom out" title="Zoom out" onClick={onZoomOut}>
          <Minus className="h-4 w-4" />
        </button>
      </div>

      {onToggle3d ? (
        <button
          type="button"
          className={cn(ROUND, "scp-view-btn pointer-events-auto")}
          data-hidden={hide3d ? "true" : undefined}
          inert={hide3d ? true : undefined}
          aria-label={is3d ? "Switch to top view (2D)" : "Switch to tilted view (3D)"}
          title={is3d ? "Top view (2D)" : "Tilted view (3D)"}
          onClick={onToggle3d}
        >
          {/* shows the view it switches to: a square (top view) from the tilted view, a cube (tilted view)
              from the top view; the two icons cross-fade */}
          <span className={cn("scp-swap", is3d && "is-3d")} aria-hidden>
            <span className="to-2d">
              <Square className="h-4 w-4" />
            </span>
            <span className="to-3d">
              <Box className="h-4 w-4" />
            </span>
          </span>
        </button>
      ) : null}

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={cn(ROUND, "pointer-events-auto", open && "bg-muted")} aria-label="Map layers" title="Map layers">
            <Layers className="h-4 w-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent side="left" align="start" sideOffset={8} className="scp-map-layers w-60 p-1.5">
          <div className="px-2 pb-1 pt-1 text-[11px] font-medium text-muted-foreground">Map</div>
          <div role="radiogroup" aria-label="Map" className="flex flex-col">
            {BASEMAPS.map((b) => {
              const on = b.id === basemap;
              return (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    onBasemap(b.id);
                    setOpen(false);
                  }}
                  className={cn("scp-map-ctl flex min-h-10 items-center gap-2.5 rounded-xl px-2 py-1.5 text-left", on && "bg-muted")}
                >
                  <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border border-border" style={{ background: swatchFor(b, dark) }} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm leading-tight">{b.label}</span>
                    <span className="block truncate text-[11px] leading-tight text-muted-foreground">{b.source}</span>
                  </span>
                  {on ? <Check className="h-4 w-4 shrink-0 text-foreground" aria-hidden /> : null}
                </button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
