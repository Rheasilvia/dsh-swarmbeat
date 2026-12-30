import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  UI_PREFS_STORAGE_KEY,
  createMemoryStorageAdapter,
  createUiPreferencesStore,
} from '@client/prefs'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { SwarmPlaygroundWorkbench } from '@playground/SwarmPlaygroundWorkbench'
import {
  PLAYGROUND_PREFS_STORAGE_KEY,
  createPlaygroundPreferencesStore,
  resolvePlaygroundTheme,
  usePlaygroundPreferences,
  type PlaygroundPreferencesStore,
} from '@playground/preferences'
import { applyMockSettingsMutation, createMockSettingsFormState } from '@playground/settings-mock'
import { buildPreviewSessionUsage, createPlaygroundStageFetch } from '@playground/preview-state'
import { resolveAtelierMockAsset } from '@playground/atelier-assets'
import { expectNoA11yViolations } from '../client/helpers/a11y-helper.ts'

function PlaygroundPrefsHarness({ store }: { readonly store: PlaygroundPreferencesStore }) {
  const prefs = usePlaygroundPreferences(store)
  return (
    <output>{`${prefs.locale}:${prefs.scenario}:${prefs.syncMode}:${String(prefs.theme)}`}</output>
  )
}

function getWaitingTailStatus(): HTMLElement {
  const match = screen
    .getAllByRole('status')
    .find((node) => node.textContent?.startsWith('Workers running:'))
  if (match === undefined) {
    throw new Error('Expected waiting tail status element')
  }
  return match
}

function getOverviewSummaryCard(tabName: 'Overview' | '概览' = 'Overview'): HTMLElement {
  const panel = screen.getByRole('tabpanel', { name: tabName })
  const card = within(panel).getAllByRole('article')[0]
  if (card === undefined) {
    throw new Error(`Expected overview summary card inside ${tabName} tabpanel`)
  }
  return card
}

function getArtifactButtons(container: HTMLElement): HTMLElement[] {
  return within(container)
    .getAllByRole('button')
    .filter((button) => button.hasAttribute('data-artifact-id'))
}

function getSettingsControls() {
  const settingsRegion = screen.getByRole('region', { name: 'Settings Popover' })
  return {
    presetSelect: screen.getByRole('combobox', { name: 'Settings State' }),
    snapshotReadout: within(settingsRegion).getByRole('status'),
  }
}

describe('SwarmPlaygroundWorkbench and playground preferences', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('simulates sync mode error and retry recovery', async () => {
    const user = userEvent.setup()
    render(<SwarmPlaygroundWorkbench initialLocale="en" />)
    expect(screen.getByRole('button', { name: '/swarmit' })).toBeInTheDocument()
    const waitingTail = getWaitingTailStatus()
    expect(waitingTail).toBeVisible()
    const waitingElapsed = within(waitingTail).getByText(/^\d+s$/)
    expect(waitingElapsed).toBeVisible()
    expect(waitingElapsed).toHaveAttribute('aria-hidden', 'true')
    const syncSelect = screen.getByRole('combobox', { name: 'Sync State' })
    await user.selectOptions(syncSelect, 'error')
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to sync swarm board')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('switches across all 4 Playground scenarios and locales', async () => {
    const user = userEvent.setup()
    render(<SwarmPlaygroundWorkbench initialLocale="en" />)

    await user.click(screen.getByRole('button', { name: /Fork/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.fork.snapshot.title, level: 2 }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Quota/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.quota.snapshot.title, level: 2 }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Stall/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.stall.snapshot.title, level: 2 }),
    ).toBeInTheDocument()
    const stallWaitingTail = getWaitingTailStatus()
    expect(stallWaitingTail).toBeVisible()
    expect(stallWaitingTail).toHaveTextContent('Workers running: @stuck…')
    expect(within(stallWaitingTail).getByText(/^\d+s$/)).toHaveAttribute('aria-hidden', 'true')

    await user.click(screen.getByRole('button', { name: /Plan C/i }))
    expect(
      screen.getByRole('heading', {
        name: SWARM_SCENARIO_FIXTURES['plan-c'].snapshot.title,
        level: 2,
      }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Stall alert/ })).toBeVisible()
    expect(await screen.findByRole('region', { name: 'Host-tracked tasks' })).toHaveTextContent(
      '37.5%',
    )

    cleanup()
    const storage = createMemoryStorageAdapter()
    const pgPrefsStore = createPlaygroundPreferencesStore({ storage })
    const uiPrefsStore = createUiPreferencesStore({ storage })
    const renderedWorkbench = render(
      <SwarmPlaygroundWorkbench playgroundPrefsStore={pgPrefsStore} uiPrefsStore={uiPrefsStore} />,
    )
    expect(document.documentElement.lang).toBe('zh')
    await expectNoA11yViolations(renderedWorkbench.container)

    const workbench = renderedWorkbench.container.firstElementChild
    expect(workbench).not.toBeNull()
    const shellChildren = workbench!.querySelectorAll(
      ':scope > header, :scope > div, :scope > div > div',
    )
    expect(shellChildren.length).toBeGreaterThan(0)
    for (const el of shellChildren) {
      expect(el.getAttribute('style')).toBeNull()
    }

    await user.click(screen.getByRole('button', { name: 'EN' }))
    expect(document.documentElement.lang).toBe('en')
    await user.click(screen.getByRole('button', { name: /Quota/i }))
    expect(pgPrefsStore.getSnapshot().locale).toBe('en')
    expect(pgPrefsStore.getSnapshot().scenario).toBe('quota')

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    expect(
      uiPrefsStore.getSnapshot().swarms[SWARM_SCENARIO_FIXTURES.quota.snapshot.swarmId]?.activeTab,
    ).toBe('members')
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeTruthy()
    pgPrefsStore.dispose()
    uiPrefsStore.dispose()

    cleanup()
    render(
      <StrictMode>
        <SwarmPlaygroundWorkbench initialLocale="en" />
      </StrictMode>,
    )
    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(document.documentElement.lang).toBe('zh')
    await user.click(screen.getByRole('button', { name: /Fork/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.fork.snapshot.title, level: 2 }),
    ).toBeInTheDocument()
  })

  it('isolates playground preferences and falls back to prefers-color-scheme when theme is null', () => {
    const fakeWinDark = {
      matchMedia: (query: string) => ({ matches: query.includes('dark') }),
    } as unknown as Window
    const fakeWinLight = {
      matchMedia: () => ({ matches: false }),
    } as unknown as Window

    expect(resolvePlaygroundTheme(null, fakeWinDark)).toBe('dark')
    expect(resolvePlaygroundTheme(null, fakeWinLight)).toBe('light')
    expect(resolvePlaygroundTheme('light', fakeWinDark)).toBe('light')

    const storage = createMemoryStorageAdapter()
    const pgStore = createPlaygroundPreferencesStore({ storage })
    render(<PlaygroundPrefsHarness store={pgStore} />)
    expect(screen.getByRole('status')).toHaveTextContent('zh:default:ready:null')

    act(() => {
      pgStore.update((prev) => ({
        ...prev,
        locale: 'en',
        scenario: 'fork',
        theme: 'dark',
        boardTab: 'graph',
      }))
    })

    expect(screen.getByRole('status')).toHaveTextContent('en:fork:ready:dark')
    const rawSaved = storage.getItem(PLAYGROUND_PREFS_STORAGE_KEY)
    expect(rawSaved).toContain('"boardTab":"graph"')
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull()
    pgStore.dispose()
  })

  it('saves and resets settings and disables edits in read-only and unavailable previews', async () => {
    const user = userEvent.setup()
    const rendered = render(<SwarmPlaygroundWorkbench initialLocale="en" theme="light" />)

    const toggleButton = screen.getByRole('button', { name: 'Open Settings Popover' })
    const { presetSelect, snapshotReadout } = getSettingsControls()
    expect(snapshotReadout).toHaveTextContent('rev 1')
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(toggleButton)
    const dialog = screen.getByRole('dialog', { name: 'SwarmBeat Settings' })
    expect(dialog).toBeInTheDocument()
    expect(toggleButton).toHaveAttribute('aria-expanded', 'true')
    await expectNoA11yViolations(rendered.container)

    await user.click(screen.getByRole('button', { name: 'Close Settings Popover' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Open Settings Popover' }))
    const workersInput = screen.getByRole('spinbutton', { name: 'Max live workers' })
    await user.clear(workersInput)
    await user.type(workersInput, '12')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(snapshotReadout).toHaveTextContent('rev 2')
    expect(snapshotReadout).toHaveTextContent('maxLiveWorkers=12')
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Open Settings Popover' }),
    )

    await user.selectOptions(presetSelect, 'read-only')
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Open Settings Popover' }))
    expect(screen.getByText('Settings are read-only in this session.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Enable SwarmBeat' })).toBeDisabled()

    await user.selectOptions(presetSelect, 'unavailable')
    expect(screen.getByRole('dialog', { name: 'SwarmBeat Settings' })).toBeInTheDocument()
    expect(screen.getByText('Settings editor is unavailable on this host.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.selectOptions(presetSelect, 'reset-to-base')
    await user.click(screen.getByRole('button', { name: 'Open Settings Popover' }))
    expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(12)
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(8)
    expect(snapshotReadout).toHaveTextContent('rev 1')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(snapshotReadout).toHaveTextContent('rev 2')
    expect(snapshotReadout).toHaveTextContent('maxLiveWorkers=8')
    expect(snapshotReadout).toHaveTextContent('overrides=none')
  })

  it('previews settings save refusals and model catalog recovery across languages and themes', async () => {
    const user = userEvent.setup()
    let theme: 'light' | 'dark' = 'light'
    const onToggleTheme = () => {
      theme = theme === 'light' ? 'dark' : 'light'
    }
    const rendered = render(
      <SwarmPlaygroundWorkbench initialLocale="en" theme={theme} onToggleTheme={onToggleTheme} />,
    )
    const { presetSelect, snapshotReadout } = getSettingsControls()

    await user.selectOptions(presetSelect, 'save-refusal')
    await user.click(screen.getByRole('button', { name: 'Open Settings Popover' }))
    const refusalWorkersInput = screen.getByRole('spinbutton', { name: 'Max live workers' })
    await user.clear(refusalWorkersInput)
    await user.type(refusalWorkersInput, '16')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('dialog', { name: 'SwarmBeat Settings' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Unable to save settings (overridden by CLI --patch or modified concurrently).',
    )
    expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(6)
    await expectNoA11yViolations(rendered.container)

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(screen.getByRole('button', { name: '中文' }))
    await user.click(screen.getByRole('button', { name: '深色主题' }))
    expect(theme).toBe('dark')
    rendered.rerender(
      <SwarmPlaygroundWorkbench initialLocale="en" theme={theme} onToggleTheme={onToggleTheme} />,
    )
    await user.click(screen.getByRole('button', { name: '打开设置浮层' }))
    expect(screen.getByRole('dialog', { name: 'SwarmBeat 设置' })).toBeInTheDocument()
    const zhWorkersInput = screen.getByRole('spinbutton', { name: '最大并行工作者数' })
    await user.clear(zhWorkersInput)
    await user.type(zhWorkersInput, '10')
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(screen.getByRole('alert')).toHaveTextContent(
      '无法保存设置（可能被命令行 --patch 覆盖或已被并发修改）。',
    )
    await expectNoA11yViolations(rendered.container)

    await user.selectOptions(presetSelect, 'catalog-partial')
    expect(screen.getByText('部分提供方不可用：offline-provider')).toBeInTheDocument()
    expect(screen.getByText('已保存模型不可用：offline-provider/retired-model')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'EN' }))
    await user.click(screen.getByRole('button', { name: 'Open Settings Popover' }))
    expect(screen.getByText('Unavailable providers: offline-provider')).toBeInTheDocument()
    expect(
      screen.getByText('Saved model unavailable: offline-provider/retired-model'),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.queryByText('Unavailable providers: offline-provider')).toBeNull()
    expect(
      screen.getByText('Saved model unavailable: offline-provider/retired-model'),
    ).toBeInTheDocument()
    expect(snapshotReadout).toHaveTextContent('rev 2')

    await user.selectOptions(presetSelect, 'writable')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Executor model' }), [
      JSON.stringify(['prov-a', 'shared/alpha']),
    ])
    await user.click(screen.getByRole('button', { name: 'Save Executor' }))
    expect(screen.getByRole('dialog', { name: 'SwarmBeat Settings' })).toBeInTheDocument()
    expect(snapshotReadout).toHaveTextContent('rev 1')
    expect(snapshotReadout).toHaveTextContent('executor=prov-a/shared/alpha')
    expect(snapshotReadout).toHaveTextContent('executorRev=2')
  })

  it('rejects non-integer, out-of-range, and invalid enum ops in Playground mock settings mutations while accepting inclusive bounds', () => {
    const initial = createMockSettingsFormState('writable')

    for (const badOp of [
      { op: 'set', path: ['maxLiveWorkers'], value: 0 },
      { op: 'set', path: ['maxLiveWorkers'], value: 33 },
      { op: 'set', path: ['maxLiveWorkers'], value: 3.5 },
      { op: 'set', path: ['defaultWorkspaceMode'], value: 'invalid' },
      { op: 'set', path: ['variant'], value: 'unknown' },
    ] as const) {
      const result = applyMockSettingsMutation(initial, [badOp], initial.snapshot.revision)
      expect(result.accepted).toBe(false)
      expect(result.nextState).toBe(initial)
    }

    const minAccepted = applyMockSettingsMutation(
      initial,
      [{ op: 'set', path: ['maxLiveWorkers'], value: 1 }],
      initial.snapshot.revision,
    )
    expect(minAccepted.accepted).toBe(true)
    expect(minAccepted.nextState.snapshot.value?.maxLiveWorkers).toBe(1)
    expect(minAccepted.nextState.snapshot.revision).toBe(2)

    const maxAccepted = applyMockSettingsMutation(
      minAccepted.nextState,
      [{ op: 'set', path: ['maxLiveWorkers'], value: 32 }],
      minAccepted.nextState.snapshot.revision,
    )
    expect(maxAccepted.accepted).toBe(true)
    expect(maxAccepted.nextState.snapshot.value?.maxLiveWorkers).toBe(32)
    expect(maxAccepted.nextState.snapshot.revision).toBe(3)
  })

  it('renders Overview token usage across Playground scenarios, sync modes, and EN/ZH locales', async () => {
    const user = userEvent.setup()
    const rendered = render(<SwarmPlaygroundWorkbench initialLocale="en" />)

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const overallDefaultCard = getOverviewSummaryCard()
    const overallDefaultTrigger = within(overallDefaultCard).getByRole('button', {
      name: '197K tokens · 91% cache',
    })
    expect(overallDefaultTrigger).toBeInTheDocument()
    const defaultWsCards = within(screen.getByRole('region', { name: 'Workstreams' })).getAllByRole(
      'article',
    )
    expect(defaultWsCards).toHaveLength(2)
    expect(defaultWsCards[0]).toHaveTextContent('33.2K tokens · 83% cache')
    expect(defaultWsCards[1]).toHaveTextContent('112K tokens · 99.96% cache')

    await user.hover(overallDefaultTrigger)
    const overallTooltip = screen.getByRole('tooltip', { name: 'Token usage breakdown' })
    expect(overallTooltip).toHaveTextContent('Coordinator')
    expect(overallTooltip).toHaveTextContent('25,800')
    expect(overallTooltip).toHaveTextContent('Workers')
    expect(overallTooltip).toHaveTextContent('161,600')
    expect(overallTooltip).toHaveTextContent('Auxiliary')
    expect(overallTooltip).toHaveTextContent('9,300')
    await expectNoA11yViolations(rendered.container)

    await user.click(screen.getByRole('button', { name: /Fork/i }))
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const forkWsCards = within(screen.getByRole('region', { name: 'Workstreams' })).getAllByRole(
      'article',
    )
    expect(forkWsCards).toHaveLength(2)
    expect(forkWsCards[0]).toHaveTextContent('16.2K tokens · 94% cache')
    expect(forkWsCards[1]).toHaveTextContent('0 tokens · —')

    await user.click(screen.getByRole('button', { name: /Quota/i }))
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const overallQuotaCard = getOverviewSummaryCard()
    expect(overallQuotaCard).toHaveTextContent('8.8K tokens · 83% cache')
    expect(overallQuotaCard).toHaveTextContent('Partial')
    const quotaWsCards = within(screen.getByRole('region', { name: 'Workstreams' })).getAllByRole(
      'article',
    )
    expect(quotaWsCards).toHaveLength(1)
    const quotaUnavailableBtn = within(quotaWsCards[0]!).getByRole('button', {
      name: 'Token usage unavailable: Token usage requires session migration.',
    })
    expect(quotaUnavailableBtn).toHaveTextContent('—')

    await user.click(screen.getByRole('button', { name: /Stall/i }))
    const overviewSelect = screen.getByRole('combobox', { name: 'Overview State' })
    await user.selectOptions(overviewSelect, 'empty')
    expect(screen.getByText(/Auto-derived from board & snapshot/)).toBeInTheDocument()
    const overallStallCard = getOverviewSummaryCard()
    expect(overallStallCard).toHaveTextContent('33.8K tokens · 81% cache')
    const workstreamsRegion = screen.getByRole('region', { name: 'Workstreams' })
    expect(within(workstreamsRegion).getAllByRole('article')).toHaveLength(1)
    expect(within(workstreamsRegion).getByText('@stuck')).toBeInTheDocument()
    expect(within(workstreamsRegion).queryByText('@monitor')).toBeNull()

    const syncSelect = screen.getByRole('combobox', { name: 'Sync State' })
    await user.selectOptions(syncSelect, 'degraded')
    const degradedOverallCard = getOverviewSummaryCard()
    expect(degradedOverallCard).toHaveTextContent('14.2K tokens · 84% cache')
    expect(degradedOverallCard).toHaveTextContent('Partial')
    const degradedWsBtn = within(workstreamsRegion).getByRole('button', {
      name: /^Token usage unavailable:/,
    })
    expect(degradedWsBtn).toHaveTextContent('—')

    await user.click(screen.getByRole('button', { name: '中文' }))
    const zhOverallCard = getOverviewSummaryCard('概览')
    expect(zhOverallCard).toHaveTextContent('14.2K tokens · 84% 缓存')
    expect(zhOverallCard).toHaveTextContent('部分统计')
    await expectNoA11yViolations(rendered.container)

    const quotaLoading = buildPreviewSessionUsage(SWARM_SCENARIO_FIXTURES.quota, 'loading')
    expect(quotaLoading).toEqual({
      available: true,
      entries: {
        'conv-coord-quota': { status: 'loading' },
        'sess-worker-a': { status: 'loading' },
      },
    })
    const quotaError = buildPreviewSessionUsage(SWARM_SCENARIO_FIXTURES.quota, 'error')
    expect(quotaError).toEqual({
      available: true,
      entries: {
        'conv-coord-quota': { status: 'unavailable' },
        'sess-worker-a': { status: 'unavailable' },
      },
    })
  })

  it('teleports Stage cleanly between Playground PiP and Board Stage tab with <= 1 SwarmStagePane and Status Bar toggles', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const pgStore = createPlaygroundPreferencesStore({
      storage,
      defaults: { locale: 'en', scenario: 'stall' },
    })
    const uiStore = createUiPreferencesStore({ storage })

    const rendered = render(
      <SwarmPlaygroundWorkbench
        initialLocale="en"
        initialScenario="stall"
        playgroundPrefsStore={pgStore}
        uiPrefsStore={uiStore}
      />,
    )

    const pipWindow = await screen.findByRole('region', { name: 'PiP' })
    expect(pipWindow).toHaveAttribute('data-stage-host', 'pip')
    expect(rendered.container.querySelectorAll('[data-stage-host="pane"]')).toHaveLength(1)

    const statusBar = screen.getByRole('region', { name: 'Stall Recovery Drill (Running)' })
    expect(statusBar).toHaveTextContent('Live Canvas · r2')
    const statusPipButton = within(statusBar).getByRole('button', { name: 'PiP' })
    const statusBoardButton = within(statusBar).getByRole('button', { name: 'Board Stage' })
    expect(statusPipButton).toHaveAttribute('aria-pressed', 'true')

    await user.click(statusBoardButton)
    expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(rendered.container.querySelectorAll('[data-stage-host="pane"]')).toHaveLength(1)
    expect(statusBoardButton).toHaveAttribute('aria-pressed', 'true')

    await user.click(statusPipButton)
    const reopenedPip = screen.getByRole('region', { name: 'PiP' })
    expect(reopenedPip).toHaveAttribute('data-stage-host', 'pip')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(rendered.container.querySelectorAll('[data-stage-host="pane"]')).toHaveLength(1)

    await expectNoA11yViolations(rendered.container)

    await user.click(within(reopenedPip).getByRole('button', { name: 'Board Tab' }))
    expect(screen.queryByRole('region', { name: 'PiP' })).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(rendered.container.querySelectorAll('[data-stage-host="pane"]')).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Pop out to PiP' }))
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')
    expect(rendered.container.querySelectorAll('[data-stage-host="pane"]')).toHaveLength(1)

    pgStore.dispose()
    uiStore.dispose()
  })

  it('renders the 88-artifact atelier showcase cleanly across EN/ZH and light/dark with a11y compliance', async () => {
    const user = userEvent.setup()
    const consoleErrors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      consoleErrors.push(args.map((arg) => String(arg)).join(' '))
    })

    const storage = createMemoryStorageAdapter()
    const pgStore = createPlaygroundPreferencesStore({
      storage,
      defaults: { locale: 'en', scenario: 'atelier', theme: 'light', boardTab: 'overview' },
    })
    const uiStore = createUiPreferencesStore({ storage })
    uiStore.setSwarmStageHost(SWARM_SCENARIO_FIXTURES.atelier.snapshot.swarmId, 'board-tab')

    const rendered = render(
      <SwarmPlaygroundWorkbench
        initialLocale="en"
        initialScenario="atelier"
        theme="light"
        playgroundPrefsStore={pgStore}
        uiPrefsStore={uiStore}
      />,
    )

    expect(
      screen.getByRole('heading', {
        name: SWARM_SCENARIO_FIXTURES.atelier.snapshot.title,
        level: 2,
      }),
    ).toBeInTheDocument()
    const tailTile = within(screen.getByRole('region', { name: 'Reel' })).getByRole('button', {
      name: /Open Stage/,
    })
    expect(tailTile).toBeInTheDocument()
    await expectNoA11yViolations(rendered.container)

    await user.click(tailTile)
    const rail = screen.getByRole('complementary', { name: 'Stage Browser' })
    expect(rail).toBeInTheDocument()
    await user.click(within(rail).getByRole('button', { name: /Delivered \(5\)/ }))
    expect(getArtifactButtons(rail)).toHaveLength(5)
    await user.click(within(rail).getByRole('button', { name: /Interactive Compare Stage/ }))
    await expectNoA11yViolations(rendered.container)

    await user.click(screen.getByRole('button', { name: 'Pop out to PiP' }))
    const pip = screen.getByRole('region', { name: 'PiP' })
    expect(pip).toHaveAttribute('data-stage-host', 'pip')
    await user.click(within(pip).getByRole('button', { name: 'Quick switch staged artifact' }))
    const menu = within(pip).getByRole('dialog', { name: 'Quick switch staged artifact' })
    await user.type(within(menu).getByRole('searchbox'), 'Interactive Compare')
    expect(getArtifactButtons(menu)).toHaveLength(1)
    await user.keyboard('{Escape}')
    expect(within(pip).queryByRole('dialog', { name: 'Quick switch staged artifact' })).toBeNull()
    expect(screen.getByRole('region', { name: 'PiP' })).toHaveAttribute('data-stage-host', 'pip')

    await user.click(screen.getByRole('button', { name: '中文' }))
    rendered.rerender(
      <SwarmPlaygroundWorkbench
        initialLocale="en"
        initialScenario="atelier"
        theme="dark"
        playgroundPrefsStore={pgStore}
        uiPrefsStore={uiStore}
      />,
    )
    await user.click(screen.getByRole('tab', { name: '概览' }))
    expect(
      within(screen.getByRole('region', { name: '交付预览卷' })).getByRole('button', {
        name: /打开舞台/,
      }),
    ).toBeInTheDocument()
    await expectNoA11yViolations(rendered.container)
    expect(consoleErrors).toEqual([])

    pgStore.dispose()
    uiStore.dispose()
  })

  it('serves standalone SVG, HTML, and document assets with zero inline markup strings in playground/src/*.ts', async () => {
    const beforeAfter = resolveAtelierMockAsset('atelier-before-after')
    expect(beforeAfter?.status).toBe(200)
    expect(beforeAfter?.contentType).toBe('image/svg+xml; charset=utf-8')
    expect(beforeAfter?.body).toContain('<svg ')

    const compareStage = resolveAtelierMockAsset('atelier-stage-html')
    expect(compareStage?.status).toBe(200)
    expect(compareStage?.contentType).toBe('text/html; charset=utf-8')
    expect(compareStage?.body).toContain('data:image/svg+xml;charset=utf-8,')
    expect(compareStage?.body).not.toContain('{{COMPARE_SVG_DATA_URI}}')

    const col0 = resolveAtelierMockAsset('atelier-tr-col-0')
    const col1 = resolveAtelierMockAsset('atelier-tr-col-1')
    const col2 = resolveAtelierMockAsset('atelier-tr-col-2')
    const col3 = resolveAtelierMockAsset('atelier-tr-col-3')
    expect(new Set([col0?.body, col1?.body, col2?.body, col3?.body]).size).toBe(4)

    expect(resolveAtelierMockAsset('atelier-scr-0')?.body).toContain('desktop-compare.png')
    expect(resolveAtelierMockAsset('atelier-scr-6')?.body).toContain('mobile-compare.png')
    expect(resolveAtelierMockAsset('atelier-doc-0')?.contentType).toBe(
      'text/markdown; charset=utf-8',
    )
    expect(resolveAtelierMockAsset('atelier-doc-3')?.contentType).toBe('text/csv; charset=utf-8')
    expect(resolveAtelierMockAsset('atelier-doc-4')?.contentType).toBe(
      'application/json; charset=utf-8',
    )
    expect(resolveAtelierMockAsset('atelier-doc-5')?.body).toContain('flowchart LR')
    expect(resolveAtelierMockAsset('atelier-tr-col-abc')?.status).toBe(200)

    const stageFetch = createPlaygroundStageFetch()
    const canvasRes = await stageFetch('/api/agy-swarm/stage/content?artifactId=art-demo-canvas')
    expect(await canvasRes.text()).toContain('Live Canvas v2')
    const reportRes = await stageFetch('/api/agy-swarm/stage/content?artifactId=art-demo-report')
    expect(await reportRes.text()).toContain('Telemetry Report v1')
    const tasksRes = await stageFetch('/api/agy-swarm/tasks?swarmId=fixture-plan-c')
    expect(tasksRes.status).toBe(200)
    expect(await tasksRes.json()).toMatchObject({ swarmId: 'fixture-plan-c' })
    const deliveryRes = await stageFetch(
      '/api/agy-swarm/messages/delivery?swarmId=fixture-plan-c&seq=3',
    )
    expect(await deliveryRes.json()).toMatchObject({ seq: 3, legacy: false })
    const historyRes = await stageFetch(
      '/api/agy-swarm/history?swarmId=fixture-plan-c&beforeBoardSeq=4',
    )
    expect(await historyRes.json()).toMatchObject({ hasMore: false, incomplete: false })

    const playgroundSrcDir = resolve(process.cwd(), 'playground/src')
    for (const file of readdirSync(playgroundSrcDir).filter((name) => name.endsWith('.ts'))) {
      const text = readFileSync(resolve(playgroundSrcDir, file), 'utf8')
      expect(text, file).not.toContain('<svg')
      expect(text.toLowerCase(), file).not.toContain('<!doctype html')
    }
  })

  it('previews the verified historical /beat Command Pill beside the command card for read-only Board viewing while keeping /beat out of settings copy', async () => {
    const user = userEvent.setup()
    const rendered = render(<SwarmPlaygroundWorkbench initialLocale="en" />)

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    expect(screen.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true')

    const historicalPill = screen.getByRole('button', { name: '/beat' })
    expect(historicalPill).toBeVisible()
    await user.click(historicalPill)
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByRole('button', { name: 'Open Settings Popover' }))
    const dialog = screen.getByRole('dialog', { name: 'SwarmBeat Settings' })
    expect(dialog.textContent).toContain('/swarmit')
    expect(dialog.textContent).not.toContain('/beat')
    await expectNoA11yViolations(rendered.container)
  })

  it('previews code and multi-file diff artifacts in Playground Stage via shared renderCode seam and Variant D1 controls', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const pgStore = createPlaygroundPreferencesStore({
      storage,
      defaults: { locale: 'en', scenario: 'default', boardTab: 'stage' },
    })
    const uiStore = createUiPreferencesStore({ storage })
    uiStore.setSwarmStageHost(SWARM_SCENARIO_FIXTURES.default.snapshot.swarmId, 'board-tab')

    const rendered = render(
      <SwarmPlaygroundWorkbench
        initialLocale="en"
        initialScenario="default"
        playgroundPrefsStore={pgStore}
        uiPrefsStore={uiStore}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Rail' }))
    const rail = screen.getByRole('complementary', { name: 'Stage Browser' })
    await user.click(within(rail).getByRole('button', { name: 'Code' }))

    await user.click(within(rail).getByRole('button', { name: /Stage Code Patch/ }))
    const filesToggle = await screen.findByRole('button', { name: /2 files/ })
    await user.click(filesToggle)
    const popover = screen.getByRole('region', { name: 'Changed files' })
    expect(
      within(popover).getByRole('button', { name: /StageCodeViewer\.tsx/ }),
    ).toBeInTheDocument()
    await expectNoA11yViolations(rendered.container)

    await user.click(within(popover).getByRole('button', { name: /StageCodeViewer\.tsx/ }))
    expect(screen.queryByRole('region', { name: 'Changed files' })).toBeNull()

    const adapterDirBtn = within(rail).getByRole('button', { name: /host\/adapter/ })
    if (adapterDirBtn.getAttribute('aria-expanded') === 'false') {
      await user.click(adapterDirBtn)
    }
    await user.click(within(rail).getByRole('button', { name: /Lifecycle Hooks/ }))
    expect(
      await screen.findByRole('region', { name: 'src/host/adapter/hooks.ts' }),
    ).toBeInTheDocument()
    const wrapBtn = screen.getByRole('button', { name: 'Wrap' })
    expect(wrapBtn).toHaveAttribute('aria-pressed', 'false')
    await user.click(wrapBtn)
    expect(wrapBtn).toHaveAttribute('aria-pressed', 'true')

    pgStore.dispose()
    uiStore.dispose()
  })
})
