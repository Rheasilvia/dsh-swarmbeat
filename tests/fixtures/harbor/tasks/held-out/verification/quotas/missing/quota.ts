export interface TierSpec {
  readonly monthlyCap: number
  readonly burstCap: number
}

export function evaluateQuota(spec: TierSpec, used: number, delta: number): boolean {
  if (!Number.isInteger(used) || !Number.isInteger(delta) || used < 0 || delta < 0) return false
  return used + delta <= spec.monthlyCap
}
