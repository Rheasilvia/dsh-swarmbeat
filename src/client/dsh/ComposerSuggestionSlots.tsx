import type { InputActions, InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react'
import type { SwarmProjectionSnapshot } from '@shared'
import type { SWARM_LOCALE_NAMESPACE, SwarmLocaleKey } from '@client/domain/locales'
import {
  resolvePromptSuggestion,
  type PromptSuggestionDismissalStore,
  type PromptSuggestionSessionDismissal,
  type ResolvePromptSuggestionContext,
} from '@client/domain/prompt-suggestion'
import { SwarmPromptFillButton } from '@client/features/session/SwarmPromptFillButton'
import { useBoardSync } from '@client/hooks/useBoardSync'
import type { BoardSyncState, BoardSyncStore } from '@client/state/board-sync'
import { useSessionSwarmProjection } from './host-state.ts'
import {
  findComposerCardFromAnchor,
  focusComposerInputFromAnchor,
  hasFocusInsideComposer,
  type MountedComposerRegistry,
} from './composer-bridge.ts'
import { withSlotErrorBoundary } from './slots.ts'

type SessionsHook = PropsRuntime<'conversation.input.overlay'>['useSessions']
type InputHook = PropsRuntime<'conversation.input.overlay'>['useInput']

type OverlaySlotProps = PropsRuntime<'conversation.input.overlay'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type LeftSlotProps = PropsRuntime<'conversation.input.left'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

interface LatestSuggestionState {
  readonly sessionId: string
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly dismissal: PromptSuggestionSessionDismissal | null
  readonly context: ResolvePromptSuggestionContext
  readonly canAccept: boolean
  readonly inputActions: InputActions
}

export function promptSuggestionContextFromSync(
  syncState: BoardSyncState,
  t?: Translate<SwarmLocaleKey>,
): ResolvePromptSuggestionContext {
  if (syncState.status !== 'ready') return { t }
  const { messages, overview, stage } = syncState.data
  return {
    messages,
    overview: overview.status === 'ready' ? overview.view : null,
    stage,
    t,
  }
}

export function usePromptSuggestionSlotData(
  sessionId: string,
  useSessions: SessionsHook,
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
  t?: Translate<SwarmLocaleKey>,
  enabled = true,
) {
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  const getDismissal = useCallback(
    () => dismissalStore.getSession(sessionId),
    [dismissalStore, sessionId],
  )
  const dismissal = useSyncExternalStore(dismissalStore.subscribe, getDismissal)
  const syncState = useBoardSync(
    syncStore,
    enabled && snapshot !== null && !snapshot.finished ? snapshot.swarmId : null,
  )
  const readyMessages = syncState.status === 'ready' ? syncState.data.messages : undefined
  const readyOverview =
    syncState.status === 'ready'
      ? syncState.data.overview.status === 'ready'
        ? syncState.data.overview.view
        : null
      : undefined
  const readyStage = syncState.status === 'ready' ? syncState.data.stage : undefined
  const context = useMemo<ResolvePromptSuggestionContext>(
    () =>
      readyMessages !== undefined
        ? {
            messages: readyMessages,
            overview: readyOverview ?? null,
            stage: readyStage ?? null,
            t,
          }
        : { t },
    [readyMessages, readyOverview, readyStage, t],
  )
  return { snapshot, dismissal, context }
}

function handleComposerSuggestionKeyDown(
  event: KeyboardEvent,
  scrollEl: HTMLElement,
  latest: LatestSuggestionState,
  dismissalStore: PromptSuggestionDismissalStore,
): void {
  if (!latest.canAccept || latest.snapshot === null) return
  const keyCode = Reflect.get(event, 'keyCode')
  if (
    event.defaultPrevented ||
    event.isComposing ||
    keyCode === 229 ||
    !hasFocusInsideComposer(scrollEl)
  ) {
    return
  }
  const suggestion = resolvePromptSuggestion(latest.snapshot, latest.dismissal, latest.context)
  if (suggestion === null) return
  if (event.key === 'Tab') {
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    latest.inputActions.setDraft(suggestion.text)
    return
  }
  if (event.key === 'Escape') {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    dismissalStore.dismiss(latest.sessionId, latest.snapshot, suggestion, latest.context)
  }
}

function isComposerReadyForSuggestion(state: InputState): boolean {
  if (state.phase !== 'plain' || state.draft !== '' || state.attachmentIds.length !== 0) {
    return false
  }
  const maybeQueue: unknown = 'queue' in state ? state.queue : undefined
  return !Array.isArray(maybeQueue) || maybeQueue.length === 0
}

function isRootComposerAnchor(node: HTMLElement | null): boolean {
  return node !== null && node.closest('[data-conversation-variant="embedded"]') === null
}

function useComposerAnchor() {
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const [isRoot, setIsRoot] = useState(false)
  const attachAnchor = useCallback((node: HTMLSpanElement | null) => {
    anchorRef.current = node
    if (node !== null) {
      setIsRoot(isRootComposerAnchor(node))
    }
  }, [])
  return { anchorRef, attachAnchor, isRoot }
}

function useComposerSuggestionState(
  sessionId: string,
  useSessions: SessionsHook,
  useInput: InputHook,
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
  t?: Translate<SwarmLocaleKey>,
  enabled = true,
) {
  const { snapshot, dismissal, context } = usePromptSuggestionSlotData(
    sessionId,
    useSessions,
    dismissalStore,
    syncStore,
    t,
    enabled,
  )
  const canAccept = useInput(isComposerReadyForSuggestion)
  const phase = useInput((state) => state.phase)
  return { snapshot, dismissal, context, phase, canAccept }
}

function hasBoundComposerProps(props: {
  readonly sessionId?: unknown
  readonly useSessions?: SessionsHook
  readonly useInput?: InputHook
  readonly inputActions?: InputActions
}): props is {
  readonly sessionId: string
  readonly useSessions: SessionsHook
  readonly useInput: InputHook
  readonly inputActions: InputActions
} {
  return (
    typeof props.sessionId === 'string' &&
    props.sessionId.length > 0 &&
    typeof props.useSessions === 'function' &&
    typeof props.useInput === 'function' &&
    props.inputActions !== undefined
  )
}

interface BoundComposerSlotProps {
  readonly sessionId: string
  readonly useSessions: SessionsHook
  readonly useInput: InputHook
  readonly inputActions: InputActions
  readonly t?: Translate<SwarmLocaleKey>
  readonly dismissalStore: PromptSuggestionDismissalStore
  readonly syncStore: BoardSyncStore
  readonly mountedComposers?: MountedComposerRegistry
}

function BoundComposerSuggestion({
  sessionId,
  useSessions,
  useInput,
  inputActions,
  t,
  dismissalStore,
  syncStore,
  mountedComposers,
}: BoundComposerSlotProps) {
  const { anchorRef: anchor, attachAnchor, isRoot: isRootComposer } = useComposerAnchor()
  const { snapshot, dismissal, context, phase, canAccept } = useComposerSuggestionState(
    sessionId,
    useSessions,
    useInput,
    dismissalStore,
    syncStore,
    t,
    isRootComposer,
  )

  const latestRef = useRef<LatestSuggestionState>({
    sessionId,
    snapshot,
    dismissal,
    context,
    canAccept,
    inputActions,
  })
  const prevPhaseRef = useRef<{
    readonly sessionId: string
    readonly phase: InputState['phase']
  }>({ sessionId, phase })

  useEffect(() => {
    if (!isRootComposer || mountedComposers === undefined) return
    return mountedComposers.register(sessionId)
  }, [isRootComposer, mountedComposers, sessionId])

  useLayoutEffect(() => {
    latestRef.current = { sessionId, snapshot, dismissal, context, canAccept, inputActions }
  }, [canAccept, context, dismissal, inputActions, sessionId, snapshot])

  useEffect(() => {
    const prev = prevPhaseRef.current
    prevPhaseRef.current = { sessionId, phase }
    const prevPhase = prev.sessionId === sessionId ? prev.phase : null
    if (
      snapshot !== null &&
      (phase === 'sending' || phase === 'submitting') &&
      prevPhase !== 'sending' &&
      prevPhase !== 'submitting'
    ) {
      dismissalStore.consumeOnSubmit(sessionId, snapshot, latestRef.current.context)
    }
  }, [dismissalStore, phase, sessionId, snapshot])

  useLayoutEffect(() => {
    const card = findComposerCardFromAnchor(anchor.current)
    if (card === null) return
    let attachedScroll: HTMLElement | null = null
    const onKeyDown = (event: KeyboardEvent) => {
      if (attachedScroll !== null) {
        handleComposerSuggestionKeyDown(event, attachedScroll, latestRef.current, dismissalStore)
      }
    }
    const detach = () => {
      attachedScroll?.removeEventListener('keydown', onKeyDown)
      attachedScroll = null
    }
    const syncScrollBinding = () => {
      if (attachedScroll?.isConnected && card.contains(attachedScroll)) return
      const nextEl = card.querySelector('[data-input-scroll]')
      const nextScroll = nextEl instanceof HTMLElement ? nextEl : null
      if (nextScroll === attachedScroll) return
      detach()
      if (nextScroll !== null) {
        nextScroll.addEventListener('keydown', onKeyDown)
        attachedScroll = nextScroll
      }
    }
    syncScrollBinding()
    const observer = new MutationObserver(syncScrollBinding)
    observer.observe(card, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      detach()
    }
  }, [anchor, dismissalStore, sessionId])

  return <span ref={attachAnchor} hidden />
}

function BoundPromptFill({
  sessionId,
  useSessions,
  useInput,
  inputActions,
  t,
  dismissalStore,
  syncStore,
}: BoundComposerSlotProps) {
  const { anchorRef: anchor, attachAnchor, isRoot: isRootComposer } = useComposerAnchor()
  const { snapshot, dismissal, context, canAccept } = useComposerSuggestionState(
    sessionId,
    useSessions,
    useInput,
    dismissalStore,
    syncStore,
    t,
    isRootComposer,
  )
  if (typeof t !== 'function') return <span ref={attachAnchor} hidden />

  const handleFill = (text: string) => {
    inputActions.setDraft(text)
    focusComposerInputFromAnchor(anchor.current)
  }

  return (
    <>
      <span ref={attachAnchor} hidden />
      <SwarmPromptFillButton
        snapshot={snapshot}
        dismissal={dismissal}
        {...context}
        canAccept={canAccept}
        t={t}
        onFill={handleFill}
      />
    </>
  )
}

function createBoundComposerSlot<P extends OverlaySlotProps | LeftSlotProps>(
  Component: ComponentType<BoundComposerSlotProps>,
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
  mountedComposers?: MountedComposerRegistry,
) {
  return withSlotErrorBoundary(
    function BoundComposerSlot(props: P) {
      if (!hasBoundComposerProps(props)) return null
      return (
        <Component
          sessionId={props.sessionId}
          useSessions={props.useSessions}
          useInput={props.useInput}
          inputActions={props.inputActions}
          {...(typeof props.t === 'function' ? { t: props.t } : {})}
          dismissalStore={dismissalStore}
          syncStore={syncStore}
          {...(mountedComposers !== undefined ? { mountedComposers } : {})}
        />
      )
    },
    { getResetKeys: (props: P) => [props.sessionId] },
  )
}

export function createComposerSuggestionOverlaySlot(
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
  mountedComposers?: MountedComposerRegistry,
) {
  return createBoundComposerSlot<OverlaySlotProps>(
    BoundComposerSuggestion,
    dismissalStore,
    syncStore,
    mountedComposers,
  )
}

export function createPromptFillSlot(
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
) {
  return createBoundComposerSlot<LeftSlotProps>(BoundPromptFill, dismissalStore, syncStore)
}
