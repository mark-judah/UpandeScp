import { formatAmount } from "@/lib/number-format";

/** Money the way Mona's Finance page shows it: thousands separators, two decimals, no
 *  currency name or symbol, a dash for zero. The currency argument is kept so callers
 *  read the same as elsewhere but is deliberately not printed. */
export function makeMoney(_currency?: string): (n: number) => string {
  return (n: number) => (n ? formatAmount(n) : "\u2014");
}
