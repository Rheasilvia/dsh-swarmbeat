import type { InputActions, InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentType } from 'react'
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
) {
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  const dismissal = useSyncExternalStore(dismissalStore.subscribe, () =>
    dismissalStore.getSession(sessionId),
  )
  const syncState = useBoardSync(
    syncStore,
    snapshot !== null && !snapshot.finished ? snapshot.swarmId : null,
  )
  return { snapshot, dismissal, context: promptSuggestionContextFromSync(syncState, t) }
}

function findComposerCard(element: Element | null): Element | null {
  if (element === null) return null
  return (
    element.closest('[data-composer-card]') ??
    element.closest('[data-composer-overlay]')?.parentElement ??
    null
  )
}

function focusComposerInput(element: Element | null): void {
  const inputEl = findComposerCard(element)?.querySelector('[data-composer-input]')
  if (inputEl instanceof HTMLElement) {
    inputEl.focus()
  }
}

function hasFocusInsideComposer(scrollEl: HTMLElement): boolean {
  const active = scrollEl.ownerDocument.activeElement
  if (active === null) return false
  const inputEl = scrollEl.querySelector('[data-composer-input]')
  return inputEl instanceof HTMLElement ? inputEl.contains(active) : scrollEl.contains(active)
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
    dismissalStore.dismiss(latest.sessionId, latest.snapshot, suggestion)
  }
}

function useComposerSuggestionState(
  sessionId: string,
  useSessions: SessionsHook,
  useInput: InputHook,
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
  t?: Translate<SwarmLocaleKey>,
) {
  const { snapshot, dismissal, context } = usePromptSuggestionSlotData(
    sessionId,
    useSessions,
    dismissalStore,
    syncStore,
    t,
  )
  const phase = useInput((state) => state.phase)
  const draft = useInput((state) => state.draft)
  const attachmentCount = useInput((state) => state.attachmentIds.length)
  const canAccept = phase === 'plain' && draft === '' && attachmentCount === 0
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
}

function BoundComposerSuggestion({
  sessionId,
  useSessions,
  useInput,
  inputActions,
  t,
  dismissalStore,
  syncStore,
}: BoundComposerSlotProps) {
  const anchor = useRef<HTMLSpanElement>(null)
  const { snapshot, dismissal, context, phase, canAccept } = useComposerSuggestionState(
    sessionId,
    useSessions,
    useInput,
    dismissalStore,
    syncStore,
    t,
  )

  const latestRef = useRef<LatestSuggestionState>({
    sessionId,
    snapshot,
    dismissal,
    context,
    canAccept,
    inputActions,
  })
  const prevPhaseRef = useRef<InputState['phase'] | null>(phase)

  useLayoutEffect(() => {
    latestRef.current = { sessionId, snapshot, dismissal, context, canAccept, inputActions }
  }, [canAccept, context, dismissal, inputActions, sessionId, snapshot])

  useEffect(() => {
    const prev = prevPhaseRef.current
    prevPhaseRef.current = phase
    if (
      snapshot !== null &&
      (phase === 'sending' || phase === 'submitting') &&
      prev !== 'sending' &&
      prev !== 'submitting'
    ) {
      dismissalStore.consumeOnSubmit(sessionId, snapshot, latestRef.current.context)
    }
  }, [dismissalStore, phase, sessionId, snapshot])

  useLayoutEffect(() => {
    const card = findComposerCard(anchor.current)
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
  }, [dismissalStore])

  return <span ref={anchor} hidden />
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
  const anchor = useRef<HTMLSpanElement>(null)
  const { snapshot, dismissal, context, canAccept } = useComposerSuggestionState(
    sessionId,
    useSessions,
    useInput,
    dismissalStore,
    syncStore,
    t,
  )
  if (typeof t !== 'function') return null

  const handleFill = (text: string) => {
    inputActions.setDraft(text)
    focusComposerInput(anchor.current)
  }

  return (
    <>
      <span ref={anchor} hidden />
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
        />
      )
    },
    { getResetKeys: (props: P) => [props.sessionId] },
  )
}

export function createComposerSuggestionOverlaySlot(
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
) {
  return createBoundComposerSlot<OverlaySlotProps>(
    BoundComposerSuggestion,
    dismissalStore,
    syncStore,
  )
}

export function createPromptFillSlot(
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
) {
  return createBoundComposerSlot<LeftSlotProps>(BoundPromptFill, dismissalStore, syncStore)
}
