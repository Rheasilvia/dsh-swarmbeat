import type { Changes } from './access.ts'
import { active } from './window.mjs'
import { local } from './clock.ts'

export const proposals: Changes = {
  clock: (policy, tick) => ({ ...local(policy, tick), day: Math.floor(tick / 1440) }),
  grace: ({ start, end, grace }) => {
    const base = (end - start + 1440) % 1440
    return base === 0 ? 0 : Math.min(1440, base + grace)
  },
  owner: ({ start }, day, minute, duration) =>
    start + duration > 1440 && minute < start + duration - 1440 ? (day + 6) % 7 : day,
  ownerNaive: ({ start, end }, day, minute) => (start > end && minute < end ? (day + 6) % 7 : day),
  endpoint: (start, end, minute) => minute !== end && active(start, end, minute),
  maintenance: ({ maintenance }, tick) =>
    maintenance.some(({ start, end }) =>
      start < end ? tick >= start && tick < end : start > end && (tick >= start || tick < end),
    ),
}
