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
  resolveStageHost,
  UI_PREFS_STORAGE_KEY,
} from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import {
  clampPipGeometry,
  computePipAnchorInset,
  DEFAULT_PIP_ANCHOR,
  SwarmBoardTab,
  SwarmStagePipWindow,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { findBoardStageItem, selectBoardStageItem } from './helpers/stage-nav.ts'
import { createClientTranslator } from './helpers/translator.ts'

function getStagePanes(root: ParentNode = document): Element[] {
  return Array.from(root.querySelectorAll('[data-stage-host="pane"]'))
}

function getPipDragHeader(pipWindow: HTMLElement): HTMLElement {
  return within(pipWindow).getByText('⠿').closest('div')!
}

function getArtifactButtons(container: HTMLElement): HTMLElement[] {
  return within(container)
    .getAllByRole('button')
    .filter((el) => el.dataset['artifactId'] !== undefined)
}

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
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('finds only the target artifact among two containers with identical button names', () => {
    render(<button type="button" aria-label="map.png" data-artifact-id="a" />)
    const { container } = render(<button type="button" aria-label="map.png" data-artifact-id="b" />)
    expect(getArtifactButtons(container).map((item) => item.dataset['artifactId'])).toEqual(['b'])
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
    const historicalSnapshot = {
      ...activeSnapshot,
      swarmId: 'historical-swarm',
      finished: true,
      counts: { ...activeSnapshot.counts, working: 0 },
    }
    const finishedActiveSnapshot = {
      ...activeSnapshot,
      finished: true,
      counts: { ...activeSnapshot.counts, working: 0 },
    }
    let currentLiveSnapshot = activeSnapshot
    const sseControllers: Array<ReadableStreamDefaultController<Uint8Array>> = []
    const encoder = new TextEncoder()
    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [activeSnapshot.swarmId]: { values: { agySwarm: activeSnapshot } },
        'sub-session': { values: { agySwarm: activeSnapshot } },
        'historical-session': {
          values: { agySwarm: historicalSnapshot },
        },
      },
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            sseControllers.push(controller)
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (url.includes('/snapshot')) {
        const requestedId = parsed.searchParams.get('swarmId')
        const snap =
          requestedId === 'historical-session' || requestedId === 'historical-swarm'
            ? historicalSnapshot
            : currentLiveSnapshot
        return new Response(JSON.stringify(snap), { status: 200 })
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
          <fieldset aria-label="Main conversation" data-conversation-content="true">
            <fieldset aria-label="Main composer overlay" data-composer-overlay="true">
              {createElement(pipSlot!.component, {
                sessionId: activeSnapshot.swarmId,
                useSessions: sessions.useSessions,
                t,
              })}
            </fieldset>
            {createElement(dockSlot!.component, {
              sessionId: activeSnapshot.swarmId,
              useSessions: sessions.useSessions,
              t,
              ...dockSlot!.descriptor.inject!(),
            })}
          </fieldset>
          <fieldset aria-label="Embedded subagent pane" data-conversation-variant="embedded">
            <div data-conversation-content="true">
              <div data-composer-overlay="true">
                {createElement(pipSlot!.component, {
                  sessionId: 'sub-session',
                  useSessions: sessions.useSessions,
                  t,
                })}
              </div>
            </div>
          </fieldset>
          <fieldset aria-label="Historical pane" data-conversation-content="true">
            <div data-composer-overlay="true">
              {createElement(pipSlot!.component, {
                sessionId: 'historical-session',
                useSessions: sessions.useSessions,
                t,
              })}
            </div>
          </fieldset>
          <fieldset aria-label="DSH sidebar pane">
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
          </fieldset>
        </div>,
      )

      const mainContent = screen.getByRole('group', { name: 'Main conversation' })
      const mainOverlay = screen.getByRole('group', { name: 'Main composer overlay' })
      const embeddedPane = screen.getByRole('group', { name: 'Embedded subagent pane' })
      const historicalPane = screen.getByRole('group', { name: 'Historical pane' })
      const sidebarPane = screen.getByRole('group', { name: 'DSH sidebar pane' })

      const pipWindow = await within(mainContent).findByRole('region', { name: 'PiP' })
      expect(pipWindow).toHaveAttribute('data-stage-host', 'pip')
      expect(pipWindow.parentElement).toBe(mainContent)
      expect(within(mainOverlay).queryByRole('region', { name: 'PiP' })).toBeNull()
      expect(within(embeddedPane).queryByRole('region', { name: 'PiP' })).toBeNull()
      expect(within(historicalPane).queryByRole('region', { name: 'PiP' })).toBeNull()
      expect(getStagePanes(container)).toHaveLength(1)

      const statusBar = await screen.findByRole('region', { name: /\(Running\)$/ })
      expect(within(statusBar).getByText('Dev Server · r2')).toBeInTheDocument()
      expect(within(statusBar).getByRole('button', { name: 'PiP' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      expect(within(statusBar).getByRole('button', { name: 'Board Stage' })).toHaveAttribute(
        'aria-pressed',
        'false',
      )

      await user.click(within(statusBar).getByRole('button', { name: 'Board Stage' }))
      expect(harness.openedResources).toContain(
        `dsh-resource://agy-swarm/session/${activeSnapshot.swarmId}`,
      )
      await waitFor(() => {
        expect(within(mainContent).queryByRole('region', { name: 'PiP' })).toBeNull()
      })
      expect(within(sidebarPane).getByRole('tab', { name: /Stage/ })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      expect(getStagePanes(container)).toHaveLength(1)
      expect(within(statusBar).getByRole('button', { name: 'Board Stage' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )

      await user.click(within(statusBar).getByRole('button', { name: 'PiP' }))
      await waitFor(() => {
        expect(within(mainContent).getByRole('region', { name: 'PiP' })).toHaveAttribute(
          'data-stage-host',
          'pip',
        )
      })
      expect(getStagePanes(container)).toHaveLength(1)

      await waitFor(() => expect(sseControllers.length).toBeGreaterThan(0))
      act(() => {
        currentLiveSnapshot = finishedActiveSnapshot
        for (const ctrl of sseControllers) {
          try {
            ctrl.enqueue(
              encoder.encode(
                `event: snapshot\ndata: ${JSON.stringify({ swarmId: activeSnapshot.swarmId, data: finishedActiveSnapshot })}\n\n`,
              ),
            )
          } catch {
            continue
          }
        }
        sessions.setSnapshot({
          projectionsBySession: {
            [activeSnapshot.swarmId]: {
              values: { agySwarm: finishedActiveSnapshot },
            },
            'sub-session': {
              values: { agySwarm: finishedActiveSnapshot },
            },
            'historical-session': {
              values: {
                agySwarm: historicalSnapshot,
              },
            },
          },
        })
        harness.notifySessionList()
      })

      await waitFor(() => {
        expect(screen.queryByRole('region', { name: /\(Running\)$/ })).toBeNull()
      })
      expect(within(mainContent).getByRole('region', { name: 'PiP' })).toHaveAttribute(
        'data-stage-host',
        'pip',
      )
      expect(getStagePanes(container)).toHaveLength(1)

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

    const pipWindow = screen.getByRole('region', { name: 'PiP' })
    expect(pipWindow).toHaveAttribute('data-stage-host', 'pip')
    const iframe = await within(within(pipWindow).getByRole('tabpanel')).findByTitle(
      'Canvas Preview',
    )
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin')

    const header = getPipDragHeader(pipWindow)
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

    const resizeGrips = within(pipWindow).getAllByTitle('Resize PiP')
    expect(resizeGrips).toHaveLength(2)
    const gripBL = resizeGrips[0]!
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

    const gripBR = resizeGrips[1]!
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

    await user.click(within(pipWindow).getByRole('button', { name: 'Reset' }))
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetX).toBe(0)
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetY).toBe(0)

    const expandBtn = within(pipWindow).getByRole('button', { name: 'Maximize PiP' })
    await user.click(expandBtn)
    expect(pipWindow).toHaveAttribute('data-maximized', 'true')
    expect(expandBtn).toHaveAttribute('aria-pressed', 'true')
    expect(within(pipWindow).queryAllByTitle('Resize PiP')).toHaveLength(0)
    expect(getStagePanes(container)[0]).not.toHaveAttribute('data-compact')
    expect(header).toHaveTextContent('Max')

    const onBehindEscape = vi.fn()
    window.addEventListener('keydown', onBehindEscape)
    await user.keyboard('{Escape}')
    expect(pipWindow).not.toHaveAttribute('data-maximized')
    expect(onBehindEscape).not.toHaveBeenCalled()
    window.removeEventListener('keydown', onBehindEscape)

    fireEvent.doubleClick(header)
    expect(pipWindow).toHaveAttribute('data-maximized', 'true')
    fireEvent.doubleClick(header)
    expect(pipWindow).not.toHaveAttribute('data-maximized')

    fireEvent.doubleClick(header)
    expect(pipWindow).toHaveAttribute('data-maximized', 'true')
    expect(within(pipWindow).queryByRole('button', { name: 'Zoom out PiP' })).toBeNull()
    expect(within(pipWindow).queryByRole('button', { name: 'Zoom in PiP' })).toBeNull()
    expect(within(pipWindow).getByText('Artifact · html')).toBeInTheDocument()
    expect(within(pipWindow).getByRole('button', { name: 'Refresh' })).toHaveTextContent('Refresh')

    await user.click(expandBtn)
    expect(pipWindow).not.toHaveAttribute('data-maximized')
    expect(within(pipWindow).queryByText('Artifact · html')).toBeNull()
    expect(within(pipWindow).getByRole('button', { name: 'Refresh' })).toHaveTextContent('↻')
    await user.click(within(pipWindow).getByRole('button', { name: 'Zoom out PiP' }))
    expect(prefsStore.getSnapshot().stage.pipGeometry.width).toBe(419)
    await user.click(within(pipWindow).getByRole('button', { name: 'Zoom in PiP' }))
    expect(prefsStore.getSnapshot().stage.pipGeometry.width).toBe(480)

    await expectNoA11yViolations(container)

    await user.click(within(pipWindow).getByRole('button', { name: 'Minimize PiP' }))
    const pipChip = screen.getByRole('region', { name: 'PiP' })
    expect(pipChip).not.toHaveAttribute('data-stage-host')
    expect(getStagePanes(container)).toHaveLength(0)
    await user.click(within(pipChip).getByRole('button', { name: 'Restore PiP size' }))
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    expect(getStagePanes(container)).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Close PiP' }))
    expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()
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

    const chip = screen.getByRole('region', { name: 'PiP' })
    expect(chip).not.toHaveAttribute('data-stage-host')
    expect(chip).toHaveAttribute('data-compact', 'true')
    expect(getStagePanes()).toHaveLength(0)

    await user.click(within(chip).getByRole('button', { name: 'Restore PiP size' }))
    const compactWindow = screen.getByRole('region', { name: 'PiP' })
    expect(compactWindow).toHaveAttribute('data-stage-host', 'pip')
    expect(compactWindow).toHaveAttribute('data-compact', 'true')
    expect(getStagePanes()).toHaveLength(1)

    const compactHeader = getPipDragHeader(compactWindow)
    fireEvent.pointerDown(compactHeader, { pointerId: 9, button: 0, clientX: 200, clientY: 120 })
    fireEvent.pointerMove(compactHeader, { pointerId: 9, clientX: 120, clientY: 170 })
    fireEvent.pointerUp(compactHeader, { pointerId: 9, clientX: 120, clientY: 170 })
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetX).toBe(-80)
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetY).toBe(50)
    const compactResetBtn = within(compactWindow).getByRole('button', { name: 'Reset' })
    await user.click(compactResetBtn)
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetX).toBe(0)
    expect(prefsStore.getSnapshot().stage.pipGeometry.offsetY).toBe(0)

    rerender(
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        containerWidth={900}
        onDockToBoardTab={onDock}
      />,
    )
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-compact', 'false')

    rerender(
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        containerWidth={480}
        onDockToBoardTab={onDock}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Board Tab' }))
    expect(onDock).toHaveBeenCalledTimes(1)
    expect(resolveStageHost(prefsStore.getSnapshot(), activeSnapshot.swarmId)).toBe('board-tab')
    expect(prefsStore.getSnapshot().stage.host).toBe('pip')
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
      const zhWindow = screen.getByRole('region', { name: '画中画' })
      expect(zhWindow).toHaveAttribute('data-stage-host', 'pip')
      expect(zhWindow).toHaveAttribute('data-compact', 'false')

      currentHostWidth = 500
      act(() => {
        for (const cb of callbacks) cb()
      })
      const zhChip = screen.getByRole('region', { name: '画中画' })
      expect(zhChip).not.toHaveAttribute('data-stage-host')
      expect(zhChip).toHaveAttribute('data-compact', 'true')
      expect(getStagePanes(container)).toHaveLength(0)

      currentHostWidth = 860
      act(() => {
        for (const cb of callbacks) cb()
      })
      const zhRestored = screen.getByRole('region', { name: '画中画' })
      expect(zhRestored).toHaveAttribute('data-stage-host', 'pip')
      expect(zhRestored).toHaveAttribute('data-compact', 'false')
      expect(getStagePanes(container)).toHaveLength(1)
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
    const { htmlArtifact, previewArtifact, stage } = makeStageArtifacts(activeSnapshot.swarmId)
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

    expect(getStagePanes(container)).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeTruthy()

    const stageTabs = screen.getByRole('tablist', { name: 'Staged artifacts' })
    const audioTab = within(stageTabs).getByRole('tab', { name: /Synth Audio/ })
    await user.click(audioTab)
    const audioEl = container.querySelector<HTMLAudioElement>('audio[aria-label="Synth Audio"]')!
    fireEvent.play(audioEl)
    expect(screen.getByText('Playing · Live locked')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pinned' })).toHaveAttribute('aria-pressed', 'false')

    await user.click(screen.getByRole('button', { name: 'Board Tab' }))
    expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(getStagePanes(container)).toHaveLength(1)
    expect(container.querySelector('audio[aria-label="Synth Audio"]')).toBeInTheDocument()
    expect(screen.queryByText('Playing · Live locked')).toBeNull()
    expect(prefsStore.getStageRuntime(activeSnapshot.swarmId).playingArtifactId).toBeNull()
    expect(screen.getByRole('button', { name: 'Pinned' })).toHaveAttribute('aria-pressed', 'false')

    fireEvent.play(container.querySelector<HTMLAudioElement>('audio[aria-label="Synth Audio"]')!)
    expect(screen.getByText('Playing · Live locked')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Pop out to PiP' }))
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(getStagePanes(container)).toHaveLength(1)
    expect(container.querySelector('audio[aria-label="Synth Audio"]')).toBeInTheDocument()
    expect(screen.queryByText('Playing · Live locked')).toBeNull()
    expect(prefsStore.getStageRuntime(activeSnapshot.swarmId).playingArtifactId).toBeNull()

    await user.click(screen.getByRole('tab', { name: 'Board' }))
    await user.click(screen.getByRole('button', { name: 'Board Tab' }))
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('button', { name: 'Pop out to PiP' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const reelRegion = screen.getByRole('region', { name: 'Reel' })
    await user.click(within(reelRegion).getByRole('button', { name: htmlArtifact.title }))
    expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(getStagePanes(container)).toHaveLength(1)
    const htmlPanel = screen.getByRole('region', { name: htmlArtifact.title })
    const htmlTitle = document.getElementById(htmlPanel.getAttribute('aria-labelledby') ?? '')!
    expect(htmlTitle).toHaveAttribute('data-artifact-id', htmlArtifact.id)

    await user.click(screen.getByRole('button', { name: 'Pop out to PiP' }))
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    expect(getStagePanes(container)).toHaveLength(1)

    await user.click(screen.getByRole('tab', { name: /Stage/ }))
    expect(getStagePanes(container)).toHaveLength(1)
    const serverTab = await findBoardStageItem(user, previewArtifact.id)
    expect(serverTab).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Board' }))
    expect(prefsStore.getStageRuntime(activeSnapshot.swarmId).playingArtifactId).toBeNull()

    await expectNoA11yViolations(container)
    prefsStore.dispose()
  })

  it('syncs open: true when mounting on persisted host=board-tab activeTab=stage and resets compact PiP transform', async () => {
    const pipCss = readFileSync(
      resolve(process.cwd(), 'src/client/features/stage/pip/SwarmStagePipWindow.module.css'),
      'utf8',
    )
    expect(pipCss).toMatch(/\.pipAnchored\[data-compact='true'\]\s*\{[^}]*max-height:/u)
    expect(pipCss).not.toMatch(/\.pipAnchored\[data-compact='true'\]\s*\{[^}]*transform:\s*none/u)
    expect(pipCss).toMatch(
      /\.pipAnchored,\s*\.pipChip\s*\{[^}]*top:\s*var\(--pip-top,\s*12px\)[^}]*right:\s*var\(--pip-right,\s*12px\)[^}]*z-index:\s*8\b/u,
    )
    expect(pipCss).toMatch(/\.pipAnchored\[data-maximized='true'\]\s*\{[^}]*z-index:\s*19\b/u)
    expect(pipCss).toMatch(
      /\.pipAnchored\[data-maximized='true'\]\[data-behind-session-panel='true'\]\s*\{[^}]*z-index:\s*8\b/u,
    )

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
    const pipViewport = pipRender.getByRole('region', {
      name: 'Zoomable artifact image',
    }).parentElement!
    expect(pipViewport).toHaveAttribute('data-compact', 'true')
    expect(pipRender.getByLabelText('Canvas zoom controls')).toBeInTheDocument()
    pipRender.unmount()

    prefsStore.setStagePrefs({ host: 'board-tab' })
    const boardRender = render(
      <SwarmBoardTab syncState={syncState} prefsStore={prefsStore} t={t} />,
    )
    const boardViewport = boardRender.getByRole('region', {
      name: 'Zoomable artifact image',
    }).parentElement!
    expect(boardViewport).not.toHaveAttribute('data-compact')
    expect(boardRender.getByLabelText('Canvas zoom controls')).toBeInTheDocument()

    const imageCss = readFileSync(
      resolve(process.cwd(), 'src/client/features/stage/viewers/StageImageViewport.module.css'),
      'utf8',
    )
    expect(imageCss).toMatch(/\.wrap\[data-compact='true'\]/u)
    const stagePaneCss = readFileSync(
      resolve(process.cwd(), 'src/client/features/stage/SwarmStagePane.module.css'),
      'utf8',
    )
    const stageTabCss = readFileSync(
      resolve(process.cwd(), 'src/client/features/stage/chrome/StageTabBar.module.css'),
      'utf8',
    )
    expect(stagePaneCss).toMatch(/\.panel\s*\{[^}]*min-height:\s*0/u)
    expect(stageTabCss).toMatch(/\.compactBar\s*\{[^}]*flex-wrap:\s*nowrap/u)
    expect(stageTabCss).toMatch(/\.compactTab\s*\{[^}]*min-height:\s*24px/u)
    expect(boardRender.getByRole('button', { name: 'Rail' })).toBeInTheDocument()
    expect(boardRender.queryByRole('tablist', { name: 'Staged artifacts' })).toBeNull()

    boardRender.unmount()
    prefsStore.dispose()
  })

  it('supports horizontal wheel scrolling, dynamic overflow chevrons, and scrollIntoView on active tab changes', async () => {
    const user = userEvent.setup()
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
      expect(pipRender.queryByRole('button', { name: 'Scroll tabs left' })).toBeNull()
      const nextBtn = pipRender.getByRole('button', { name: 'Scroll tabs right' })

      fireEvent.wheel(tablist, { deltaY: 120, deltaX: 0 })
      expect(scrollLeft).toBe(120)
      expect(tablist).toHaveAttribute('data-fade-left', 'true')
      expect(tablist).toHaveAttribute('data-fade-right', 'true')
      expect(pipRender.getByRole('button', { name: 'Scroll tabs left' })).toBeInTheDocument()

      await user.click(nextBtn)
      expect(scrollLeft).toBeGreaterThan(120)

      const tabs = within(tablist).getAllByRole('tab')
      await user.click(tabs[0]!)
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

  it('isolates stageHost per swarm across sessions and clears playingArtifactId on session switch', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const baseSnapshot = buildActiveSnapshot()
    const snapA = { ...baseSnapshot, swarmId: 'swarm-iso-a', title: 'Swarm Iso A' }
    const snapB = { ...baseSnapshot, swarmId: 'swarm-iso-b', title: 'Swarm Iso B' }
    const { audioArtifact: audioA } = makeStageArtifacts('swarm-iso-a')
    const { previewArtifact: previewB } = makeStageArtifacts('swarm-iso-b')
    const stageA: StageSnapshot = { swarmId: 'swarm-iso-a', head: 4, artifacts: [audioA] }
    const stageB: StageSnapshot = { swarmId: 'swarm-iso-b', head: 4, artifacts: [previewB] }

    prefsStore.updateStageRuntime('swarm-iso-a', (cur) => ({ ...cur, open: true }))
    prefsStore.updateStageRuntime('swarm-iso-b', (cur) => ({ ...cur, open: true }))

    const syncA = createStaticBoardSyncState({
      snapshot: snapA,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      stage: stageA,
    })
    const syncB = createStaticBoardSyncState({
      snapshot: snapB,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      stage: stageB,
    })
    const t = createClientTranslator('en')

    const onDockA = vi.fn()
    const pipView = render(
      <div>
        <SwarmStagePipWindow
          syncState={syncA}
          prefsStore={prefsStore}
          t={t}
          onDockToBoardTab={onDockA}
        />
        <SwarmBoardTab syncState={syncA} prefsStore={prefsStore} t={t} />
      </div>,
    )

    fireEvent.play(
      pipView.container.querySelector<HTMLAudioElement>('audio[aria-label="Synth Audio"]')!,
    )
    expect(prefsStore.getStageRuntime('swarm-iso-a').playingArtifactId).toBe(audioA.id)

    await user.click(screen.getByRole('button', { name: 'Board Tab' }))
    expect(onDockA).toHaveBeenCalledTimes(1)
    expect(resolveStageHost(prefsStore.getSnapshot(), 'swarm-iso-a')).toBe('board-tab')
    expect(resolveStageHost(prefsStore.getSnapshot(), 'swarm-iso-b')).toBe('pip')
    expect(prefsStore.getStageRuntime('swarm-iso-a').playingArtifactId).toBeNull()

    pipView.rerender(
      <div>
        <SwarmStagePipWindow
          syncState={syncB}
          prefsStore={prefsStore}
          t={t}
          onDockToBoardTab={onDockA}
        />
        <SwarmBoardTab syncState={syncB} prefsStore={prefsStore} t={t} />
      </div>,
    )

    await waitFor(() => {
      expect(prefsStore.getStageRuntime('swarm-iso-a').playingArtifactId).toBeNull()
    })
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')

    pipView.rerender(
      <div>
        <SwarmStagePipWindow
          syncState={syncA}
          prefsStore={prefsStore}
          t={t}
          onDockToBoardTab={onDockA}
        />
        <SwarmBoardTab syncState={syncA} prefsStore={prefsStore} t={t} />
      </div>,
    )
    expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByText('Playing · Live locked')).toBeNull()
    pipView.unmount()
    prefsStore.dispose()
  })

  it('preserves userClosed and non-latest selectedArtifactId across cold reload', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const store1 = createUiPreferencesStore({ storage })
    const activeSnapshot = buildActiveSnapshot()
    const { htmlArtifact, audioArtifact, previewArtifact } = makeStageArtifacts(
      activeSnapshot.swarmId,
    )
    const stage: StageSnapshot = {
      swarmId: activeSnapshot.swarmId,
      head: 4,
      artifacts: [htmlArtifact, audioArtifact, previewArtifact],
    }

    store1.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({
      ...cur,
      open: true,
      selectedArtifactId: htmlArtifact.id,
    }))
    store1.dispose()

    const store2 = createUiPreferencesStore({ storage })
    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      stage,
    })
    const { unmount } = render(
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={store2}
        t={createClientTranslator('en')}
        fetchImpl={createHtmlFetchMock()}
      />,
    )
    const stageTabs = screen.getByRole('tablist', { name: 'Staged artifacts' })
    const htmlTab = within(stageTabs).getByRole('tab', { name: /Canvas Preview/ })
    expect(htmlTab).toHaveAttribute('aria-selected', 'true')
    expect(store2.getStageRuntime(activeSnapshot.swarmId).followLive).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Close PiP' }))
    unmount()
    store2.dispose()

    const store3 = createUiPreferencesStore({ storage })
    expect(store3.getStageRuntime(activeSnapshot.swarmId)).toMatchObject({
      open: false,
      userClosed: true,
      selectedArtifactId: htmlArtifact.id,
    })
    const closedView = render(
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={store3}
        t={createClientTranslator('en')}
        fetchImpl={createHtmlFetchMock()}
      />,
    )
    expect(closedView.queryByRole('region', { name: 'PiP' })).toBeNull()
    closedView.unmount()
    store3.dispose()
  })

  it('renders MarkdownText, JsonTree, papaparse CSV/TSV tables, native PDF, Mermaid fallback, OBJ/STL dispatch, and enforces HTML inline asset budgets', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const activeSnapshot = { ...buildActiveSnapshot(), swarmId: 'swarm-formats' }
    const makeItem = (
      id: string,
      target: string,
      title: string,
      kind: StageArtifactView['kind'],
      seq: number,
    ): StageArtifactView => ({
      id,
      dedupeKey: `inherit:${target}`,
      member: 'api',
      workspaceMode: 'inherit',
      target,
      title,
      kind,
      revision: 1,
      seq,
      updatedAt: `2026-12-10T10:0${String(seq)}:00.000Z`,
      workspaceReleased: false,
    })

    const mdArt = makeItem('art-md', 'docs/design.md', 'Design Doc', 'markdown', 1)
    const jsonArt = makeItem('art-json', 'data/config.json', 'Config JSON', 'data', 2)
    const csvArt = makeItem('art-csv', 'data/metrics.csv', 'Metrics CSV', 'data', 3)
    const pdfArt = makeItem('art-pdf', 'docs/brief.pdf', 'Brief PDF', 'pdf', 4)
    const mmdArt = makeItem('art-mmd', 'diagrams/arch.mmd', 'Architecture Mermaid', 'mermaid', 5)
    const objArt = makeItem('art-obj', 'models/mesh.obj', 'OBJ Mesh', 'model3d', 6)
    const stlArt = makeItem('art-stl', 'models/part.stl', 'STL Part', 'model3d', 7)
    const htmlArt = makeItem('art-html', 'web/page.html', 'Heavy HTML', 'html', 8)

    const csvLines = [
      '\ufeff"Metric, Name",Value',
      ...Array.from({ length: 205 }, (_, i) => `"Row ""${String(i)}""",${String(i * 10)}`),
    ].join('\n')
    let pdfHeadAttempts = 0
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('artifactId=art-md')) {
        return new Response('# Architecture Overview\n\n- Alpha', {
          status: 200,
          headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
        })
      }
      if (url.includes('artifactId=art-json')) {
        return new Response(JSON.stringify({ service: 'swarm', replicas: 3 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        })
      }
      if (url.includes('artifactId=art-csv')) {
        return new Response(csvLines, {
          status: 200,
          headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        })
      }
      if (url.includes('artifactId=art-pdf')) {
        expect(init?.method).toBe('HEAD')
        pdfHeadAttempts += 1
        return new Response(null, { status: pdfHeadAttempts === 1 ? 404 : 200 })
      }
      if (url.includes('artifactId=art-mmd')) {
        return new Response('graph TD\nA-->B', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
      }
      if (url.includes('artifactId=art-obj')) {
        return new Response('v 0 0 0\n', { status: 200 })
      }
      if (url.includes('artifactId=art-stl')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
      }
      if (url.includes('asset=small.js')) {
        return new Response('console.log("ok")', {
          status: 200,
          headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': '17' },
        })
      }
      if (url.includes('asset=huge.js')) {
        return new Response('console.log("huge")', {
          status: 200,
          headers: {
            'Content-Type': 'text/javascript; charset=utf-8',
            'Content-Length': String(600 * 1024),
          },
        })
      }
      if (url.includes('artifactId=art-html')) {
        return new Response(
          '<html><body><script src="small.js"></script><script src="huge.js"></script></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        )
      }
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: base.messages,
            head: activeSnapshot.head,
            tail_from_seq: 0,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(
          JSON.stringify({
            swarmId: activeSnapshot.swarmId,
            head: activeSnapshot.head,
            artifacts: [mdArt, jsonArt, csvArt, pdfArt, mmdArt, objArt, stlArt, htmlArt],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({ ok: true, view: base.overview, head: activeSnapshot.head }),
        {
          status: 200,
        },
      )
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock)

    const t = createClientTranslator('en')
    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [activeSnapshot.swarmId]: { values: { agySwarm: activeSnapshot } },
      },
    })
    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    try {
      const pipSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-stage-pip',
      )!
      const hostRender = render(
        <div data-conversation-content="true">
          {createElement(pipSlot.component, {
            sessionId: activeSnapshot.swarmId,
            useSessions: sessions.useSessions,
            t,
          })}
        </div>,
      )

      const selectArtifactTab = async (artifactId: string): Promise<void> => {
        if (screen.queryByRole('button', { name: 'Rail' }) !== null) {
          await selectBoardStageItem(user, artifactId)
          return
        }
        const stageTabs = hostRender.getByRole('tablist', { name: 'Staged artifacts' })
        const tab = within(stageTabs)
          .getAllByRole('tab')
          .find((el) => el.dataset['artifactId'] === artifactId)!
        await user.click(tab)
      }

      await waitFor(() => {
        expect(hostRender.getByRole('region', { name: 'PiP' })).toHaveAttribute(
          'data-stage-host',
          'pip',
        )
      })

      await selectArtifactTab(mdArt.id)
      expect(await screen.findByText(/^# Architecture Overview/)).toBeInTheDocument()

      await selectArtifactTab(jsonArt.id)
      expect(await screen.findByText(/"replicas":3/)).toBeInTheDocument()

      hostRender.unmount()

      const fallbackRender = render(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: activeSnapshot,
            messages: base.messages,
            stage: {
              swarmId: activeSnapshot.swarmId,
              head: activeSnapshot.head,
              artifacts: [mdArt, jsonArt, csvArt, pdfArt, mmdArt, objArt, stlArt, htmlArt],
            },
          })}
          initialTab="stage"
          t={t}
          fetchImpl={fetchMock}
        />,
      )

      await selectArtifactTab(mdArt.id)
      const fallbackMd = await screen.findByRole('article')
      expect(fallbackMd).toHaveTextContent('Architecture Overview')
      expect(screen.queryByText(/^# Architecture Overview/)).toBeNull()

      await selectArtifactTab(jsonArt.id)
      expect(await screen.findByText(/"service": "swarm"/)).toBeInTheDocument()

      await selectArtifactTab(csvArt.id)
      const table = await screen.findByRole('table', { name: 'data/metrics.csv' })
      expect(within(table).getByText('Metric, Name')).toBeInTheDocument()
      expect(within(table).getByText('Row "0"')).toBeInTheDocument()
      expect(screen.getByText(/Showing 200 of 205 rows/)).toBeInTheDocument()

      await selectArtifactTab(pdfArt.id)
      expect(await screen.findByRole('alert')).toHaveTextContent('Artifact file not found')
      await user.click(screen.getByRole('button', { name: 'Retry' }))
      const pdfPanel = screen.getByRole('region', { name: pdfArt.title })
      const pdfFrame = await within(pdfPanel).findByTitle(pdfArt.title)
      expect(pdfFrame).not.toHaveAttribute('sandbox')
      expect(pdfFrame.getAttribute('src')).toContain('artifactId=art-pdf')

      await selectArtifactTab(mmdArt.id)
      const mmdPanel = screen.getByRole('region', { name: mmdArt.title })
      const mmdFrame = (await within(mmdPanel).findByTitle(mmdArt.title)) as HTMLIFrameElement
      const postedToMmd: unknown[] = []
      Object.defineProperty(mmdFrame, 'contentWindow', {
        configurable: true,
        value: { postMessage: (data: unknown) => postedToMmd.push(data) },
      })
      fireEvent(
        window,
        new MessageEvent('message', {
          data: { type: 'swarm-stage-mermaid-ready' },
          source: mmdFrame.contentWindow,
        }),
      )
      expect(postedToMmd).toEqual([{ type: 'swarm-stage-mermaid-data', source: 'graph TD\nA-->B' }])
      fireEvent(
        window,
        new MessageEvent('message', {
          data: { type: 'swarm-stage-mermaid-offline', reason: 'net' },
          source: mmdFrame.contentWindow,
        }),
      )
      const mmdFallbackNotice = await within(mmdPanel).findByRole('status')
      expect(mmdFallbackNotice).toHaveTextContent('graph TD A-->B')

      await selectArtifactTab(objArt.id)
      const objPanel = screen.getByRole('region', { name: objArt.title })
      const objFrame = (await within(objPanel).findByTitle(objArt.title)) as HTMLIFrameElement
      const postedToObj: unknown[] = []
      Object.defineProperty(objFrame, 'contentWindow', {
        configurable: true,
        value: { postMessage: (data: unknown) => postedToObj.push(data) },
      })
      fireEvent(
        window,
        new MessageEvent('message', {
          data: { type: 'swarm-stage-3d-ready' },
          source: objFrame.contentWindow,
        }),
      )
      expect(postedToObj).toEqual([
        expect.objectContaining({ type: 'swarm-stage-3d-data', format: 'obj', isGltf: false }),
      ])

      await selectArtifactTab(stlArt.id)
      const stlPanel = screen.getByRole('region', { name: stlArt.title })
      const stlFrame = (await within(stlPanel).findByTitle(stlArt.title)) as HTMLIFrameElement
      const postedToStl: unknown[] = []
      Object.defineProperty(stlFrame, 'contentWindow', {
        configurable: true,
        value: { postMessage: (data: unknown) => postedToStl.push(data) },
      })
      fireEvent(
        window,
        new MessageEvent('message', {
          data: { type: 'swarm-stage-3d-ready' },
          source: stlFrame.contentWindow,
        }),
      )
      expect(postedToStl).toEqual([
        expect.objectContaining({ type: 'swarm-stage-3d-data', format: 'stl', isGltf: false }),
      ])

      await selectArtifactTab(htmlArt.id)
      const htmlPanel = screen.getByRole('region', { name: htmlArt.title })
      const htmlFrame = await within(htmlPanel).findByTitle(htmlArt.title)
      const srcdoc = htmlFrame.getAttribute('srcdoc') ?? ''
      expect(srcdoc).toContain('console.log("ok")')
      expect(srcdoc).not.toContain('console.log("huge")')
      expect(srcdoc).toContain('src="huge.js"')

      fallbackRender.unmount()
    } finally {
      harness.disposeEffects()
    }
  })

  it('supports Compact PiP switcher Escape isolation and Cite-to-Composer from maximized PiP', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const activeSnapshot = buildActiveSnapshot()
    const stageData = makeStageArtifacts(activeSnapshot.swarmId)
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/api/agy-swarm/stage/content')) {
        return new Response('<html><body><p>Preview</p></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      }
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: base.messages,
            head: activeSnapshot.head,
            tail_from_seq: 0,
            trimmed: false,
            note: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/stage')) {
        return new Response(
          JSON.stringify({
            swarmId: activeSnapshot.swarmId,
            head: 5,
            artifacts: stageData.stage.artifacts,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({ ok: true, view: base.overview, head: activeSnapshot.head }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock)

    let currentDraft = ''
    const setDraftSpy = vi.fn((next: string) => {
      currentDraft = next
    })
    const useInput = <T,>(
      selector: (state: { draft: string; phase: string; attachmentIds: string[] }) => T,
    ): T => selector({ draft: currentDraft, phase: 'plain', attachmentIds: [] })
    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [activeSnapshot.swarmId]: { values: { agySwarm: activeSnapshot } },
      },
    })
    const harness = applyClientPlugin({ getSessionList: sessions.getSnapshot })
    try {
      const pipSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-stage-pip',
      )!
      const buildSlotTree = () => (
        <div data-conversation-content="true">
          <div data-composer-card="true">
            <div data-composer-overlay="true">
              {createElement(pipSlot.component, {
                sessionId: activeSnapshot.swarmId,
                useSessions: sessions.useSessions,
                useInput,
                inputActions: { setDraft: setDraftSpy },
                t: createClientTranslator('en'),
              })}
            </div>
            <textarea data-composer-input="true" aria-label="Composer" />
          </div>
        </div>
      )
      const { container, rerender } = render(buildSlotTree())

      const pipWindow = await screen.findByRole('region', { name: 'PiP' })
      expect(pipWindow).toHaveAttribute('data-stage-host', 'pip')
      expect(within(pipWindow).getByRole('button', { name: 'Refresh' })).toHaveTextContent('↻')
      expect(within(pipWindow).getByTitle('http://localhost:4173/')).toHaveTextContent(
        'http://localhost:4173/',
      )
      expect(within(pipWindow).getByRole('button', { name: 'Cite' })).toBeInTheDocument()

      const switcherTrigger = within(pipWindow).getByRole('button', {
        name: 'Quick switch staged artifact',
      })
      await user.click(switcherTrigger)
      expect(
        screen.getByRole('dialog', { name: 'Quick switch staged artifact' }),
      ).toBeInTheDocument()
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog', { name: 'Quick switch staged artifact' })).toBeNull()

      await user.click(switcherTrigger)
      const menu = screen.getByRole('dialog', { name: 'Quick switch staged artifact' })
      const items = getArtifactButtons(menu)
      expect(items).toHaveLength(3)
      await user.click(items.find((el) => el.dataset['artifactId'] === stageData.htmlArtifact.id)!)
      expect(await within(pipWindow).findByTitle('dist/canvas.html')).toHaveTextContent(
        'dist/canvas.html',
      )

      await user.click(within(pipWindow).getByRole('button', { name: 'Maximize PiP' }))
      expect(pipWindow).toHaveAttribute('data-maximized', 'true')
      expect(within(pipWindow).getByText('Artifact · html')).toBeInTheDocument()

      const cite = within(pipWindow).getByRole('button', { name: 'Cite' })
      cite.focus()
      await user.keyboard('{Enter}')
      expect(pipWindow).not.toHaveAttribute('data-maximized')
      expect(setDraftSpy).toHaveBeenCalledWith('Regarding dist/canvas.html (r1, @api): ')
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Composer' }))

      rerender(buildSlotTree())
      const stageTabs = within(pipWindow).getByRole('tablist', { name: 'Staged artifacts' })
      await user.click(within(stageTabs).getByRole('tab', { name: /Dev Server/ }))
      await user.click(within(pipWindow).getByRole('button', { name: 'Cite' }))
      expect(setDraftSpy).toHaveBeenLastCalledWith(
        'Regarding dist/canvas.html (r1, @api): `http://localhost:4173/` (r2, @api) ',
      )

      rerender(buildSlotTree())
      const callCountBeforeDuplicate = setDraftSpy.mock.calls.length
      await user.click(within(pipWindow).getByRole('button', { name: 'Cite' }))
      expect(setDraftSpy.mock.calls.length).toBe(callCountBeforeDuplicate)
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Composer' }))
      await expectNoA11yViolations(container)
    } finally {
      harness.disposeEffects()
    }
  })

  it('computes safe PiP anchors around DSH docked session panels and clamps drag offsets', () => {
    expect(computePipAnchorInset(undefined, { width: 380, height: 286 })).toEqual(
      DEFAULT_PIP_ANCHOR,
    )
    expect(
      computePipAnchorInset(
        {
          bounds: { width: 1300, height: 900 },
          dockedPanel: null,
          overlayPanelOpen: false,
          composerHeight: 160,
        },
        { width: 380, height: 286 },
      ),
    ).toEqual(DEFAULT_PIP_ANCHOR)

    expect(
      computePipAnchorInset(
        {
          bounds: { width: 1300, height: 900 },
          dockedPanel: { bottom: 180, rightSpan: 340 },
          overlayPanelOpen: false,
          composerHeight: 160,
        },
        { width: 380, height: 286 },
      ),
    ).toEqual({ top: 192, right: 12 })

    expect(
      computePipAnchorInset(
        {
          bounds: { width: 1300, height: 700 },
          dockedPanel: { bottom: 320, rightSpan: 340 },
          overlayPanelOpen: false,
          composerHeight: 160,
        },
        { width: 380, height: 286 },
      ),
    ).toEqual({ top: 12, right: 352 })

    const clampedUp = clampPipGeometry(
      { offsetX: 50, offsetY: -300 },
      { width: 1300, height: 900 },
      { top: 192, right: 12 },
    )
    expect(clampedUp.offsetX).toBe(0)
    expect(clampedUp.offsetY).toBe(-180)
  })

  it('avoids docked session panel on window/chip and yields maximized z-index and Escape behind overlay session panel', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const activeSnapshot = buildActiveSnapshot()
    const stageData = makeStageArtifacts(activeSnapshot.swarmId)
    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      graph: SWARM_SCENARIO_FIXTURES.stall.graph,
      overview: SWARM_SCENARIO_FIXTURES.stall.overview,
      stage: stageData.stage,
    })
    prefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({ ...cur, open: true }))

    const rectFor = (left: number, top: number, right: number, bottom: number): DOMRect =>
      ({
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect

    let overlayMounted = false
    const getBoundingRectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset['conversationContent'] === 'true') {
          return rectFor(0, 0, 1280, 880)
        }
        if (this.dataset['sessionPanel'] === 'docked') {
          return rectFor(930, 12, 1270, 196)
        }
        if (this.dataset['composerSeat'] === 'true') {
          return rectFor(200, 720, 1080, 880)
        }
        if (this.dataset['sessionPanel'] === 'overlay') {
          return overlayMounted ? rectFor(980, 12, 1270, 320) : rectFor(0, 0, 0, 0)
        }
        return rectFor(0, 0, 0, 0)
      })

    try {
      const HostHarness = ({ overlay }: { readonly overlay: boolean }) => (
        <div data-conversation-content="true">
          <aside
            data-session-panel={overlay ? 'overlay' : 'docked'}
            aria-label="Session overview"
          />
          <div data-composer-seat="true" />
          <SwarmStagePipWindow
            syncState={syncState}
            prefsStore={prefsStore}
            t={createClientTranslator('en')}
            fetchImpl={createHtmlFetchMock()}
          />
        </div>
      )

      const view = render(<HostHarness overlay={false} />)
      const pipWindow = await screen.findByRole('region', { name: 'PiP' })
      expect(pipWindow).toHaveAttribute('data-stage-host', 'pip')
      await waitFor(() => {
        expect(pipWindow.style.getPropertyValue('--pip-top')).toBe('208px')
      })
      expect(pipWindow.style.getPropertyValue('--pip-right')).toBe('12px')
      expect(pipWindow).not.toHaveAttribute('data-behind-session-panel')

      await user.click(within(pipWindow).getByRole('button', { name: 'Minimize PiP' }))
      const pipChip = await screen.findByRole('region', { name: 'PiP' })
      expect(pipChip).not.toHaveAttribute('data-stage-host')
      expect(pipChip.style.getPropertyValue('--pip-top')).toBe('208px')
      expect(pipChip.style.getPropertyValue('--pip-right')).toBe('12px')

      await user.click(within(pipChip).getByRole('button', { name: 'Restore PiP size' }))
      const restoredWindow = await screen.findByRole('region', { name: 'PiP' })
      expect(restoredWindow).toHaveAttribute('data-stage-host', 'pip')
      await user.click(within(restoredWindow).getByRole('button', { name: 'Maximize PiP' }))
      expect(restoredWindow).toHaveAttribute('data-maximized', 'true')

      overlayMounted = true
      view.rerender(<HostHarness overlay />)
      await waitFor(() => {
        expect(restoredWindow).toHaveAttribute('data-behind-session-panel', 'true')
      })
      await user.keyboard('{Escape}')
      expect(restoredWindow).toHaveAttribute('data-maximized', 'true')

      overlayMounted = false
      view.rerender(<HostHarness overlay={false} />)
      await waitFor(() => {
        expect(restoredWindow).not.toHaveAttribute('data-behind-session-panel')
      })
      await user.keyboard('{Escape}')
      expect(restoredWindow).not.toHaveAttribute('data-maximized')
    } finally {
      getBoundingRectSpy.mockRestore()
      prefsStore.dispose()
    }
  })

  it('styles compact PiP revision and Updated badges as pills', async () => {
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const activeSnapshot = buildActiveSnapshot()
    const stageData = makeStageArtifacts(activeSnapshot.swarmId)
    const refreshedArtifact: StageArtifactView = {
      ...stageData.htmlArtifact,
      revision: 7,
      source: 'refresh',
    }
    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      graph: SWARM_SCENARIO_FIXTURES.stall.graph,
      overview: SWARM_SCENARIO_FIXTURES.stall.overview,
      stage: {
        ...stageData.stage,
        artifacts: [refreshedArtifact],
      },
    })
    prefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({
      ...cur,
      open: true,
      selectedArtifactId: refreshedArtifact.id,
    }))
    try {
      const { container } = render(
        <SwarmStagePipWindow
          syncState={syncState}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
          fetchImpl={createHtmlFetchMock()}
        />,
      )
      const compactInfo = (await screen.findByText('@api')).parentElement!
      const revisionBadge = within(compactInfo).getByText('r7')
      const updatedBadge = within(compactInfo).getByText('Updated')
      expect(revisionBadge.className).toMatch(/pill/)
      expect(revisionBadge.className).toMatch(/tabular/)
      expect(revisionBadge.className).toMatch(/compactBadge/)
      expect(updatedBadge.className).toMatch(/pill/)
      expect(updatedBadge.className).toMatch(/compactBadge/)
      await expectNoA11yViolations(container)
    } finally {
      prefsStore.dispose()
    }
  })
})
