import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import type { SwarmMemberView } from '../protocol/index.ts'
import {
  SWARM_SCENARIO_FIXTURES,
  type PreviewScenarioId,
  type SwarmScenarioFixture,
} from './lib/fixtures.ts'
import { en, zh, type SwarmLocaleKey } from './lib/locales.ts'
import {
  SwarmBoardTab,
  type OverviewRenderStatus,
  type SwarmBoardViewTab,
} from './lib/SwarmBoardTab.tsx'
import { SwarmSessionSection } from './lib/SwarmSessionSection.tsx'

export type PreviewLocale = 'en' | 'zh'
export type OverviewPresetMode = 'live' | 'stale' | 'empty' | 'error'

export {
  SWARM_SCENARIO_FIXTURES,
  SwarmBoardTab,
  SwarmSessionSection,
  type PreviewScenarioId,
  type SwarmScenarioFixture,
}

const DICTIONARIES: Readonly<Record<PreviewLocale, Readonly<Record<SwarmLocaleKey, string>>>> = {
  en,
  zh,
}

export function createClientTranslator(locale: PreviewLocale): Translate<SwarmLocaleKey> {
  const dict = DICTIONARIES[locale]
  return ((key: SwarmLocaleKey) => dict[key]) as Translate<SwarmLocaleKey>
}

export interface SwarmPlaygroundWorkbenchProps {
  readonly initialLocale?: PreviewLocale
  readonly initialScenario?: PreviewScenarioId
  readonly theme?: 'light' | 'dark'
  readonly onToggleTheme?: () => void
}

export function SwarmPlaygroundWorkbench({
  initialLocale = 'zh',
  initialScenario = 'default',
  theme = 'light',
  onToggleTheme,
}: SwarmPlaygroundWorkbenchProps) {
  const [locale, setLocale] = useState<PreviewLocale>(initialLocale)
  const [scenario, setScenario] = useState<PreviewScenarioId>(initialScenario)
  const [overviewMode, setOverviewMode] = useState<OverviewPresetMode>('live')
  const [boardTab, setBoardTab] = useState<SwarmBoardViewTab>('board')
  const [openedChat, setOpenedChat] = useState<SwarmMemberView | null>(null)

  const t = createClientTranslator(locale)
  const fixture = SWARM_SCENARIO_FIXTURES[scenario]
  const overviewStatus: OverviewRenderStatus =
    overviewMode === 'empty' ? 'empty' : overviewMode === 'error' ? 'error' : 'ready'
  const overviewView =
    overviewStatus === 'ready' && fixture.overview !== null
      ? overviewMode === 'stale'
        ? { ...fixture.overview, as_of_seq: Math.max(0, fixture.snapshot.head - 2) }
        : fixture.overview
      : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          padding: '12px 14px',
          borderRadius: '10px',
          border: '1px solid var(--dsh-border-subtle, #e2e5ea)',
          background: 'var(--dsh-surface-elevated, #ffffff)',
        }}
      >
        <h1 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>{t('playground.title')}</h1>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            onClick={() => setLocale((prev) => (prev === 'zh' ? 'en' : 'zh'))}
            style={{
              minHeight: '36px',
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid var(--dsh-border-subtle, #e2e5ea)',
              background: 'var(--dsh-surface-muted, #f3f4f6)',
              color: 'inherit',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('playground.switchLocale')}
          </button>
          {onToggleTheme !== undefined ? (
            <button
              type="button"
              onClick={onToggleTheme}
              style={{
                minHeight: '36px',
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid var(--dsh-border-subtle, #e2e5ea)',
                background: 'var(--dsh-surface-muted, #f3f4f6)',
                color: 'inherit',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {theme === 'light' ? t('playground.themeDark') : t('playground.themeLight')}
            </button>
          ) : null}
        </div>
      </header>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
        {(['default', 'fork', 'quota', 'stall'] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={scenario === id}
            onClick={() => {
              setScenario(id)
              setOpenedChat(null)
            }}
            style={{
              minHeight: '36px',
              padding: '6px 12px',
              borderRadius: '8px',
              border:
                scenario === id
                  ? '1px solid var(--dsh-accent-primary, #4d6bfe)'
                  : '1px solid var(--dsh-border-subtle, #e2e5ea)',
              background:
                scenario === id
                  ? 'var(--dsh-accent-primary, #4d6bfe)'
                  : 'var(--dsh-surface-elevated, #ffffff)',
              color: scenario === id ? '#ffffff' : 'inherit',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t(`playground.scenario.${id}`)}
          </button>
        ))}

        <select
          aria-label={t('playground.overviewMode')}
          value={overviewMode}
          onChange={(event) => {
            setOverviewMode(event.target.value as OverviewPresetMode)
            setBoardTab('overview')
          }}
          style={{
            marginLeft: 'auto',
            minHeight: '36px',
            padding: '6px 10px',
            borderRadius: '8px',
            border: '1px solid var(--dsh-border-subtle, #e2e5ea)',
            background: 'var(--dsh-surface-elevated, #ffffff)',
            color: 'inherit',
            fontSize: '12px',
          }}
        >
          {(['live', 'stale', 'empty', 'error'] as const).map((mode) => (
            <option key={mode} value={mode}>
              {`${t('playground.overviewMode')}: ${t(`playground.overviewMode.${mode}`)}`}
            </option>
          ))}
        </select>
      </div>

      {openedChat !== null ? (
        <output
          style={{
            display: 'block',
            padding: '10px 12px',
            borderRadius: '8px',
            border: '1px solid var(--dsh-accent-primary, #4d6bfe)',
            background: 'var(--dsh-surface-elevated, #ffffff)',
            fontSize: '12px',
          }}
        >
          {`${t('playground.chatOpened')} @${openedChat.name} (${'dsh-resource://subagentchat/session/'}${openedChat.dsh_session_id ?? ''})`}
        </output>
      ) : null}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))',
          gap: '16px',
          alignItems: 'start',
        }}
      >
        <SwarmSessionSection
          snapshot={fixture.snapshot}
          t={t}
          onOpenBoard={() => setBoardTab('board')}
        />
        <SwarmBoardTab
          snapshot={fixture.snapshot}
          messages={fixture.messages}
          graph={fixture.graph}
          overview={overviewView}
          overviewStatus={overviewStatus}
          {...(overviewStatus === 'error' ? { overviewError: t('overview.sampleError') } : {})}
          initialTab={boardTab}
          t={t}
          onOpenWorkerChat={(member) => setOpenedChat(member)}
        />
      </div>
    </div>
  )
}
