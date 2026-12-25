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
    <div data-testid="pg-prefs-harness">
      {`${prefs.locale}:${prefs.scenario}:${prefs.syncMode}:${String(prefs.theme)}`}
    </div>
  )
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
    const waitingTail = screen.getByTestId('swarm-turn-tail-waiting')
    expect(waitingTail).toBeVisible()
    const waitingElapsed = within(waitingTail).getByTestId('swarm-turn-tail-elapsed')
    expect(waitingElapsed).toBeVisible()
    expect(waitingElapsed).toHaveAttribute('aria-hidden', 'true')
    expect(waitingElapsed).toHaveTextContent(/^\d+s$/)
    const syncSelect = screen.getByRole('combobox', { name: 'Sync State' })
    await user.selectOptions(syncSelect, 'error')
    expect(screen.getByTestId('swarm-board-error')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.queryByTestId('swarm-board-error')).toBeNull()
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
    const stallWaitingTail = screen.getByTestId('swarm-turn-tail-waiting')
    expect(stallWaitingTail).toBeVisible()
    expect(stallWaitingTail).toHaveTextContent('Workers running: @stuck…')
    expect(within(stallWaitingTail).getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent(
      /^\d+s$/,
    )

    await user.click(screen.getByRole('button', { name: /Plan C/i }))
    expect(
      screen.getByRole('heading', {
        name: SWARM_SCENARIO_FIXTURES['plan-c'].snapshot.title,
        level: 2,
      }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('swarm-stall-banner')).toBeVisible()
    expect(await screen.findByTestId('host-task-overview')).toHaveTextContent('37.5%')

    cleanup()
    const storage = createMemoryStorageAdapter()
    const pgPrefsStore = createPlaygroundPreferencesStore({ storage })
    const uiPrefsStore = createUiPreferencesStore({ storage })
    const renderedWorkbench = render(
      <SwarmPlaygroundWorkbench playgroundPrefsStore={pgPrefsStore} uiPrefsStore={uiPrefsStore} />,
    )
    expect(document.documentElement.lang).toBe('zh')
    await expectNoA11yViolations(renderedWorkbench.container)

    const workbench = screen.getByTestId('swarm-playground-workbench')
    const shellChildren = workbench.querySelectorAll(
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
    expect(screen.getByTestId('pg-prefs-harness')).toHaveTextContent('zh:default:ready:null')

    act(() => {
      pgStore.update((prev) => ({
        ...prev,
        locale: 'en',
        scenario: 'fork',
        theme: 'dark',
        boardTab: 'graph',
      }))
    })

    expect(screen.getByTestId('pg-prefs-harness')).toHaveTextContent('en:fork:ready:dark')
    const rawSaved = storage.getItem(PLAYGROUND_PREFS_STORAGE_KEY)
    expect(rawSaved).toContain('"boardTab":"graph"')
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull()
    pgStore.dispose()
  })

  it('previews interactive Settings Popover across writable, read-only, unavailable, reset-to-base, and save-refusal states in en/zh and light/dark', async () => {
    const user = userEvent.setup()
    let theme: 'light' | 'dark' = 'light'
    const onToggleTheme = () => {
      theme = theme === 'light' ? 'dark' : 'light'
    }

    const rendered = render(
      <SwarmPlaygroundWorkbench initialLocale="en" theme={theme} onToggleTheme={onToggleTheme} />,
    )

    const toggleButton = screen.getByRole('button', { name: 'Open Settings Popover' })
    const presetSelect = screen.getByRole('combobox', { name: 'Settings State' })
    const snapshotReadout = screen.getByTestId('playground-settings-snapshot')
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
    const overallDefault = screen.getByTestId('swarm-overview-overall-usage')
    expect(overallDefault).toHaveTextContent('197K tokens · 91% cache')
    const defaultWsRows = screen.getAllByTestId('swarm-overview-workstream-usage')
    expect(defaultWsRows).toHaveLength(2)
    expect(defaultWsRows[0]).toHaveTextContent('33.2K tokens · 83% cache')
    expect(defaultWsRows[1]).toHaveTextContent('112K tokens · 99.96% cache')

    await user.hover(within(overallDefault).getByRole('button'))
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
    const forkWsRows = screen.getAllByTestId('swarm-overview-workstream-usage')
    expect(forkWsRows).toHaveLength(2)
    expect(forkWsRows[0]).toHaveTextContent('16.2K tokens · 94% cache')
    expect(forkWsRows[1]).toHaveTextContent('0 tokens · —')

    await user.click(screen.getByRole('button', { name: /Quota/i }))
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const overallQuota = screen.getByTestId('swarm-overview-overall-usage')
    expect(overallQuota).toHaveTextContent('8.8K tokens · 83% cache')
    expect(overallQuota).toHaveTextContent('Partial')
    const quotaWsRows = screen.getAllByTestId('swarm-overview-workstream-usage')
    expect(quotaWsRows).toHaveLength(1)
    expect(within(quotaWsRows[0]!).getByRole('button')).toHaveTextContent('—')
    expect(within(quotaWsRows[0]!).getByRole('button')).toHaveAttribute(
      'aria-label',
      'Token usage unavailable: Token usage requires session migration.',
    )

    await user.click(screen.getByRole('button', { name: /Stall/i }))
    const overviewSelect = screen.getByRole('combobox', { name: 'Overview State' })
    await user.selectOptions(overviewSelect, 'empty')
    expect(screen.getByTestId('swarm-overview-derived')).toBeInTheDocument()
    const overallStall = screen.getByTestId('swarm-overview-overall-usage')
    expect(overallStall).toHaveTextContent('33.8K tokens · 81% cache')
    expect(screen.getAllByTestId('swarm-overview-workstream-usage')).toHaveLength(1)
    const workstreamsRegion = screen.getByRole('region', { name: 'Workstreams' })
    expect(within(workstreamsRegion).getByText('@stuck')).toBeInTheDocument()
    expect(within(workstreamsRegion).queryByText('@monitor')).toBeNull()

    const syncSelect = screen.getByRole('combobox', { name: 'Sync State' })
    await user.selectOptions(syncSelect, 'degraded')
    expect(screen.getByTestId('swarm-overview-overall-usage')).toHaveTextContent(
      '14.2K tokens · 84% cache',
    )
    expect(screen.getByTestId('swarm-overview-overall-usage')).toHaveTextContent('Partial')
    const degradedWs = screen.getByTestId('swarm-overview-workstream-usage')
    expect(within(degradedWs).getByRole('button')).toHaveTextContent('—')

    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(screen.getByTestId('swarm-overview-overall-usage')).toHaveTextContent(
      '14.2K tokens · 84% 缓存',
    )
    expect(screen.getByTestId('swarm-overview-overall-usage')).toHaveTextContent('部分统计')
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

    const pipWindow = await screen.findByTestId('swarm-stage-pip-window')
    expect(pipWindow).toBeInTheDocument()
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)

    const statusStage = screen.getByTestId('swarm-status-stage-indicator')
    expect(statusStage).toHaveTextContent('Live Canvas · r2')
    expect(screen.getByTestId('swarm-status-stage-pip')).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByTestId('swarm-status-stage-board'))
    expect(screen.queryByTestId('swarm-stage-pip-window')).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)
    expect(screen.getByTestId('swarm-status-stage-board')).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByTestId('swarm-status-stage-pip'))
    expect(screen.getByTestId('swarm-stage-pip-window')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)

    await expectNoA11yViolations(rendered.container)

    await user.click(screen.getByTestId('swarm-stage-pip-dock'))
    expect(screen.queryByTestId('swarm-stage-pip-window')).toBeNull()
    expect(screen.getByRole('tab', { name: /Stage/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)

    await user.click(screen.getByTestId('swarm-stage-pop-out'))
    expect(screen.getByTestId('swarm-stage-pip-window')).toBeInTheDocument()
    expect(screen.getAllByTestId('swarm-stage-pane')).toHaveLength(1)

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
    const tailTile = screen.getByTestId('swarm-reel-tail-tile')
    expect(tailTile).toBeInTheDocument()
    await expectNoA11yViolations(rendered.container)

    await user.click(tailTile)
    const rail = screen.getByTestId('swarm-stage-browser-rail')
    expect(rail).toBeInTheDocument()
    await user.click(within(rail).getByRole('button', { name: /Delivered \(5\)/ }))
    expect(within(rail).getAllByTestId('swarm-stage-browser-item')).toHaveLength(5)
    await user.click(within(rail).getByRole('button', { name: /Interactive Compare Stage/ }))
    await expectNoA11yViolations(rendered.container)

    await user.click(screen.getByTestId('swarm-stage-pop-out'))
    const pip = screen.getByTestId('swarm-stage-pip-window')
    await user.click(within(pip).getByTestId('swarm-stage-switcher-trigger'))
    const menu = within(pip).getByTestId('swarm-stage-switcher-menu')
    await user.type(within(menu).getByRole('searchbox'), 'Interactive Compare')
    expect(within(menu).getAllByTestId('swarm-stage-switcher-item')).toHaveLength(1)
    await user.keyboard('{Escape}')
    expect(within(pip).queryByTestId('swarm-stage-switcher-menu')).toBeNull()
    expect(screen.getByTestId('swarm-stage-pip-window')).toBeInTheDocument()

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
    expect(screen.getByTestId('swarm-reel-tail-tile')).toBeInTheDocument()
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
})
