import { active } from './window.mjs'
import { type Policy, local } from './clock.ts'

export type Changes = {
  clock: typeof local
  owner: (policy: Policy, day: number, minute: number) => number
  endpoint: typeof active
}

export function permits(policy: Policy, tick: number, changes: Partial<Changes> = {}) {
  const { day, minute } = (changes.clock ?? local)(policy, tick)
  if (policy.blocked.includes(day)) return false
  const anchor = changes.owner ? changes.owner(policy, day, minute) : day
  if (!policy.days.includes(anchor)) return false
  return (changes.endpoint ?? active)(policy.start, policy.end, minute)
}
