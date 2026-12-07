/**
 * The Application Floor Plan's split: the map on the left, the planning column on the right.
 * On a wide screen planning takes 35% (with a floor so the plan form stays usable) and the
 * map takes the rest, since the map is where blocks are read and picked. Below `lg` the two stack, each at full width.
 */
/** Written out whole: Tailwind finds classes by scanning for literal strings. */
export const PLAN_COLUMN_CLASS = "w-full shrink-0 lg:w-[35%] lg:min-w-[26rem] lg:min-h-0 lg:overflow-y-auto lg:pr-1";
export const MAP_COLUMN_CLASS =
  "relative min-h-[420px] w-full flex-1 overflow-hidden rounded-[20px] border border-border shadow-[var(--sd-shadow-1)] lg:min-h-0 lg:min-w-[24rem]";
