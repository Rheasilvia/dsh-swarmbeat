import { expect, it } from 'vitest'
import { resolveRequestedAddIdentity } from '@shared'

const adder = { name: 'coordinator', role: 'coordinator' } as const

it.each([{ name: 'verifier' }, { name: 'Verifier-2' }, { name: 'qa', requestedRole: 'verifier' }])(
  'resolves $name to a Worker with Verifier duty on add',
  (request) => {
    expect(resolveRequestedAddIdentity({ adder, ...request })).toEqual({
      ok: true,
      identity: { role: 'worker', publicRole: 'verifier', duty: 'verifier' },
    })
  },
)

it('rejects a Verifier alias that conflicts with an explicit Worker role', () => {
  const result = resolveRequestedAddIdentity({ adder, name: 'verifier', requestedRole: 'worker' })
  expect(result.ok).toBe(false)
  expect(result).toHaveProperty(
    'reason',
    expect.stringMatching(/reserved alias.*verifier.*conflicts.*worker/i),
  )
})
