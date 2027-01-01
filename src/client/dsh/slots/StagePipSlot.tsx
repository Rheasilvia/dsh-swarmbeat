import type { InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  PropsLocale,
  PropsRenderFactories,
  PropsRuntime,
  Translate,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import type { StageArtifactView } from '@shared'
import type { SWARM_LOCALE_NAMESPACE, SwarmLocaleKey } from '@client/domain/locales'
import { SwarmStagePipWindow } from '@client/features/stage/pip/SwarmStagePipWindow'
import { clearStagePlayingArtifact } from '@client/features/stage/selection'
import { useBoardSync } from '@client/hooks/useBoardSync'
import { useStageSwarmRuntime, useUiPreferences } from '@client/hooks/useUiPreferences'
import { isSettledSwarmSnapshot, type BoardSyncStore } from '@client/state/board-sync'
import { resolveStageHost, type UiPreferencesStore } from '@client/state/preferences'
import {
  buildStageArtifactCitation,
  focusComposerInputFromAnchor,
  hasStageArtifactCitation,
  type ComposerBridge,
  type StageArtifactCitation,
} from '@client/dsh/bridges/composer'
import { useLiveSwarmSnapshot, type SwarmLiveStore } from '@client/dsh/bridges/live'
import { withSlotErrorBoundary } from './registry.ts'
import { createDshStageDocumentRenderers } from '@client/dsh/bridges/stage'

type StagePipOverlaySlotProps = PropsRuntime<'conversation.input.overlay'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  Partial<PropsRenderFactories>

type SessionsHook = StagePipOverlaySlotProps['useSessions']
type InputHook = StagePipOverlaySlotProps['useInput']

type PortalTarget = 'pending' | 'embedded' | HTMLElement | null

function resolvePipPortalTarget(anchor: HTMLElement | null): PortalTarget {
  if (anchor === null) return 'pending'
  if (anchor.closest('[data-conversation-variant="embedded"]') !== null) return 'embedded'
  const el =
    anchor.closest('[data-conversation-content]') ?? anchor.closest('[data-conversation-session]')
  return el instanceof HTMLElement ? el : null
}

function ComposerBridgeRegistrar({
  sessionId,
  swarmId,
  useInput,
  inputActions,
  anchorRef,
  composerBridge,
}: {
  readonly sessionId: string
  readonly swarmId: string
  readonly useInput: InputHook
  readonly inputActions: InputActions
  readonly anchorRef: RefObject<HTMLSpanElement | null>
  readonly composerBridge: ComposerBridge
}) {
  const draft = useInput((state) => state.draft)
  const isPlain = useInput((state) => state.phase === 'plain')
  const draftRef = useRef(draft)
  const isPlainRef = useRef(isPlain)

  useLayoutEffect(() => {
    draftRef.current = draft
    isPlainRef.current = isPlain
  }, [draft, isPlain])

  useEffect(() => {
    const target = {
      insertReference(citation: StageArtifactCitation) {
        if (!isPlainRef.current) return
        const current = draftRef.current
        if (current.trim().length === 0) {
          inputActions.setDraft(citation.initialDraft)
        } else if (!hasStageArtifactCitation(current, citation)) {
          const sep = /\s$/u.test(current) ? '' : ' '
          inputActions.setDraft(`${current}${sep}${citation.appendToken} `)
        }
        focusComposerInputFromAnchor(anchorRef.current)
      },
      setCommandDraft(commandToken: string, argsText: string) {
        const token = commandToken.endsWith(' ') ? commandToken : `${commandToken} `
        inputActions.setDraft(`${token}${argsText}`)
        focusComposerInputFromAnchor(anchorRef.current)
      },
    }
    const cleanups = [composerBridge.register(sessionId, target)]
    if (swarmId !== sessionId) {
      cleanups.push(composerBridge.register(swarmId, target))
    }
    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }, [anchorRef, composerBridge, inputActions, sessionId, swarmId])

  return null
}

interface BoundStagePipProps {
  readonly sessionId: string
  readonly useSessions: SessionsHook
  readonly useInput?: InputHook | undefined
  readonly inputActions?: InputActions | undefined
  readonly renderFactorySlot?: unknown
  readonly t: Translate<SwarmLocaleKey>
  readonly syncStore: BoardSyncStore
  readonly liveStore: SwarmLiveStore
  readonly uiPrefsStore: UiPreferencesStore
  readonly composerBridge: ComposerBridge
  readonly onOpenBoardStage: (swarmId: string, artifactId?: string) => void
}

function BoundStagePip({
  sessionId,
  useSessions,
  useInput,
  inputActions,
  renderFactorySlot,
  t,
  syncStore,
  liveStore,
  uiPrefsStore,
  composerBridge,
  onOpenBoardStage,
}: BoundStagePipProps) {
  const anchorRef = useRef<HTMLSpanElement>(null)
  const [portalTarget, setPortalTarget] = useState<PortalTarget>('pending')
  const activePortal = portalTarget !== 'pending' && portalTarget !== 'embedded'
  const snapshot = useLiveSwarmSnapshot(liveStore, sessionId, useSessions, activePortal)
  const swarmId = snapshot?.swarmId ?? null
  const prefs = useUiPreferences(uiPrefsStore)
  const runtime = useStageSwarmRuntime(uiPrefsStore, swarmId)
  const documentRenderers = useMemo(
    () => createDshStageDocumentRenderers(t, { renderFactorySlot }),
    [renderFactorySlot, t],
  )

  const prevSwarmIdRef = useRef<string | null>(swarmId)

  useEffect(() => {
    const prevSwarmId = prevSwarmIdRef.current
    prevSwarmIdRef.current = swarmId
    if (prevSwarmId !== null && prevSwarmId !== swarmId) {
      clearStagePlayingArtifact(uiPrefsStore, prevSwarmId)
    }
  }, [swarmId, uiPrefsStore])

  useLayoutEffect(() => {
    setPortalTarget(resolvePipPortalTarget(anchorRef.current))
  }, [sessionId, swarmId])

  const stageHost = snapshot !== null ? resolveStageHost(prefs, snapshot.swarmId) : prefs.stage.host
  const syncState = useBoardSync(
    syncStore,
    activePortal &&
      snapshot !== null &&
      (!isSettledSwarmSnapshot(snapshot) || (runtime.open && stageHost === 'pip'))
      ? snapshot.swarmId
      : null,
  )

  useEffect(() => {
    if (!activePortal || snapshot === null || snapshot.finished || syncState.status !== 'ready') {
      return
    }
    if (
      stageHost === 'pip' &&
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
    stageHost,
    syncState,
    uiPrefsStore,
  ])

  const canCite = typeof useInput === 'function' && inputActions !== undefined
  const handleReferenceArtifact = useCallback(
    (artifact: StageArtifactView) => {
      const citation = buildStageArtifactCitation(artifact, t)
      const keys = swarmId !== null ? [swarmId, sessionId] : [sessionId]
      composerBridge.insertReference(keys, citation)
    },
    [composerBridge, sessionId, swarmId, t],
  )

  const pipElement =
    activePortal && snapshot !== null ? (
      <SwarmStagePipWindow
        syncState={syncState}
        prefsStore={uiPrefsStore}
        t={t}
        documentRenderers={documentRenderers}
        {...(canCite ? { onReferenceArtifact: handleReferenceArtifact } : {})}
        onDockToBoardTab={() => onOpenBoardStage(snapshot.swarmId)}
      />
    ) : null

  return (
    <>
      <span ref={anchorRef} hidden />
      {activePortal &&
      swarmId !== null &&
      typeof useInput === 'function' &&
      inputActions !== undefined ? (
        <ComposerBridgeRegistrar
          sessionId={sessionId}
          swarmId={swarmId}
          useInput={useInput}
          inputActions={inputActions}
          anchorRef={anchorRef}
          composerBridge={composerBridge}
        />
      ) : null}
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
  liveStore: SwarmLiveStore,
  uiPrefsStore: UiPreferencesStore,
  composerBridge: ComposerBridge,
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
        useInput: typeof props.useInput === 'function' ? props.useInput : undefined,
        inputActions: props.inputActions,
        renderFactorySlot: props.renderFactorySlot,
        t: typeof props.t === 'function' ? props.t : fallbackT,
        syncStore,
        liveStore,
        uiPrefsStore,
        composerBridge,
        onOpenBoardStage,
      })
    },
    { getResetKeys: (props) => [props.sessionId] },
  )
}
