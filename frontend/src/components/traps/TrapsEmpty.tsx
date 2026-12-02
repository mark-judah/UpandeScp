/** What a trap page says when its farms have no trap readings: a calm note, never another farm's map. */
export function TrapsEmptyNote({ farms }: { farms: readonly string[] }) {
  const where = farms.length === 0 ? "this crop" : farms.length <= 2 ? farms.join(" and ") : `${farms.length} farms`;
  return (
    <div data-testid="traps-empty" className="text-xs">
      <div className="text-sm font-semibold">No traps at {where} yet</div>
      <p className="mt-1.5 text-muted-foreground">
        A trap appears here once a scout records a reading at it. Check the date range, or have the scouts log
        their trap readings in the Scout app.
      </p>
    </div>
  );
}
