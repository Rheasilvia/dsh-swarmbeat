import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import * as client from '@client'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import {
  applyClientPlugin,
  type RegisteredActivitySource,
  type SessionListSnapshot,
} from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

describe('sessionPanelActivities agy-swarm summary source', () => {
  it('registers order 150 uncounted summary row, returns empty without workers/history, and aggregates states mutually exclusively', () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default.snapshot
    const coordinatorOnly = {
      ...fixture,
      head: 0,
      finished: false,
      members: fixture.members.filter((m) => m.role === 'coordinator'),
      latest_post: null,
    }
    let currentList: SessionListSnapshot = {
      projectionsBySession: {
        'sess-empty': { values: { agySwarm: coordinatorOnly } },
      },
    }

    const harness = applyClientPlugin({ getSessionList: () => currentList })
    try {
      const source = harness.getActivitySource()
      expect(source?.id).toBe('agy-swarm')
      expect(source?.order).toBe(150)
      expect(source?.uncounted).toBe(true)
      expect(source?.title()).toBe('Swarm')

      const absentObservation = source!.observe('sess-missing')
      const absentFirst = absentObservation.getSnapshot()
      expect(absentFirst).toEqual([])
      expect(absentObservation.getSnapshot()).toBe(absentFirst)

      const emptyObservation = source!.observe('sess-empty')
      const emptyFirst = emptyObservation.getSnapshot()
      expect(emptyFirst).toEqual([])
      expect(emptyObservation.getSnapshot()).toBe(emptyFirst)

      const activeObservation = source!.observe('sess-active')
      const pausedAndWorking = {
        ...fixture,
        swarmId: 'swarm-active',
        title: 'Release Checks',
        head: 4,
        finished: false,
        latest_post: {
          seq: 4,
          agent: 'api',
          channel: 'main',
          time: '2026-12-10T12:03:00.000Z',
          preview: 'API checks running',
        },
        members: fixture.members
          .filter((m) => m.role !== 'narrator')
          .map((m) => {
            if (m.name === 'api') return { ...m, state: 'working' as const, paused: false }
            if (m.name === 'web') return { ...m, state: 'waiting' as const, paused: true }
            if (m.name === 'verifier') return { ...m, state: 'waiting' as const, paused: false }
            return m
          }),
      }
      currentList = {
        projectionsBySession: {
          'sess-active': { values: { agySwarm: pausedAndWorking } },
        },
      }

      const attentionItems = activeObservation.getSnapshot()
      expect(activeObservation.getSnapshot()).toBe(attentionItems)
      expect(attentionItems).toHaveLength(1)
      expect(attentionItems[0]).toMatchObject({
        id: 'swarm',
        status: 'attention',
        text: '1 paused · 1 working · 1 waiting',
        time: '#4',
        action: { kind: 'goto' },
        details: {
          title: 'Release Checks',
          statusText: 'Needs attention',
          description: [
            'Workers: 3/3 live',
            'Paused: @web',
            'Waiting: @verifier',
            'Latest #4 @api: API checks running',
          ],
        },
      })

      const action = (attentionItems[0] as { readonly action: { readonly onClick: () => void } })
        .action
      action.onClick()
      expect(harness.openedResources).toEqual(['dsh-resource://agy-swarm/session/swarm-active'])

      currentList = {
        projectionsBySession: {
          'sess-active': {
            values: {
              agySwarm: {
                ...pausedAndWorking,
                head: 5,
                title: '   ',
                latest_post: null,
                members: pausedAndWorking.members.map((m) =>
                  m.name === 'web' ? { ...m, state: 'working' as const, paused: false } : m,
                ),
              },
            },
          },
        },
      }
      const runningItems = activeObservation.getSnapshot()
      expect(runningItems).toMatchObject([
        {
          id: 'swarm',
          status: 'running',
          text: '2 working · 1 waiting',
          time: '#5',
          details: {
            title: 'Swarm',
            statusText: 'Running',
            description: ['Workers: 3/3 live', 'Waiting: @verifier'],
          },
        },
      ])

      currentList = {
        projectionsBySession: {
          'sess-active': {
            values: {
              agySwarm: {
                ...pausedAndWorking,
                members: pausedAndWorking.members.map((m) =>
                  m.role === 'worker' ? { ...m, state: 'waiting' as const, paused: false } : m,
                ),
              },
            },
          },
        },
      }
      expect(activeObservation.getSnapshot()).toMatchObject([
        {
          id: 'swarm',
          status: 'waiting',
          text: '3 waiting',
          time: '#4',
          details: {
            statusText: 'Waiting',
            description: [
              'Workers: 3/3 live',
              'Waiting: @api, @web, @verifier',
              'Latest #4 @api: API checks running',
            ],
          },
        },
      ])

      currentList = {
        projectionsBySession: {
          'sess-active': {
            values: {
              agySwarm: {
                ...pausedAndWorking,
                members: pausedAndWorking.members.map((m) =>
                  m.role === 'worker'
                    ? {
                        ...m,
                        state: 'waiting' as const,
                        status: 'starting' as const,
                        paused: false,
                        finished: true,
                      }
                    : m,
                ),
              },
            },
          },
        },
      }
      expect(activeObservation.getSnapshot()).toMatchObject([
        {
          id: 'swarm',
          status: 'inactive',
          text: 'Active',
          time: '#4',
          details: {
            statusText: 'Inactive',
          },
        },
      ])

      currentList = {
        projectionsBySession: {
          'sess-active': {
            values: {
              agySwarm: {
                ...pausedAndWorking,
                members: pausedAndWorking.members.map((m) =>
                  m.role === 'worker'
                    ? { ...m, state: 'stopped' as const, killed: true, paused: false }
                    : m,
                ),
              },
            },
          },
        },
      }
      expect(activeObservation.getSnapshot()).toMatchObject([
        {
          id: 'swarm',
          status: 'inactive',
          text: 'Idle',
          time: '#4',
          details: {
            statusText: 'Inactive',
            description: ['Workers: 0/3 live', 'Latest #4 @api: API checks running'],
          },
        },
      ])

      currentList = {
        projectionsBySession: {
          'sess-active': {
            values: {
              agySwarm: {
                ...pausedAndWorking,
                head: 8,
                finished: true,
              },
            },
          },
        },
      }
      expect(activeObservation.getSnapshot()).toMatchObject([
        {
          id: 'swarm',
          status: 'done',
          text: 'Finished',
          time: '#8',
          details: {
            statusText: 'Finished',
          },
        },
      ])
    } finally {
      harness.disposeEffects()
    }
  })

  it('reacts to live locale revision updates while preserving snapshot reference stability and cleaning up listeners', () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default.snapshot
    const snapshot = {
      ...fixture,
      head: 4,
      finished: false,
      members: fixture.members
        .filter((m) => m.role !== 'narrator')
        .map((m) => {
          if (m.name === 'api') return { ...m, state: 'working' as const, paused: false }
          if (m.name === 'web') return { ...m, state: 'waiting' as const, paused: true }
          if (m.name === 'verifier') return { ...m, state: 'waiting' as const, paused: false }
          return m
        }),
    }
    let currentList: SessionListSnapshot = {
      projectionsBySession: {
        root: { values: { agySwarm: snapshot } },
      },
    }

    const harness = applyClientPlugin({ getSessionList: () => currentList, locale: 'en' })
    try {
      const source = harness.getActivitySource()!
      const observation = source.observe('root')
      const baseSessions = harness.getSessionSubscriberCount()
      const baseLocale = harness.getLocaleSubscriberCount()
      const onChange = vi.fn()
      const unsubscribe = observation.subscribe!(onChange)

      expect(harness.getSessionSubscriberCount()).toBe(baseSessions + 1)
      expect(harness.getLocaleSubscriberCount()).toBe(baseLocale + 1)

      const enSnapshot = observation.getSnapshot()
      expect(observation.getSnapshot()).toBe(enSnapshot)
      expect(enSnapshot).toMatchObject([
        {
          id: 'swarm',
          status: 'attention',
          text: '1 paused · 1 working · 1 waiting',
          time: '#4',
        },
      ])

      harness.setLocale('zh')
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(source.title()).toBe('Swarm 协同')
      const zhSnapshot = observation.getSnapshot()
      expect(zhSnapshot).not.toBe(enSnapshot)
      expect(observation.getSnapshot()).toBe(zhSnapshot)
      expect(zhSnapshot).toMatchObject([
        {
          id: 'swarm',
          status: 'attention',
          text: '1 已暂停 · 1 执行中 · 1 等待中',
          time: '#4',
          details: {
            title: 'API & Web Delivery',
            statusText: '需关注',
            description: [
              '工作者：3/3 活跃',
              '已暂停：@web',
              '等待中：@verifier',
              '最新 #6 @coordinator: [done] API & Web Delivery complete. Both slices and verification passed.',
            ],
          },
        },
      ])

      currentList = {
        projectionsBySession: {
          root: { values: { agySwarm: { ...snapshot, finished: true, head: 8 } } },
        },
      }
      harness.notifySessionList()
      expect(onChange).toHaveBeenCalledTimes(2)
      expect(observation.getSnapshot()).toMatchObject([
        {
          id: 'swarm',
          status: 'done',
          text: '已完成',
          time: '#8',
          details: { statusText: '已完成' },
        },
      ])

      unsubscribe()
      expect(harness.getSessionSubscriberCount()).toBe(baseSessions)
      expect(harness.getLocaleSubscriberCount()).toBe(baseLocale)
    } finally {
      harness.disposeEffects()
    }
  })

  it('handles minimal locale mocks without getSnapshot or subscribe safely', async () => {
    const ctx = new Context()
    const fixture = SWARM_SCENARIO_FIXTURES.default.snapshot
    const t = createClientTranslator('en')
    const current = {
      projectionsBySession: {
        root: { values: { agySwarm: { ...fixture, finished: true, head: 6 } } },
      },
    }
    ctx.provide('slots', { inject: () => () => {} })
    ctx.provide('locale', { register: () => () => {}, bind: () => t })
    ctx.provide('modules', {
      version: 'client',
      manifest: { rev: '1', release: { version: '0.3.0-rc.5' }, modules: [], plugins: [] },
    })
    ctx.provide('sessions', { list: { getSnapshot: () => current, subscribe: () => () => {} } })
    const active = new Set<RegisteredActivitySource>()
    ctx.provide('sessionPanelActivities', {
      register: (source: RegisteredActivitySource) => {
        active.add(source)
        return () => {
          active.delete(source)
        }
      },
    })
    try {
      await ctx.plugin(client)
      await vi.waitFor(() => expect(active.size).toBe(1))
      const [source] = active
      const observation = source!.observe('root')
      const items = observation.getSnapshot()
      expect(observation.getSnapshot()).toBe(items)
      expect(items).toMatchObject([{ id: 'swarm', status: 'done', text: 'Finished', time: '#6' }])
      const unsub = observation.subscribe?.(() => {})
      unsub?.()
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
    const t = createClientTranslator('en')
    let revision = 1
    ctx.provide('locale', {
      register: () => () => {},
      bind: () => t,
      getSnapshot: () => ({ active: 'en', locales: [], revision }),
      subscribe: () => () => {},
    })
    ctx.provide('modules', {
      version: 'client',
      manifest: { rev: '1', release: { version: '0.3.0-rc.5' }, modules: [], plugins: [] },
    })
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
      revision += 1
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
})
