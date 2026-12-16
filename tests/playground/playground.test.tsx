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
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.fork.snapshot.title }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Quota/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.quota.snapshot.title }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Stall/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.stall.snapshot.title }),
    ).toBeInTheDocument()
    const stallWaitingTail = screen.getByTestId('swarm-turn-tail-waiting')
    expect(stallWaitingTail).toBeVisible()
    expect(stallWaitingTail).toHaveTextContent('Workers running: @stuck…')
    expect(within(stallWaitingTail).getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent(
      /^\d+s$/,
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
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.fork.snapshot.title }),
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
})
