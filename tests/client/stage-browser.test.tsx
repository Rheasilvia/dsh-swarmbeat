import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StageArtifactView } from '@shared'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab, SwarmStagePipWindow } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { getArtifactButtons } from './helpers/stage-nav.ts'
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

  it('finds only the target artifact among two containers with identical button names', () => {
    render(<button type="button" aria-label="map.png" data-artifact-id="a" />)
    const { container } = render(<button type="button" aria-label="map.png" data-artifact-id="b" />)
    expect(getArtifactButtons(container).map((item) => item.dataset['artifactId'])).toEqual(['b'])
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

    fireEvent.error(screen.getByRole('img', { name: 'Hero Render' }))
    await waitFor(() => {
      const notice = screen.getByRole('alert')
      expect(notice).toHaveTextContent('Artifact file not found')
      expect(notice).toHaveTextContent('renders/hero.png')
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    expect(screen.queryByText('Missing')).toBeNull()
    const copyPathBtn = screen.getByRole('button', { name: 'Copy path' })
    expect(copyPathBtn).toBeInTheDocument()
    await user.click(copyPathBtn)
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
    fireEvent.error(screen.getByRole('img', { name: 'Gone Render' }))
    const gonePanel = screen.getByRole('region', { name: 'Gone Render' })
    const releasedNotice = await within(gonePanel).findByRole('status')
    expect(releasedNotice).toHaveTextContent('Workspace released')
    expect(releasedNotice).toHaveTextContent('renders/gone.png')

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
    expect(screen.queryByText('Missing')).toBeNull()
    expect(screen.getByRole('link', { name: 'Open' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cite' })).toBeInTheDocument()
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

    await user.click(screen.getByRole('button', { name: 'Live' }))
    expect(screen.getByRole('button', { name: 'Pinned' })).toHaveAttribute('aria-pressed', 'false')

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
    const railToggle = screen.getByRole('button', { name: 'Rail' })
    await user.click(railToggle)
    const rail = screen.getByRole('complementary', { name: 'Stage Browser' })
    const row1 = within(rail).getByRole('button', { name: /Frame A/ })
    expect(row1.dataset['unread']).toBe('true')

    await user.click(row1)
    expect(row1.dataset['unread']).toBe('false')
    await user.click(within(rail).getByRole('button', { name: /Frame B/ }))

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
    const row1Again = within(rail).getByRole('button', { name: /Frame A/ })
    expect(row1Again.dataset['unread']).toBe('false')
  })

  it.each([
    { count: 12, expanded: false },
    { count: 13, expanded: true },
  ])(
    'defaults the rail to expanded=$expanded for $count artifacts in a wide pane',
    ({ count, expanded }) => {
      const base = SWARM_SCENARIO_FIXTURES.default
      const { swarmId } = base.snapshot
      const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
      prefsStore.setSwarmStageHost(swarmId, 'board-tab')
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, 0, 960, 640),
      )
      const artifacts = Array.from({ length: count }, (_, i) =>
        makeArtifact({ id: `art-${String(i)}`, seq: i + 1 }),
      )
      try {
        render(
          <SwarmBoardTab
            syncState={createStaticBoardSyncState({
              ...base,
              stage: { swarmId, head: count, artifacts },
            })}
            initialTab="stage"
            t={createClientTranslator('en')}
            prefsStore={prefsStore}
          />,
        )
        expect(screen.getByRole('button', { name: 'Rail' })).toHaveAttribute(
          'aria-expanded',
          String(expanded),
        )
        expect(screen.queryAllByRole('complementary', { name: 'Stage Browser' })).toHaveLength(
          expanded ? 1 : 0,
        )
      } finally {
        vi.unstubAllGlobals()
        prefsStore.dispose()
      }
    },
  )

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
    const rail = screen.getByRole('complementary', { name: 'Stage Browser' })
    expect(rail).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rail' })).toHaveAttribute('aria-expanded', 'true')

    const stagePanel = screen.getByRole('region', { name: 'App Preview' })
    const activeTitle = document.getElementById(stagePanel.getAttribute('aria-labelledby') ?? '')!
    expect(activeTitle).toHaveAttribute('data-artifact-id', 'web-1')
    expect(activeTitle).toHaveTextContent('App Preview')

    const turnFolderBtn = within(rail).getByRole('button', { name: /renders\/turn/ })
    expect(turnFolderBtn).toHaveAttribute('aria-expanded', 'false')
    await user.click(turnFolderBtn)
    expect(turnFolderBtn).toHaveAttribute('aria-expanded', 'true')
    const turnItemsInitial = getArtifactButtons(rail).filter((el) =>
      el.dataset['artifactId']?.startsWith('render-'),
    )
    expect(turnItemsInitial).toHaveLength(8)
    expect(turnItemsInitial[0]?.dataset['artifactId']).toBe('render-10')

    const moreBtn = within(rail).getByRole('button', { name: 'Show 2 more' })
    expect(moreBtn).toHaveTextContent('Show 2 more')
    await user.click(moreBtn)
    const turnItemsAll = getArtifactButtons(rail).filter((el) =>
      el.dataset['artifactId']?.startsWith('render-'),
    )
    expect(turnItemsAll).toHaveLength(10)

    await user.click(within(rail).getByRole('button', { name: /Delivered \(2\)/ }))
    const deliveredRows = getArtifactButtons(rail)
    expect(deliveredRows).toHaveLength(2)

    await user.click(within(rail).getByRole('button', { name: /All \(13\)/ }))
    await user.click(within(rail).getByRole('button', { name: '3D' }))
    expect(getArtifactButtons(rail).map((el) => el.dataset['artifactId'])).toEqual(['model-1'])

    await user.click(within(rail).getByRole('button', { name: 'All' }))
    const searchInput = within(rail).getByRole('searchbox', { name: 'Search artifacts' })
    await user.type(searchInput, '#21')
    expect(getArtifactButtons(rail).map((el) => el.dataset['artifactId'])).toEqual(['model-1'])

    await user.clear(searchInput)
    await user.type(searchInput, 'writer')
    expect(getArtifactButtons(rail).map((el) => el.dataset['artifactId'])).toEqual(['doc-1'])

    await user.clear(searchInput)
    await user.click(within(rail).getByRole('button', { name: 'Docs' }))
    await user.click(within(rail).getByRole('button', { name: /Final Report/ }))
    expect(screen.getByText('1 / 1')).toBeInTheDocument()
    await user.click(within(rail).getByRole('button', { name: 'All' }))
    expect(screen.getByText('12 / 13')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Next artifact' }))
    expect(screen.getByText('13 / 13')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Next artifact' }))
    expect(screen.getByText('1 / 13')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Previous artifact' }))
    expect(screen.getByText('13 / 13')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Rail' }))
    expect(screen.queryByRole('complementary', { name: 'Stage Browser' })).toBeNull()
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

      const tailTile = within(screen.getByRole('region', { name: '交付预览卷' })).getByRole(
        'button',
        { name: /打开舞台/ },
      )
      await user.click(tailTile)

      expect(screen.getByRole('complementary', { name: '产物浏览器' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '向左滚动同目录' })).toBeNull()
      await expectNoA11yViolations(container)

      act(() => {
        for (const notify of callbacks) notify(520)
      })
      expect(paneWidth).toBe(520)
      const drawer = screen.getByRole('complementary', { name: '产物浏览器' })
      expect(drawer).toHaveAttribute('data-narrow', 'true')
      await expectNoA11yViolations(container)

      const outerEscape = vi.fn()
      window.addEventListener('keydown', outerEscape)
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('complementary', { name: '产物浏览器' })).toBeNull()
      expect(outerEscape).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '目录' }))
      window.removeEventListener('keydown', outerEscape)

      await user.click(screen.getByRole('button', { name: '目录' }))
      await user.click(screen.getByRole('button', { name: '关闭产物浏览器' }))
      expect(screen.queryByRole('complementary', { name: '产物浏览器' })).toBeNull()

      act(() => {
        for (const notify of callbacks) notify(960)
      })
      await user.click(screen.getByRole('button', { name: '目录' }))
      const rail = screen.getByRole('complementary', { name: '产物浏览器' })
      const search = within(rail).getByRole('searchbox', { name: '搜索产物' })
      await user.type(search, 'renders/turntable')
      const railOrder = getArtifactButtons(rail).map((el) => el.dataset['artifactId'])
      expect(railOrder).toEqual(['sib-exp', 'sib-new', 'sib-old'])

      await user.click(getArtifactButtons(rail)[0]!)
      const strip = screen.getByRole('region', { name: 'renders/turntable' })
      const stripOrder = getArtifactButtons(strip).map((el) => el.dataset['artifactId'])
      expect(stripOrder).toEqual(railOrder)
      expect(scrollIntoViewMock).toHaveBeenCalled()

      scrollIntoViewMock.mockClear()
      await user.click(getArtifactButtons(strip)[1]!)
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

    expect(screen.queryByRole('complementary', { name: 'Stage Browser' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Scroll siblings left' })).toBeNull()
    expect(container.querySelector('[data-stage-host="pane"]')).toHaveAttribute(
      'data-compact',
      'true',
    )

    const trigger = screen.getByRole('button', { name: 'Quick switch staged artifact' })
    await user.click(trigger)
    const menu = screen.getByRole('dialog', { name: 'Quick switch staged artifact' })
    expect(getArtifactButtons(menu)).toHaveLength(3)
    expect(within(menu).getByText('renders')).toBeInTheDocument()
    expect(within(menu).getByText('models')).toBeInTheDocument()
    await expectNoA11yViolations(container)

    await user.click(within(menu).getByRole('button', { name: /Delivered \(2\)/ }))
    expect(getArtifactButtons(menu)).toHaveLength(2)

    await user.click(within(menu).getByRole('button', { name: '3D' }))
    expect(getArtifactButtons(menu).map((el) => el.dataset['artifactId'])).toEqual(['pip-3d'])

    await user.click(within(menu).getByRole('button', { name: 'All' }))
    await user.click(within(menu).getByRole('button', { name: /All \(3\)/ }))
    const search = within(menu).getByRole('searchbox', { name: 'Search artifacts' })
    await user.type(search, 'detail')
    expect(getArtifactButtons(menu).map((el) => el.dataset['artifactId'])).toEqual(['pip-img-2'])

    const outerEscape = vi.fn()
    window.addEventListener('keydown', outerEscape)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Quick switch staged artifact' })).toBeNull()
    expect(outerEscape).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)
    window.removeEventListener('keydown', outerEscape)

    await user.click(trigger)
    const reopened = screen.getByRole('dialog', { name: 'Quick switch staged artifact' })
    const heroItem = getArtifactButtons(reopened).find(
      (el) => el.dataset['artifactId'] === 'pip-img',
    )!
    await user.click(heroItem)
    expect(screen.queryByRole('dialog', { name: 'Quick switch staged artifact' })).toBeNull()
    const stageTabs = screen.getByRole('tablist', { name: 'Staged artifacts' })
    expect(within(stageTabs).getByRole('tab', { name: /Hero Shot/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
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

    const railA = screen.getByRole('complementary', { name: 'Stage Browser' })
    const turnFolderA = within(railA).getByRole('button', { name: /renders\/turn/ })
    expect(turnFolderA).toHaveAttribute('aria-expanded', 'false')
    await user.click(turnFolderA)
    await user.click(within(railA).getByRole('button', { name: 'Show 2 more' }))
    expect(
      getArtifactButtons(railA).filter((el) => el.dataset['artifactId']?.startsWith('Alpha-r-')),
    ).toHaveLength(10)

    await user.click(within(railA).getByRole('button', { name: /Delivered \(2\)/ }))
    await user.click(within(railA).getByRole('button', { name: 'Docs' }))
    const searchA = within(railA).getByRole('searchbox', { name: 'Search artifacts' })
    await user.type(searchA, 'Alpha')
    expect(getArtifactButtons(railA)).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Rail' }))
    expect(screen.queryByRole('complementary', { name: 'Stage Browser' })).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await user.click(screen.getByRole('tab', { name: 'Stage' }))
    expect(screen.queryByRole('complementary', { name: 'Stage Browser' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Rail' })).toHaveAttribute('aria-expanded', 'false')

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

    const railB = screen.getByRole('complementary', { name: 'Stage Browser' })
    expect(within(railB).getByRole('searchbox', { name: 'Search artifacts' })).toHaveValue('')
    expect(within(railB).getByRole('button', { name: /All \(13\)/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(railB).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const turnFolderB = within(railB).getByRole('button', { name: /renders\/turn/ })
    expect(turnFolderB).toHaveAttribute('aria-expanded', 'false')
    await user.click(turnFolderB)
    expect(
      getArtifactButtons(railB).filter((el) => el.dataset['artifactId']?.startsWith('Beta-r-')),
    ).toHaveLength(8)
    expect(within(railB).getByRole('button', { name: 'Show 2 more' })).toBeInTheDocument()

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

    expect(screen.queryByRole('complementary', { name: 'Stage Browser' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Rail' }))
    const railARevisited = screen.getByRole('complementary', { name: 'Stage Browser' })
    expect(within(railARevisited).getByRole('searchbox', { name: 'Search artifacts' })).toHaveValue(
      '',
    )
  })

  it('filters code and diff artifacts under the bilingual Code group and previews bounded ranges in Board Stage and compact PiP', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const artifacts: StageArtifactView[] = [
      makeArtifact({
        id: 'code-ts',
        target: 'src/server.ts',
        title: 'server.ts',
        kind: 'code',
        explicit: true,
        seq: 1,
        updatedAt: '2026-12-18T10:01:00.000Z',
      }),
      makeArtifact({
        id: 'code-diff',
        target: 'patches/fix.diff',
        title: 'fix.diff',
        kind: 'code',
        explicit: true,
        seq: 2,
        updatedAt: '2026-12-18T10:02:00.000Z',
      }),
      makeArtifact({
        id: 'code-empty',
        target: 'patches/empty.patch',
        title: 'empty.patch',
        kind: 'code',
        explicit: true,
        seq: 3,
        updatedAt: '2026-12-18T10:03:00.000Z',
      }),
      makeArtifact({
        id: 'doc-md',
        target: 'docs/spec.md',
        title: 'Spec Doc',
        kind: 'markdown',
        explicit: true,
        seq: 4,
        updatedAt: '2026-12-18T10:04:00.000Z',
      }),
      makeArtifact({
        id: 'web-html',
        target: 'preview/app.html',
        title: 'App Preview',
        kind: 'html',
        explicit: true,
        seq: 5,
        updatedAt: '2026-12-18T10:05:00.000Z',
      }),
    ]

    const seenRanges: string[] = []
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const headers = new Headers(init?.headers)
      const range = headers.get('range')
      if (range !== null) seenRanges.push(range)
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('artifactId=code-ts')) {
        return new Response('export const add = (a: number, b: number) => a + b\n', {
          status: 206,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Range': 'bytes 0-524287/900000',
          },
        })
      }
      if (url.includes('artifactId=code-diff')) {
        return new Response('--- a/src/server.ts\n+++ b/src/server.ts\n@@ -1 +1 @@\n-old\n+new\n', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
      }
      if (url.includes('artifactId=code-empty')) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': 'bytes */0' },
        })
      }
      if (url.includes('artifactId=doc-md')) {
        return new Response('# Spec\n', {
          status: 200,
          headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
        })
      }
      if (url.includes('artifactId=web-html')) {
        return new Response('<html><body>ok</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      }
      return new Response(null, { status: 404 })
    })

    const syncState = createStaticBoardSyncState({
      snapshot: base.snapshot,
      messages: base.messages,
      stage: { swarmId: base.snapshot.swarmId, head: 5, artifacts },
    })

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={syncState}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Rail' }))
    const rail = screen.getByRole('complementary', { name: 'Stage Browser' })

    const codeFilterBtn = within(rail).getByRole('button', { name: 'Code' })
    await user.click(codeFilterBtn)
    expect(codeFilterBtn).toHaveAttribute('aria-pressed', 'true')

    const srcFolderBtn = within(rail).getByRole('button', { name: /^src\d+$/ })
    if (srcFolderBtn.getAttribute('aria-expanded') === 'false') {
      await user.click(srcFolderBtn)
    }
    const patchesFolderBtn = within(rail).getByRole('button', { name: /^patches\d+$/ })
    if (patchesFolderBtn.getAttribute('aria-expanded') === 'false') {
      await user.click(patchesFolderBtn)
    }
    expect(getArtifactButtons(rail).map((el) => el.dataset['artifactId'])).toEqual([
      'code-empty',
      'code-diff',
      'code-ts',
    ])

    await user.click(within(rail).getByRole('button', { name: 'Docs' }))
    expect(getArtifactButtons(rail).map((el) => el.dataset['artifactId'])).toEqual(['doc-md'])

    await user.click(within(rail).getByRole('button', { name: 'Code' }))
    const tsRow = getArtifactButtons(rail).find((el) => el.dataset['artifactId'] === 'code-ts')!
    const diffRow = getArtifactButtons(rail).find((el) => el.dataset['artifactId'] === 'code-diff')!
    const tsIconMarkup = tsRow.querySelector('svg')?.innerHTML ?? ''
    const diffIconMarkup = diffRow.querySelector('svg')?.innerHTML ?? ''
    expect(tsIconMarkup.length).toBeGreaterThan(0)
    expect(diffIconMarkup.length).toBeGreaterThan(0)
    expect(tsIconMarkup).not.toBe(diffIconMarkup)

    await user.click(tsRow)
    const tsPanel = screen.getByRole('region', { name: 'server.ts' })
    expect(
      await within(tsPanel).findByText(/export const add = \(a: number, b: number\) => a \+ b/),
    ).toBeInTheDocument()
    expect(within(tsPanel).queryByRole('table')).toBeNull()
    expect(within(tsPanel).getByText(/File is large/)).toBeInTheDocument()
    expect(seenRanges).toContain('bytes=0-524287')
    expect(screen.getByText('Artifact · code')).toBeInTheDocument()

    const emptyRow = getArtifactButtons(rail).find(
      (el) => el.dataset['artifactId'] === 'code-empty',
    )!
    await user.click(emptyRow)
    const emptyPanel = screen.getByRole('region', { name: 'empty.patch' })
    await waitFor(() => {
      expect(within(emptyPanel).queryByRole('alert')).toBeNull()
      expect(within(emptyPanel).queryByText(/Loading/)).toBeNull()
    })

    await user.click(within(rail).getByRole('button', { name: 'All' }))
    const previewFolder = within(rail).getByRole('button', { name: /^preview\d+$/ })
    if (previewFolder.getAttribute('aria-expanded') === 'false') {
      await user.click(previewFolder)
    }
    const htmlRow = getArtifactButtons(rail).find((el) => el.dataset['artifactId'] === 'web-html')!
    const htmlIconMarkup = htmlRow.querySelector('svg')?.innerHTML ?? ''
    expect(tsIconMarkup).not.toBe(htmlIconMarkup)
    expect(diffIconMarkup).not.toBe(htmlIconMarkup)
    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={syncState}
        initialTab="stage"
        t={createClientTranslator('zh')}
        fetchImpl={fetchMock}
      />,
    )
    const zhRail = screen.getByRole('complementary', { name: '产物浏览器' })
    const zhCodeBtn = within(zhRail).getByRole('button', { name: '代码' })
    await user.click(zhCodeBtn)
    expect(zhCodeBtn).toHaveAttribute('aria-pressed', 'true')
    expect(getArtifactButtons(zhRail).map((el) => el.dataset['artifactId'])).toEqual([
      'code-empty',
      'code-diff',
      'code-ts',
    ])
    await expectNoA11yViolations(container)

    cleanup()

    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.updateStageRuntime(base.snapshot.swarmId, (cur) => ({ ...cur, open: true }))
    try {
      const pip = render(
        <SwarmStagePipWindow
          syncState={syncState}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
          fetchImpl={fetchMock}
        />,
      )
      await user.click(screen.getByRole('button', { name: 'Quick switch staged artifact' }))
      const switcher = screen.getByRole('dialog', { name: 'Quick switch staged artifact' })
      await user.click(within(switcher).getByRole('button', { name: 'Code' }))
      expect(getArtifactButtons(switcher).map((el) => el.dataset['artifactId'])).toEqual([
        'code-empty',
        'code-diff',
        'code-ts',
      ])
      const pipDiffBtn = getArtifactButtons(switcher).find(
        (el) => el.dataset['artifactId'] === 'code-diff',
      )!
      await user.click(pipDiffBtn)
      expect(await screen.findByText(/--- a\/src\/server\.ts/)).toBeInTheDocument()
      await expectNoA11yViolations(pip.container)

      pip.rerender(
        <SwarmStagePipWindow
          syncState={syncState}
          prefsStore={prefsStore}
          t={createClientTranslator('zh')}
          fetchImpl={fetchMock}
        />,
      )
      await user.click(screen.getByRole('button', { name: '快速切换舞台产物' }))
      const zhSwitcher = screen.getByRole('dialog', { name: '快速切换舞台产物' })
      await user.click(within(zhSwitcher).getByRole('button', { name: '代码' }))
      expect(getArtifactButtons(zhSwitcher).map((el) => el.dataset['artifactId'])).toEqual([
        'code-empty',
        'code-diff',
        'code-ts',
      ])
    } finally {
      prefsStore.dispose()
    }
  })
})
