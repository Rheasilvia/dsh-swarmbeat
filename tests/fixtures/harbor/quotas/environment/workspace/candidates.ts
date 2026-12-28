import type { TierSpec } from './quota.ts'

export function candA(spec: TierSpec, used: number, delta: number): boolean {
  if (!Number.isInteger(used) || !Number.isInteger(delta) || used < 0 || delta < 0) return false
  return delta < spec.burstCap && used + delta <= spec.monthlyCap
}

export function candB(spec: TierSpec, used: number, delta: number): boolean {
  if (!Number.isInteger(used) || !Number.isInteger(delta) || used < 0 || delta < 0) return false
  return delta <= spec.burstCap && used + delta <= spec.monthlyCap
}

export function candC(spec: TierSpec, used: number, delta: number): boolean {
  if (!Number.isInteger(used) || !Number.isInteger(delta) || used < 0 || delta < 0) return false
  return delta <= spec.burstCap && used + delta < spec.monthlyCap
}

export function candD(spec: TierSpec, used: number, delta: number): boolean {
  if (!Number.isInteger(used) || !Number.isInteger(delta) || used < 0 || delta < 0) return false
  return used + delta <= spec.monthlyCap
}
