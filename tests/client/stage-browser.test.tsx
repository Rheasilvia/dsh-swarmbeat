import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StageArtifactView } from '@shared'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab, SwarmStagePipWindow } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

function makeArtifact(
  overrides: Partial<StageArtifactView> & { readonly id: string },
): StageArtifactView {
  const target = overrides.target ?? `assets/${overrides.id}.png`
  return {
    dedupeKey: `inherit::${target}`,
    member: 'worker-a',
    workspaceMode: 'inherit',
    target,
    title: overrides.title ?? overrides.id,
    kind: overrides.kind ?? 'image',
    revision: overrides.revision ?? 1,
    seq: overrides.seq ?? 1,
    updatedAt: overrides.updatedAt ?? '2026-12-18T10:00:00.000Z',
    workspaceReleased: overrides.workspaceReleased ?? false,
    ...overrides,
  }
}

describe('SwarmStagePane missing-file handling, Stage Browser, and compact PiP switcher', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('renders transient HTTP 404/410 notices without static missing badges while keeping Copy path', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return new Response(null, { status: url.includes('art-gone-img') ? 410 : 404 })
    })
    const missingImg = makeArtifact({
      id: 'art-miss-img',
      target: 'renders/hero.png',
      title: 'Hero Render',
      kind: 'image',
      explicit: true,
      fileMissing: true,
      seq: 2,
      updatedAt: '2026-12-18T10:05:00.000Z',
    })
    const goneImg = makeArtifact({
      id: 'art-gone-img',
      target: 'renders/gone.png',
      title: 'Gone Render',
      kind: 'image',
      explicit: true,
      workspaceReleased: true,
      seq: 3,
      updatedAt: '2026-12-18T10:06:00.000Z',
    })
    const liveLocal = makeArtifact({
      id: 'art-live-local',
      target: 'http://localhost:4173/',
      title: 'Live App',
      kind: 'localhost',
      explicit: true,
      fileMissing: true,
      seq: 4,
      updatedAt: '2026-12-18T10:07:00.000Z',
    })

    const writeTextSpy = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    })

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 4, artifacts: [missingImg] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
        onReferenceArtifact={vi.fn()}
      />,
    )

    fireEvent.error(screen.getByTestId('swarm-stage-image'))
    const notice = await screen.findByTestId('swarm-stage-missing')
    expect(notice).toHaveAttribute('role', 'alert')
    expect(notice).toHaveTextContent('renders/hero.png')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const meta = screen.getByTestId('swarm-stage-meta-bar')
    expect(within(meta).queryByTestId('swarm-stage-missing-badge')).toBeNull()
    expect(within(meta).getByTestId('swarm-stage-copy-path')).toBeInTheDocument()
    await user.click(within(meta).getByTestId('swarm-stage-copy-path'))
    expect(writeTextSpy).toHaveBeenCalledWith('renders/hero.png')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 4, artifacts: [goneImg] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
        onReferenceArtifact={vi.fn()}
      />,
    )
    fireEvent.error(screen.getByTestId('swarm-stage-image'))
    expect(await screen.findByTestId('swarm-stage-released')).toHaveTextContent('renders/gone.png')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 4, artifacts: [liveLocal] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
        onReferenceArtifact={vi.fn()}
      />,
    )
    const metaLocal = screen.getByTestId('swarm-stage-meta-bar')
    expect(within(metaLocal).queryByTestId('swarm-stage-missing-badge')).toBeNull()
    expect(within(metaLocal).getByRole('link', { name: 'Open' })).toBeInTheDocument()
    expect(within(metaLocal).getByTestId('swarm-stage-refresh')).toBeInTheDocument()
    expect(within(metaLocal).getByTestId('swarm-stage-cite')).toBeInTheDocument()
  })

  it('includes explicit changes in stage selection unread signatures and ignores legacy fileMissing', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const a1 = makeArtifact({
      id: 'art-1',
      target: 'renders/a.png',
      title: 'Frame A',
      explicit: false,
      fileMissing: false,
      seq: 1,
      updatedAt: '2026-12-18T10:01:00.000Z',
    })
    const a2 = makeArtifact({
      id: 'art-2',
      target: 'renders/b.png',
      title: 'Frame B',
      explicit: false,
      fileMissing: false,
      seq: 2,
      updatedAt: '2026-12-18T10:02:00.000Z',
    })

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 2, artifacts: [a1, a2] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )

    await user.click(screen.getByTestId('swarm-stage-live-toggle'))
    expect(screen.getByTestId('swarm-stage-live-toggle')).toHaveAttribute('aria-pressed', 'false')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 2,
            artifacts: [{ ...a1, explicit: true }, a2],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )
    const railToggle = screen.getByTestId('swarm-stage-browser-toggle')
    await user.click(railToggle)
    const row1 = screen
      .getAllByTestId('swarm-stage-browser-item')
      .find((el) => el.dataset['artifactId'] === 'art-1')!
    expect(row1.dataset['unread']).toBe('true')

    await user.click(row1)
    expect(row1.dataset['unread']).toBe('false')
    await user.click(
      screen
        .getAllByTestId('swarm-stage-browser-item')
        .find((el) => el.dataset['artifactId'] === 'art-2')!,
    )

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 2,
            artifacts: [{ ...a1, explicit: true, fileMissing: true }, a2],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )
    const row1Again = screen
      .getAllByTestId('swarm-stage-browser-item')
      .find((el) => el.dataset['artifactId'] === 'art-1')!
    expect(row1Again.dataset['unread']).toBe('false')
  })

  it('auto-opens Stage Browser rail on wide panes with >12 artifacts, filters/groups/paginates, removes flat tablist, and steps wrap-around in TopBar', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const renders = Array.from({ length: 10 }, (_, idx) =>
      makeArtifact({
        id: `render-${String(idx + 1)}`,
        target: `renders/turn/frame-${String(idx + 1).padStart(2, '0')}.png`,
        title: `Turn Frame ${String(idx + 1)}`,
        kind: 'image',
        member: 'blender',
        explicit: idx === 9,
        seq: idx + 1,
        updatedAt: `2026-12-18T10:${String(10 + idx).padStart(2, '0')}:00.000Z`,
      }),
    )
    const model = makeArtifact({
      id: 'model-1',
      target: 'models/chassis.glb',
      title: 'Chassis Mesh',
      kind: 'model3d',
      member: 'rig',
      explicit: true,
      seq: 21,
      updatedAt: '2026-12-18T10:30:00.000Z',
    })
    const doc = makeArtifact({
      id: 'doc-1',
      target: 'docs/report.md',
      title: 'Final Report',
      kind: 'markdown',
      member: 'writer',
      explicit: false,
      seq: 22,
      updatedAt: '2026-12-18T10:31:00.000Z',
    })
    const web = makeArtifact({
      id: 'web-1',
      target: 'preview/app.html',
      title: 'App Preview',
      kind: 'html',
      member: 'web',
      explicit: false,
      seq: 23,
      updatedAt: '2026-12-18T10:32:00.000Z',
    })
    const artifacts = [...renders, model, doc, web]

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 23, artifacts },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        onReferenceArtifact={vi.fn()}
      />,
    )

    expect(screen.queryByRole('tablist', { name: 'Staged artifacts' })).toBeNull()
    const rail = screen.getByTestId('swarm-stage-browser-rail')
    expect(rail).toBeInTheDocument()
    expect(screen.getByTestId('swarm-stage-browser-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    )

    const activeTab = screen.getByTestId('swarm-stage-artifact-tab')
    expect(activeTab).toHaveAttribute('data-artifact-id', 'web-1')
    expect(activeTab).toHaveTextContent('App Preview')

    const folderBtns = within(rail).getAllByTestId('swarm-stage-folder-toggle')
    const turnFolderBtn = folderBtns.find((btn) => btn.textContent?.includes('renders/turn'))!
    expect(turnFolderBtn).toHaveAttribute('aria-expanded', 'false')
    await user.click(turnFolderBtn)
    expect(turnFolderBtn).toHaveAttribute('aria-expanded', 'true')
    const turnItemsInitial = within(rail)
      .getAllByTestId('swarm-stage-browser-item')
      .filter((el) => el.dataset['artifactId']?.startsWith('render-'))
    expect(turnItemsInitial).toHaveLength(8)
    expect(turnItemsInitial[0]?.dataset['artifactId']).toBe('render-10')

    const moreBtn = within(rail).getByTestId('swarm-stage-folder-more')
    expect(moreBtn).toHaveTextContent('Show 2 more')
    await user.click(moreBtn)
    const turnItemsAll = within(rail)
      .getAllByTestId('swarm-stage-browser-item')
      .filter((el) => el.dataset['artifactId']?.startsWith('render-'))
    expect(turnItemsAll).toHaveLength(10)

    await user.click(within(rail).getByRole('button', { name: /Delivered \(2\)/ }))
    const deliveredRows = within(rail).getAllByTestId('swarm-stage-browser-item')
    expect(deliveredRows).toHaveLength(2)

    await user.click(within(rail).getByRole('button', { name: /All \(13\)/ }))
    await user.click(within(rail).getByRole('button', { name: '3D' }))
    expect(
      within(rail)
        .getAllByTestId('swarm-stage-browser-item')
        .map((el) => el.dataset['artifactId']),
    ).toEqual(['model-1'])

    await user.click(within(rail).getByRole('button', { name: 'All' }))
    const searchInput = within(rail).getByRole('searchbox', { name: 'Search artifacts' })
    await user.type(searchInput, '#21')
    expect(
      within(rail)
        .getAllByTestId('swarm-stage-browser-item')
        .map((el) => el.dataset['artifactId']),
    ).toEqual(['model-1'])

    await user.clear(searchInput)
    await user.type(searchInput, 'writer')
    expect(
      within(rail)
        .getAllByTestId('swarm-stage-browser-item')
        .map((el) => el.dataset['artifactId']),
    ).toEqual(['doc-1'])

    await user.clear(searchInput)
    await user.click(within(rail).getByRole('button', { name: 'Docs' }))
    await user.click(within(rail).getByTestId('swarm-stage-browser-item'))
    expect(screen.getByTestId('swarm-stage-counter')).toHaveTextContent('1 / 1')
    await user.click(within(rail).getByRole('button', { name: 'All' }))
    expect(screen.getByTestId('swarm-stage-counter')).toHaveTextContent('12 / 13')

    await user.click(screen.getByTestId('swarm-stage-next'))
    expect(screen.getByTestId('swarm-stage-counter')).toHaveTextContent('13 / 13')
    await user.click(screen.getByTestId('swarm-stage-next'))
    expect(screen.getByTestId('swarm-stage-counter')).toHaveTextContent('1 / 13')
    await user.click(screen.getByTestId('swarm-stage-prev'))
    expect(screen.getByTestId('swarm-stage-counter')).toHaveTextContent('13 / 13')

    await user.click(screen.getByTestId('swarm-stage-browser-toggle'))
    expect(screen.queryByTestId('swarm-stage-browser-rail')).toBeNull()
  })

  it('auto-collapses into a closeable narrow drawer with Esc dismissal, honors Reel handoff nonce, syncs sibling strip order and scrollIntoView, and passes axe-core', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const originalRO = globalThis.ResizeObserver
    const callbacks: Array<(width: number) => void> = []
    let paneWidth = 600
    globalThis.ResizeObserver = class MockResizeObserver {
      private readonly cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
        callbacks.push((width) => {
          paneWidth = width
          this.cb(
            [
              {
                contentRect: { width, height: 600 },
              } as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
          )
        })
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }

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

    const artifacts: StageArtifactView[] = [
      makeArtifact({
        id: 'sib-old',
        target: 'renders/turntable/01.png',
        title: '旧角度',
        explicit: false,
        seq: 1,
        updatedAt: '2026-12-18T10:01:00.000Z',
      }),
      makeArtifact({
        id: 'sib-new',
        target: 'renders/turntable/02.png',
        title: '超长中文渲染标题用于验证同目录胶片等高不撑开布局测试.png',
        explicit: false,
        seq: 2,
        updatedAt: '2026-12-18T10:05:00.000Z',
      }),
      makeArtifact({
        id: 'sib-exp',
        target: 'renders/turntable/03.png',
        title: 'Final Keyframe',
        explicit: true,
        seq: 3,
        updatedAt: '2026-12-18T10:02:00.000Z',
      }),
      makeArtifact({
        id: 'solo-doc',
        target: 'docs/notes.md',
        title: 'Solo Notes',
        kind: 'markdown',
        explicit: false,
        seq: 4,
        updatedAt: '2026-12-18T10:06:00.000Z',
      }),
      makeArtifact({
        id: 'extra-1',
        target: 'assets/e1.png',
        title: 'Extra 1',
        seq: 5,
        updatedAt: '2026-12-18T10:00:00.000Z',
      }),
      makeArtifact({
        id: 'extra-2',
        target: 'assets/e2.png',
        title: 'Extra 2',
        seq: 6,
        updatedAt: '2026-12-18T10:00:00.000Z',
      }),
    ]

    try {
      const { container } = render(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: base.snapshot,
            messages: base.messages,
            stage: { swarmId: base.snapshot.swarmId, head: 6, artifacts },
          })}
          initialTab="overview"
          t={createClientTranslator('zh')}
        />,
      )

      const tailTile = screen.getByTestId('swarm-reel-tail-tile')
      await user.click(tailTile)

      expect(screen.getByTestId('swarm-stage-browser-rail')).toBeInTheDocument()
      expect(screen.queryByTestId('swarm-stage-sibling-strip')).toBeNull()
      await expectNoA11yViolations(container)

      act(() => {
        for (const notify of callbacks) notify(520)
      })
      expect(paneWidth).toBe(520)
      const drawer = screen.getByTestId('swarm-stage-browser-rail')
      expect(drawer).toHaveAttribute('data-narrow', 'true')
      await expectNoA11yViolations(container)

      const outerEscape = vi.fn()
      window.addEventListener('keydown', outerEscape)
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.queryByTestId('swarm-stage-browser-rail')).toBeNull()
      expect(outerEscape).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(screen.getByTestId('swarm-stage-browser-toggle'))
      window.removeEventListener('keydown', outerEscape)

      await user.click(screen.getByTestId('swarm-stage-browser-toggle'))
      await user.click(screen.getByTestId('swarm-stage-browser-close'))
      expect(screen.queryByTestId('swarm-stage-browser-rail')).toBeNull()

      act(() => {
        for (const notify of callbacks) notify(960)
      })
      await user.click(screen.getByTestId('swarm-stage-browser-toggle'))
      const rail = screen.getByTestId('swarm-stage-browser-rail')
      const search = within(rail).getByRole('searchbox', { name: '搜索产物' })
      await user.type(search, 'renders/turntable')
      const railOrder = within(rail)
        .getAllByTestId('swarm-stage-browser-item')
        .map((el) => el.dataset['artifactId'])
      expect(railOrder).toEqual(['sib-exp', 'sib-new', 'sib-old'])

      await user.click(within(rail).getAllByTestId('swarm-stage-browser-item')[0]!)
      const strip = screen.getByTestId('swarm-stage-sibling-strip')
      const stripOrder = within(strip)
        .getAllByTestId('swarm-stage-sibling-item')
        .map((el) => el.dataset['artifactId'])
      expect(stripOrder).toEqual(railOrder)
      expect(scrollIntoViewMock).toHaveBeenCalled()

      scrollIntoViewMock.mockClear()
      await user.click(within(strip).getAllByTestId('swarm-stage-sibling-item')[1]!)
      expect(scrollIntoViewMock).toHaveBeenCalled()
      await expectNoA11yViolations(container)
    } finally {
      globalThis.ResizeObserver = originalRO
      if (scrollIntoViewDescriptor !== undefined) {
        Object.defineProperty(Element.prototype, 'scrollIntoView', scrollIntoViewDescriptor)
      } else {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
      }
    }
  })

  it('keeps compact PiP single-column with searchable directory-grouped switcher, layered Esc, and passes axe-core', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.updateStageRuntime(base.snapshot.swarmId, (cur) => ({ ...cur, open: true }))
    const artifacts: StageArtifactView[] = [
      makeArtifact({
        id: 'pip-img',
        target: 'renders/hero.png',
        title: 'Hero Shot',
        kind: 'image',
        explicit: true,
        seq: 1,
        updatedAt: '2026-12-18T10:01:00.000Z',
      }),
      makeArtifact({
        id: 'pip-img-2',
        target: 'renders/detail.png',
        title: 'Detail Shot',
        kind: 'image',
        explicit: false,
        seq: 2,
        updatedAt: '2026-12-18T10:02:00.000Z',
      }),
      makeArtifact({
        id: 'pip-3d',
        target: 'models/part.glb',
        title: 'Part Mesh',
        kind: 'model3d',
        member: 'sculptor',
        explicit: true,
        seq: 3,
        updatedAt: '2026-12-18T10:03:00.000Z',
      }),
    ]

    const { container } = render(
      <SwarmStagePipWindow
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 3, artifacts },
        })}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.queryByTestId('swarm-stage-browser-rail')).toBeNull()
    expect(screen.queryByTestId('swarm-stage-sibling-strip')).toBeNull()
    expect(screen.getByTestId('swarm-stage-pane')).toHaveAttribute('data-compact', 'true')

    const trigger = screen.getByTestId('swarm-stage-switcher-trigger')
    await user.click(trigger)
    const menu = screen.getByRole('dialog', { name: 'Quick switch staged artifact' })
    expect(menu).toHaveAttribute('data-testid', 'swarm-stage-switcher-menu')
    expect(within(menu).getAllByTestId('swarm-stage-switcher-item')).toHaveLength(3)
    expect(within(menu).getByText('renders')).toBeInTheDocument()
    expect(within(menu).getByText('models')).toBeInTheDocument()
    await expectNoA11yViolations(container)

    await user.click(within(menu).getByRole('button', { name: /Delivered \(2\)/ }))
    expect(within(menu).getAllByTestId('swarm-stage-switcher-item')).toHaveLength(2)

    await user.click(within(menu).getByRole('button', { name: '3D' }))
    expect(
      within(menu)
        .getAllByTestId('swarm-stage-switcher-item')
        .map((el) => el.dataset['artifactId']),
    ).toEqual(['pip-3d'])

    await user.click(within(menu).getByRole('button', { name: 'All' }))
    await user.click(within(menu).getByRole('button', { name: /All \(3\)/ }))
    const search = within(menu).getByRole('searchbox', { name: 'Search artifacts' })
    await user.type(search, 'detail')
    expect(
      within(menu)
        .getAllByTestId('swarm-stage-switcher-item')
        .map((el) => el.dataset['artifactId']),
    ).toEqual(['pip-img-2'])

    const outerEscape = vi.fn()
    window.addEventListener('keydown', outerEscape)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('swarm-stage-switcher-menu')).toBeNull()
    expect(outerEscape).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)
    window.removeEventListener('keydown', outerEscape)

    await user.click(trigger)
    const reopened = screen.getByTestId('swarm-stage-switcher-menu')
    const heroItem = within(reopened)
      .getAllByTestId('swarm-stage-switcher-item')
      .find((el) => el.dataset['artifactId'] === 'pip-img')!
    await user.click(heroItem)
    expect(screen.queryByTestId('swarm-stage-switcher-menu')).toBeNull()
    expect(
      screen
        .getAllByTestId('swarm-stage-artifact-tab')
        .find((el) => el.dataset['artifactId'] === 'pip-img'),
    ).toHaveAttribute('aria-selected', 'true')
    prefsStore.dispose()
  })

  it('resets Stage Browser filter, expanded folders, and pagination when switching snapshot.swarmId and preserves Rail toggle across tab switches', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const makeSwarmArtifacts = (prefix: string): StageArtifactView[] => [
      ...Array.from({ length: 10 }, (_, idx) =>
        makeArtifact({
          id: `${prefix}-r-${String(idx + 1)}`,
          target: `renders/turn/frame-${String(idx + 1).padStart(2, '0')}.png`,
          title: `${prefix} Frame ${String(idx + 1)}`,
          kind: 'image',
          explicit: idx === 9,
          seq: idx + 1,
          updatedAt: `2026-12-18T10:${String(10 + idx).padStart(2, '0')}:00.000Z`,
        }),
      ),
      makeArtifact({
        id: `${prefix}-doc`,
        target: 'docs/report.md',
        title: `${prefix} Report`,
        kind: 'markdown',
        explicit: true,
        seq: 11,
        updatedAt: '2026-12-18T10:30:00.000Z',
      }),
      makeArtifact({
        id: `${prefix}-model-1`,
        target: 'models/a.glb',
        title: `${prefix} Model A`,
        kind: 'model3d',
        explicit: false,
        seq: 12,
        updatedAt: '2026-12-18T10:31:00.000Z',
      }),
      makeArtifact({
        id: `${prefix}-model-2`,
        target: 'models/b.glb',
        title: `${prefix} Model B`,
        kind: 'model3d',
        explicit: false,
        seq: 13,
        updatedAt: '2026-12-18T10:32:00.000Z',
      }),
    ]

    const swarmASnapshot = { ...base.snapshot, swarmId: 'swarm-a' }
    const swarmBSnapshot = { ...base.snapshot, swarmId: 'swarm-b' }
    const swarmAArtifacts = makeSwarmArtifacts('Alpha')
    const swarmBArtifacts = makeSwarmArtifacts('Beta')

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: swarmASnapshot,
          messages: base.messages,
          stage: { swarmId: 'swarm-a', head: 13, artifacts: swarmAArtifacts },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )

    const railA = screen.getByTestId('swarm-stage-browser-rail')
    const turnFolderA = within(railA)
      .getAllByTestId('swarm-stage-folder-toggle')
      .find((btn) => btn.textContent?.includes('renders/turn'))!
    expect(turnFolderA).toHaveAttribute('aria-expanded', 'false')
    await user.click(turnFolderA)
    await user.click(within(railA).getByTestId('swarm-stage-folder-more'))
    expect(
      within(railA)
        .getAllByTestId('swarm-stage-browser-item')
        .filter((el) => el.dataset['artifactId']?.startsWith('Alpha-r-')),
    ).toHaveLength(10)

    await user.click(within(railA).getByRole('button', { name: /Delivered \(2\)/ }))
    await user.click(within(railA).getByRole('button', { name: 'Docs' }))
    const searchA = within(railA).getByRole('searchbox', { name: 'Search artifacts' })
    await user.type(searchA, 'Alpha')
    expect(within(railA).getAllByTestId('swarm-stage-browser-item')).toHaveLength(1)

    await user.click(screen.getByTestId('swarm-stage-browser-toggle'))
    expect(screen.queryByTestId('swarm-stage-browser-rail')).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await user.click(screen.getByRole('tab', { name: 'Stage' }))
    expect(screen.queryByTestId('swarm-stage-browser-rail')).toBeNull()
    expect(screen.getByTestId('swarm-stage-browser-toggle')).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: swarmBSnapshot,
          messages: base.messages,
          stage: { swarmId: 'swarm-b', head: 13, artifacts: swarmBArtifacts },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )

    const railB = screen.getByTestId('swarm-stage-browser-rail')
    expect(within(railB).getByRole('searchbox', { name: 'Search artifacts' })).toHaveValue('')
    expect(within(railB).getByRole('button', { name: /All \(13\)/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(railB).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const turnFolderB = within(railB)
      .getAllByTestId('swarm-stage-folder-toggle')
      .find((btn) => btn.textContent?.includes('renders/turn'))!
    expect(turnFolderB).toHaveAttribute('aria-expanded', 'false')
    await user.click(turnFolderB)
    expect(
      within(railB)
        .getAllByTestId('swarm-stage-browser-item')
        .filter((el) => el.dataset['artifactId']?.startsWith('Beta-r-')),
    ).toHaveLength(8)
    expect(within(railB).getByTestId('swarm-stage-folder-more')).toHaveTextContent('Show 2 more')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: swarmASnapshot,
          messages: base.messages,
          stage: { swarmId: 'swarm-a', head: 13, artifacts: swarmAArtifacts },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.queryByTestId('swarm-stage-browser-rail')).toBeNull()
    await user.click(screen.getByTestId('swarm-stage-browser-toggle'))
    const railARevisited = screen.getByTestId('swarm-stage-browser-rail')
    expect(within(railARevisited).getByRole('searchbox', { name: 'Search artifacts' })).toHaveValue(
      '',
    )
  })
})
