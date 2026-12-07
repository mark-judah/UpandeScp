import * as React from "react";
import { cn } from "@/lib/utils";
import { useGroupScopeSlot } from "@/components/group-scope";

/** One toolbar control, optionally scoped to the tabs it applies to. */
export type ToolbarFilter = {
  key: string;
  /** the tab ids this control applies to; omit for "every tab" */
  tabs?: string[];
  node: React.ReactNode;
};

/**
 * The one controls row every SCP page uses: tabs / segmented control on the
 * LEFT, then ALL of the page's filters and action buttons (refresh, New ...)
 * on the RIGHT, on the same row. It wraps only when it must (a phone).
 *
 * ORDER, enforced here: the place picker first, then the page's own filters
 * (pest / disease Observations, toggles), then tools, and the DATE picker last
 * at the far end. A control marked `data-header-date` (DateRangePicker,
 * WeekPicker) is sorted last by CSS whatever order the page wrote it in.
 *
 * `filters` may be tagged with the `tabs` they apply to. With `tab` set, a
 * filter that does not apply to the active tab is hidden (faded and collapsed,
 * not unmounted, so its state survives a tab switch); `motion-reduce` turns
 * the transition off. Untagged filters and plain `children` always show.
 */
export function PageToolbar({
  left,
  children,
  filters,
  tab,
  className,
}: {
  /** tabs / segmented control */
  left?: React.ReactNode;
  /** filters, toggles, Clear and icon tools shown on every tab */
  children?: React.ReactNode;
  /** tab-scoped filters, rendered before `children` */
  filters?: ToolbarFilter[];
  /** the active tab id, matched against each filter's `tabs` */
  tab?: string;
  className?: string;
}) {
  const scoped = (filters ?? []).filter((f) => f.node);
  // Inside a crop group, the group's crop dropdown leads the controls (group-scope).
  const groupPicker = useGroupScopeSlot();
  if (!left && !children && !scoped.length && !groupPicker) return null;
  // The DATE filters (key starting "date") close the row, after every other
  // filter and the tools: place, observations, the rest, then the date.
  const isDate = (f: ToolbarFilter) => /^date/.test(f.key);
  const before = scoped.filter((f) => !isDate(f));
  const dates = scoped.filter(isDate);
  const renderFilter = (f: ToolbarFilter) => {
    const shown = !f.tabs || tab === undefined || f.tabs.includes(tab);
    return (
      <div
        key={f.key}
        data-filter={f.key}
        data-state={shown ? "shown" : "hidden"}
        aria-hidden={shown ? undefined : true}
        inert={shown ? undefined : true}
        className={cn(
          "flex items-center transition-all duration-200 ease-out motion-reduce:transition-none",
          shown
            ? "visible max-w-[48rem] pl-2 opacity-100"
            : "invisible max-w-0 overflow-hidden pl-0 opacity-0",
        )}
      >
        {f.node}
      </div>
    );
  };
  return (
    <div
      data-testid="page-toolbar"
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-2", className)}
    >
      {left ? (
        <div data-slot="left" className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {left}
        </div>
      ) : null}
      {children || scoped.length || groupPicker ? (
        <div data-slot="right" className="ml-auto flex min-w-0 flex-wrap items-center justify-end">
          {groupPicker ? (
            <div data-filter="crops" className="flex items-center pl-2">
              {groupPicker}
            </div>
          ) : null}
          {before.map(renderFilter)}
          {children ? (
            <div
              data-slot="tools"
              className="flex min-w-0 flex-wrap items-center justify-end gap-2 pl-2 [&>[data-header-date]]:order-last"
            >
              {children}
            </div>
          ) : null}
          {dates.map(renderFilter)}
        </div>
      ) : null}
    </div>
  );
}
