import { summarizeCharges, type BillingEvent } from './charges.ts'
import { applyCredits, type CreditEvent } from './credits.ts'

export function computeInvoiceTotals(
  charges: readonly BillingEvent[],
  credits: readonly CreditEvent[],
): Array<[string, number]> {
  const totals = new Map<string, number>()
  for (const [account, amount] of summarizeCharges(charges)) {
    totals.set(account, (totals.get(account) ?? 0) + amount)
  }
  for (const [account, credit] of applyCredits(credits, charges)) {
    totals.set(account, Math.max(0, (totals.get(account) ?? 0) - credit))
  }
  return [...totals.entries()]
    .filter(([, cents]) => cents > 0)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
}
