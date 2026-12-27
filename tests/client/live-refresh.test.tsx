import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmProjectionSnapshot } from '@shared'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

interface StreamControl {
  enqueue(chunk: string): void
  close(): void
}

function makeStream(): {
  readonly stream: ReadableStream<Uint8Array>
  readonly control: StreamControl
} {
  const encoder = new TextEncoder()
  let ctrl!: ReadableStreamDefaultController<Uint8Array>
  let closed = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      ctrl = controller
    },
    cancel() {
      closed = true
    },
  })
  return {
    stream,
    control: {
      enqueue(chunk: string) {
        if (!closed) ctrl.enqueue(encoder.encode(chunk))
      },
      close() {
        if (closed) return
        closed = true
        try {
          ctrl.close()
        } catch {
          return
        }
      },
    },
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSnapshot(
  swarmId: string,
  overrides: Partial<SwarmProjectionSnapshot> = {},
): SwarmProjectionSnapshot {
  const base = SWARM_SCENARIO_FIXTURES.default.snapshot
  return {
    ...base,
    swarmId,
    title: 'Alpha Live Swarm',
    head: 4,
    finished: false,
    counts: { ...base.counts, working: 1 },
    members: base.members.map((member) => {
      if (member.role === 'coordinator') return { ...member, state: 'waiting' as const }
      if (member.name === 'api') return { ...member, state: 'working' as const }
      return { ...member, state: 'waiting' as const }
    }),
    ...overrides,
  }
}

function createReactiveSessionList(initial: SessionListSnapshot) {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setSnapshot(next: SessionListSnapshot) {
      current = next
      for (const listener of [...listeners]) listener()
    },
    useSessions: <R,>(selector: (state: SessionListSnapshot) => R): R => selector(current),
  }
}

describe('command-event live refresh, coalescing, Narrator settlement, and authoritative view isolation', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('coalesces concurrent initial fetches, ignores superseded responses, and never lets a stale agySwarm projection override authoritative state', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const swarmId = 'root-coalesce'
    const staleOldSnap = makeSnapshot(swarmId, {
      title: 'Stale Old Projection',
      head: 1,
      finished: true,
      counts: { members: 2, live: 2, waiting: 2, working: 0, killed: 0 },
    })
    const slowInitialSnap = makeSnapshot(swarmId, {
      title: 'Slow Earlier Response',
      head: 2,
      finished: true,
      counts: { members: 2, live: 2, waiting: 2, working: 0, killed: 0 },
    })
    const latestReopenedSnap = makeSnapshot(swarmId, {
      title: 'Authoritative Live Round',
      head: 6,
      finished: false,
      counts: { members: 4, live: 4, waiting: 2, working: 1, killed: 0 },
      prompt_suggestion: {
        text: 'Inspect @api live output',
        seq: 6,
        updatedAt: '2026-12-27T00:00:00Z',
      },
    })

    const slowDeferred = createDeferred<Response>()
    const fastDeferred = createDeferred<Response>()
    const snapshotCalls: string[] = []
    const streamOpens: string[] = []
    const streams: StreamControl[] = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/snapshot')) {
        snapshotCalls.push(url)
        if (snapshotCalls.length === 1) return slowDeferred.promise
        return fastDeferred.promise
      }
      if (parsed.pathname.endsWith('/events')) {
        streamOpens.push(url)
        const created = makeStream()
        streams.push(created.control)
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/messages')) {
        return new Response(
          JSON.stringify({ messages: [], head: 6, tail_from_seq: 6, trimmed: false, note: null }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: 6, artifacts: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 6 }), { status: 200 })
    })

    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [swarmId]: { values: { agySwarm: staleOldSnap, agySwarmActivation: 2 } },
      },
    })
    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    const t = createClientTranslator('en')

    try {
      const activityObs = harness.getActivitySource()!.observe(swarmId)
      const unsubActivity = activityObs.subscribe?.(() => {})
      const dockSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.dock',
      )!
      const turnTailSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.chat.turnTail',
      )!

      const chatStub = {
        timeline: {
          turnOrder: [1],
          turns: new Map([[1, { status: 'closed' as const }]]),
        },
      }
      render(
        <div>
          {createElement(dockSlot.component, {
            sessionId: swarmId,
            useSessions: sessions.useSessions,
            t,
            ...dockSlot.descriptor.inject!(),
          })}
          {createElement(turnTailSlot.component, {
            sessionId: swarmId,
            turn: { turn: 1, status: 'closed', end: { time: Date.now() } },
            seq: 10,
            useSessions: sessions.useSessions,
            useChat: (selector: (c: typeof chatStub) => unknown) => selector(chatStub),
            t,
          })}
        </div>,
      )

      await waitFor(() => {
        expect(snapshotCalls).toHaveLength(1)
      })
      expect(snapshotCalls[0]).toContain(`swarmId=${swarmId}`)

      act(() => {
        sessions.setSnapshot({
          projectionsBySession: {
            [swarmId]: { values: { agySwarm: staleOldSnap, agySwarmActivation: 9 } },
          },
        })
        harness.notifySessionList()
      })

      await waitFor(() => {
        expect(snapshotCalls).toHaveLength(2)
      })

      await act(async () => {
        fastDeferred.resolve(new Response(JSON.stringify(latestReopenedSnap), { status: 200 }))
        await Promise.resolve()
      })

      await waitFor(() => {
        const items = activityObs.getSnapshot() as ReadonlyArray<{
          readonly time: string
          readonly status: string
        }>
        expect(items[0]?.time).toBe('#6')
        expect(items[0]?.status).toBe('running')
      })

      await act(async () => {
        slowDeferred.resolve(new Response(JSON.stringify(slowInitialSnap), { status: 200 }))
        await Promise.resolve()
      })

      act(() => {
        sessions.setSnapshot({
          projectionsBySession: {
            [swarmId]: {
              values: {
                agySwarm: { ...staleOldSnap, head: 1, title: 'Even Older Stale Projection' },
                agySwarmActivation: 9,
              },
            },
          },
        })
        harness.notifySessionList()
      })

      const afterStaleItems = activityObs.getSnapshot() as ReadonlyArray<{
        readonly time: string
        readonly status: string
      }>
      expect(afterStaleItems[0]?.time).toBe('#6')
      expect(afterStaleItems[0]?.status).toBe('running')
      expect(screen.getByRole('button', { name: /@api/ })).toBeInTheDocument()

      unsubActivity?.()
    } finally {
      for (const s of streams) s.close()
      harness.disposeEffects()
    }
  })

  it('waits for Narrator completion before settling with zero active Board streams and zero polling, and clears stale settlement on Reopen via activation signal, Board open, and reconnect', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const swarmId = 'root-narrator-settle'
    const finishingWithNarratorSnap = makeSnapshot(swarmId, {
      head: 5,
      finished: true,
      counts: { members: 3, live: 3, waiting: 1, working: 1, killed: 0 },
      members: [
        ...SWARM_SCENARIO_FIXTURES.default.snapshot.members
          .filter((m) => m.role === 'coordinator' || m.name === 'api')
          .map((m) => ({ ...m, state: 'stopped' as const })),
        {
          ...SWARM_SCENARIO_FIXTURES.default.snapshot.members.find((m) => m.role === 'narrator')!,
          state: 'working' as const,
        },
      ],
    })
    const settledSnap = makeSnapshot(swarmId, {
      head: 5,
      finished: true,
      counts: { members: 3, live: 3, waiting: 1, working: 0, killed: 0 },
      members: finishingWithNarratorSnap.members.map((m) =>
        m.role === 'narrator' ? { ...m, state: 'waiting' as const } : m,
      ),
    })
    const reopenedSnap = makeSnapshot(swarmId, {
      head: 7,
      finished: false,
      counts: { members: 3, live: 3, waiting: 1, working: 1, killed: 0 },
    })

    let httpSnap = finishingWithNarratorSnap
    let activeStreamCount = 0
    const openedStreams: Array<{ readonly url: string; readonly lastEventId: string | null }> = []
    const streams: StreamControl[] = []
    let snapshotFetchCount = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/snapshot')) {
        snapshotFetchCount += 1
        return new Response(JSON.stringify(httpSnap), { status: 200 })
      }
      if (parsed.pathname.endsWith('/events')) {
        openedStreams.push({
          url,
          lastEventId: new Headers(init?.headers).get('last-event-id'),
        })
        activeStreamCount += 1
        const created = makeStream()
        init?.signal?.addEventListener(
          'abort',
          () => {
            activeStreamCount -= 1
            created.control.close()
          },
          { once: true },
        )
        streams.push(created.control)
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/messages')) {
        return new Response(
          JSON.stringify({
            messages: SWARM_SCENARIO_FIXTURES.default.messages.slice(0, 4),
            head: httpSnap.head,
            tail_from_seq: httpSnap.head,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: httpSnap.head, artifacts: [] }), {
          status: 200,
        })
      }
      return new Response(
        JSON.stringify({
          ok: true,
          view: SWARM_SCENARIO_FIXTURES.default.overview,
          head: httpSnap.head,
        }),
        { status: 200 },
      )
    })

    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [swarmId]: { values: { agySwarmActivation: 3 } },
      },
    })
    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    const t = createClientTranslator('en')

    try {
      const sidebarSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
      )!
      render(
        createElement(sidebarSlot.component, {
          sessionId: swarmId,
          useTabInfo: () => ({
            tab: {
              navigation: { address: `dsh-resource://agy-swarm/session/${swarmId}` },
              actions: { openResource: vi.fn() },
            },
          }),
          t,
        }),
      )

      await waitFor(() => {
        expect(openedStreams).toHaveLength(1)
        expect(activeStreamCount).toBe(1)
      })

      httpSnap = settledSnap
      act(() => {
        streams[0]!.enqueue(
          `event: snapshot\ndata: ${JSON.stringify({ swarmId, data: settledSnap })}\n\n`,
        )
      })

      await waitFor(() => {
        expect(activeStreamCount).toBe(0)
      })

      const fetchesAtSettlement = snapshotFetchCount
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(activeStreamCount).toBe(0)
      expect(snapshotFetchCount).toBe(fetchesAtSettlement)
      expect(openedStreams).toHaveLength(1)

      httpSnap = reopenedSnap
      act(() => {
        sessions.setSnapshot({
          projectionsBySession: {
            [swarmId]: { values: { agySwarmActivation: 11 } },
          },
        })
        harness.notifySessionList()
      })

      await waitFor(() => {
        expect(openedStreams).toHaveLength(2)
        expect(activeStreamCount).toBe(1)
      })
      expect(openedStreams[1]?.lastEventId).toBe(`${swarmId}:5`)

      httpSnap = settledSnap
      act(() => {
        streams[1]!.enqueue(
          `event: snapshot\ndata: ${JSON.stringify({ swarmId, data: settledSnap })}\n\n`,
        )
      })
      await waitFor(() => {
        expect(activeStreamCount).toBe(0)
      })

      httpSnap = reopenedSnap
      act(() => {
        harness.emitConnectionReset()
      })
      await waitFor(() => {
        expect(openedStreams).toHaveLength(3)
        expect(activeStreamCount).toBe(1)
      })

      httpSnap = settledSnap
      act(() => {
        streams[2]!.enqueue(
          `event: snapshot\ndata: ${JSON.stringify({ swarmId, data: settledSnap })}\n\n`,
        )
      })
      await waitFor(() => {
        expect(activeStreamCount).toBe(0)
      })

      httpSnap = reopenedSnap
      const activityObs = harness.getActivitySource()!.observe(swarmId)
      const unsubActivity = activityObs.subscribe?.(() => {})
      const activityItems = activityObs.getSnapshot() as ReadonlyArray<{
        readonly action?: { readonly onClick?: () => void }
      }>
      act(() => {
        activityItems[0]?.action?.onClick?.()
      })
      await waitFor(() => {
        expect(openedStreams).toHaveLength(4)
        expect(activeStreamCount).toBe(1)
      })
      unsubActivity?.()
    } finally {
      for (const s of streams) s.close()
      harness.disposeEffects()
    }
  })

  it('drives composer placeholder, prompt fill, and turn-tail waiting from shared authoritative live view with zero legacy agySwarm projection', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const swarmId = 'root-composer-waiting'
    const liveSnap = makeSnapshot(swarmId, {
      head: 8,
      finished: false,
      counts: { members: 3, live: 3, waiting: 2, working: 1, killed: 0 },
      prompt_suggestion: {
        text: 'Ask @api to verify the migration',
        seq: 8,
        updatedAt: '2026-12-27T00:00:00Z',
      },
    })
    const streams: StreamControl[] = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/snapshot')) {
        return new Response(JSON.stringify(liveSnap), { status: 200 })
      }
      if (parsed.pathname.endsWith('/events')) {
        const created = makeStream()
        streams.push(created.control)
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/messages')) {
        return new Response(
          JSON.stringify({ messages: [], head: 8, tail_from_seq: 8, trimmed: false, note: null }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: 8, artifacts: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 8 }), { status: 200 })
    })

    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [swarmId]: { values: { agySwarmActivation: 4 } },
      },
    })
    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    const t = createClientTranslator('en')

    try {
      const turnTailSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.chat.turnTail',
      )!
      const overlaySlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.overlay',
      )!
      const fillSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.left',
      )!

      const inputState = {
        draft: '',
        phase: 'plain' as const,
        attachmentIds: [] as const,
      }
      const useInput = (selector: (s: typeof inputState) => unknown) => selector(inputState)
      const setDraft = vi.fn()
      const inputActions = { setDraft }
      const chatStub = {
        timeline: {
          turnOrder: [1],
          turns: new Map([[1, { status: 'closed' as const }]]),
        },
      }
      const { rerender } = render(
        <div>
          {createElement(turnTailSlot.component, {
            sessionId: swarmId,
            turn: { turn: 1, status: 'closed', end: { time: Date.now() - 2_000 } },
            seq: 12,
            useSessions: sessions.useSessions,
            useChat: (selector: (c: typeof chatStub) => unknown) => selector(chatStub),
            t,
          })}
          {createElement(overlaySlot.component, {
            sessionId: swarmId,
            useSessions: sessions.useSessions,
            useInput,
            inputActions,
            t,
          })}
          {createElement(fillSlot.component, {
            sessionId: swarmId,
            useSessions: sessions.useSessions,
            useInput,
            inputActions,
            t,
          })}
        </div>,
      )

      await waitFor(() => {
        expect(screen.getByText(/Workers running: @api/i)).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(
          harness.registeredSlots.some(
            (entry) =>
              entry.descriptor.name === 'conversation.input.placeholder' &&
              entry.descriptor.select?.({ sessionId: swarmId } as never) !== null,
          ),
        ).toBe(true)
      })
      const placeholderSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.placeholder',
      )!
      rerender(
        <div>
          {createElement(placeholderSlot.component, {
            sessionId: swarmId,
            matched: { active: true },
            useSessions: sessions.useSessions,
            t,
          })}
          {createElement(fillSlot.component, {
            sessionId: swarmId,
            useSessions: sessions.useSessions,
            useInput,
            inputActions,
            t,
          })}
        </div>,
      )
      await waitFor(() => {
        expect(screen.getByText(/Ask @api to verify the migration/)).toBeInTheDocument()
      })
      const fillButton = screen.getByRole('button', { name: /Ask @api to verify the migration/i })
      await userEvent.click(fillButton)
      expect(setDraft).toHaveBeenCalledWith('Ask @api to verify the migration')
    } finally {
      for (const s of streams) s.close()
      harness.disposeEffects()
    }
  })

  it('never lets a stale in-flight catch-up or refresh HTTP snapshot overwrite a newer live SSE snapshot', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const swarmId = 'root-stale-catchup'
    const initialSnap = makeSnapshot(swarmId, {
      head: 16,
      finished: false,
      latest_post: {
        seq: 16,
        agent: 'coordinator',
        channel: 'general',
        time: '2026-12-27T00:00:01Z',
        preview: 'Review the draft.',
      },
      members: makeSnapshot(swarmId).members.map((member) =>
        member.role === 'coordinator' ? { ...member, state: 'working' as const } : member,
      ),
    })
    const staleCatchUpSnap = makeSnapshot(swarmId, {
      head: 16,
      finished: false,
      latest_post: {
        seq: 16,
        agent: 'coordinator',
        channel: 'general',
        time: '2026-12-27T00:00:01Z',
        preview: 'Review the draft.',
      },
      members: makeSnapshot(swarmId).members.map((member) =>
        member.role === 'coordinator' ? { ...member, state: 'working' as const } : member,
      ),
    })
    const liveWaitingSnap = makeSnapshot(swarmId, {
      head: 18,
      finished: false,
      latest_post: {
        seq: 18,
        agent: 'coordinator',
        channel: 'general',
        time: '2026-12-27T00:00:03Z',
        preview: 'finish-F42',
      },
      members: makeSnapshot(swarmId).members.map((member) =>
        member.role === 'coordinator' ? { ...member, state: 'waiting' as const } : member,
      ),
    })

    const catchUpSnapshotDeferred = createDeferred<Response>()
    let snapshotFetchCount = 0
    const streams: StreamControl[] = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/snapshot')) {
        snapshotFetchCount += 1
        if (snapshotFetchCount <= 2) {
          return new Response(JSON.stringify(initialSnap), { status: 200 })
        }
        return catchUpSnapshotDeferred.promise
      }
      if (parsed.pathname.endsWith('/events')) {
        const created = makeStream()
        streams.push(created.control)
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/messages')) {
        return new Response(
          JSON.stringify({ messages: [], head: 16, tail_from_seq: 16, trimmed: false, note: null }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: 16, artifacts: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 18 }), { status: 200 })
    })

    const sessions = createReactiveSessionList({ projectionsBySession: {} })
    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    const t = createClientTranslator('en')

    try {
      const dockSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.dock',
      )!
      render(
        createElement(dockSlot.component, {
          sessionId: swarmId,
          useSessions: sessions.useSessions,
          t,
          ...dockSlot.descriptor.inject!(),
        }),
      )

      await waitFor(() => {
        expect(streams.length).toBeGreaterThanOrEqual(1)
        expect(snapshotFetchCount).toBe(2)
      })

      act(() => {
        streams[0]!.enqueue(
          `event: snapshot\ndata: ${JSON.stringify({ swarmId, data: liveWaitingSnap })}\n\n`,
        )
      })

      await waitFor(() => {
        expect(screen.getByText('Coordinator waiting')).toBeInTheDocument()
        expect(screen.getByText(/Latest #18/)).toBeInTheDocument()
        expect(snapshotFetchCount).toBe(3)
      })

      await act(async () => {
        catchUpSnapshotDeferred.resolve(
          new Response(JSON.stringify(staleCatchUpSnap), { status: 200 }),
        )
        await Promise.resolve()
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      expect(screen.getByText('Coordinator waiting')).toBeInTheDocument()
      expect(screen.getByText(/Latest #18/)).toBeInTheDocument()
    } finally {
      for (const s of streams) s.close()
      harness.disposeEffects()
    }
  })
})
