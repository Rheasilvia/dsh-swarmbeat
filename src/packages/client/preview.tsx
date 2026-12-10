import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import type { SwarmMemberView } from '../protocol/index.ts'
import {
  colorForBoardAgent,
  extractLeadingBoardStatusTag,
  isStrictLegacyBoardWakeEnvelope,
  parseBoardWakePayload,
} from './lib/board-wake-parser.ts'
import {
  SWARM_SCENARIO_FIXTURES,
  type PreviewScenarioId,
  type SwarmScenarioFixture,
} from './lib/fixtures.ts'
import {
  computeReplayStepDelayMs,
  deriveGraphTimeline,
  formatDurationSpan,
} from './lib/graph-timeline.ts'
import { en, zh, type SwarmLocaleKey } from './lib/locales.ts'
import { SWARM_RUN_NODE_KIND, swarmRunConversationDefinition } from './lib/swarm-run-definition.ts'
import { createStaticBoardSyncState } from './lib/board-sync-store.ts'
import type {
  BoardOverviewState,
  BoardSyncState,
  SwarmBoardViewTab,
} from './lib/board-sync-types.ts'
import { SwarmBoardTab } from './lib/SwarmBoardTab.tsx'
import { SwarmCommandCard, SwarmToolCard, SwarmTurnTailCard } from './lib/SwarmChatCards.tsx'
import { SwarmCommandPill, swarmCommandUserTextRule } from './lib/SwarmCommandPill.tsx'
import { SwarmGraphPanel } from './lib/SwarmGraphPanel.tsx'
import {
  SWARM_LEGACY_WAKE_RULE_ID,
  SwarmLegacyWakeBubble,
  swarmLegacyWakeUserTextRule,
} from './lib/SwarmLegacyWakeBubble.tsx'
import { SwarmRunPanel } from './lib/SwarmRunPanel.tsx'
import { SwarmSessionSection } from './lib/SwarmSessionSection.tsx'
import { SwarmStatusBar } from './lib/SwarmStatusBar.tsx'
import { SwarmTurnTriggerView } from './lib/SwarmTurnTriggerView.tsx'

export type PreviewLocale = 'en' | 'zh'
export type OverviewPresetMode = 'live' | 'stale' | 'empty' | 'error'
export type SyncPresetMode = 'ready' | 'loading' | 'error' | 'reconnecting' | 'degraded'

export {
  SWARM_LEGACY_WAKE_RULE_ID,
  SWARM_RUN_NODE_KIND,
  SWARM_SCENARIO_FIXTURES,
  SwarmBoardTab,
  SwarmCommandCard,
  SwarmCommandPill,
  SwarmGraphPanel,
  SwarmLegacyWakeBubble,
  SwarmRunPanel,
  SwarmSessionSection,
  SwarmStatusBar,
  SwarmToolCard,
  SwarmTurnTailCard,
  SwarmTurnTriggerView,
  colorForBoardAgent,
  computeReplayStepDelayMs,
  createStaticBoardSyncState,
  deriveGraphTimeline,
  extractLeadingBoardStatusTag,
  formatDurationSpan,
  isStrictLegacyBoardWakeEnvelope,
  parseBoardWakePayload,
  swarmCommandUserTextRule,
  swarmLegacyWakeUserTextRule,
  swarmRunConversationDefinition,
  type BoardOverviewState,
  type BoardSyncState,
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
  const [syncMode, setSyncMode] = useState<SyncPresetMode>('ready')
  const [boardTab, setBoardTab] = useState<SwarmBoardViewTab>('board')
  const [openedChat, setOpenedChat] = useState<SwarmMemberView | null>(null)

  const t = createClientTranslator(locale)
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
        ? { status: 'error', error: t('overview.sampleError') }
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
          border: '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18))',
          background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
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
              border: '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18))',
              background: 'var(--dsw-alias-bg-module-platform, rgba(128, 128, 128, 0.12))',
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
                border: '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18))',
                background: 'var(--dsw-alias-bg-module-platform, rgba(128, 128, 128, 0.12))',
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
                  ? '1px solid var(--dsw-alias-state-business-primary, #4d6bfe)'
                  : '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18))',
              background:
                scenario === id
                  ? 'var(--dsw-alias-state-business-primary, #4d6bfe)'
                  : 'var(--dsw-alias-bg-layer-2, #ffffff)',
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
          aria-label={t('playground.syncMode')}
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
              setSyncMode(next)
            }
          }}
          style={{
            minHeight: '36px',
            padding: '6px 10px',
            borderRadius: '8px',
            border: '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18))',
            background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
            color: 'inherit',
            fontSize: '12px',
          }}
        >
          {(['ready', 'loading', 'error', 'reconnecting', 'degraded'] as const).map((mode) => (
            <option key={mode} value={mode}>
              {`${t('playground.syncMode')}: ${t(`playground.syncMode.${mode}`)}`}
            </option>
          ))}
        </select>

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
            border: '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18))',
            background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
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
            border: '1px solid var(--dsw-alias-state-business-primary, #4d6bfe)',
            background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 }}>
          <SwarmSessionSection
            snapshot={fixture.snapshot}
            t={t}
            onOpenBoard={() => setBoardTab('board')}
          />
          <div
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18))',
              background: 'var(--dsw-alias-bg-layer-2, transparent)',
              fontSize: '13px',
            }}
          >
            <SwarmCommandPill
              raw="/agy-swarm"
              interactive
              t={t}
              onOpenBoard={() => setBoardTab('board')}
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
                    text: [
                      `[board] 1 message from ${fixture.snapshot.latest_post?.agent ?? 'coordinator'} (#${String(fixture.snapshot.latest_post?.seq ?? 1)})`,
                      '(wake mode: mentions)',
                      `trigger: #${String(fixture.snapshot.latest_post?.seq ?? 1)}`,
                      'You still get every message since your cursor; nothing is lost.',
                      '',
                      `**#${String(fixture.snapshot.latest_post?.seq ?? 1)} @${fixture.snapshot.latest_post?.agent ?? 'coordinator'}**: ${fixture.snapshot.latest_post?.preview ?? fixture.snapshot.title}`,
                      '',
                      'Cursor: you have read up to #0. Use read_board{since:0} to page, then swarm_wait{since:<last seq you read>} when you are done.',
                    ].join('\n'),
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
            onOpenBoard={() => setBoardTab('board')}
          />
          <div
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.18))',
              background: 'var(--dsw-alias-bg-layer-2, transparent)',
            }}
          >
            <SwarmLegacyWakeBubble
              raw={[
                `[board] 1 message from ${fixture.snapshot.latest_post?.agent ?? 'coordinator'} (#${String(fixture.snapshot.latest_post?.seq ?? 1)})`,
                '(wake mode: mentions)',
                `trigger: #${String(fixture.snapshot.latest_post?.seq ?? 1)}`,
                'You still get every message since your cursor; nothing is lost.',
                '',
                `**#${String(fixture.snapshot.latest_post?.seq ?? 1)} @${fixture.snapshot.latest_post?.agent ?? 'coordinator'}**: ${fixture.snapshot.latest_post?.preview ?? fixture.snapshot.title}`,
                '',
                'Cursor: you have read up to #0. Use read_board{since:0} to page, then swarm_wait{since:<last seq you read>} when you are done.',
              ].join('\n')}
              interactive
              t={t}
              onOpenBoard={() => setBoardTab('board')}
            />
          </div>
          <SwarmStatusBar
            snapshot={fixture.snapshot}
            t={t}
            onOpenBoard={() => setBoardTab('board')}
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
            t={t}
            onOpenBoard={() => setBoardTab('board')}
            onOpenGraph={() => setBoardTab('graph')}
            onOpenWorkerChat={(member) => setOpenedChat(member)}
          />
          <SwarmTurnTailCard
            snapshot={fixture.snapshot}
            t={t}
            onOpenBoard={() => setBoardTab('board')}
          />
        </div>
        <div
          style={{
            height: '620px',
            borderRadius: '12px',
            border: '1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22))',
            background: 'var(--dsw-alias-bg-layer-2, transparent)',
            overflow: 'hidden',
            minWidth: 0,
          }}
        >
          <SwarmBoardTab
            syncState={syncState}
            initialTab={boardTab}
            t={t}
            onRetry={() => setSyncMode('ready')}
            onOpenWorkerChat={(member) => setOpenedChat(member)}
          />
        </div>
      </div>
    </div>
  )
}
