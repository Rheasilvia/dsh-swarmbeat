import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement, Profiler, useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StageArtifactView, SwarmProjectionSnapshot } from '@shared'
import {
  createMemoryStorageAdapter,
  createUiPreferencesStore,
  resolveStageHost,
  UI_PREFS_STORAGE_KEY,
} from '@client/prefs'
import { createBoardSyncStore, createStaticBoardSyncState, useBoardSync } from '@client/sync'
import { SwarmBoardTab, SwarmStagePipWindow } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createMemoryBoardTransport } from './helpers/memory-board-transport.ts'
import { createClientTranslator } from './helpers/translator.ts'

function getStagePanes(root: ParentNode = document): Element[] {
  return Array.from(root.querySelectorAll('[data-stage-host="pane"]'))
}

function makeActiveSnapshot(
  swarmId: string,
  overrides: Partial<SwarmProjectionSnapshot> = {},
): SwarmProjectionSnapshot {
  const base = SWARM_SCENARIO_FIXTURES.stall.snapshot
  return {
    ...base,
    swarmId,
    finished: false,
    prompt_suggestion: null,
    members: base.members.map((member) =>
      member.role === 'worker'
        ? { ...member, state: 'stopped' as const, status: 'stopped' as const }
        : member,
    ),
    ...overrides,
  }
}

function makeArtifact(
  id: string,
  target: string,
  overrides: Partial<StageArtifactView> = {},
): StageArtifactView {
  return {
    id,
    dedupeKey: `inherit::${target}`,
    member: 'api',
    workspaceMode: 'inherit',
    target,
    title: target,
    kind: 'html',
    revision: 1,
    seq: 3,
    updatedAt: '2026-12-18T10:00:00.000Z',
    workspaceReleased: false,
    ...overrides,
  }
}

function createReactiveSessionList(initial: SessionListSnapshot) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    setSnapshot: (next: SessionListSnapshot) => {
      snapshot = next
      for (const listener of [...listeners]) {
        listener()
      }
    },
    useSessions: <R,>(selector: (s: SessionListSnapshot) => R): R =>
      useSyncExternalStore(
        (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        () => selector(snapshot),
        () => selector(snapshot),
      ),
  }
}

describe('v0.2.0 Client Hardening: SSE pool, single-mount Stage, keystroke perf, bridge, and atomic prefs', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('updates only the subscribed session list whose snapshot changed', () => {
    const a = createReactiveSessionList({ projectionsBySession: {} })
    const b = createReactiveSessionList({ projectionsBySession: {} })
    const count = (s: SessionListSnapshot) => Object.keys(s.projectionsBySession).length
    function Counts() {
      return <output>{[a.useSessions(count), b.useSessions(count)].join('/')}</output>
    }
    render(<Counts />)
    expect(screen.getByRole('status').textContent).toBe('0/0')
    act(() => a.setSnapshot({ projectionsBySession: { first: { values: {} } } }))
    expect(screen.getByRole('status').textContent).toBe('1/0')
  })

  it('eliminates startup SSE fan-out across unfinished historical sessions and subscribes only mounted root composers', async () => {
    const openedStreams: string[] = []
    let closedStreams = 0

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/events')) {
        openedStreams.push(url)
        init?.signal?.addEventListener(
          'abort',
          () => {
            closedStreams += 1
          },
          { once: true },
        )
        const stream = new ReadableStream<Uint8Array>({ start() {} })
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      const swarmId = parsed.searchParams.get('swarmId') ?? 'hist-1'
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(makeActiveSnapshot(swarmId)), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: SWARM_SCENARIO_FIXTURES.stall.messages,
            head: 4,
            tail_from_seq: 4,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: 4, artifacts: [] }), { status: 200 })
      }
      return new Response(
        JSON.stringify({
          ok: true,
          view: {
            ...SWARM_SCENARIO_FIXTURES.stall.overview!,
            as_of_seq: 4,
            suggested_prompt: 'Resume @api work',
          },
          head: 4,
        }),
        { status: 200 },
      )
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock)

    const projectionsBySession: Record<string, { readonly values: Record<string, unknown> }> = {}
    for (let i = 1; i <= 12; i += 1) {
      const id = `hist-${String(i)}`
      projectionsBySession[id] = { values: { agySwarm: makeActiveSnapshot(id) } }
    }
    projectionsBySession['fin-1'] = {
      values: { agySwarm: makeActiveSnapshot('fin-1', { finished: true }) },
    }
    const sessions = createReactiveSessionList({ projectionsBySession })

    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    try {
      expect(fetchMock).toHaveBeenCalledTimes(0)
      expect(openedStreams).toHaveLength(0)

      const overlaySlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-prompt-suggestion-keybind',
      )!
      const enT = createClientTranslator('en')
      const inputStub = { draft: '', attachmentIds: [], phase: 'plain' as const }
      const useInput = (selector: (s: typeof inputStub) => unknown) => selector(inputStub)
      const inputActions = { setDraft: vi.fn(), submit: vi.fn() }

      const embeddedRender = render(
        <div data-conversation-variant="embedded">
          <div data-composer-card="">
            <div data-composer-overlay="">
              {createElement(overlaySlot.component, {
                sessionId: 'hist-2',
                useSessions: sessions.useSessions,
                useInput,
                inputActions,
                t: enT,
              })}
            </div>
          </div>
        </div>,
      )
      expect(openedStreams).toHaveLength(0)
      expect(fetchMock).toHaveBeenCalledTimes(0)

      const rootRender = render(
        <div data-conversation-content="true">
          <div data-composer-card="">
            <div data-composer-overlay="">
              {createElement(overlaySlot.component, {
                sessionId: 'hist-1',
                useSessions: sessions.useSessions,
                useInput,
                inputActions,
                t: enT,
              })}
            </div>
          </div>
        </div>,
      )

      await waitFor(() => {
        expect(openedStreams).toEqual(['/api/agy-swarm/events?swarmIds=hist-1'])
      })
      expect(
        harness.registeredSlots.some(
          (entry) => entry.descriptor.name === 'conversation.input.placeholder',
        ),
      ).toBe(true)

      rootRender.unmount()
      expect(closedStreams).toBe(0)
      embeddedRender.unmount()
    } finally {
      harness.disposeEffects()
    }
    expect(closedStreams).toBe(1)
  })

  it('prevents stale tabRequest hijack on remount, never defaults fallbackTab to stage in PiP mode, and preserves slow-arriving artifactId focus', async () => {
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    prefsStore.updateStageRuntime('swarm-remount', (cur) => ({ ...cur, open: true }))
    const baseSnapshot = makeActiveSnapshot('swarm-remount', {
      members: SWARM_SCENARIO_FIXTURES.stall.snapshot.members.map((member) =>
        member.role === 'worker' ? { ...member, state: 'working' as const } : member,
      ),
    })
    const artFirst = makeArtifact('art-first', 'dist/first.html', {
      seq: 2,
      updatedAt: '2026-12-18T10:01:00.000Z',
    })
    const artSlow = makeArtifact('art-slow', 'dist/slow.html', {
      seq: 3,
      updatedAt: '2026-12-18T10:02:00.000Z',
    })

    const transport = createMemoryBoardTransport({
      swarms: {
        'swarm-remount': {
          snapshot: baseSnapshot,
          messages: SWARM_SCENARIO_FIXTURES.stall.messages,
          graph: SWARM_SCENARIO_FIXTURES.stall.graph,
          overview: SWARM_SCENARIO_FIXTURES.stall.overview,
          stage: { swarmId: 'swarm-remount', head: baseSnapshot.head, artifacts: [artFirst] },
        },
      },
    })
    const syncStore = createBoardSyncStore({ transport })
    const t = createClientTranslator('en')
    const fetchImpl: typeof fetch = async () =>
      new Response('<html><body>ok</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })

    function Harness() {
      const syncState = useBoardSync(syncStore, 'swarm-remount')
      return (
        <div>
          <SwarmStagePipWindow
            syncState={syncState}
            prefsStore={prefsStore}
            t={t}
            fetchImpl={fetchImpl}
          />
          <SwarmBoardTab
            syncState={syncState}
            initialTab="stage"
            prefsStore={prefsStore}
            t={t}
            fetchImpl={fetchImpl}
          />
        </div>
      )
    }

    const view = render(<Harness />)
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    })
    expect(getStagePanes()).toHaveLength(1)
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')

    act(() => {
      syncStore.requestTab('swarm-remount', 'stage', 'art-slow')
    })

    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()
      expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    })
    expect(getStagePanes()).toHaveLength(1)
    expect(prefsStore.getStageRuntime('swarm-remount').lastTabRequestNonce).toBe(1)
    expect(prefsStore.getStageRuntime('swarm-remount').lastArtifactFocusNonce).toBeNull()

    act(() => {
      transport.emitStage('swarm-remount', {
        swarmId: 'swarm-remount',
        head: 5,
        artifacts: [artFirst, artSlow],
      })
    })

    await waitFor(() => {
      const stagePanel = screen.getByRole('region', { name: 'dist/slow.html' })
      const activeTitle = document.getElementById(stagePanel.getAttribute('aria-labelledby') ?? '')
      expect(activeTitle).toHaveAttribute('data-artifact-id', 'art-slow')
    })
    expect(prefsStore.getStageRuntime('swarm-remount').lastArtifactFocusNonce).toBe(1)
    const refresh = { ...artSlow, source: 'refresh' as const, revision: 12, title: 'HEAD v6' }
    act(() => {
      for (const artifact of [refresh, { ...artSlow, revision: 11, member: 'coordinator' }]) {
        transport.emitStage('swarm-remount', {
          swarmId: 'swarm-remount',
          head: 6,
          artifacts: [artifact],
        })
      }
    })
    expect(await screen.findByText('Updated')).toBeInTheDocument()
    const metaGroup = screen.getByTitle('dist/slow.html').parentElement!
    expect(metaGroup).toHaveTextContent('r12')
    expect(metaGroup).toHaveTextContent('@' + artSlow.member)

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Pop out to PiP' }))
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    })
    expect(resolveStageHost(prefsStore.getSnapshot(), 'swarm-remount')).toBe('pip')
    expect(getStagePanes()).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveTextContent('r12')
    expect(screen.getAllByText('Updated')).toHaveLength(1)

    view.unmount()

    const remounted = render(<Harness />)
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    })
    expect(resolveStageHost(prefsStore.getSnapshot(), 'swarm-remount')).toBe('pip')
    expect(getStagePanes()).toHaveLength(1)
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')

    remounted.unmount()
    syncStore.dispose()
    prefsStore.dispose()
  })

  it('scopes Stage focus, PiP and stream teardown to the requested session', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.stall
    const seed = (swarmId: string) => ({
      ...fixture,
      snapshot: makeActiveSnapshot(swarmId),
      stage: {
        swarmId,
        head: fixture.snapshot.head,
        artifacts: [
          makeArtifact(`${swarmId}-first`, 'first.png', { kind: 'image' }),
          makeArtifact(`${swarmId}-last`, 'last.png', {
            kind: 'image',
            updatedAt: '2026-12-18T10:01:00.000Z',
          }),
        ],
      },
    })
    const transport = createMemoryBoardTransport({
      swarms: { left: seed('left'), right: seed('right') },
    })
    const sync = createBoardSyncStore({ transport })
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setStagePrefs({ host: 'board-tab' })
    const t = createClientTranslator('en')
    function Session({ id }: { readonly id: string }) {
      const syncState = useBoardSync(sync, id)
      return (
        <>
          <SwarmBoardTab syncState={syncState} initialTab="stage" prefsStore={prefsStore} t={t} />
          <SwarmStagePipWindow syncState={syncState} prefsStore={prefsStore} t={t} />
        </>
      )
    }
    const left = render(<Session id="left" />)
    const right = render(<Session id="right" />)
    try {
      const a = within(left.container)
      const b = within(right.container)
      expect(await a.findByRole('region', { name: 'last.png' })).toBeInTheDocument()
      expect(await b.findByRole('region', { name: 'last.png' })).toBeInTheDocument()
      act(() => sync.requestTab('right', 'stage', 'right-first'))
      expect(b.getByRole('region', { name: 'first.png' })).toBeInTheDocument()
      expect(prefsStore.getStageRuntime('right').selectedArtifactId).toBe('right-first')
      expect(a.getByRole('region', { name: 'last.png' })).toBeInTheDocument()
      await user.click(b.getByRole('button', { name: 'Pop out to PiP' }))
      expect(b.getByRole('region', { name: 'PiP' })).toBeInTheDocument()
      expect(a.queryByRole('region', { name: 'PiP' })).toBeNull()
      expect(transport.activeStreamCount('right')).toBe(1)
      right.unmount()
      expect(transport.activeStreamCount('right')).toBe(0)
      expect(transport.activeStreamCount('left')).toBe(1)
      expect(prefsStore.getStageRuntime('left').selectedArtifactId).toBe('left-last')
    } finally {
      cleanup()
      sync.dispose()
      prefsStore.dispose()
    }
  })

  it('gates StagePipSlot SSE on finished state and autoOpenStage on pip host, and avoids redundant dock writes', async () => {
    const openedStreams: string[] = []
    const finishedSnapshot = makeActiveSnapshot('swarm-fin-board', {
      finished: true,
      counts: { ...SWARM_SCENARIO_FIXTURES.stall.snapshot.counts, working: 0 },
      members: SWARM_SCENARIO_FIXTURES.stall.snapshot.members.map((m) => ({
        ...m,
        state: 'stopped' as const,
        status: 'stopped' as const,
      })),
    })
    const activeBoardSnapshot = makeActiveSnapshot('swarm-active-board', {
      finished: false,
      members: SWARM_SCENARIO_FIXTURES.stall.snapshot.members.map((m) =>
        m.role === 'worker' ? { ...m, state: 'working' as const } : m,
      ),
    })

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/events')) {
        openedStreams.push(url)
        const stream = new ReadableStream<Uint8Array>({ start() {} })
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      const swarmId = parsed.searchParams.get('swarmId') ?? ''
      if (url.includes('/snapshot')) {
        return new Response(
          JSON.stringify(swarmId === 'swarm-fin-board' ? finishedSnapshot : activeBoardSnapshot),
          { status: 200 },
        )
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: SWARM_SCENARIO_FIXTURES.stall.messages,
            head: 4,
            tail_from_seq: 4,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(
          JSON.stringify({
            swarmId,
            head: 4,
            artifacts: [makeArtifact('art-x', 'dist/x.html')],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 4 }), { status: 200 })
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock)

    localStorage.setItem(
      UI_PREFS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        data: {
          graph: {
            viewMode: 'mentions',
            hideInactive: false,
            expandAll: false,
            pacing: 'even',
            speed: 1,
          },
          board: { follow: true },
          stage: {
            host: 'pip',
            pipGeometry: { width: 380, height: 286, offsetX: 0, offsetY: 0 },
            autoOpenStage: true,
            liveFollow: true,
          },
          swarms: {
            'swarm-fin-board': { stageHost: 'board-tab', stageOpen: true, activeTab: 'stage' },
            'swarm-active-board': { stageHost: 'board-tab', activeTab: 'overview' },
          },
          swarmOrder: ['swarm-fin-board', 'swarm-active-board'],
        },
      }),
    )

    const sessions = createReactiveSessionList({
      projectionsBySession: {
        'swarm-fin-board': { values: { agySwarm: finishedSnapshot } },
        'swarm-active-board': { values: { agySwarm: activeBoardSnapshot } },
      },
    })
    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    try {
      const pipSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-stage-pip',
      )!
      const dockSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.dock' &&
          entry.descriptor.id === 'agy-swarm',
      )!
      const t = createClientTranslator('en')

      render(
        <div>
          <div data-conversation-content="true">
            {createElement(pipSlot.component, {
              sessionId: 'swarm-fin-board',
              useSessions: sessions.useSessions,
              t,
            })}
          </div>
          <div data-conversation-content="true">
            {createElement(pipSlot.component, {
              sessionId: 'swarm-active-board',
              useSessions: sessions.useSessions,
              t,
            })}
            {createElement(dockSlot.component, {
              sessionId: 'swarm-active-board',
              useSessions: sessions.useSessions,
              t,
              ...dockSlot.descriptor.inject!(),
            })}
          </div>
        </div>,
      )

      await waitFor(() => {
        expect(openedStreams).toEqual(['/api/agy-swarm/events?swarmIds=swarm-active-board'])
      })
      expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()

      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
      await userEvent.setup().click(screen.getByRole('button', { name: 'Board Stage' }))
      expect(setItemSpy.mock.calls.length).toBeLessThanOrEqual(1)
    } finally {
      localStorage.clear()
      harness.disposeEffects()
    }
  })

  it('prevents keystroke re-renders in suggestion slots, honors queue/disabled/composing guards, scopes prevPhaseRef, and hardens ComposerBridge', async () => {
    const enT = createClientTranslator('en')
    const baseSnap = makeActiveSnapshot('sess-perf', {
      head: 5,
      prompt_suggestion: { text: 'Inspect @api build', seq: 5 },
      members: SWARM_SCENARIO_FIXTURES.stall.snapshot.members.map((m) =>
        m.role === 'worker' ? { ...m, state: 'working' as const } : m,
      ),
    })

    const initialList: SessionListSnapshot = {
      projectionsBySession: {
        'sess-perf': { values: { agySwarm: baseSnap } },
        'sess-b': {
          values: {
            agySwarm: makeActiveSnapshot('sess-b', {
              head: 5,
              finished: true,
              prompt_suggestion: { text: 'Post done B', seq: 5 },
            }),
          },
        },
        'non-swarm': { values: {} },
      },
    }

    let currentInput: {
      draft: string
      attachmentIds: readonly string[]
      phase: 'plain' | 'adjudicating' | 'claimed' | 'submitting' | 'sending'
      queue: readonly unknown[]
    } = {
      draft: '',
      attachmentIds: [],
      phase: 'plain',
      queue: [],
    }
    const inputListeners = new Set<() => void>()
    const setDraft = vi.fn((next: string) => {
      currentInput = { ...currentInput, draft: next }
      for (const l of [...inputListeners]) l()
    })
    const useInput = <R,>(selector: (state: typeof currentInput) => R): R =>
      useSyncExternalStore(
        (listener) => {
          inputListeners.add(listener)
          return () => inputListeners.delete(listener)
        },
        () => selector(currentInput),
      )

    const sessions = createReactiveSessionList(initialList)
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const swarmId = new URL(url, 'http://localhost').searchParams.get('swarmId') ?? 'sess-perf'
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(baseSnap), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: SWARM_SCENARIO_FIXTURES.stall.messages,
            head: 5,
            tail_from_seq: 5,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(
          JSON.stringify({
            swarmId,
            head: 5,
            artifacts: [
              makeArtifact('art-src', 'src/app.js', { seq: 4 }),
              makeArtifact('art-root', 'app.js', {
                seq: 5,
                updatedAt: '2026-12-18T10:05:00.000Z',
              }),
            ],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 5 }), { status: 200 })
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock)

    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    try {
      const overlaySlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-prompt-suggestion-keybind',
      )!
      const leftSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.left' &&
          entry.descriptor.id === 'swarmbeat-prompt-fill',
      )!
      const pipSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-stage-pip',
      )!

      const overlayRenders = vi.fn()
      const leftRenders = vi.fn()

      const renderTree = (sessionId: string) => (
        <div data-conversation-content="true">
          <div data-composer-card="">
            <div data-composer-overlay="">
              <Profiler id="overlay-prof" onRender={overlayRenders}>
                {createElement(overlaySlot.component, {
                  sessionId,
                  useSessions: sessions.useSessions,
                  useInput,
                  inputActions: { setDraft, submit: vi.fn() },
                  t: enT,
                })}
              </Profiler>
              {createElement(pipSlot.component, {
                sessionId,
                useSessions: sessions.useSessions,
                useInput,
                inputActions: { setDraft, submit: vi.fn() },
                t: enT,
              })}
            </div>
            <div data-input-scroll="">
              <textarea data-composer-input="" aria-label="Composer" />
            </div>
            <Profiler id="left-prof" onRender={leftRenders}>
              {createElement(leftSlot.component, {
                sessionId,
                useSessions: sessions.useSessions,
                useInput,
                inputActions: { setDraft, submit: vi.fn() },
                t: enT,
              })}
            </Profiler>
          </div>
        </div>
      )

      const view = render(renderTree('sess-perf'))
      await waitFor(() => {
        expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute(
          'data-stage-host',
          'pip',
        )
      })

      overlayRenders.mockClear()
      leftRenders.mockClear()

      act(() => {
        currentInput = { ...currentInput, draft: 'h' }
        for (const l of [...inputListeners]) l()
      })
      const overlayAfterFirstChar = overlayRenders.mock.calls.length
      const leftAfterFirstChar = leftRenders.mock.calls.length
      expect(overlayAfterFirstChar).toBe(1)
      expect(leftAfterFirstChar).toBe(1)

      for (const nextDraft of ['he', 'hel', 'hell', 'hello']) {
        act(() => {
          currentInput = { ...currentInput, draft: nextDraft }
          for (const l of [...inputListeners]) l()
        })
      }
      expect(overlayRenders.mock.calls.length).toBe(overlayAfterFirstChar)
      expect(leftRenders.mock.calls.length).toBe(leftAfterFirstChar)

      act(() => {
        currentInput = { ...currentInput, draft: '', queue: [{ id: 'q1' }] }
        for (const l of [...inputListeners]) l()
      })
      expect(screen.queryByRole('button', { name: /^Fill suggestion:/ })).toBeNull()
      const textbox = screen.getByRole('textbox')
      act(() => {
        textbox.focus()
      })
      const queuedTab = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      })
      textbox.dispatchEvent(queuedTab)
      expect(queuedTab.defaultPrevented).toBe(false)

      act(() => {
        currentInput = { ...currentInput, draft: '', queue: [] }
        for (const l of [...inputListeners]) l()
      })
      expect(screen.getByRole('button', { name: /^Fill suggestion:/ })).toBeInTheDocument()

      textbox.setAttribute('aria-disabled', 'true')
      const disabledTab = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      })
      textbox.dispatchEvent(disabledTab)
      expect(disabledTab.defaultPrevented).toBe(false)
      textbox.removeAttribute('aria-disabled')

      textbox.setAttribute('data-composer-composing', '')
      const composingTab = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      })
      textbox.dispatchEvent(composingTab)
      expect(composingTab.defaultPrevented).toBe(false)
      textbox.removeAttribute('data-composer-composing')

      const user = userEvent.setup()
      const stageTabs = screen.getByRole('tablist', { name: 'Staged artifacts' })
      await user.click(within(stageTabs).getByRole('tab', { name: 'src/app.js' }))
      await user.click(screen.getByRole('button', { name: 'Cite' }))
      expect(setDraft).toHaveBeenLastCalledWith('Regarding src/app.js (r1, @api): ')

      await user.click(within(stageTabs).getByRole('tab', { name: 'app.js' }))
      act(() => {
        currentInput = {
          ...currentInput,
          draft: currentInput.draft + 'My notes. `app.js` (r0, @api) ',
        }
        for (const l of [...inputListeners]) l()
      })
      await user.click(screen.getByRole('button', { name: 'Cite' }))
      expect(setDraft).toHaveBeenLastCalledWith(
        'Regarding src/app.js (r1, @api): My notes. `app.js` (r0, @api) `app.js` (r1, @api) ',
      )

      const callsBeforeDuplicate = setDraft.mock.calls.length
      await user.click(screen.getByRole('button', { name: 'Cite' }))
      expect(setDraft.mock.calls.length).toBe(callsBeforeDuplicate)

      act(() => {
        currentInput = { ...currentInput, phase: 'sending' }
        for (const l of [...inputListeners]) l()
      })
      await user.click(screen.getByRole('button', { name: 'Cite' }))
      expect(setDraft.mock.calls.length).toBe(callsBeforeDuplicate)

      act(() => {
        currentInput = { ...currentInput, draft: '', phase: 'plain' }
        for (const l of [...inputListeners]) l()
      })
      view.rerender(renderTree('sess-b'))
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /^Fill suggestion:/ })).toBeInTheDocument()
      })
      act(() => {
        currentInput = { ...currentInput, phase: 'sending' }
        for (const l of [...inputListeners]) l()
      })
      act(() => {
        currentInput = { ...currentInput, phase: 'plain' }
        for (const l of [...inputListeners]) l()
      })
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /^Fill suggestion:/ })).toBeNull()
      })

      view.rerender(renderTree('non-swarm'))
      expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()
    } finally {
      harness.disposeEffects()
    }
  })

  it('keeps onOpenWorkerChat callback stable across sidebar re-renders', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(fixture.snapshot), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: fixture.messages,
            head: fixture.snapshot.head,
            tail_from_seq: fixture.messages[fixture.messages.length - 1]?.seq ?? 0,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(
          JSON.stringify({
            swarmId: fixture.snapshot.swarmId,
            head: fixture.snapshot.head,
            artifacts: [],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({ ok: true, view: fixture.overview, head: fixture.snapshot.head }),
        { status: 200 },
      )
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock)

    const harness = applyClientPlugin()
    try {
      const sidebarEntry = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
      )!
      const openResource1 = vi.fn()
      const openResource2 = vi.fn()
      const t = createClientTranslator('en')

      const renderSidebar = (openResource: typeof openResource1) =>
        createElement(sidebarEntry.component, {
          sessionId: fixture.snapshot.swarmId,
          useTabInfo: () => ({
            tab: {
              navigation: {
                address: `dsh-resource://agy-swarm/session/${fixture.snapshot.swarmId}`,
              },
              actions: { openResource },
            },
          }),
          t,
        })

      const view = render(renderSidebar(openResource1))
      await userEvent
        .setup()
        .click(await within(view.container).findByRole('tab', { name: 'Members' }))
      view.rerender(renderSidebar(openResource2))
      await userEvent.setup().click(within(view.container).getByRole('button', { name: /@api/ }))
      expect(openResource1).not.toHaveBeenCalled()
      expect(openResource2).toHaveBeenCalledTimes(1)
    } finally {
      harness.disposeEffects()
    }
  })

  it('passes active locale t into collectPlaceholderSyncState so zh placeholder dismissal and MutationObserver short-circuit behave consistently', async () => {
    const zhT = createClientTranslator('zh')
    const snap = makeActiveSnapshot('sess-zh-sync', {
      head: 4,
      prompt_suggestion: null,
      members: SWARM_SCENARIO_FIXTURES.stall.snapshot.members.map((m) =>
        m.role === 'worker' ? { ...m, state: 'working' as const } : m,
      ),
    })
    const sessions = createReactiveSessionList({
      projectionsBySession: { 'sess-zh-sync': { values: { agySwarm: snap } } },
    })

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/snapshot')) return new Response(JSON.stringify(snap), { status: 200 })
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: SWARM_SCENARIO_FIXTURES.stall.messages,
            head: 4,
            tail_from_seq: 4,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(
          JSON.stringify({
            swarmId: 'sess-zh-sync',
            head: 4,
            artifacts: [makeArtifact('art-zh', 'dist/zh.html', { seq: 4 })],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 4 }), { status: 200 })
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock)

    const harness = applyClientPlugin({
      getSessionList: sessions.getSnapshot,
      locale: 'zh',
    })
    try {
      const overlaySlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-prompt-suggestion-keybind',
      )!
      const inputStub = { draft: '', attachmentIds: [], phase: 'plain' as const }
      const useInput = <R,>(selector: (s: typeof inputStub) => R): R => selector(inputStub)
      const setDraft = vi.fn()

      const view = render(
        <div data-conversation-content="true">
          <div data-composer-card="">
            <div data-composer-overlay="">
              {createElement(overlaySlot.component, {
                sessionId: 'sess-zh-sync',
                useSessions: sessions.useSessions,
                useInput,
                inputActions: { setDraft, submit: vi.fn() },
                t: zhT,
              })}
            </div>
            <div data-input-scroll="">
              <textarea data-composer-input="" aria-label="输入消息" />
            </div>
          </div>
        </div>,
      )

      const placeholderSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.placeholder',
      )
      expect(placeholderSlot).toBeDefined()

      const scrollEl = screen.getByRole('textbox', { name: '输入消息' }).parentElement!
      const card = scrollEl.parentElement!
      const querySpy = vi.spyOn(card, 'querySelector')
      const dummyNode = document.createElement('span')
      act(() => {
        scrollEl.appendChild(dummyNode)
      })
      await Promise.resolve()
      expect(querySpy).not.toHaveBeenCalled()

      view.unmount()
    } finally {
      harness.disposeEffects()
    }
  })

  it('commits activeTab stage when SwarmStagePipWindow consumes a stage tabRequest over another active tab', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const swarmId = base.snapshot.swarmId
    const artifact = makeArtifact('art-tab-req', 'graph.png', {
      title: 'Live Graph',
      kind: 'image',
    })
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setSwarmActiveTab(swarmId, 'board')
    expect(prefsStore.getSnapshot().swarms[swarmId]?.activeTab).toBe('board')

    const t = createClientTranslator('en')
    const baseSync = createStaticBoardSyncState({
      snapshot: base.snapshot,
      messages: base.messages,
      stage: { swarmId, head: 4, artifacts: [artifact] },
    })
    if (baseSync.status !== 'ready') throw new Error('Expected ready sync state')

    const view = render(
      <SwarmStagePipWindow
        syncState={{
          ...baseSync,
          tabRequest: { tab: 'stage', nonce: 42 },
        }}
        containerWidth={1024}
        t={t}
        prefsStore={prefsStore}
      />,
    )

    try {
      await waitFor(() => {
        const state = prefsStore.getSnapshot()
        expect(state.swarms[swarmId]?.stageHost).toBe('board-tab')
        expect(state.swarms[swarmId]?.activeTab).toBe('stage')
        expect(prefsStore.getStageRuntime(swarmId).lastTabRequestNonce).toBe(42)
      })
    } finally {
      view.unmount()
    }
  })
})
