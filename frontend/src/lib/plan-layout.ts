/**
 * The Application Floor Plan's split: the map on the left, the planning column on the right.
 * Planning is where the work is (a block's plan form, team, tank mix, chemicals), so on a wide
 * screen it takes the larger share; the map keeps the rest (about 42%) and a floor width so it
 * stays usable. Below `lg` the two stack, each at full width.
 */
/** Written out whole: Tailwind finds classes by scanning for literal strings. */
export const PLAN_COLUMN_CLASS = "w-full shrink-0 lg:w-[58%] lg:min-h-0 lg:overflow-y-auto lg:pr-1";
export const MAP_COLUMN_CLASS =
  "relative min-h-[420px] w-full flex-1 overflow-hidden rounded-[20px] border border-border shadow-[var(--sd-shadow-1)] lg:min-h-0 lg:min-w-[24rem]";
