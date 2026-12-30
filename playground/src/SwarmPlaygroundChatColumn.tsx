import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { memo, useMemo } from 'react'
import type { StageSnapshot, SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import type { UiPreferencesStore } from '@client/prefs'
import type { BoardSyncState } from '@client/sync'
import type { StageHostMode } from '@client/prefs'
import {
  SwarmCommandCard,
  SwarmCommandPill,
  SwarmHistoricalCommandRow,
  SwarmLegacyWakeBubble,
  SwarmSessionSection,
  SwarmStagePipWindow,
  SwarmStatusBar,
  SwarmToolCard,
  SwarmTurnProcessView,
  SwarmTurnTailWaiting,
  SwarmTurnTriggerView,
  type StageDocumentRenderers,
  type SwarmLocaleKey,
} from '@client/ui'
import type { CombinedPlaygroundLocaleKey } from './locales.ts'
import { PREVIEW_TURN_PROCESS_NODE } from './preview-state.ts'
import css from './SwarmPlaygroundWorkbench.module.css'
import { SwarmSettingsPreview } from './SwarmSettingsPreview.tsx'

export interface SwarmPlaygroundChatColumnProps {
  readonly snapshot: SwarmProjectionSnapshot
  readonly waitingSnapshot: SwarmProjectionSnapshot
  readonly syncState: BoardSyncState
  readonly uiPrefsStore: UiPreferencesStore
  readonly stage: StageSnapshot
  readonly stageHost: StageHostMode
  readonly stageOpen: boolean
  readonly stageMinimized: boolean
  readonly selectedStageArtifactId: string | null
  readonly stageFetch: typeof fetch
  readonly documentRenderers: StageDocumentRenderers
  readonly wakePayload: string
  readonly previewWaitingSince: number
  readonly turnProcessOpen: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly pt: Translate<CombinedPlaygroundLocaleKey>
  readonly onSetTurnProcessOpen: (open: boolean) => void
  readonly onOpenBoard: () => void
  readonly onOpenStagePip: () => void
  readonly onDockStageToBoard: () => void
  readonly onOpenWorkerChat: (member: SwarmMemberView) => void
}

export const SwarmPlaygroundChatColumn = memo(function SwarmPlaygroundChatColumn({
  snapshot,
  waitingSnapshot,
  syncState,
  uiPrefsStore,
  stage,
  stageHost,
  stageOpen,
  stageMinimized,
  selectedStageArtifactId,
  stageFetch,
  documentRenderers,
  wakePayload,
  previewWaitingSince,
  turnProcessOpen,
  t,
  pt,
  onSetTurnProcessOpen,
  onOpenBoard,
  onOpenStagePip,
  onDockStageToBoard,
  onOpenWorkerChat,
}: SwarmPlaygroundChatColumnProps) {
  const turnProcess = useMemo(
    () => ({
      hasContent: true,
      spec: {
        turn: 2,
        controlAnchorSeq: 1,
        processStartSeq: 1,
        answerAnchorSeq: 5,
        answerStep: 1,
        inlineReasoning: false,
        messageCount: 0,
        toolCallCount: 2,
        subagentCount: 0,
      },
      foldable: true,
      open: turnProcessOpen,
      setOpen: onSetTurnProcessOpen,
    }),
    [onSetTurnProcessOpen, turnProcessOpen],
  )

  const turnTriggerNode = useMemo(
    () => ({
      data: {
        time: Date.parse(snapshot.latest_post?.time ?? '2026-12-10T12:00:00.000Z'),
        content: [{ type: 'text' as const, text: wakePayload }],
        source: {
          kind: 'agy-swarm/board-wake' as const,
          form: 'notice' as const,
          summary:
            snapshot.latest_post !== undefined && snapshot.latest_post !== null
              ? `#${String(snapshot.latest_post.seq)} @${snapshot.latest_post.agent}: ${snapshot.latest_post.preview}`
              : snapshot.title,
        },
      },
    }),
    [snapshot.latest_post, snapshot.title, wakePayload],
  )

  const commandCardNode = useMemo(
    () => ({
      args: '',
      outcome: {
        kind: 'success' as const,
        text: `Swarm active (${snapshot.swarmId})`,
      },
    }),
    [snapshot.swarmId],
  )

  const toolCardBlock = useMemo(
    () => ({
      kind: 'result' as const,
      call: {
        argsRaw: JSON.stringify({ action: 'status', title: snapshot.title }),
      },
      content: [{ type: 'text' as const, text: JSON.stringify(snapshot.counts) }],
    }),
    [snapshot.counts, snapshot.title],
  )

  return (
    <div className={css['leftCol']}>
      <h2 className={css['srOnly']}>{pt('playground.previewHeading')}</h2>
      {syncState.status === 'ready' &&
      stageHost === 'pip' &&
      stageOpen &&
      stage.artifacts.length > 0 ? (
        <div className={css['pipStagePreview']} aria-label={pt('playground.stagePreviewLabel')}>
          <SwarmStagePipWindow
            syncState={syncState}
            prefsStore={uiPrefsStore}
            t={t}
            fetchImpl={stageFetch}
            documentRenderers={documentRenderers}
            onDockToBoardTab={onDockStageToBoard}
          />
        </div>
      ) : null}
      <SwarmSessionSection
        snapshot={snapshot}
        t={t}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
      />
      <SwarmTurnProcessView
        node={PREVIEW_TURN_PROCESS_NODE}
        turnProcess={turnProcess}
        turnSwarm={{ finished: false, hasWorkers: true }}
        t={t}
      />
      <SwarmTurnTailWaiting
        snapshot={waitingSnapshot}
        isLatestTurn
        sessionRunning={false}
        waitingSince={previewWaitingSince}
        t={t}
      />
      <div className={css['commandLine']}>
        <SwarmCommandPill raw="/swarmit" interactive t={t} onOpenBoard={onOpenBoard} />
        <span>{snapshot.title}</span>
      </div>
      <SwarmTurnTriggerView node={turnTriggerNode} t={t} onOpenBoard={onOpenBoard} />
      <div className={css['cardBox']}>
        <SwarmLegacyWakeBubble raw={wakePayload} interactive t={t} onOpenBoard={onOpenBoard} />
      </div>
      <SwarmStatusBar
        snapshot={snapshot}
        t={t}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
        stage={stage}
        stageHost={stageHost}
        stageOpen={stageOpen}
        stageMinimized={stageMinimized}
        selectedStageArtifactId={selectedStageArtifactId}
        onOpenStagePip={onOpenStagePip}
        onOpenStageBoard={onDockStageToBoard}
      />
      <SwarmCommandCard node={commandCardNode} t={t} />
      <SwarmHistoricalCommandRow raw="/beat" t={t} onOpenBoard={onOpenBoard} />
      <SwarmToolCard phase="result" toolName="swarm" block={toolCardBlock} t={t} />
      <SwarmSettingsPreview t={t} pt={pt} />
    </div>
  )
})
