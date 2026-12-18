import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement, Profiler, useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StageArtifactView, StageSnapshot } from '@shared'
import {
  createMemoryStorageAdapter,
  createUiPreferencesStore,
  DEFAULT_PIP_GEOMETRY,
  UI_PREFS_STORAGE_KEY,
} from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab, SwarmStagePipWindow } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

function makeStageArtifacts(swarmId: string): {
  readonly htmlArtifact: StageArtifactView
  readonly audioArtifact: StageArtifactView
  readonly previewArtifact: StageArtifactView
  readonly stage: StageSnapshot
} {
  const htmlArtifact: StageArtifactView = {
    id: 'art-canvas',
    dedupeKey: 'share:@api::dist/canvas.html',
    member: 'api',
    workspaceMode: 'share',
    target: 'dist/canvas.html',
    title: 'Canvas Preview',
    kind: 'html',
    revision: 1,
    seq: 2,
    updatedAt: '2026-12-10T10:01:00.000Z',
    workspaceReleased: false,
  }
  const audioArtifact: StageArtifactView = {
    id: 'art-audio',
    dedupeKey: 'inherit::audio/synth.mp3',
    member: 'web',
    workspaceMode: 'inherit',
    target: 'audio/synth.mp3',
    title: 'Synth Audio',
    kind: 'audio',
    revision: 1,
    seq: 3,
    updatedAt: '2026-12-10T10:02:00.000Z',
    workspaceReleased: false,
  }
  const previewArtifact: StageArtifactView = {
    id: 'art-localhost',
    dedupeKey: 'share:@api::http://localhost:4173/',
    member: 'api',
    workspaceMode: 'share',
    target: 'http://localhost:4173/',
    title: 'Dev Server',
    kind: 'localhost',
    revision: 2,
    seq: 4,
    updatedAt: '2026-12-10T10:03:00.000Z',
    workspaceReleased: false,
  }
  return {
    htmlArtifact,
    audioArtifact,
    previewArtifact,
    stage: {
      swarmId,
      head: 4,
      artifacts: [htmlArtifact, audioArtifact, previewArtifact],
    },
  }
}

function createHtmlFetchMock(
  html = '<html><body><h1>Stage Canvas</h1></body></html>',
): typeof fetch {
  return vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('/api/agy-swarm/stage/content')) {
      return new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
}

function buildActiveSnapshot() {
  const base = SWARM_SCENARIO_FIXTURES.stall.snapshot
  return {
    ...base,
    finished: false,
    members: base.members.map((member) =>
      member.role === 'worker'
        ? { ...member, state: 'working' as const, finished: false, dsh_session_id: 'child-1' }
        : member,
    ),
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

describe('SwarmStagePipWindow, single-mount teleportation, DSH slot, and Status Bar', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('auto-opens PiP in non-embedded [data-conversation-content], skips embedded panes, switches via Status Bar, and stays open after [done]', async () => {
    const user = userEvent.setup()
    const activeSnapshot = buildActiveSnapshot()
    const fixture = SWARM_SCENARIO_FIXTURES.stall
    const { previewArtifact } = makeStageArtifacts(activeSnapshot.swarmId)
    const stagePayload: StageSnapshot = {
      swarmId: activeSnapshot.swarmId,
      head: activeSnapshot.head,
      artifacts: [previewArtifact],
    }
    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [activeSnapshot.swarmId]: { values: { agySwarm: activeSnapshot } },
        'sub-session': { values: { agySwarm: activeSnapshot } },
        'historical-session': {
          values: { agySwarm: { ...activeSnapshot, swarmId: 'historical-swarm', finished: true } },
        },
      },
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: fixture.messages,
            head: activeSnapshot.head,
            tail_from_seq: 0,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(JSON.stringify(stagePayload), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: fixture.overview, head: 4 }), {
        status: 200,
      })
    })

    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    try {
      const pipSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-stage-pip',
      )
      const dockSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.dock' &&
          entry.descriptor.id === 'agy-swarm',
      )
      const sidebarSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
      )
      expect(pipSlot).toBeDefined()
      expect(dockSlot).toBeDefined()
      expect(sidebarSlot).toBeDefined()

      const t = createClientTranslator('en')
      const { container } = render(
        <div>
          <div data-conversation-content="true" data-testid="main-conversation-content">
            <div data-composer-overlay="true" data-testid="main-composer-overlay">
              {createElement(pipSlot!.component, {
                sessionId: activeSnapshot.swarmId,
                useSessions: sessions.useSessions,
                t,
              })}
            </div>
            {createElement(dockSlot!.component, {
              sessionId: activeSnapshot.swarmId,
              useSessions: sessions.useSessions,
              t,
              ...dockSlot!.descriptor.inject!(),
            })}
          </div>
          <div data-conversation-variant="embedded" data-testid="embedded-subagent-pane">
            <div data-conversation-content="true">
              <div data-composer-overlay="true">
                {createElement(pipSlot!.component, {
                  sessionId: 'sub-session',
                  useSessions: sessions.useSessions,
                  t,
                })}
              </div>
            </div>
          </div>
          <div data-conversation-content="true" data-testid="historical-pane">
            <div data-composer-overlay="true">
              {createElement(pipSlot!.component, {
                sessionId: 'historical-session',
                useSessions: sessions.useSessions,
                t,
              })}
            </div>
          </div>
          <div data-testid="dsh-sidebar-pane">
            {createElement(sidebarSlot!.component, {
              sessionId: activeSnapshot.swarmId,
              useTabInfo: () => ({
                tab: {
                  navigation: {
                    address: `dsh-resource://agy-swarm/session/${activeSnapshot.swarmId}`,
                  },
                  actions: { openResource: vi.fn() },
                },
              }),
              t,
            })}
          </div>
        </div>,
      )

      const mainContent = screen.getByTestId('main-conversation-content')
      const mainOverlay = screen.getByTestId('main-composer-overlay')
      const embeddedPane = screen.getByTestId('embedded-subagent-pane')
      const historicalPane = screen.getByTestId('historical-pane')
      const sidebarPane = screen.getByTestId('dsh-sidebar-pane')

      const pipWindow = await within(mainContent).findByTestId('swarm-stage-pip-window')
      expect(pipWindow.parentElement).toBe(mainContent)
      expect(within(mainOverlay).queryByTestId('swarm-stage-pip-window')).toBeNull()
      expect(within(embeddedPane).queryByTestId('swarm-stage-pip-window')).toBeNull()
      expect(within(historicalPane).queryByTestId('swarm-stage-pip-window')).toBeNull()
      expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)

      const statusStage = await screen.findByTestId('swarm-status-stage-indicator')
      expect(statusStage).toHaveTextContent('Dev Server · v2')
      expect(screen.getByTestId('swarm-status-stage-pip')).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByTestId('swarm-status-stage-board')).toHaveAttribute(
        'aria-pressed',
        'false',
      )

      await user.click(screen.getByTestId('swarm-status-stage-board'))
      expect(harness.openedResources).toContain(
        `dsh-resource://agy-swarm/session/${activeSnapshot.swarmId}`,
      )
      await waitFor(() => {
        expect(within(mainContent).queryByTestId('swarm-stage-pip-window')).toBeNull()
      })
      expect(within(sidebarPane).getByRole('tab', { name: /Stage/ })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)
      expect(screen.getByTestId('swarm-status-stage-board')).toHaveAttribute('aria-pressed', 'true')

      await user.click(screen.getByTestId('swarm-status-stage-pip'))
      await waitFor(() => {
        expect(within(mainContent).getByTestId('swarm-stage-pip-window')).toBeInTheDocument()
      })
      expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)

      act(() => {
        sessions.setSnapshot({
          projectionsBySession: {
            [activeSnapshot.swarmId]: {
              values: { agySwarm: { ...activeSnapshot, finished: true } },
            },
            'sub-session': {
              values: { agySwarm: { ...activeSnapshot, finished: true } },
            },
            'historical-session': {
              values: {
                agySwarm: { ...activeSnapshot, swarmId: 'historical-swarm', finished: true },
              },
            },
          },
        })
        harness.notifySessionList()
      })

      await waitFor(() => {
        expect(screen.queryByTestId('swarm-status-bar')).toBeNull()
      })
      expect(within(mainContent).getByTestId('swarm-stage-pip-window')).toBeInTheDocument()
      expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)

      await expectNoA11yViolations(container)
    } finally {
      harness.disposeEffects()
    }
  })

  it('drags and resizes via bl/br corners at 60fps with zero React re-renders during pointermove, activates iframe shield, and commits on pointerup', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const activeSnapshot = buildActiveSnapshot()
    const { htmlArtifact } = makeStageArtifacts(activeSnapshot.swarmId)
    prefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({ ...cur, open: true }))

    const onRender = vi.fn()
    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      stage: { swarmId: activeSnapshot.swarmId, head: 4, artifacts: [htmlArtifact] },
    })

    const { container } = render(
      <Profiler id="pip-profiler" onRender={onRender}>
        <SwarmStagePipWindow
          syncState={syncState}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
          fetchImpl={createHtmlFetchMock()}
        />
      </Profiler>,
    )

    const iframe = await screen.findByTestId('swarm-stage-iframe')
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin')

    const pipWindow = screen.getByTestId('swarm-stage-pip-window')
    const header = screen.getByTestId('swarm-stage-pip-header')
    expect(pipWindow.style.getPropertyValue('--pip-w')).toBe('380px')
    expect(pipWindow.style.getPropertyValue('--pip-h')).toBe('286px')
    expect(pipWindow.style.getPropertyValue('--pip-x')).toBe('0px')
    expect(pipWindow.style.getPropertyValue('--pip-y')).toBe('0px')

    const rendersBeforeDrag = onRender.mock.calls.length
    fireEvent.pointerDown(header, { pointerId: 1, button: 0, clientX: 500, clientY: 100 })
    expect(pipWindow.dataset['manipulating']).toBe('true')
    expect(onRender.mock.calls.length).toBe(rendersBeforeDrag)

    fireEvent.pointerMove(header, { pointerId: 1, clientX: 430, clientY: 145 })
    fireEvent.pointerMove(header, { pointerId: 1, clientX: 390, clientY: 170 })
    expect(pipWindow.style.getPropertyValue('--pip-x')).toBe('-110px')
    expect(pipWindow.style.getPropertyValue('--pip-y')).toBe('70px')
    expect(onRender.mock.calls.length).toBe(rendersBeforeDrag)
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetX).toBe(0)

    fireEvent.pointerUp(header, { pointerId: 1, clientX: 390, clientY: 170 })
    expect(pipWindow.dataset['manipulating']).toBeUndefined()
    expect(prefsStore.getSnapshot().stage.pipGeometry).toEqual({
      ...DEFAULT_PIP_GEOMETRY,
      offsetX: -110,
      offsetY: 70,
    })

    fireEvent.pointerDown(header, { pointerId: 4, button: 0, clientX: 300, clientY: 100 })
    fireEvent.pointerMove(header, { pointerId: 4, clientX: 250, clientY: 120 })
    fireEvent.pointerCancel(header, { pointerId: 4 })
    expect(pipWindow.dataset['manipulating']).toBeUndefined()
    expect(pipWindow.style.getPropertyValue('--pip-x')).toBe('-110px')
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetX).toBe(-110)

    const gripBL = screen.getByTestId('swarm-stage-pip-resize-bl')
    const rendersBeforeResizeBL = onRender.mock.calls.length
    fireEvent.pointerDown(gripBL, { pointerId: 2, button: 0, clientX: 100, clientY: 300 })
    expect(pipWindow.dataset['manipulating']).toBe('true')
    fireEvent.pointerMove(gripBL, { pointerId: 2, clientX: 40, clientY: 350 })
    expect(pipWindow.style.getPropertyValue('--pip-w')).toBe('440px')
    expect(pipWindow.style.getPropertyValue('--pip-h')).toBe('336px')
    expect(onRender.mock.calls.length).toBe(rendersBeforeResizeBL)
    fireEvent.pointerUp(gripBL, { pointerId: 2, clientX: 40, clientY: 350 })
    expect(prefsStore.getSnapshot().stage.pipGeometry).toEqual({
      width: 440,
      height: 336,
      offsetX: -110,
      offsetY: 70,
    })

    const gripBR = screen.getByTestId('swarm-stage-pip-resize-br')
    const rendersBeforeResizeBR = onRender.mock.calls.length
    fireEvent.pointerDown(gripBR, { pointerId: 3, button: 0, clientX: 400, clientY: 350 })
    fireEvent.pointerMove(gripBR, { pointerId: 3, clientX: 440, clientY: 370 })
    expect(pipWindow.style.getPropertyValue('--pip-w')).toBe('480px')
    expect(pipWindow.style.getPropertyValue('--pip-h')).toBe('356px')
    expect(pipWindow.style.getPropertyValue('--pip-x')).toBe('-70px')
    expect(onRender.mock.calls.length).toBe(rendersBeforeResizeBR)
    fireEvent.pointerUp(gripBR, { pointerId: 3, clientX: 440, clientY: 370 })
    expect(prefsStore.getSnapshot().stage.pipGeometry).toEqual({
      width: 480,
      height: 356,
      offsetX: -70,
      offsetY: 70,
    })

    await user.click(screen.getByTestId('swarm-stage-pip-reset'))
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetX).toBe(0)
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetY).toBe(0)

    await user.click(screen.getByTestId('swarm-stage-pip-expand'))
    expect(pipWindow.style.getPropertyValue('--pip-w')).toBe('580px')
    expect(pipWindow.style.getPropertyValue('--pip-h')).toBe('430px')
    await user.click(screen.getByTestId('swarm-stage-pip-expand'))
    expect(pipWindow.style.getPropertyValue('--pip-w')).toBe('480px')
    expect(pipWindow.style.getPropertyValue('--pip-h')).toBe('356px')

    await user.click(screen.getByTestId('swarm-stage-pip-zoom-out'))
    expect(prefsStore.getSnapshot().stage.pipGeometry.width).toBe(419)
    await user.click(screen.getByTestId('swarm-stage-pip-zoom-in'))
    expect(prefsStore.getSnapshot().stage.pipGeometry.width).toBe(480)

    await expectNoA11yViolations(container)

    await user.click(screen.getByTestId('swarm-stage-pip-minimize'))
    expect(screen.getByTestId('swarm-stage-pip-chip')).toBeInTheDocument()
    expect(screen.queryByTestId('swarm-stage-pane')).toBeNull()
    await user.click(screen.getByTestId('swarm-stage-pip-expand-chip'))
    expect(screen.getByTestId('swarm-stage-pip-window')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-stage-pane')).toBeInTheDocument()

    await user.click(screen.getByTestId('swarm-stage-pip-close'))
    expect(screen.queryByTestId('swarm-stage-pip-window')).toBeNull()
    expect(prefsStore.getStageRuntime(activeSnapshot.swarmId).userClosed).toBe(true)
    expect(prefsStore.getStageRuntime(activeSnapshot.swarmId).open).toBe(false)
    prefsStore.dispose()
  })

  it('degrades cleanly on narrow viewports (< 640px) via containerWidth and ResizeObserver', async () => {
    const user = userEvent.setup()
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    const activeSnapshot = buildActiveSnapshot()
    const { previewArtifact } = makeStageArtifacts(activeSnapshot.swarmId)
    prefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({ ...cur, open: true }))
    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      stage: { swarmId: activeSnapshot.swarmId, head: 4, artifacts: [previewArtifact] },
    })

    const onDock = vi.fn()
    const { rerender } = render(
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        containerWidth={520}
        onDockToBoardTab={onDock}
      />,
    )

    const chip = screen.getByTestId('swarm-stage-pip-chip')
    expect(chip).toHaveAttribute('data-compact', 'true')
    expect(screen.queryByTestId('swarm-stage-pane')).toBeNull()

    await user.click(screen.getByTestId('swarm-stage-pip-expand-chip'))
    expect(screen.getByTestId('swarm-stage-pip-window')).toHaveAttribute('data-compact', 'true')
    expect(screen.getByTestId('swarm-stage-pane')).toBeInTheDocument()

    rerender(
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        containerWidth={900}
        onDockToBoardTab={onDock}
      />,
    )
    expect(screen.getByTestId('swarm-stage-pip-window')).toHaveAttribute('data-compact', 'false')

    rerender(
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        containerWidth={480}
        onDockToBoardTab={onDock}
      />,
    )
    await user.click(screen.getByTestId('swarm-stage-pip-dock'))
    expect(onDock).toHaveBeenCalledTimes(1)
    expect(prefsStore.getSnapshot().stage.host).toBe('board-tab')
    cleanup()

    const roPrefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    roPrefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({ ...cur, open: true }))
    let currentHostWidth = 900
    const callbacks: Array<() => void> = []
    const originalRO = globalThis.ResizeObserver
    globalThis.ResizeObserver = class MockResizeObserver {
      private readonly cb: () => void
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver)
        callbacks.push(this.cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    try {
      const hostRef = { current: null as HTMLDivElement | null }
      const { container } = render(
        <div
          ref={(el) => {
            hostRef.current = el
            if (el !== null) {
              Object.defineProperty(el, 'getBoundingClientRect', {
                value: () => ({
                  width: currentHostWidth,
                  height: 700,
                  top: 0,
                  left: 0,
                  right: currentHostWidth,
                  bottom: 700,
                }),
                configurable: true,
              })
            }
          }}
        >
          <SwarmStagePipWindow
            syncState={syncState}
            prefsStore={roPrefsStore}
            t={createClientTranslator('zh')}
          />
        </div>,
      )
      expect(hostRef.current).not.toBeNull()
      expect(screen.getByTestId('swarm-stage-pip-window')).toHaveAttribute('data-compact', 'false')

      currentHostWidth = 500
      act(() => {
        for (const cb of callbacks) cb()
      })
      expect(screen.getByTestId('swarm-stage-pip-chip')).toHaveAttribute('data-compact', 'true')
      expect(screen.queryByTestId('swarm-stage-pane')).toBeNull()

      currentHostWidth = 860
      act(() => {
        for (const cb of callbacks) cb()
      })
      expect(screen.getByTestId('swarm-stage-pip-window')).toHaveAttribute('data-compact', 'false')
      expect(screen.getByTestId('swarm-stage-pane')).toBeInTheDocument()
      await expectNoA11yViolations(container)
    } finally {
      globalThis.ResizeObserver = originalRO
      prefsStore.dispose()
      roPrefsStore.dispose()
    }
  })

  it('enforces single-mount <= 1 SwarmStagePane across PiP <-> Board Stage teleportation, Reel clicks, and reload fallback', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const activeSnapshot = buildActiveSnapshot()
    const { htmlArtifact, audioArtifact, previewArtifact, stage } = makeStageArtifacts(
      activeSnapshot.swarmId,
    )
    prefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({ ...cur, open: true }))
    prefsStore.setSwarmActiveTab(activeSnapshot.swarmId, 'stage')

    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      graph: SWARM_SCENARIO_FIXTURES.stall.graph,
      overview: SWARM_SCENARIO_FIXTURES.stall.overview,
      stage,
    })
    const fetchMock = createHtmlFetchMock()

    const { container } = render(
      <div>
        <SwarmStagePipWindow
          syncState={syncState}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
          fetchImpl={fetchMock}
        />
        <SwarmBoardTab
          syncState={syncState}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
          fetchImpl={fetchMock}
        />
      </div>,
    )

    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)
    expect(screen.getByTestId('swarm-stage-pip-window')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeTruthy()

    const audioTab = screen
      .getAllByTestId('swarm-stage-artifact-tab')
      .find((el) => el.dataset['artifactId'] === audioArtifact.id)!
    await user.click(audioTab)
    const audioEl = screen.getByTestId('swarm-stage-audio')
    fireEvent.play(audioEl)
    expect(screen.getByTestId('swarm-stage-playing-locked')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-stage-live-toggle')).toHaveAttribute('aria-pressed', 'false')

    await user.click(screen.getByTestId('swarm-stage-pip-dock'))
    expect(screen.queryByTestId('swarm-stage-pip-window')).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)
    expect(screen.getByTestId('swarm-stage-audio')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-stage-playing-locked')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-stage-live-toggle')).toHaveAttribute('aria-pressed', 'false')

    await user.click(screen.getByTestId('swarm-stage-pop-out'))
    expect(screen.getByTestId('swarm-stage-pip-window')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)
    expect(screen.getByTestId('swarm-stage-audio')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-stage-playing-locked')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Board' }))
    await user.click(screen.getByTestId('swarm-stage-pip-dock'))
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByTestId('swarm-stage-pop-out'))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const reelRegion = screen.getByRole('region', { name: 'Reel' })
    await user.click(within(reelRegion).getByRole('button', { name: htmlArtifact.title }))
    expect(screen.queryByTestId('swarm-stage-pip-window')).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)
    const htmlTab = screen
      .getAllByTestId('swarm-stage-artifact-tab')
      .find((el) => el.dataset['artifactId'] === htmlArtifact.id)!
    expect(htmlTab).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByTestId('swarm-stage-pop-out'))
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('swarm-stage-pip-window')).toBeInTheDocument()
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)

    await user.click(screen.getByRole('tab', { name: /Stage/ }))
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)
    const serverTab = screen
      .getAllByTestId('swarm-stage-artifact-tab')
      .find((el) => el.dataset['artifactId'] === previewArtifact.id)!
    expect(serverTab).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Board' }))
    expect(prefsStore.getStageRuntime(activeSnapshot.swarmId).playingArtifactId).toBeNull()

    await expectNoA11yViolations(container)
    prefsStore.dispose()
  })

  it('syncs open: true when mounting on persisted host=board-tab activeTab=stage and resets compact PiP transform', async () => {
    const pipCss = readFileSync(
      resolve(process.cwd(), 'src/client/features/board/SwarmStagePipWindow.module.css'),
      'utf8',
    )
    expect(pipCss).toMatch(/\.pipAnchored\[data-compact='true'\]\s*\{[^}]*transform:\s*none/u)

    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const activeSnapshot = buildActiveSnapshot()
    const { previewArtifact, stage } = makeStageArtifacts(activeSnapshot.swarmId)
    prefsStore.setStagePrefs({ host: 'board-tab' })
    prefsStore.setSwarmActiveTab(activeSnapshot.swarmId, 'stage')
    expect(prefsStore.getStageRuntime(activeSnapshot.swarmId).open).toBe(false)

    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [activeSnapshot.swarmId]: { values: { agySwarm: activeSnapshot } },
      },
    })
    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      graph: SWARM_SCENARIO_FIXTURES.stall.graph,
      overview: SWARM_SCENARIO_FIXTURES.stall.overview,
      stage: { ...stage, artifacts: [previewArtifact] },
    })

    const t = createClientTranslator('en')
    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    try {
      const dockSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.dock' &&
          entry.descriptor.id === 'agy-swarm',
      )!
      const boardOnly = render(
        <div>
          <SwarmBoardTab syncState={syncState} prefsStore={prefsStore} t={t} />
          {createElement(dockSlot.component, {
            sessionId: activeSnapshot.swarmId,
            useSessions: sessions.useSessions,
            t,
            ...dockSlot.descriptor.inject!(),
          })}
        </div>,
      )
      await waitFor(() => {
        expect(prefsStore.getStageRuntime(activeSnapshot.swarmId).open).toBe(true)
      })
      expect(boardOnly.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    } finally {
      harness.disposeEffects()
      prefsStore.dispose()
    }
  })

  it('marks compact PiP image viewport and keeps full-size Stage viewport uncompacted without min-height clipping', () => {
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const activeSnapshot = buildActiveSnapshot()
    const imageArtifact: StageArtifactView = {
      id: 'art-hero-svg',
      dedupeKey: 'inherit::design/hero.svg',
      member: 'designer',
      workspaceMode: 'inherit',
      target: 'design/hero.svg',
      title: 'hero.svg',
      kind: 'svg',
      revision: 1,
      seq: 2,
      updatedAt: '2026-12-10T10:01:00.000Z',
      workspaceReleased: false,
    }
    prefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({ ...cur, open: true }))
    prefsStore.setSwarmActiveTab(activeSnapshot.swarmId, 'stage')

    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      stage: { swarmId: activeSnapshot.swarmId, head: 2, artifacts: [imageArtifact] },
    })
    const t = createClientTranslator('en')

    const pipRender = render(
      <SwarmStagePipWindow syncState={syncState} prefsStore={prefsStore} t={t} />,
    )
    const pipViewport = pipRender.getByTestId('swarm-stage-image-viewport')
    expect(pipViewport).toHaveAttribute('data-compact', 'true')
    expect(pipRender.getByLabelText('Canvas zoom controls')).toBeInTheDocument()
    pipRender.unmount()

    prefsStore.setStagePrefs({ host: 'board-tab' })
    const boardRender = render(
      <SwarmBoardTab syncState={syncState} prefsStore={prefsStore} t={t} />,
    )
    const boardViewport = boardRender.getByTestId('swarm-stage-image-viewport')
    expect(boardViewport).not.toHaveAttribute('data-compact')
    expect(boardRender.getByLabelText('Canvas zoom controls')).toBeInTheDocument()

    const imageCss = readFileSync(
      resolve(process.cwd(), 'src/client/features/board/StageImageViewport.module.css'),
      'utf8',
    )
    expect(imageCss).toMatch(/\.wrap\[data-compact='true'\]/u)
    const stagePaneCss = readFileSync(
      resolve(process.cwd(), 'src/client/features/board/SwarmStagePane.module.css'),
      'utf8',
    )
    expect(stagePaneCss).toMatch(/\.panel\s*\{[^}]*min-height:\s*0/u)
    expect(stagePaneCss).toMatch(
      /\.root\[data-compact='true'\]\s+\.bar\s*\{[^}]*flex-wrap:\s*nowrap/u,
    )
    expect(boardRender.getByRole('tablist', { name: 'Staged artifacts' }).className).toContain(
      'minW0',
    )

    boardRender.unmount()
    prefsStore.dispose()
  })

  it('supports horizontal wheel scrolling, dynamic overflow chevrons, and scrollIntoView on active tab changes', () => {
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const activeSnapshot = buildActiveSnapshot()
    const artifacts: StageArtifactView[] = Array.from({ length: 7 }, (_, i) => ({
      id: `art-tab-${String(i + 1)}`,
      dedupeKey: `inherit::file-${String(i + 1)}.svg`,
      member: 'api',
      workspaceMode: 'inherit',
      target: `file-${String(i + 1)}.svg`,
      title: `Artifact Tab ${String(i + 1)}`,
      kind: 'svg',
      revision: 1,
      seq: i + 1,
      updatedAt: '2026-12-10T10:01:00.000Z',
      workspaceReleased: false,
    }))
    prefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({ ...cur, open: true }))
    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      stage: { swarmId: activeSnapshot.swarmId, head: 7, artifacts },
    })

    const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollIntoView',
    )
    const scrollIntoViewMock = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoViewMock,
    })

    try {
      const pipRender = render(
        <SwarmStagePipWindow
          syncState={syncState}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
        />,
      )
      const tablist = pipRender.getByRole('tablist', { name: 'Staged artifacts' })
      let scrollLeft = 0
      Object.defineProperties(tablist, {
        clientWidth: { configurable: true, value: 240 },
        scrollWidth: { configurable: true, value: 640 },
        scrollLeft: {
          configurable: true,
          get: () => scrollLeft,
          set: (val: number) => {
            scrollLeft = Math.max(0, Math.min(400, val))
          },
        },
      })
      fireEvent(tablist, new Event('scroll'))

      expect(tablist).not.toHaveAttribute('data-fade-left')
      expect(tablist).toHaveAttribute('data-fade-right', 'true')
      expect(pipRender.queryByTestId('swarm-stage-tabs-prev')).toBeNull()
      const nextBtn = pipRender.getByTestId('swarm-stage-tabs-next')

      fireEvent.wheel(tablist, { deltaY: 120, deltaX: 0 })
      expect(scrollLeft).toBe(120)
      expect(tablist).toHaveAttribute('data-fade-left', 'true')
      expect(tablist).toHaveAttribute('data-fade-right', 'true')
      expect(pipRender.getByTestId('swarm-stage-tabs-prev')).toBeInTheDocument()

      fireEvent.click(nextBtn)
      expect(scrollLeft).toBeGreaterThan(120)

      const tabs = pipRender.getAllByTestId('swarm-stage-artifact-tab')
      fireEvent.click(tabs[0]!)
      expect(scrollIntoViewMock).toHaveBeenCalled()
      pipRender.unmount()
    } finally {
      if (scrollIntoViewDescriptor !== undefined) {
        Object.defineProperty(Element.prototype, 'scrollIntoView', scrollIntoViewDescriptor)
      } else {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
      }
      prefsStore.dispose()
    }
  })
})
