import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import * as client from '@client'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import type { RegisteredActivitySource } from './helpers/client-slot-harness.ts'

it('follows worker identities and state in the 0.3.x session panel', async () => {
  const ctx = new Context()
  const fixture = SWARM_SCENARIO_FIXTURES.default.snapshot
  const snapshot = {
    ...fixture,
    finished: false,
    members: fixture.members
      .filter((m) => m.role !== 'narrator')
      .map((m) =>
        m.name === 'api'
          ? { ...m, state: 'working' }
          : m.name === 'web'
            ? { ...m, killed: true }
            : m,
      ),
  }
  const list = () => ({ projectionsBySession: { root: { values: { agySwarm: { ...snapshot } } } } })
  let current = list()
  ctx.provide('slots', { inject: () => () => {} })
  ctx.provide('locale', { register: () => () => {}, bind: () => () => 'Swarm' })
  ctx.provide('sessions', { list: { getSnapshot: () => current, subscribe: () => () => {} } })
  const active = new Set<RegisteredActivitySource>()
  const register = (source: RegisteredActivitySource) => {
    active.add(source)
    return () => {
      active.delete(source)
    }
  }
  ctx.provide('sessionPanelActivities', { register })
  try {
    await ctx.plugin(client)
    await vi.waitFor(() => expect(active.size).toBe(1))
    const [source] = active
    expect(source?.id).toBe('agy-swarm')
    const observation = source!.observe('root')
    const items = observation.getSnapshot()
    expect(observation.getSnapshot()).toBe(items)
    expect(items).toMatchObject([
      { id: 'api', text: '@api', status: 'running' },
      { id: 'verifier', text: '@verifier', status: 'waiting' },
    ])
    snapshot.members = snapshot.members.map((member) =>
      member.name === 'verifier' ? { ...member, paused: true } : member,
    )
    current = list()
    expect(observation.getSnapshot()).toMatchObject([
      { id: 'api', status: 'running' },
      { id: 'verifier', status: 'attention' },
    ])
    snapshot.finished = true
    current = list()
    expect(observation.getSnapshot()).toMatchObject([
      { id: 'api', text: '@api', status: 'done' },
      { id: 'verifier', text: '@verifier', status: 'done' },
    ])
  } finally {
    await ctx.fiber.dispose()
  }
  expect(active.size).toBe(0)
})

it('registers sessionPanelActivities across panel reload and plugin disable without calling legacy 0.2 slots', async () => {
  const ctx = new Context()
  const slotNames: string[] = []
  ctx.provide('slots', {
    inject: (_name: string, fn: () => unknown) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    register: (descriptor: { readonly name: string }) => {
      slotNames.push(descriptor.name)
      return () => {}
    },
  })
  ctx.provide('locale', { register: () => () => {}, bind: () => () => 'Swarm' })
  ctx.provide('sessions', {
    list: { getSnapshot: () => ({ projectionsBySession: {} }), subscribe: () => () => {} },
  })
  const active = new Map<RegisteredActivitySource, string>()
  const register = (name: string) => (source: RegisteredActivitySource) => {
    active.set(source, name)
    return () => {
      active.delete(source)
    }
  }
  const legacyRegisterSource = vi.fn()
  const panel = { register: register('panel') }
  const expectActive = (...services: string[]) =>
    vi.waitFor(() => expect([...active.values()]).toEqual(services))
  try {
    ctx.provide('sessionActivities', { registerSource: legacyRegisterSource })
    const plugin = await ctx.plugin(client)
    await vi.waitFor(() => expect(slotNames.length).toBeGreaterThan(0))
    expect(legacyRegisterSource).not.toHaveBeenCalled()
    expect(slotNames).not.toContain('conversation.session.panel.section')
    expect(slotNames).not.toContain('conversation.session.panel.section.actions')
    expect(slotNames).not.toContain('conversation.session.header.actions.subagent.footer')

    const unload = ctx.provide('sessionPanelActivities', panel)
    await expectActive('panel')
    unload()
    await expectActive()
    ctx.provide('sessionPanelActivities', panel)
    await expectActive('panel')
    await plugin.dispose()
    await expectActive()
    await ctx.plugin(client)
    await expectActive('panel')
  } finally {
    await ctx.fiber.dispose()
  }
  expect(active.size).toBe(0)
})
