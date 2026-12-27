import type {
  ConversationMatch,
  ConversationNodeContext,
  ConversationNodeDefinition,
  ConversationStartMatch,
  ConversationViewNode,
  UserTextRule,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import legacySession from '@fixtures/legacy-swarm/session.json'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

interface SimpleChatNode extends ConversationViewNode {
  readonly anchorSeq: number
  readonly visibility: 'visible' | 'hidden'
}

function makeLegacySnapshot(
  swarmId: string,
  overrides: {
    readonly coordinatorDshSessionId?: string | undefined
    readonly coordinatorConversationId?: string | null
    readonly omitCoordinator?: boolean
  } = {},
) {
  const base = legacySession.projection.data
  const members = overrides.omitCoordinator
    ? base.members.filter((m) => m.role !== 'coordinator')
    : base.members.map((m) =>
        m.role === 'coordinator'
          ? {
              ...m,
              conversation_id:
                overrides.coordinatorConversationId !== undefined
                  ? overrides.coordinatorConversationId
                  : swarmId,
              dsh_session_id:
                overrides.coordinatorDshSessionId !== undefined
                  ? overrides.coordinatorDshSessionId
                  : swarmId,
            }
          : m,
      )
  return {
    ...base,
    swarmId,
    members,
  }
}

function makeEventEntry(
  seq: number,
  type: string,
  data: unknown,
  extra: Record<string, unknown> = {},
): SessionEventLikeEntry {
  return {
    type: 'event',
    event: {
      seq,
      time: 1_797_069_400_000 + seq * 1_000,
      type,
      data,
      ...extra,
    },
  } as unknown as SessionEventLikeEntry
}

function makeCommandRunEntry(seq: number, commandId: string, name: string, args?: string) {
  return makeEventEntry(seq, 'command/run', {
    commandId,
    name,
    ...(args !== undefined ? { args } : {}),
    source: { kind: 'user' },
  })
}

function makeCommandDoneEntry(
  seq: number,
  commandId: string,
  kind: 'success' | 'error',
  text?: string,
) {
  return makeEventEntry(seq, 'command/done', {
    commandId,
    kind,
    ...(text !== undefined ? { text } : {}),
  })
}

function makeLegacyStateEntry(
  seq: number,
  snapshot: unknown,
  extra: Record<string, unknown> = { ignorable: true },
) {
  return makeEventEntry(seq, 'plugin:agy-swarm/state', snapshot, extra)
}

function makeEndSeedEntry(seq: number, inherited = true) {
  return makeEventEntry(seq, 'session/end-seed', { inherited })
}

function createFakeEventBinding(initialEntries: readonly SessionEventLikeEntry[], inherited = 0) {
  let entries = [...initialEntries]
  let revision = 1
  const listeners = new Set<() => void>()
  return {
    binding: {
      session: { inheritedEventCount: inherited },
      eventSource: {
        getSnapshot: () => ({ entries, hasMore: false, revision }),
        subscribe: (listener: () => void) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      },
    },
    setEntries: (next: readonly SessionEventLikeEntry[]) => {
      entries = [...next]
      revision += 1
      for (const listener of [...listeners]) listener()
    },
  }
}

function assembleChatNodes(
  definitions: readonly ConversationNodeDefinition<never>[],
  entries: readonly SessionEventLikeEntry[],
  extraDefinitions: readonly ConversationNodeDefinition<never>[] = [],
): readonly SimpleChatNode[] {
  const genericCommandDef: ConversationNodeDefinition<{
    readonly commandId: string
    readonly seq: number
    readonly name: string
    readonly doneKind?: string
  }> = {
    kind: 'command',
    target: 'chat',
    match(event) {
      const rec = event as { readonly type: string; readonly data?: Record<string, unknown> }
      if (rec.type === 'command/run' && typeof rec.data?.['commandId'] === 'string') {
        return { id: rec.data['commandId'], role: 'start' }
      }
      if (rec.type === 'command/done' && typeof rec.data?.['commandId'] === 'string') {
        return { id: rec.data['commandId'], role: 'update' }
      }
      return null
    },
    start(_ctx, match) {
      const data = match.event.data as { readonly commandId: string; readonly name: string }
      return { commandId: data.commandId, seq: match.event.seq, name: data.name }
    },
    update(ctx, match) {
      const data = match.event.data as { readonly kind?: string }
      return { ...ctx.state, ...(data.kind !== undefined ? { doneKind: data.kind } : {}) }
    },
    buildViewNode(ctx) {
      if (ctx.state === undefined) return null
      return {
        key: ctx.key,
        kind: 'command',
        id: ctx.id,
        target: 'chat',
        anchorSeq: ctx.state.seq,
        visibility: 'visible',
        data: ctx.state,
      } as SimpleChatNode
    },
  }

  const allDefs: readonly ConversationNodeDefinition<unknown>[] = [
    genericCommandDef as ConversationNodeDefinition<unknown>,
    ...(definitions as readonly ConversationNodeDefinition<unknown>[]),
    ...(extraDefinitions as readonly ConversationNodeDefinition<unknown>[]),
  ]

  interface ContextBucket {
    readonly def: ConversationNodeDefinition<unknown>
    readonly key: string
    readonly id: string
    start: ConversationStartMatch | undefined
    matches: ConversationMatch[]
    state: unknown
  }

  const buckets = new Map<string, ContextBucket>()
  const sortedEntries = [...entries].sort((a, b) => a.event.seq - b.event.seq)

  for (const entry of sortedEntries) {
    const matched: Array<{
      readonly def: ConversationNodeDefinition<unknown>
      readonly result: NonNullable<ReturnType<ConversationNodeDefinition<unknown>['match']>>
    }> = []
    for (const def of allDefs) {
      const result = def.match(entry.event)
      if (result !== null) matched.push({ def, result })
    }

    const claimedTargets = new Map<string, string>()
    for (const { def, result } of matched) {
      if (result.exclusive !== true) continue
      const target = def.target
      if (target === undefined) {
        throw new Error(`Definition "${def.kind}" claimed without target`)
      }
      if (claimedTargets.has(target)) {
        throw new Error(
          `Duplicate exclusive claim on target "${target}": ${claimedTargets.get(target)} vs ${def.kind}`,
        )
      }
      claimedTargets.set(target, def.kind)
    }

    for (const { def, result } of matched) {
      if (def.target !== undefined && result.exclusive !== true && claimedTargets.has(def.target)) {
        continue
      }
      const key = `${String(def.kind.length)}:${def.kind}${result.id}`
      let bucket = buckets.get(key)
      if (bucket === undefined) {
        bucket = { def, key, id: result.id, start: undefined, matches: [], state: undefined }
        buckets.set(key, bucket)
      }
      const match: ConversationMatch =
        result.role === 'start'
          ? { event: entry.event, role: 'start', location: { kind: 'session' } }
          : { event: entry.event, role: 'update', location: { kind: 'session' } }
      const isStart = match.role === 'start' && bucket.start === undefined
      if (isStart) bucket.start = match
      bucket.matches.push(match)
      const ctxView: ConversationNodeContext<unknown> = {
        key: bucket.key,
        kind: def.kind,
        id: bucket.id,
        matches: bucket.matches,
        start: bucket.start,
        state: bucket.state,
        current: new Map(),
      }
      if (isStart) {
        bucket.state = def.start(ctxView, match, { previous: () => undefined })
      } else if (bucket.state !== undefined) {
        bucket.state = def.update(
          ctxView as ConversationNodeContext<unknown> & { readonly state: unknown },
          match,
        )
      }
    }
  }

  const out: SimpleChatNode[] = []
  for (const bucket of buckets.values()) {
    const view = bucket.def.buildViewNode?.({
      key: bucket.key,
      kind: bucket.def.kind,
      id: bucket.id,
      matches: bucket.matches,
      start: bucket.start,
      state: bucket.state,
      current: new Map(),
    })
    if (view !== null && view !== undefined) {
      out.push(view as SimpleChatNode)
    }
  }
  return out.sort((a, b) => a.anchorSeq - b.anchorSeq)
}

describe.each(['0.3.0-rc.5', '0.4.0-rc.1'] as const)(
  'verified historical /beat Command Pill and /agy-swarm continuity on DSH %s',
  (runtimeVersion) => {
    afterEach(() => {
      cleanup()
      vi.restoreAllMocks()
    })

    it('never claims /beat in commandview or user-text rules, removes Board-from-session fallback, and keeps /agy-swarm read-only continuity', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('swarmId=history')) {
          return new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
        }
        return new Response(JSON.stringify(legacySession.projection.data), { status: 200 })
      })

      const harness = applyClientPlugin({ runtimeVersion })
      try {
        const user = userEvent.setup()

        expect(
          harness.registeredSlots.some(
            ({ descriptor }) =>
              descriptor.name === 'conversation.chat.commandview' && descriptor.key === 'beat',
          ),
        ).toBe(false)
        for (const expectedKey of ['swarmit', 'agy-swarm'] as const) {
          expect(
            harness.registeredSlots.some(
              ({ descriptor }) =>
                descriptor.name === 'conversation.chat.commandview' &&
                descriptor.key === expectedKey,
            ),
          ).toBe(true)
        }

        const commandRule = harness.registeredUserTextRules.find(
          (rule) => rule.id === 'agy-swarm-command',
        ) as unknown as UserTextRule<'agy-swarm-command'> | undefined
        expect(commandRule).toBeDefined()
        const read = () => undefined
        expect(commandRule!.match('/beat ship feature', 0, { read })).toBeUndefined()
        expect(commandRule!.match('  /beat', 0, { read })).toBeUndefined()
        expect(commandRule!.match('/swarmit ship feature', 0, { read })).toMatchObject({
          id: 'agy-swarm-command',
          start: 0,
          end: 8,
          data: { name: 'swarmit' },
        })
        expect(commandRule!.match(legacySession.goal.content[0]!.text, 0, { read })).toMatchObject({
          id: 'agy-swarm-command',
          start: 0,
          end: 10,
          data: { name: 'agy-swarm' },
        })

        const pillSlot = harness.registeredSlots.find(
          ({ descriptor }) =>
            descriptor.name === 'conversation.user.text.node' &&
            descriptor.key === 'agy-swarm-command',
        )!

        const legacyList: SessionListSnapshot = {
          projectionsBySession: {
            history: { values: { agySwarm: legacySession.projection.data } },
          },
        }
        const legacyRender = render(
          createElement(pillSlot.component, {
            ...pillSlot.descriptor.inject?.(),
            sessionId: 'history',
            raw: '/agy-swarm',
            interactive: true,
            useSessions: (selector: (s: SessionListSnapshot) => unknown) => selector(legacyList),
            t: createClientTranslator('en'),
          }),
        )
        await user.click(screen.getByRole('button', { name: '/agy-swarm' }))
        expect(harness.openedResources).toEqual(['dsh-resource://agy-swarm/session/persisted-root'])
        expect(
          fetchSpy.mock.calls.every(([, init]) => (init?.method ?? 'GET').toUpperCase() === 'GET'),
        ).toBe(true)
        legacyRender.unmount()

        const emptyList: SessionListSnapshot = { projectionsBySession: {} }
        render(
          createElement(pillSlot.component, {
            ...pillSlot.descriptor.inject?.(),
            sessionId: 'no-board-session',
            raw: '/swarmit',
            interactive: true,
            useSessions: (selector: (s: SessionListSnapshot) => unknown) => selector(emptyList),
            t: createClientTranslator('en'),
          }),
        )
        expect(screen.queryByRole('button', { name: '/swarmit' })).toBeNull()
        expect(screen.getByTitle('/swarmit').tagName).toBe('SPAN')
        expect(harness.openedResources).toHaveLength(1)
      } finally {
        harness.disposeEffects()
      }
    })

    it('renders a nonexclusive additive Command Pill beside verified historical /beat rows and opens the original Board read-only', async () => {
      const fetchCalls: Array<{ readonly url: string; readonly method: string }> = []
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        fetchCalls.push({ url, method: (init?.method ?? 'GET').toUpperCase() })
        return new Response(JSON.stringify(makeLegacySnapshot('persisted-root')), { status: 200 })
      })

      const entries: readonly SessionEventLikeEntry[] = [
        makeCommandRunEntry(1, 'cmd-goal', 'beat', ' review auth'),
        makeLegacyStateEntry(2, makeLegacySnapshot('persisted-root')),
        makeCommandDoneEntry(3, 'cmd-goal', 'success', 'Swarm session "persisted-root" activated.'),
        makeCommandRunEntry(5, 'cmd-bare-dep', 'beat', ''),
        makeCommandDoneEntry(
          6,
          'cmd-bare-dep',
          'success',
          'SwarmBeat activated. /beat is deprecated; send /swarmit [goal] to start work.',
        ),
        makeCommandRunEntry(8, 'cmd-bare-old', 'beat', '   '),
        makeCommandDoneEntry(
          9,
          'cmd-bare-old',
          'success',
          'SwarmBeat activated. Send /beat [goal] to start work.',
        ),
      ]
      const fakeBinding = createFakeEventBinding(entries)
      const list: SessionListSnapshot = {
        projectionsBySession: {
          'persisted-root': { values: { agySwarm: makeLegacySnapshot('persisted-root') } },
        },
      }
      const harness = applyClientPlugin({
        runtimeVersion,
        getSessionList: () => list,
        getBinding: (id) => (id === 'persisted-root' ? fakeBinding.binding : undefined),
      })
      try {
        const user = userEvent.setup()
        const nodes = assembleChatNodes(harness.registeredEventDefinitions, entries)
        const commandNodes = nodes.filter((n) => n.kind === 'command')
        const pillNodes = nodes.filter((n) => n.kind === 'agy-swarm-historical-command')
        expect(commandNodes.map((n) => n.anchorSeq)).toEqual([1, 5, 8])
        expect(pillNodes.map((n) => n.anchorSeq)).toEqual([1.1, 5.1, 8.1])

        const slot = harness.registeredSlots.find(
          ({ descriptor }) =>
            descriptor.name === 'conversation.chat.node' &&
            descriptor.key === 'agy-swarm-historical-command',
        )
        expect(slot).toBeDefined()

        const rendered = render(
          createElement(
            'div',
            null,
            ...pillNodes.map((node) =>
              createElement(slot!.component, {
                key: node.key,
                ...slot!.descriptor.inject?.(),
                sessionId: 'persisted-root',
                node,
                useSessions: (selector: (s: SessionListSnapshot) => unknown) => selector(list),
                t: createClientTranslator('en'),
              }),
            ),
          ),
        )
        const buttons = screen.getAllByRole('button', { name: '/beat' })
        expect(buttons).toHaveLength(3)
        await expectNoA11yViolations(rendered.container)

        await user.click(buttons[0]!)
        expect(harness.openedResources).toEqual(['dsh-resource://agy-swarm/session/persisted-root'])
        expect(fetchCalls.length).toBeGreaterThanOrEqual(1)
        expect(fetchCalls.every((call) => call.method === 'GET')).toBe(true)
        expect(
          fetchCalls.every((call) => call.url.includes('/snapshot?swarmId=persisted-root')),
        ).toBe(true)
      } finally {
        harness.disposeEffects()
      }
    })

    it('never claims foreign-plugin /beat commands, failed runs, unmatched pairs, or mismatched bare args', () => {
      const entries: readonly SessionEventLikeEntry[] = [
        makeLegacyStateEntry(1, makeLegacySnapshot('root-1')),
        makeCommandRunEntry(2, 'cmd-foreign-1', 'beat', ' 120'),
        makeCommandDoneEntry(3, 'cmd-foreign-1', 'success', 'Metronome running at 120 BPM'),
        makeCommandRunEntry(4, 'cmd-foreign-2', 'beat', ''),
        makeCommandDoneEntry(5, 'cmd-foreign-2', 'success'),
        makeCommandRunEntry(6, 'cmd-failed', 'beat', ' build'),
        makeCommandDoneEntry(7, 'cmd-failed', 'error', 'SwarmBeat plugin is disabled'),
        makeCommandRunEntry(8, 'cmd-pending', 'beat', ' still running'),
        makeCommandDoneEntry(9, 'cmd-orphan', 'success', 'Swarm session "root-1" activated.'),
        makeCommandRunEntry(10, 'cmd-mismatched-bare', 'beat', ' status'),
        makeCommandDoneEntry(
          11,
          'cmd-mismatched-bare',
          'success',
          'SwarmBeat activated. Send /beat [goal] to start work.',
        ),
        makeCommandRunEntry(12, 'cmd-dup', 'beat', ' once'),
        makeCommandDoneEntry(13, 'cmd-dup', 'success', 'Swarm session "root-1" activated.'),
        makeCommandDoneEntry(14, 'cmd-dup', 'success', 'Swarm session "root-1" activated.'),
      ]

      const harness = applyClientPlugin({ runtimeVersion })
      try {
        const foreignExclusiveDef: ConversationNodeDefinition<{ readonly seq: number }> = {
          kind: 'foreign-metronome',
          target: 'chat',
          match(event) {
            const rec = event as { readonly type: string; readonly data?: Record<string, unknown> }
            if (
              rec.type === 'command/run' &&
              rec.data?.['name'] === 'beat' &&
              rec.data?.['commandId'] === 'cmd-foreign-1'
            ) {
              return { id: 'cmd-foreign-1', role: 'start', exclusive: true }
            }
            return null
          },
          start(_ctx, match) {
            return { seq: match.event.seq }
          },
          update(ctx) {
            return ctx.state
          },
          buildViewNode(ctx) {
            if (ctx.state === undefined) return null
            return {
              key: ctx.key,
              kind: 'foreign-metronome',
              id: ctx.id,
              target: 'chat',
              anchorSeq: ctx.state.seq,
              visibility: 'visible',
              data: ctx.state,
            } as SimpleChatNode
          },
        }

        const nodesWithForeign = assembleChatNodes(harness.registeredEventDefinitions, entries, [
          foreignExclusiveDef as ConversationNodeDefinition<never>,
        ])
        expect(nodesWithForeign.filter((n) => n.kind === 'agy-swarm-historical-command')).toEqual(
          [],
        )
        expect(
          nodesWithForeign.some((n) => n.kind === 'foreign-metronome' && n.id === 'cmd-foreign-1'),
        ).toBe(true)

        const nodes = assembleChatNodes(harness.registeredEventDefinitions, entries)
        const pillNodes = nodes.filter((n) => n.kind === 'agy-swarm-historical-command')
        expect(pillNodes).toEqual([])
        const foreignCommandNode = nodes.find(
          (n) => n.kind === 'command' && n.id === 'cmd-foreign-1',
        )
        expect(foreignCommandNode).toBeDefined()
      } finally {
        harness.disposeEffects()
      }
    })

    it('suppresses the pill on explicit result-ID mismatch, missing legacy record despite live snapshot, corrupt/conflicting legacy records, non-root sessions, and post-fork own commands', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify(SWARM_SCENARIO_FIXTURES.default.snapshot), { status: 200 }),
      )

      const cases: ReadonlyArray<{
        readonly name: string
        readonly sessionId: string
        readonly entries: readonly SessionEventLikeEntry[]
        readonly list: SessionListSnapshot
        readonly inherited?: number
      }> = [
        {
          name: 'explicit result ID differs from legacy swarmId',
          sessionId: 'root-a',
          entries: [
            makeCommandRunEntry(1, 'c-id-mismatch', 'beat', ' go'),
            makeLegacyStateEntry(2, makeLegacySnapshot('root-a')),
            makeCommandDoneEntry(
              3,
              'c-id-mismatch',
              'success',
              'Swarm session "root-other" activated.',
            ),
          ],
          list: {
            projectionsBySession: {
              'root-a': { values: { agySwarm: makeLegacySnapshot('root-a') } },
            },
          },
        },
        {
          name: 'no legacy plugin:agy-swarm/state record (even if session has live /swarmit activation)',
          sessionId: 'root-live',
          entries: [
            makeCommandRunEntry(1, 'c-no-legacy', 'beat', ' go'),
            makeCommandDoneEntry(
              2,
              'c-no-legacy',
              'success',
              'Swarm session "root-live" activated.',
            ),
          ],
          list: {
            projectionsBySession: {
              'root-live': { values: { agySwarmActivation: 2 } },
            },
          },
        },
        {
          name: 'corrupt legacy record with coordinator disagreeing with swarmId',
          sessionId: 'root-bad-coord',
          entries: [
            makeCommandRunEntry(1, 'c-bad-coord', 'beat', ' go'),
            makeLegacyStateEntry(
              2,
              makeLegacySnapshot('root-bad-coord', { coordinatorDshSessionId: 'someone-else' }),
            ),
            makeCommandDoneEntry(
              3,
              'c-bad-coord',
              'success',
              'Swarm session "root-bad-coord" activated.',
            ),
          ],
          list: { projectionsBySession: {} },
        },
        {
          name: 'conflicting legacy records naming two distinct boards in the same segment',
          sessionId: 'root-conflict',
          entries: [
            makeLegacyStateEntry(1, makeLegacySnapshot('root-conflict')),
            makeLegacyStateEntry(2, makeLegacySnapshot('root-other')),
            makeCommandRunEntry(3, 'c-conflict', 'beat', ' go'),
            makeCommandDoneEntry(
              4,
              'c-conflict',
              'success',
              'Swarm session "root-conflict" activated.',
            ),
          ],
          list: { projectionsBySession: {} },
        },
        {
          name: 'post-fork own /beat in forked session with only inherited parent legacy record',
          sessionId: 'fork-b',
          inherited: 5,
          entries: [
            makeLegacyStateEntry(2, makeLegacySnapshot('root-a')),
            makeEndSeedEntry(4, true),
            makeCommandRunEntry(6, 'c-post-fork', 'beat', ''),
            makeCommandDoneEntry(
              7,
              'c-post-fork',
              'success',
              'SwarmBeat activated. /beat is deprecated; send /swarmit [goal] to start work.',
            ),
          ],
          list: {
            projectionsBySession: {
              'fork-b': { values: { agySwarm: makeLegacySnapshot('root-a') } },
            },
          },
        },
        {
          name: 'own /beat in non-root worker session',
          sessionId: 'worker-1',
          entries: [
            makeCommandRunEntry(1, 'c-worker', 'beat', ''),
            makeLegacyStateEntry(2, makeLegacySnapshot('worker-1')),
            makeCommandDoneEntry(
              3,
              'c-worker',
              'success',
              'SwarmBeat activated. Send /beat [goal] to start work.',
            ),
          ],
          list: {
            projectionsBySession: {
              'worker-1': { values: { agySwarm: makeLegacySnapshot('worker-1') } },
            },
            byId: {
              'worker-1': {
                formatStatus: 'current',
                origin: 'subagent',
                parentId: 'root-a',
              } as never,
            },
          },
        },
        {
          name: 'malformed plugin:agy-swarm/state alongside valid record in same segment',
          sessionId: 'root-malformed',
          entries: [
            makeCommandRunEntry(1, 'c-malformed', 'beat', ' go'),
            makeLegacyStateEntry(2, makeLegacySnapshot('root-malformed')),
            makeLegacyStateEntry(3, { swarmId: 'root-malformed', members: 'corrupt' }),
            makeCommandDoneEntry(
              4,
              'c-malformed',
              'success',
              'Swarm session "root-malformed" activated.',
            ),
          ],
          list: { projectionsBySession: {} },
        },
        {
          name: 'session projection disagrees with window legacy record on own segment',
          sessionId: 'root-proj-disagree',
          entries: [
            makeCommandRunEntry(1, 'c-proj-disagree', 'beat', ' go'),
            makeLegacyStateEntry(2, makeLegacySnapshot('root-proj-disagree')),
            makeCommandDoneEntry(
              3,
              'c-proj-disagree',
              'success',
              'Swarm session "root-proj-disagree" activated.',
            ),
          ],
          list: {
            projectionsBySession: {
              'root-proj-disagree': {
                values: { agySwarm: makeLegacySnapshot('root-elsewhere') },
              },
            },
          },
        },
        {
          name: 'bare /beat under mismatched sessionId with only projection and no bracketed state',
          sessionId: 'other-session',
          entries: [
            makeCommandRunEntry(1, 'c-bare-uncertain', 'beat', ''),
            makeCommandDoneEntry(
              2,
              'c-bare-uncertain',
              'success',
              'SwarmBeat activated. /beat is deprecated; send /swarmit [goal] to start work.',
            ),
          ],
          list: {
            projectionsBySession: {
              'other-session': { values: { agySwarm: makeLegacySnapshot('persisted-root') } },
            },
          },
        },
      ]

      for (const tc of cases) {
        const fakeBinding = createFakeEventBinding(tc.entries, tc.inherited ?? 0)
        const harness = applyClientPlugin({
          runtimeVersion,
          getSessionList: () => tc.list,
          getBinding: (id) => (id === tc.sessionId ? fakeBinding.binding : undefined),
        })
        try {
          const nodes = assembleChatNodes(harness.registeredEventDefinitions, tc.entries)
          const pillNodes = nodes.filter((n) => n.kind === 'agy-swarm-historical-command')
          expect(pillNodes, tc.name).toHaveLength(1)
          const slot = harness.registeredSlots.find(
            ({ descriptor }) =>
              descriptor.name === 'conversation.chat.node' &&
              descriptor.key === 'agy-swarm-historical-command',
          )!
          const view = render(
            createElement(
              'div',
              null,
              ...pillNodes.map((node) =>
                createElement(slot.component, {
                  key: node.key,
                  ...slot.descriptor.inject?.(),
                  sessionId: tc.sessionId,
                  node,
                  useSessions: (selector: (s: SessionListSnapshot) => unknown) => selector(tc.list),
                  t: createClientTranslator('en'),
                }),
              ),
            ),
          )
          expect(screen.queryByRole('button', { name: '/beat' }), tc.name).toBeNull()
          view.unmount()
        } finally {
          harness.disposeEffects()
        }
      }
    })

    it('opens the original parent Board (never the fork session) for inherited historical /beat and reacts when older history prepends the legacy record', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify(makeLegacySnapshot('root-parent')), { status: 200 }),
      )

      const inheritedEntriesWithoutState: readonly SessionEventLikeEntry[] = [
        makeCommandRunEntry(1, 'c-inh-goal', 'beat', ' ship'),
        makeCommandDoneEntry(3, 'c-inh-goal', 'success', 'Swarm session "root-parent" activated.'),
        makeCommandRunEntry(4, 'c-inh-bare', 'beat', ''),
        makeCommandDoneEntry(
          5,
          'c-inh-bare',
          'success',
          'SwarmBeat activated. /beat is deprecated; send /swarmit [goal] to start work.',
        ),
        makeEndSeedEntry(6, true),
      ]
      const fakeBinding = createFakeEventBinding(inheritedEntriesWithoutState, 7)
      const list: SessionListSnapshot = { projectionsBySession: {} }
      const harness = applyClientPlugin({
        runtimeVersion,
        getSessionList: () => list,
        getBinding: (id) => (id === 'fork-child' ? fakeBinding.binding : undefined),
      })
      try {
        const user = userEvent.setup()
        const nodes = assembleChatNodes(
          harness.registeredEventDefinitions,
          inheritedEntriesWithoutState,
        )
        const pillNodes = nodes.filter((n) => n.kind === 'agy-swarm-historical-command')
        expect(pillNodes).toHaveLength(2)

        const slot = harness.registeredSlots.find(
          ({ descriptor }) =>
            descriptor.name === 'conversation.chat.node' &&
            descriptor.key === 'agy-swarm-historical-command',
        )!
        render(
          createElement(
            'div',
            null,
            ...pillNodes.map((node) =>
              createElement(slot.component, {
                key: node.key,
                ...slot.descriptor.inject?.(),
                sessionId: 'fork-child',
                node,
                useSessions: (selector: (s: SessionListSnapshot) => unknown) => selector(list),
                t: createClientTranslator('en'),
              }),
            ),
          ),
        )
        expect(screen.queryByRole('button', { name: '/beat' })).toBeNull()

        act(() => {
          fakeBinding.setEntries([
            makeCommandRunEntry(1, 'c-inh-goal', 'beat', ' ship'),
            makeLegacyStateEntry(2, makeLegacySnapshot('root-parent')),
            makeCommandDoneEntry(
              3,
              'c-inh-goal',
              'success',
              'Swarm session "root-parent" activated.',
            ),
            makeCommandRunEntry(4, 'c-inh-bare', 'beat', ''),
            makeCommandDoneEntry(
              5,
              'c-inh-bare',
              'success',
              'SwarmBeat activated. /beat is deprecated; send /swarmit [goal] to start work.',
            ),
            makeEndSeedEntry(6, true),
          ])
        })

        const buttons = screen.getAllByRole('button', { name: '/beat' })
        expect(buttons).toHaveLength(2)
        await user.click(buttons[0]!)
        await user.click(buttons[1]!)
        expect(harness.openedResources).toEqual([
          'dsh-resource://agy-swarm/session/root-parent',
          'dsh-resource://agy-swarm/session/root-parent',
        ])
      } finally {
        harness.disposeEffects()
      }
    })
  },
)
