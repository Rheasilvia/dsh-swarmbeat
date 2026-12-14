export interface BillingEvent {
  readonly chargeId: string
  readonly account: string
  readonly revision: number
  readonly state: 'draft' | 'issued' | 'void'
  readonly grossCents: number
  readonly discountPct?: number
}

export function summarizeCharges(_events: readonly BillingEvent[]): Array<[string, number]> {
  return []
}
