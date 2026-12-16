import { active } from './window.mjs'
import { type Policy, local } from './clock.ts'

export type Changes = {
  clock: typeof local
  grace: (policy: Policy) => number
  owner: (policy: Policy, day: number, minute: number, duration: number) => number
  ownerNaive: (policy: Policy, day: number, minute: number, duration: number) => number
  endpoint: typeof active
  maintenance: (policy: Policy, tick: number) => boolean
}

export function permits(policy: Policy, tick: number, changes: Partial<Changes> = {}) {
  const wall = (tick + policy.offset + 10080) % 10080
  const { day, minute } = (changes.clock ?? local)(policy, tick)
  if (policy.blocked.includes(day)) return false
  if (
    policy.postBlockQuiet > 0 &&
    minute < policy.postBlockQuiet &&
    policy.blocked.includes((day + 6) % 7)
  ) {
    return false
  }
  const inMaintenance = changes.maintenance
    ? changes.maintenance(policy, tick)
    : policy.maintenance.some((m) => m.start < m.end && wall >= m.start && wall < m.end)
  if (inMaintenance) return false
  const duration = changes.grace ? changes.grace(policy) : (policy.end - policy.start + 1440) % 1440
  if (duration === 0) return false
  const anchorFn = changes.owner ?? changes.ownerNaive
  const anchor = anchorFn ? anchorFn(policy, day, minute, duration) : day
  if (!policy.days.includes(anchor)) return false
  if (duration >= 1440) return true
  return (changes.endpoint ?? active)(policy.start, (policy.start + duration) % 1440, minute)
}
