import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { memo, useMemo } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import {
  SwarmCommandCard,
  SwarmCommandPill,
  SwarmLegacyWakeBubble,
  SwarmSessionSection,
  SwarmStatusBar,
  SwarmToolCard,
  SwarmTurnProcessView,
  SwarmTurnTailWaiting,
  SwarmTurnTriggerView,
  type SwarmLocaleKey,
} from '@client/ui'
import type { CombinedPlaygroundLocaleKey } from './locales.ts'
import { PREVIEW_TURN_PROCESS_NODE } from './preview-state.ts'
import css from './SwarmPlaygroundWorkbench.module.css'
import { SwarmSettingsPreview } from './SwarmSettingsPreview.tsx'

export interface SwarmPlaygroundChatColumnProps {
  readonly snapshot: SwarmProjectionSnapshot
  readonly waitingSnapshot: SwarmProjectionSnapshot
  readonly wakePayload: string
  readonly previewWaitingSince: number
  readonly turnProcessOpen: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly pt: Translate<CombinedPlaygroundLocaleKey>
  readonly onSetTurnProcessOpen: (open: boolean) => void
  readonly onOpenBoard: () => void
  readonly onOpenWorkerChat: (member: SwarmMemberView) => void
}

export const SwarmPlaygroundChatColumn = memo(function SwarmPlaygroundChatColumn({
  snapshot,
  waitingSnapshot,
  wakePayload,
  previewWaitingSince,
  turnProcessOpen,
  t,
  pt,
  onSetTurnProcessOpen,
  onOpenBoard,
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
      />
      <SwarmCommandCard node={commandCardNode} t={t} />
      <SwarmToolCard phase="result" toolName="swarm" block={toolCardBlock} t={t} />
      <SwarmSettingsPreview t={t} pt={pt} />
    </div>
  )
})
