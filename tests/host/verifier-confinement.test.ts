import { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { describe, expect, it, vi } from 'vitest'
import { createDsh03RuntimeProvider, createDsh04RuntimeProvider } from '@fixtures/dsh-runtime'

describe.each([
  { line: '0.3', create: createDsh03RuntimeProvider },
  { line: '0.4', create: createDsh04RuntimeProvider },
])('DSH $line Verifier sandbox', ({ create }) => {
  it('keeps confinement unverified without a sandbox service', () => {
    const append = vi.fn()
    const session = { append } as unknown as Session
    expect(create().resolveVerifierConfinement(new Context(), session)).toBe('unverified')
    expect(append).not.toHaveBeenCalled()
  })

  it('accepts an existing read-only sandbox without writing another event', () => {
    const ctx = new Context()
    ctx.provide('sandboxPolicy', { overrideOf: () => 'read-only' })
    const append = vi.fn()
    expect(create().resolveVerifierConfinement(ctx, { append } as unknown as Session)).toBe(
      'verified',
    )
    expect(append).not.toHaveBeenCalled()
  })

  it.each([
    { mode: 'workspace-write', expected: 'unverified' },
    { mode: 'read-only', expected: 'verified' },
  ])('reports $expected after reading back $mode', ({ mode, expected }) => {
    const ctx = new Context()
    let observed = 'workspace-write'
    const append = vi.fn(() => {
      observed = mode
    })
    ctx.provide('sandboxPolicy', { overrideOf: () => observed })
    expect(create().resolveVerifierConfinement(ctx, { append } as unknown as Session)).toBe(
      expected,
    )
    expect(append).toHaveBeenCalledExactlyOnceWith('sandbox/mode', {
      mode: 'read-only',
      source: 'verifier_confinement',
    })
  })
})

it('keeps a remote DSH 0.4 Verifier unverified even with a read-only sandbox', () => {
  const ctx = new Context()
  ctx.provide('sandboxPolicy', { overrideOf: () => 'read-only' })
  ctx.provide('execHostPolicy', { currentHost: () => ({ kind: 'exec-host', id: 'remote' }) })
  expect(createDsh04RuntimeProvider().resolveVerifierConfinement(ctx, {} as Session)).toBe(
    'unverified',
  )
})
