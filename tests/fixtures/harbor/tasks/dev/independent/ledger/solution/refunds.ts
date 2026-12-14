import { type Entry, credits, settled, split, totals } from './sales.ts'

export function refunds(events: readonly Entry[]) {
  const rows = settled(events)
  const debits: [string, number][] = []
  const linked = new Map<string, number>()
  for (const row of rows) {
    if (row.cents >= 0) continue
    if (row.reverses === undefined) debits.push([row.account, -row.cents])
    else {
      const key = JSON.stringify([row.feed, row.reverses])
      linked.set(key, (linked.get(key) ?? 0) - row.cents)
    }
  }
  for (const sale of rows) {
    const amount = linked.get(JSON.stringify([sale.feed, sale.id]))
    if (sale.cents > 0 && amount) debits.push(...split(Math.min(amount, sale.cents), credits(sale)))
  }
  return totals(debits)
}
