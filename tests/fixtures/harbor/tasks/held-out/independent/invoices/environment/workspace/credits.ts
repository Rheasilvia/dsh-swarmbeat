export interface CreditEvent {
  readonly creditId: string
  readonly targetChargeId: string
  readonly account: string
  readonly state: 'pending' | 'approved' | 'rejected'
  readonly amountCents: number
}

export interface ChargeRef {
  readonly chargeId: string
  readonly account: string
  readonly revision: number
  readonly state: 'draft' | 'issued' | 'void'
  readonly grossCents: number
  readonly discountPct?: number
}

export function applyCredits(
  _credits: readonly CreditEvent[],
  _charges: readonly ChargeRef[],
): Array<[string, number]> {
  return []
}
