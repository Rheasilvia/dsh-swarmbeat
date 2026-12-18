import type { PropsLocale, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SWARM_LOCALE_NAMESPACE, SwarmLocaleKey } from '@client/domain/locales'
import { SwarmStagePipWindow } from '@client/features/board/SwarmStagePipWindow'
import { useBoardSync } from '@client/hooks/useBoardSync'
import { useStageSwarmRuntime, useUiPreferences } from '@client/hooks/useUiPreferences'
import type { BoardSyncStore } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import { useSessionSwarmProjection } from './host-state.ts'
import { withSlotErrorBoundary } from './slots.ts'

type StagePipOverlaySlotProps = PropsRuntime<'conversation.input.overlay'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type SessionsHook = StagePipOverlaySlotProps['useSessions']

type PortalTarget = 'pending' | 'embedded' | HTMLElement | null

function resolvePipPortalTarget(anchor: HTMLElement | null): PortalTarget {
  if (anchor === null) return 'pending'
  if (anchor.closest('[data-conversation-variant="embedded"]') !== null) return 'embedded'
  const el =
    anchor.closest('[data-conversation-content]') ?? anchor.closest('[data-conversation-session]')
  return el instanceof HTMLElement ? el : null
}

interface BoundStagePipProps {
  readonly sessionId: string
  readonly useSessions: SessionsHook
  readonly t: Translate<SwarmLocaleKey>
  readonly syncStore: BoardSyncStore
  readonly uiPrefsStore: UiPreferencesStore
  readonly onOpenBoardStage: (swarmId: string, artifactId?: string) => void
}

function BoundStagePip({
  sessionId,
  useSessions,
  t,
  syncStore,
  uiPrefsStore,
  onOpenBoardStage,
}: BoundStagePipProps) {
  const anchorRef = useRef<HTMLSpanElement>(null)
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  const swarmId = snapshot?.swarmId ?? null
  const prefs = useUiPreferences(uiPrefsStore)
  const runtime = useStageSwarmRuntime(uiPrefsStore, swarmId)

  const [portalTarget, setPortalTarget] = useState<PortalTarget>('pending')

  useLayoutEffect(() => {
    setPortalTarget(resolvePipPortalTarget(anchorRef.current))
  }, [sessionId, swarmId])

  const activePortal = portalTarget !== 'pending' && portalTarget !== 'embedded'
  const syncState = useBoardSync(
    syncStore,
    activePortal && snapshot !== null && (!snapshot.finished || runtime.open)
      ? snapshot.swarmId
      : null,
  )

  useEffect(() => {
    if (!activePortal || snapshot === null || snapshot.finished || syncState.status !== 'ready') {
      return
    }
    if (
      syncState.data.stage.artifacts.length > 0 &&
      prefs.stage.autoOpenStage &&
      !runtime.open &&
      !runtime.userClosed
    ) {
      uiPrefsStore.updateStageRuntime(snapshot.swarmId, (cur) =>
        cur.open || cur.userClosed ? cur : { ...cur, open: true },
      )
    }
  }, [
    activePortal,
    prefs.stage.autoOpenStage,
    runtime.open,
    runtime.userClosed,
    snapshot,
    syncState,
    uiPrefsStore,
  ])

  const pipElement =
    activePortal && snapshot !== null ? (
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={uiPrefsStore}
        t={t}
        onDockToBoardTab={() => onOpenBoardStage(snapshot.swarmId)}
      />
    ) : null

  return (
    <>
      <span ref={anchorRef} hidden />
      {pipElement !== null
        ? portalTarget !== 'pending' && portalTarget !== 'embedded' && portalTarget !== null
          ? createPortal(pipElement, portalTarget)
          : pipElement
        : null}
    </>
  )
}

export function createStagePipSlot(
  syncStore: BoardSyncStore,
  uiPrefsStore: UiPreferencesStore,
  fallbackT: Translate<SwarmLocaleKey>,
  onOpenBoardStage: (swarmId: string, artifactId?: string) => void,
) {
  return withSlotErrorBoundary(
    function StagePipSlot(props: StagePipOverlaySlotProps) {
      if (!props.sessionId || typeof props.useSessions !== 'function') {
        return null
      }
      return createElement(BoundStagePip, {
        sessionId: props.sessionId,
        useSessions: props.useSessions,
        t: typeof props.t === 'function' ? props.t : fallbackT,
        syncStore,
        uiPrefsStore,
        onOpenBoardStage,
      })
    },
    { getResetKeys: (props) => [props.sessionId] },
  )
}
