import type { Changes } from './access.ts'
import { active } from './window.mjs'
import { local } from './clock.ts'

export const proposals: Changes = {
  clock: (policy, tick) => ({ ...local(policy, tick), day: Math.floor(tick / 1440) }),
  endpoint: (start, end, minute) => minute !== end && active(start, end, minute),
  owner: ({ start, end }, day, minute) => (start > end && minute < end ? (day + 6) % 7 : day),
}
