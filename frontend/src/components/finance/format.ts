/** Money the way the Finance page shows it: whole units, currency prefix, a dash for zero. */
export function makeMoney(currency?: string): (n: number) => string {
  const cur = currency || "KES";
  const fmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
  return (n: number) => (n ? `${cur} ${fmt.format(Math.round(n))}` : "—");
}
