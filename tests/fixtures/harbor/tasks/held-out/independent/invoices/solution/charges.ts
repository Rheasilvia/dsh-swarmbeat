export interface BillingEvent {
  readonly chargeId: string
  readonly account: string
  readonly revision: number
  readonly state: 'draft' | 'issued' | 'void'
  readonly grossCents: number
  readonly discountPct?: number
}

function discountedCents(event: BillingEvent): number {
  const pct = event.discountPct ?? 0
  return Math.floor((event.grossCents * (100 - pct)) / 100)
}

export function summarizeCharges(events: readonly BillingEvent[]): Array<[string, number]> {
  const winners = new Map<string, BillingEvent>()
  for (const event of events) {
    const prior = winners.get(event.chargeId)
    if (!prior || event.revision >= prior.revision) winners.set(event.chargeId, event)
  }
  const totals = new Map<string, number>()
  for (const winner of winners.values()) {
    if (winner.state !== 'issued') continue
    const cents = discountedCents(winner)
    if (cents <= 0) continue
    totals.set(winner.account, (totals.get(winner.account) ?? 0) + cents)
  }
  return [...totals.entries()]
    .filter(([, total]) => total > 0)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
}
