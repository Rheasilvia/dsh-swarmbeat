import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

function makeTurnLocation(opts: {
  readonly turn: number
  readonly openingSeq?: number
  readonly locationTurn?: number
  readonly status?: 'open' | 'closed'
  readonly durationMs?: number
}) {
  const startTime = 1_700_000_000_000
  const endTime = startTime + (opts.durationMs ?? 30_000)
  const status = opts.status ?? 'closed'
  return {
    kind: 'turn' as const,
    turn: {
      turn: opts.locationTurn ?? opts.turn,
      status,
      start:
        opts.openingSeq !== undefined
          ? {
              seq: opts.openingSeq,
              time: startTime,
              type: 'turn/start' as const,
              data: { turn: opts.locationTurn ?? opts.turn },
            }
          : undefined,
      end:
        status === 'closed'
          ? {
              seq: (opts.openingSeq ?? 1) + 4,
              time: endTime,
              type: 'turn/end' as const,
              data: { turn: opts.locationTurn ?? opts.turn, reason: { kind: 'end_turn' } },
            }
          : undefined,
      steps: [],
      data: {
        get: () => undefined,
        source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
      },
    },
  }
}

function makeTurnNode(opts: {
  readonly turn: number
  readonly openingSeq?: number
  readonly locationTurn?: number
  readonly durationMs?: number
}) {
  return {
    data: {
      turn: opts.turn,
      controlAnchorSeq: opts.openingSeq ?? 1,
      processStartSeq: opts.openingSeq ?? 1,
      answerAnchorSeq: (opts.openingSeq ?? 1) + 3,
      answerStep: 1,
      inlineReasoning: false,
      messageCount: 0,
      toolCallCount: 1,
      subagentCount: 0,
    },
    location: makeTurnLocation(opts),
  }
}

const EMPTY_LEGACY: readonly unknown[] = Object.freeze([])

function makeChatStore(opts: {
  readonly turns: ReadonlyArray<{
    readonly turn: number
    readonly openingSeq?: number
    readonly status?: 'open' | 'closed'
    readonly legacyEntries?: readonly unknown[]
  }>
}) {
  const sources = new Map<
    number,
    { readonly getSnapshot: () => readonly unknown[]; readonly subscribe: () => () => void }
  >()
  for (const entry of opts.turns) {
    const data = entry.legacyEntries ?? EMPTY_LEGACY
    sources.set(entry.turn, { getSnapshot: () => data, subscribe: () => () => {} })
  }
  const emptySource = { getSnapshot: () => EMPTY_LEGACY, subscribe: () => () => {} }
  return {
    timeline: {
      turnOrder: opts.turns.map((entry) => entry.turn),
      turns: new Map(
        opts.turns.map((entry) => [
          entry.turn,
          makeTurnLocation({
            turn: entry.turn,
            ...(entry.openingSeq !== undefined ? { openingSeq: entry.openingSeq } : {}),
            ...(entry.status !== undefined ? { status: entry.status } : {}),
          }).turn,
        ]),
      ),
    },
    nodes: {
      turnDataSource: (turn: number) => sources.get(turn) ?? emptySource,
    },
  }
}

describe('client batch Turn Index reads and legacy plugin:agy-swarm/state compatibility', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('batch-reads visible closed turns in a single request and never leaks live active swarm state into unindexed past turns', async () => {
    const swarmId = 'root-batch-turns'
    const activeSnapshot = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot,
      swarmId,
      finished: false,
      counts: { ...SWARM_SCENARIO_FIXTURES.default.snapshot.counts, working: 2 },
    }
    const turnCalls: string[] = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/turns')) {
        turnCalls.push(url)
        return new Response(
          JSON.stringify({
            turns: {
              '1:2': { finished: false, hasWorkers: true },
              '2:9': { finished: true, hasWorkers: true },
              '3:15': { finished: false, hasWorkers: false },
            },
          }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot), { status: 200 })
      }
      if (parsed.pathname.endsWith('/events')) {
        return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/messages')) {
        return new Response(
          JSON.stringify({ messages: [], head: 4, tail_from_seq: 4, trimmed: false, note: null }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: 4, artifacts: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 4 }), { status: 200 })
    })

    const sessionList: SessionListSnapshot = {
      projectionsBySession: { [swarmId]: { values: { agySwarmActivation: 5 } } },
    }
    const harness = applyClientPlugin({ getSessionList: () => sessionList })
    const t = createClientTranslator('en')

    try {
      const turnProcessSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-process',
      )!
      const dockSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.dock',
      )!

      const chat = makeChatStore({
        turns: [
          { turn: 1, openingSeq: 2 },
          { turn: 2, openingSeq: 9 },
          { turn: 3, openingSeq: 15 },
          { turn: 4, openingSeq: 21 },
        ],
      })
      const useChat = (selector: (c: typeof chat) => unknown) => selector(chat)
      const useSessions = (selector: (s: SessionListSnapshot) => unknown) => selector(sessionList)
      const turnProcess = {
        hasContent: true,
        spec: {} as never,
        foldable: true,
        open: false,
        setOpen: vi.fn(),
      }

      render(
        <div>
          {createElement(dockSlot.component, {
            sessionId: swarmId,
            useSessions,
            t,
            ...dockSlot.descriptor.inject!(),
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: swarmId,
            node: makeTurnNode({ turn: 1, openingSeq: 2, durationMs: 30_000 }),
            turnProcess,
            useChat,
            t,
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: swarmId,
            node: makeTurnNode({ turn: 2, openingSeq: 9, durationMs: 20_000 }),
            turnProcess,
            useChat,
            t,
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: swarmId,
            node: makeTurnNode({ turn: 3, openingSeq: 15, durationMs: 15_000 }),
            turnProcess,
            useChat,
            t,
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: swarmId,
            node: makeTurnNode({ turn: 4, openingSeq: 21, durationMs: 11_000 }),
            turnProcess,
            useChat,
            t,
          })}
        </div>,
      )

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Coordinated in 30s' })).toHaveAttribute(
          'data-mode',
          'swarm-coordinated',
        )
      })
      expect(turnCalls).toHaveLength(1)
      expect(turnCalls[0]).toContain(`swarmId=${swarmId}`)
      expect(turnCalls[0]).toContain('1%3A2')
      expect(turnCalls[0]).toContain('2%3A9')
      expect(turnCalls[0]).toContain('3%3A15')
      expect(turnCalls[0]).toContain('4%3A21')

      expect(screen.getByRole('button', { name: 'Completed in 20s' })).toHaveAttribute(
        'data-mode',
        'native',
      )
      expect(screen.getByRole('button', { name: 'Completed in 15s' })).toHaveAttribute(
        'data-mode',
        'native',
      )
      expect(screen.getByRole('button', { name: 'Completed in 11s' })).toHaveAttribute(
        'data-mode',
        'native',
      )
    } finally {
      harness.disposeEffects()
    }
  })

  it('falls back to DSH native status on missing boundary, mismatched turn, non-root session, and fetch errors while keeping legacy plugin:agy-swarm/state turn nodes readable without extra turn-index requests', async () => {
    const turnCalls: string[] = []
    let failMode = true

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/turns')) {
        turnCalls.push(url)
        if (failMode) return new Response('unavailable', { status: 500 })
        return new Response(
          JSON.stringify({
            turns: {
              '5:40': { finished: false, hasWorkers: true },
            },
          }),
          { status: 200 },
        )
      }
      return new Response('not found', { status: 404 })
    })

    const sessionList: SessionListSnapshot = {
      projectionsBySession: {},
      byId: {
        'child-subagent': { formatStatus: 'current', origin: 'subagent' } as never,
      },
    }
    const harness = applyClientPlugin({ getSessionList: () => sessionList })
    const t = createClientTranslator('en')

    try {
      const turnProcessSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-process',
      )!
      const turnProcess = {
        hasContent: true,
        spec: {} as never,
        foldable: true,
        open: false,
        setOpen: vi.fn(),
      }

      const legacyChat = makeChatStore({
        turns: [{ turn: 1, openingSeq: 2, legacyEntries: [{ finished: false, hasWorkers: true }] }],
      })
      const badBoundaryChat = makeChatStore({
        turns: [{ turn: 2 }, { turn: 3, openingSeq: 12 }],
      })
      const retryChat = makeChatStore({
        turns: [{ turn: 5, openingSeq: 40 }],
      })

      render(
        <div>
          {createElement(turnProcessSlot.component, {
            sessionId: 'legacy-root',
            node: makeTurnNode({ turn: 1, openingSeq: 2, durationMs: 25_000 }),
            turnProcess,
            useChat: (selector: (c: typeof legacyChat) => unknown) => selector(legacyChat),
            t,
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: 'missing-boundary-root',
            node: makeTurnNode({ turn: 2, durationMs: 14_000 }),
            turnProcess,
            useChat: (selector: (c: typeof badBoundaryChat) => unknown) =>
              selector(badBoundaryChat),
            t,
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: 'mismatch-root',
            node: makeTurnNode({ turn: 3, openingSeq: 12, locationTurn: 99, durationMs: 16_000 }),
            turnProcess,
            useChat: (selector: (c: typeof badBoundaryChat) => unknown) =>
              selector(badBoundaryChat),
            t,
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: 'child-subagent',
            node: makeTurnNode({ turn: 4, openingSeq: 20, durationMs: 18_000 }),
            turnProcess,
            useChat: (selector: (c: typeof badBoundaryChat) => unknown) =>
              selector(badBoundaryChat),
            t,
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: 'retry-root',
            node: makeTurnNode({ turn: 5, openingSeq: 40, durationMs: 22_000 }),
            turnProcess,
            useChat: (selector: (c: typeof retryChat) => unknown) => selector(retryChat),
            t,
          })}
        </div>,
      )

      await waitFor(() => {
        expect(turnCalls).toHaveLength(1)
      })
      expect(turnCalls[0]).toContain('swarmId=retry-root')
      expect(screen.getByRole('button', { name: 'Coordinated in 25s' })).toHaveAttribute(
        'data-mode',
        'swarm-coordinated',
      )
      expect(screen.getByRole('button', { name: 'Completed' })).toHaveAttribute(
        'data-mode',
        'native',
      )
      expect(screen.getByRole('button', { name: 'Completed in 16s' })).toHaveAttribute(
        'data-mode',
        'native',
      )
      expect(screen.getByRole('button', { name: 'Completed in 18s' })).toHaveAttribute(
        'data-mode',
        'native',
      )
      expect(screen.getByRole('button', { name: 'Completed in 22s' })).toHaveAttribute(
        'data-mode',
        'native',
      )

      failMode = false
      act(() => {
        harness.emitConnectionReset()
      })

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Coordinated in 22s' })).toHaveAttribute(
          'data-mode',
          'swarm-coordinated',
        )
      })
      expect(turnCalls).toHaveLength(2)
    } finally {
      harness.disposeEffects()
    }
  })

  function renderIndexedTurn(harness: ReturnType<typeof applyClientPlugin>, count: number) {
    const slot = harness.registeredSlots.find(
      ({ descriptor }) =>
        descriptor.name === 'conversation.chat.node' && descriptor.key === 'turn-process',
    )!
    const turns = Array.from({ length: count }, (_, index) => ({
      turn: index + 1,
      openingSeq: index * 5 + 2,
    }))
    const chat = makeChatStore({ turns })
    render(
      createElement(slot.component, {
        sessionId: 'history',
        node: makeTurnNode(turns[0]!),
        turnProcess: { hasContent: true, spec: {}, foldable: true, open: false, setOpen: vi.fn() },
        useChat: (selector: (value: typeof chat) => unknown) => selector(chat),
        t: createClientTranslator('en'),
      }),
    )
  }

  it('splits 201 eligible turn keys into disjoint batches of 200 and one', async () => {
    const batches: string[][] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : input, 'http://localhost')
      if (url.pathname.endsWith('/turns')) batches.push(url.searchParams.get('turns')!.split(','))
      return Response.json({ turns: {} })
    })
    const harness = applyClientPlugin()
    try {
      renderIndexedTurn(harness, 201)
      await waitFor(() => expect(batches).toHaveLength(2))
      expect(batches[0]).toEqual(
        Array.from({ length: 200 }, (_, i) => `${String(i + 1)}:${String(i * 5 + 2)}`),
      )
      expect(batches[1]).toEqual(['201:1002'])
    } finally {
      harness.disposeEffects()
    }
  })

  it('ignores a late response body from before a Turn Index reconnect', async () => {
    const body = Promise.withResolvers<unknown>()
    const original = Response.json({})
    const parse = vi.spyOn(original, 'json').mockReturnValue(body.promise)
    const current = Response.json({ turns: { '1:2': { finished: false, hasWorkers: true } } })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(original).mockResolvedValueOnce(current)
    const harness = applyClientPlugin()
    try {
      renderIndexedTurn(harness, 1)
      await waitFor(() => expect(parse).toHaveBeenCalledTimes(1))
      act(() => harness.emitConnectionReset())
      expect(await screen.findByRole('button', { name: 'Coordinated in 30s' })).toBeInTheDocument()
      await act(async () => {
        body.resolve({ turns: { '1:2': { finished: true, hasWorkers: false } } })
        await body.promise
      })
      expect(screen.getByRole('button', { name: 'Coordinated in 30s' })).toHaveAttribute(
        'data-mode',
        'swarm-coordinated',
      )
    } finally {
      harness.disposeEffects()
    }
  })

  it('suppresses inherited pre-seed turns from Turn Index lookups and recovers cleanly from malformed JSON on reconnect', async () => {
    const turnCalls: string[] = []
    let corruptMode = true

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/turns')) {
        turnCalls.push(url)
        if (corruptMode) return new Response('{not-valid-json', { status: 200 })
        return new Response(
          JSON.stringify({
            turns: {
              '1:2': { finished: false, hasWorkers: true },
              '2:14': { finished: false, hasWorkers: true },
            },
          }),
          { status: 200 },
        )
      }
      return new Response('not found', { status: 404 })
    })

    const seededEvents = {
      entries: [
        {
          type: 'event',
          event: {
            seq: 10,
            time: 1_700_000_000_000,
            type: 'session/end-seed',
            data: { inherited: true },
          },
        },
      ],
      hasMore: false,
      revision: 1,
      change: { kind: 'replace', entries: [] },
    }
    const harness = applyClientPlugin({
      getSessionList: () => ({ projectionsBySession: {} }),
      getBinding: (id) =>
        id === 'forked-root'
          ? {
              eventSource: {
                getSnapshot: () => seededEvents,
                subscribe: () => () => {},
              },
            }
          : undefined,
    })
    const t = createClientTranslator('en')

    try {
      const turnProcessSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-process',
      )!
      const turnProcess = {
        hasContent: true,
        spec: {} as never,
        foldable: true,
        open: false,
        setOpen: vi.fn(),
      }
      const chat = makeChatStore({
        turns: [
          { turn: 1, openingSeq: 2 },
          { turn: 2, openingSeq: 14 },
        ],
      })
      const useChat = (selector: (c: typeof chat) => unknown) => selector(chat)

      render(
        <div>
          {createElement(turnProcessSlot.component, {
            sessionId: 'forked-root',
            node: makeTurnNode({ turn: 1, openingSeq: 2, durationMs: 12_000 }),
            turnProcess,
            useChat,
            t,
          })}
          {createElement(turnProcessSlot.component, {
            sessionId: 'forked-root',
            node: makeTurnNode({ turn: 2, openingSeq: 14, durationMs: 19_000 }),
            turnProcess,
            useChat,
            t,
          })}
        </div>,
      )

      await waitFor(() => {
        expect(turnCalls).toHaveLength(1)
      })
      expect(turnCalls[0]).toContain('2%3A14')
      expect(turnCalls[0]).not.toContain('1%3A2')
      expect(screen.getByRole('button', { name: 'Completed in 12s' })).toHaveAttribute(
        'data-mode',
        'native',
      )
      expect(screen.getByRole('button', { name: 'Completed in 19s' })).toHaveAttribute(
        'data-mode',
        'native',
      )

      corruptMode = false
      act(() => {
        harness.emitConnectionReset()
      })

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Coordinated in 19s' })).toHaveAttribute(
          'data-mode',
          'swarm-coordinated',
        )
      })
      expect(screen.getByRole('button', { name: 'Completed in 12s' })).toHaveAttribute(
        'data-mode',
        'native',
      )
      expect(turnCalls).toHaveLength(2)
    } finally {
      harness.disposeEffects()
    }
  })
})
