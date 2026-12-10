import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useState } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '../../../protocol/index.ts'
import type { SwarmLocaleKey } from '../domain/locales.ts'
import { workerChatResourceUri } from '../domain/member-display.ts'
import { createStaticBoardSyncState } from '../state/board-sync-store.ts'
import type {
  BoardOverviewState,
  BoardSyncState,
  SwarmBoardViewTab,
} from '../state/board-sync-types.ts'
import { createUiPreferencesStore, type UiPreferencesStore } from '../state/ui-preferences-store.ts'
import { createMemoryStorageAdapter } from '../state/versioned-storage.ts'
import { SwarmBoardTab } from '../views/board/SwarmBoardTab.tsx'
import { SwarmCommandCard, SwarmToolCard } from '../views/SwarmChatCards.tsx'
import { SwarmCommandPill } from '../views/SwarmCommandPill.tsx'
import { SwarmLegacyWakeBubble } from '../views/SwarmLegacyWakeBubble.tsx'
import { SwarmRunPanel } from '../views/SwarmRunPanel.tsx'
import { SwarmSessionSection } from '../views/SwarmSessionSection.tsx'
import { SwarmStatusBar } from '../views/SwarmStatusBar.tsx'
import { SwarmTurnTriggerView } from '../views/SwarmTurnTriggerView.tsx'
import { SWARM_SCENARIO_FIXTURES, type PreviewScenarioId } from './fixtures.ts'
import { createPlaygroundTranslator, type PlaygroundLocale } from './playground-locales.ts'
import {
  createPlaygroundPreferencesStore,
  usePlaygroundPreferences,
  type PlaygroundOverviewPresetMode,
  type PlaygroundPreferencesStore,
  type PlaygroundSyncPresetMode,
} from './playground-preferences.ts'
import css from './SwarmPlaygroundWorkbench.module.css'

export type PreviewLocale = PlaygroundLocale
export type OverviewPresetMode = PlaygroundOverviewPresetMode
export type SyncPresetMode = PlaygroundSyncPresetMode

export interface SwarmPlaygroundWorkbenchProps {
  readonly initialLocale?: PreviewLocale
  readonly initialScenario?: PreviewScenarioId
  readonly theme?: 'light' | 'dark'
  readonly playgroundPrefsStore?: PlaygroundPreferencesStore
  readonly uiPrefsStore?: UiPreferencesStore
  readonly onToggleTheme?: () => void
}

function buildFixtureWakePayload(snapshot: SwarmProjectionSnapshot): string {
  const latestPost = snapshot.latest_post
  const seqLabel = String(latestPost?.seq ?? 1)
  const agent = latestPost?.agent ?? 'coordinator'
  const preview = latestPost?.preview ?? snapshot.title
  return [
    `[board] 1 message from ${agent} (#${seqLabel})`,
    '(wake mode: mentions)',
    `trigger: #${seqLabel}`,
    'You still get every message since your cursor; nothing is lost.',
    '',
    `**#${seqLabel} @${agent}**: ${preview}`,
    '',
    'Cursor: you have read up to #0. Use read_board{since:0} to page, then swarm_wait{since:<last seq you read>} when you are done.',
  ].join('\n')
}

export function SwarmPlaygroundWorkbench({
  initialLocale = 'zh',
  initialScenario = 'default',
  theme = 'light',
  playgroundPrefsStore,
  uiPrefsStore,
  onToggleTheme,
}: SwarmPlaygroundWorkbenchProps) {
  const [fallbackPgStore] = useState<PlaygroundPreferencesStore | null>(() =>
    playgroundPrefsStore === undefined
      ? createPlaygroundPreferencesStore({
          storage: createMemoryStorageAdapter(),
          defaults: { locale: initialLocale, scenario: initialScenario },
        })
      : null,
  )
  const [fallbackUiStore] = useState<UiPreferencesStore | null>(() =>
    uiPrefsStore === undefined
      ? createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
      : null,
  )

  useEffect(() => {
    return () => {
      fallbackPgStore?.dispose()
      fallbackUiStore?.dispose()
    }
  }, [fallbackPgStore, fallbackUiStore])

  const activePgStore = playgroundPrefsStore ?? fallbackPgStore
  const activeUiStore = uiPrefsStore ?? fallbackUiStore
  if (activePgStore === null || activeUiStore === null) {
    throw new Error('Playground preference stores could not be initialized')
  }

  const pgPrefs = usePlaygroundPreferences(activePgStore)
  const [openedChat, setOpenedChat] = useState<SwarmMemberView | null>(null)

  const { locale, scenario, overviewMode, syncMode, boardTab } = pgPrefs

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale
    }
  }, [locale])

  const selectBoardTab = (nextTab: SwarmBoardViewTab): void => {
    const swarmId = SWARM_SCENARIO_FIXTURES[scenario].snapshot.swarmId
    activeUiStore.setSwarmActiveTab(swarmId, nextTab)
    activePgStore.update((prev) =>
      prev.boardTab === nextTab ? prev : { ...prev, boardTab: nextTab },
    )
  }

  const pt = createPlaygroundTranslator(locale)
  const t = pt as Translate<SwarmLocaleKey>
  const fixture = SWARM_SCENARIO_FIXTURES[scenario]
  const overviewView =
    overviewMode === 'live'
      ? fixture.overview
      : overviewMode === 'stale' && fixture.overview !== null
        ? { ...fixture.overview, as_of_seq: Math.max(0, fixture.snapshot.head - 2) }
        : null
  const overviewState: BoardOverviewState =
    overviewMode === 'empty'
      ? { status: 'empty' }
      : overviewMode === 'error'
        ? { status: 'error', error: pt('playground.overviewSampleError') }
        : overviewView !== null
          ? { status: 'ready', view: overviewView }
          : { status: 'empty' }

  const syncState: BoardSyncState =
    syncMode === 'loading'
      ? {
          status: 'loading',
          swarmId: fixture.snapshot.swarmId,
          stream: { status: 'connecting', degraded: false, malformedFrameCount: 0 },
        }
      : syncMode === 'error'
        ? {
            status: 'error',
            swarmId: fixture.snapshot.swarmId,
            error: {
              kind: 'http',
              endpoint: 'snapshot',
              status: 503,
              message: 'HTTP 503 Service Unavailable',
            },
            stream: { status: 'idle', degraded: false, malformedFrameCount: 0 },
          }
        : createStaticBoardSyncState({
            snapshot: fixture.snapshot,
            messages: fixture.messages,
            graph: fixture.graph,
            overview: overviewState,
            stream:
              syncMode === 'reconnecting'
                ? { status: 'reconnecting', degraded: false, malformedFrameCount: 0 }
                : syncMode === 'degraded'
                  ? {
                      status: 'live',
                      degraded: true,
                      malformedFrameCount: 1,
                      lastMalformedReason: 'Malformed SSE frame',
                    }
                  : { status: 'live', degraded: false, malformedFrameCount: 0 },
          })

  return (
    <div className={css['root']} data-testid="swarm-playground-workbench">
      <header className={css['topBar']}>
        <h1 className={css['title']}>{pt('playground.title')}</h1>
        <div className={css['topActions']}>
          <button
            type="button"
            className={css['toolButton']}
            onClick={() =>
              activePgStore.update((prev) => ({
                ...prev,
                locale: prev.locale === 'zh' ? 'en' : 'zh',
              }))
            }
          >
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
        {(['default', 'fork', 'quota', 'stall'] as const).map((id) => (
          <button
            key={id}
            type="button"
            className={css['scenarioButton']}
            aria-pressed={scenario === id}
            onClick={() => {
              activePgStore.update((prev) => ({ ...prev, scenario: id }))
              setOpenedChat(null)
            }}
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
            if (
              next === 'ready' ||
              next === 'loading' ||
              next === 'error' ||
              next === 'reconnecting' ||
              next === 'degraded'
            ) {
              activePgStore.update((prev) => ({ ...prev, syncMode: next }))
            }
          }}
        >
          {(['ready', 'loading', 'error', 'reconnecting', 'degraded'] as const).map((mode) => (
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
            if (next === 'live' || next === 'stale' || next === 'empty' || next === 'error') {
              const targetSwarmId = SWARM_SCENARIO_FIXTURES[scenario].snapshot.swarmId
              activeUiStore.setSwarmActiveTab(targetSwarmId, 'overview')
              activePgStore.update((prev) => ({
                ...prev,
                overviewMode: next,
                boardTab: 'overview',
              }))
            }
          }}
        >
          {(['live', 'stale', 'empty', 'error'] as const).map((mode) => (
            <option key={mode} value={mode}>
              {`${pt('playground.overviewMode')}: ${pt(`playground.overviewMode.${mode}`)}`}
            </option>
          ))}
        </select>
      </div>

      {openedChat !== null ? (
        <output className={css['chatNotice']}>
          {`${pt('playground.chatOpened')} @${openedChat.name} (${workerChatResourceUri(openedChat.dsh_session_id ?? '')})`}
        </output>
      ) : null}

      <div className={css['grid']}>
        <div className={css['leftCol']}>
          <SwarmSessionSection
            snapshot={fixture.snapshot}
            t={t}
            onOpenBoard={() => selectBoardTab('board')}
          />
          <div className={css['commandLine']}>
            <SwarmCommandPill
              raw="/agy-swarm"
              interactive
              t={t}
              onOpenBoard={() => selectBoardTab('board')}
            />
            <span>{fixture.snapshot.title}</span>
          </div>
          <SwarmTurnTriggerView
            node={{
              data: {
                time: Date.parse(fixture.snapshot.latest_post?.time ?? '2026-12-10T12:00:00.000Z'),
                content: [
                  {
                    type: 'text',
                    text: buildFixtureWakePayload(fixture.snapshot),
                  },
                ],
                source: {
                  kind: 'agy-swarm/board-wake',
                  form: 'notice',
                  summary:
                    fixture.snapshot.latest_post !== undefined &&
                    fixture.snapshot.latest_post !== null
                      ? `#${String(fixture.snapshot.latest_post.seq)} @${fixture.snapshot.latest_post.agent}: ${fixture.snapshot.latest_post.preview}`
                      : fixture.snapshot.title,
                },
              },
            }}
            t={t}
            onOpenBoard={() => selectBoardTab('board')}
          />
          <div className={css['cardBox']}>
            <SwarmLegacyWakeBubble
              raw={buildFixtureWakePayload(fixture.snapshot)}
              interactive
              t={t}
              onOpenBoard={() => selectBoardTab('board')}
            />
          </div>
          <SwarmStatusBar
            snapshot={fixture.snapshot}
            t={t}
            onOpenBoard={() => selectBoardTab('board')}
            onOpenWorkerChat={(member) => setOpenedChat(member)}
          />
          <SwarmCommandCard
            node={{
              args: fixture.snapshot.title,
              outcome: {
                kind: 'success',
                text: `Swarm active (${fixture.snapshot.swarmId})`,
              },
            }}
            t={t}
          />
          <SwarmToolCard
            phase="result"
            toolName="swarm"
            block={{
              kind: 'result',
              call: {
                argsRaw: JSON.stringify({ action: 'status', title: fixture.snapshot.title }),
              },
              content: [{ type: 'text', text: JSON.stringify(fixture.snapshot.counts) }],
            }}
            t={t}
          />
          <SwarmRunPanel
            snapshot={fixture.snapshot}
            prefsStore={activeUiStore}
            t={t}
            onOpenBoard={() => selectBoardTab('board')}
            onOpenGraph={() => selectBoardTab('graph')}
            onOpenWorkerChat={(member) => setOpenedChat(member)}
          />
        </div>
        <div className={css['boardBox']}>
          <SwarmBoardTab
            syncState={syncState}
            initialTab={boardTab}
            prefsStore={activeUiStore}
            t={t}
            onRetry={() => activePgStore.update((prev) => ({ ...prev, syncMode: 'ready' }))}
            onOpenWorkerChat={(member) => setOpenedChat(member)}
          />
        </div>
      </div>
    </div>
  )
}
