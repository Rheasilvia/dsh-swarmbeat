import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { memo } from 'react'
import type { PreviewScenarioId } from '@fixtures/swarm-scenarios'
import type { CombinedPlaygroundLocaleKey } from './locales.ts'
import type { PlaygroundOverviewPresetMode, PlaygroundSyncPresetMode } from './preferences.ts'
import { isOverviewPresetMode, isSyncPresetMode } from './preview-state.ts'
import css from './SwarmPlaygroundWorkbench.module.css'

const SCENARIO_IDS: readonly PreviewScenarioId[] = [
  'default',
  'fork',
  'quota',
  'stall',
  'atelier',
  'plan-c',
]
const SYNC_MODES: readonly PlaygroundSyncPresetMode[] = [
  'ready',
  'loading',
  'error',
  'reconnecting',
  'degraded',
]
const OVERVIEW_MODES: readonly PlaygroundOverviewPresetMode[] = ['live', 'stale', 'empty', 'error']

export interface SwarmPlaygroundHeaderProps {
  readonly scenario: PreviewScenarioId
  readonly syncMode: PlaygroundSyncPresetMode
  readonly overviewMode: PlaygroundOverviewPresetMode
  readonly theme: 'light' | 'dark'
  readonly pt: Translate<CombinedPlaygroundLocaleKey>
  readonly onToggleLocale: () => void
  readonly onToggleTheme?: () => void
  readonly onSelectScenario: (id: PreviewScenarioId) => void
  readonly onSelectSyncMode: (mode: PlaygroundSyncPresetMode) => void
  readonly onSelectOverviewMode: (mode: PlaygroundOverviewPresetMode) => void
}

export const SwarmPlaygroundHeader = memo(function SwarmPlaygroundHeader({
  scenario,
  syncMode,
  overviewMode,
  theme,
  pt,
  onToggleLocale,
  onToggleTheme,
  onSelectScenario,
  onSelectSyncMode,
  onSelectOverviewMode,
}: SwarmPlaygroundHeaderProps) {
  return (
    <>
      <header className={css['topBar']}>
        <h1 className={css['title']}>{pt('playground.title')}</h1>
        <div className={css['topActions']}>
          <button type="button" className={css['toolButton']} onClick={onToggleLocale}>
            {pt('playground.switchLocale')}
          </button>
          {onToggleTheme !== undefined ? (
            <button type="button" className={css['toolButton']} onClick={onToggleTheme}>
              {theme === 'light' ? pt('playground.themeDark') : pt('playground.themeLight')}
            </button>
          ) : null}
        </div>
      </header>

      <div className={css['scenarioBar']}>
        {SCENARIO_IDS.map((id) => (
          <button
            key={id}
            type="button"
            className={css['scenarioButton']}
            aria-pressed={scenario === id}
            onClick={() => onSelectScenario(id)}
          >
            {pt(`playground.scenario.${id}`)}
          </button>
        ))}

        <select
          aria-label={pt('playground.syncMode')}
          className={css['modeSelect']}
          value={syncMode}
          onChange={(event) => {
            const next = event.target.value
            if (isSyncPresetMode(next)) {
              onSelectSyncMode(next)
            }
          }}
        >
          {SYNC_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {`${pt('playground.syncMode')}: ${pt(`playground.syncMode.${mode}`)}`}
            </option>
          ))}
        </select>

        <select
          aria-label={pt('playground.overviewMode')}
          className={css['modeSelectPush']}
          value={overviewMode}
          onChange={(event) => {
            const next = event.target.value
            if (isOverviewPresetMode(next)) {
              onSelectOverviewMode(next)
            }
          }}
        >
          {OVERVIEW_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {`${pt('playground.overviewMode')}: ${pt(`playground.overviewMode.${mode}`)}`}
            </option>
          ))}
        </select>
      </div>
    </>
  )
})
