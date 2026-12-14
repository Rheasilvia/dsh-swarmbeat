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

function netChargeCents(charge: ChargeRef): number {
  const pct = charge.discountPct ?? 0
  return Math.floor((charge.grossCents * (100 - pct)) / 100)
}

export function applyCredits(
  credits: readonly CreditEvent[],
  charges: readonly ChargeRef[],
): Array<[string, number]> {
  const winners = new Map<string, ChargeRef>()
  for (const charge of charges) {
    const prior = winners.get(charge.chargeId)
    if (!prior || charge.revision >= prior.revision) winners.set(charge.chargeId, charge)
  }
  const remaining = new Map<string, { readonly account: string; left: number }>()
  for (const [id, charge] of winners.entries()) {
    if (charge.state !== 'issued') continue
    const net = netChargeCents(charge)
    if (net > 0) remaining.set(id, { account: charge.account, left: net })
  }
  const totals = new Map<string, number>()
  for (const credit of credits) {
    if (credit.state !== 'approved' || credit.amountCents <= 0) continue
    const target = remaining.get(credit.targetChargeId)
    if (!target || target.account !== credit.account || target.left <= 0) continue
    const applied = Math.min(credit.amountCents, target.left)
    target.left -= applied
    totals.set(credit.account, (totals.get(credit.account) ?? 0) + applied)
  }
  return [...totals.entries()]
    .filter(([, total]) => total > 0)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
}
