/**
 * The crop dropdown of a crop group's pages — the block pickers' sibling: one pill
 * in the toolbar opening a list of the group's crops, each with its scouting unit.
 *
 * Multi mode (a view in MULTI_CROP_VIEWS): "All crops" on top, a checkbox per crop,
 * the popover stays open while ticking; unticking the last crop goes back to all.
 * Single mode (every other view, for now): pick one crop, the popover closes, and a
 * quiet note beside the pill says the page shows one crop at a time.
 *
 * `selected` holds crop slugs; `onChange` gets the new list — [] means every crop.
 */
import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HEADER_PILL } from "@/components/header-controls";
import type { GroupCrop } from "@/lib/crop-groups";
import { cn } from "@/lib/utils";

export function scopePillText(crops: GroupCrop[], selected: string[], multi: boolean): string {
  const picked = crops.filter((c) => selected.includes(c.slug));
  if (!multi) return picked[0]?.label ?? crops[0]?.label ?? "";
  if (!picked.length || picked.length === crops.length)
    return crops.length === 1 ? crops[0].label : `All ${crops.length} crops`;
  return picked.length === 1 ? picked[0].label : `${picked.length} crops`;
}

/** Ticking a crop in multi mode: the next selection, [] meaning "all". Pure. */
export function toggleCrop(crops: GroupCrop[], selected: string[], slug: string): string[] {
  const all = crops.map((c) => c.slug);
  const current = selected.length ? selected : all;
  const next = current.includes(slug) ? current.filter((s) => s !== slug) : [...current, slug];
  const ordered = all.filter((s) => next.includes(s));
  return ordered.length === 0 || ordered.length === all.length ? [] : ordered;
}

export function CropScopePicker({
  groupLabel,
  crops,
  selected,
  multi,
  onChange,
  className,
}: {
  groupLabel: string;
  crops: GroupCrop[];
  selected: string[];
  multi: boolean;
  onChange: (next: string[]) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const shown = selected.length ? selected : crops.map((c) => c.slug);
  const allOn = shown.length === crops.length;
  const label = `${groupLabel} crops`;

  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="crop-scope-picker">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            aria-haspopup="listbox"
            className={cn(
              "inline-flex min-w-0 max-w-[16rem] items-center justify-between border text-foreground focus:outline-none",
              HEADER_PILL,
              className,
            )}
          >
            <span className="truncate">{scopePillText(crops, selected, multi)}</span>
            <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-1.5">
          <div
            role="listbox"
            aria-label={label}
            aria-multiselectable={multi || undefined}
            className="max-h-72 overflow-y-auto"
          >
            <div className="px-2 pb-1 pt-1.5 text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground">
              {groupLabel}
            </div>
            {multi && (
              <div
                role="option"
                aria-selected={allOn}
                onClick={() => onChange([])}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium hover:bg-muted"
              >
                <Checkbox checked={allOn} tabIndex={-1} aria-hidden className="pointer-events-none" />
                <span className="flex-1">All crops</span>
              </div>
            )}
            {crops.map((c) => {
              const on = shown.includes(c.slug) && (multi || shown[0] === c.slug);
              return (
                <div
                  key={c.slug}
                  role="option"
                  aria-selected={on}
                  onClick={() => {
                    if (multi) onChange(toggleCrop(crops, selected, c.slug));
                    else {
                      onChange([c.slug]);
                      setOpen(false);
                    }
                  }}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-md py-1.5 pr-2 text-sm hover:bg-muted",
                    multi ? "pl-6" : "pl-2",
                    !multi && on && "bg-muted",
                  )}
                >
                  {multi ? (
                    <Checkbox checked={on} tabIndex={-1} aria-hidden className="pointer-events-none" />
                  ) : (
                    <Check className={cn("h-3.5 w-3.5 shrink-0", on ? "opacity-100" : "opacity-0")} aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate">{c.label}</span>
                  {c.unit && (
                    <span className="shrink-0 text-[11px] text-muted-foreground">{c.unit.toLowerCase()}s</span>
                  )}
                </div>
              );
            })}
          </div>
          {!multi && (
            <p className="border-t px-2 pb-1 pt-2 text-[11px] leading-snug text-muted-foreground">
              This page shows one crop at a time for now.
            </p>
          )}
        </PopoverContent>
      </Popover>
      {!multi && (
        <span className="hidden text-[11px] text-muted-foreground md:inline" data-testid="single-crop-note">
          One crop at a time here
        </span>
      )}
    </div>
  );
}
