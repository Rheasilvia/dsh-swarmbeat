import { expect, it } from 'vitest'
import { hasPendingWake } from './dsh/settle.ts'

it('requires observable wake queues and coalescing timers for quiescence', () => {
  const pending = new Set<string>()
  const timers = new Map<string, number>()
  expect(hasPendingWake({ pending, timers })).toBe(false)
  pending.add('worker')
  expect(hasPendingWake({ pending, timers })).toBe(true)
  pending.clear()
  timers.set('coordinator', 123)
  expect(hasPendingWake({ pending, timers })).toBe(true)
  expect(() => hasPendingWake({ pending, timers: { size: 0 } })).toThrow(/wake/)
  expect(() => hasPendingWake(undefined)).toThrow(/wake/)
})
