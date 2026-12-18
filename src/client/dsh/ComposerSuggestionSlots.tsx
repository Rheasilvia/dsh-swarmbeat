import type { InputActions, InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { SwarmProjectionSnapshot } from '@shared'
import type { SWARM_LOCALE_NAMESPACE } from '@client/domain/locales'
import {
  resolvePromptSuggestion,
  type PromptSuggestionDismissalStore,
  type PromptSuggestionSessionDismissal,
} from '@client/domain/prompt-suggestion'
import { SwarmPromptFillButton } from '@client/features/session/SwarmPromptFillButton'
import { useSessionSwarmProjection } from './host-state.ts'
import { withSlotErrorBoundary } from './slots.ts'

type SessionsHook = PropsRuntime<'conversation.input.overlay'>['useSessions']
type InputHook = <R>(selector: (state: InputState) => R) => R

type OverlaySlotProps = Partial<PropsRuntime<'conversation.input.overlay'>> & {
  readonly sessionId: string
}

type LeftSlotProps = Partial<PropsRuntime<'conversation.input.left'>> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> & {
    readonly sessionId: string
  }

interface LatestSuggestionState {
  readonly sessionId: string
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly dismissal: PromptSuggestionSessionDismissal | null
  readonly canAccept: boolean
  readonly inputActions: InputActions
}

function findComposerCard(element: Element | null): Element | null {
  if (element === null) return null
  return (
    element.closest('[data-composer-card]') ??
    element.closest('[data-composer-overlay]')?.parentElement ??
    null
  )
}

function findComposerScrollElement(card: Element): HTMLElement | null {
  const scrollEl = card.querySelector('[data-input-scroll]')
  return scrollEl instanceof HTMLElement ? scrollEl : null
}

function focusComposerInput(element: Element | null): void {
  const card = findComposerCard(element)
  const inputEl = card?.querySelector('[data-composer-input]')
  if (inputEl instanceof HTMLElement) {
    inputEl.focus()
  }
}

function isPlainEmptyComposer(
  phase: InputState['phase'],
  draft: string,
  attachmentCount: number,
): boolean {
  return phase === 'plain' && draft === '' && attachmentCount === 0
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
  if (!latest.canAccept || latest.snapshot === null) {
    return
  }
  const keyCode = Reflect.get(event, 'keyCode')
  if (event.defaultPrevented || event.isComposing || keyCode === 229) {
    return
  }
  if (!hasFocusInsideComposer(scrollEl)) {
    return
  }
  const suggestion = resolvePromptSuggestion(latest.snapshot, latest.dismissal)
  if (suggestion === null) {
    return
  }
  if (event.key === 'Tab') {
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return
    }
    event.preventDefault()
    latest.inputActions.setDraft(suggestion.text)
    return
  }
  if (event.key === 'Escape') {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return
    }
    event.preventDefault()
    dismissalStore.dismiss(latest.sessionId, latest.snapshot, suggestion)
  }
}

function useComposerSuggestionState(
  sessionId: string,
  useSessions: SessionsHook,
  useInput: InputHook,
  dismissalStore: PromptSuggestionDismissalStore,
) {
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  const dismissal = useSyncExternalStore(dismissalStore.subscribe, () =>
    dismissalStore.getSession(sessionId),
  )
  const phase = useInput((state) => state.phase)
  const draft = useInput((state) => state.draft)
  const attachmentCount = useInput((state) => state.attachmentIds.length)
  const canAccept = isPlainEmptyComposer(phase, draft, attachmentCount)
  return { snapshot, dismissal, phase, canAccept }
}

function hasBoundComposerProps(props: {
  readonly useSessions?: SessionsHook
  readonly useInput?: PropsRuntime<'conversation.input.overlay'>['useInput']
  readonly inputActions?: InputActions
}): props is {
  readonly useSessions: SessionsHook
  readonly useInput: PropsRuntime<'conversation.input.overlay'>['useInput']
  readonly inputActions: InputActions
} {
  return (
    typeof props.useSessions === 'function' &&
    typeof props.useInput === 'function' &&
    props.inputActions !== undefined
  )
}

function BoundComposerSuggestion({
  sessionId,
  useSessions,
  useInput,
  inputActions,
  dismissalStore,
}: {
  readonly sessionId: string
  readonly useSessions: SessionsHook
  readonly useInput: InputHook
  readonly inputActions: InputActions
  readonly dismissalStore: PromptSuggestionDismissalStore
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  const { snapshot, dismissal, phase, canAccept } = useComposerSuggestionState(
    sessionId,
    useSessions,
    useInput,
    dismissalStore,
  )

  const latestRef = useRef<LatestSuggestionState>({
    sessionId,
    snapshot,
    dismissal,
    canAccept,
    inputActions,
  })
  const prevPhaseRef = useRef<InputState['phase'] | null>(phase)

  useLayoutEffect(() => {
    latestRef.current = { sessionId, snapshot, dismissal, canAccept, inputActions }
  }, [canAccept, dismissal, inputActions, sessionId, snapshot])

  useEffect(() => {
    const prev = prevPhaseRef.current
    prevPhaseRef.current = phase
    if (
      snapshot !== null &&
      (phase === 'sending' || phase === 'submitting') &&
      prev !== 'sending' &&
      prev !== 'submitting'
    ) {
      dismissalStore.consumeOnSubmit(sessionId, snapshot)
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
      if (attachedScroll !== null) {
        attachedScroll.removeEventListener('keydown', onKeyDown)
        attachedScroll = null
      }
    }
    const syncScrollBinding = () => {
      const nextScroll = findComposerScrollElement(card)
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
}: {
  readonly sessionId: string
  readonly useSessions: SessionsHook
  readonly useInput: InputHook
  readonly inputActions: InputActions
  readonly t: LeftSlotProps['t']
  readonly dismissalStore: PromptSuggestionDismissalStore
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  const { snapshot, dismissal, canAccept } = useComposerSuggestionState(
    sessionId,
    useSessions,
    useInput,
    dismissalStore,
  )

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
        canAccept={canAccept}
        t={t}
        onFill={handleFill}
      />
    </>
  )
}

export function createComposerSuggestionOverlaySlot(
  dismissalStore: PromptSuggestionDismissalStore,
) {
  return withSlotErrorBoundary(
    function SwarmComposerSuggestionOverlaySlot(props: OverlaySlotProps) {
      if (!hasBoundComposerProps(props)) {
        return null
      }
      return (
        <BoundComposerSuggestion
          sessionId={props.sessionId}
          useSessions={props.useSessions}
          useInput={props.useInput as InputHook}
          inputActions={props.inputActions}
          dismissalStore={dismissalStore}
        />
      )
    },
    { getResetKeys: (props) => [props.sessionId] },
  )
}

export function createPromptFillSlot(dismissalStore: PromptSuggestionDismissalStore) {
  return withSlotErrorBoundary(
    function SwarmPromptFillSlot(props: LeftSlotProps) {
      if (!hasBoundComposerProps(props)) {
        return null
      }
      return (
        <BoundPromptFill
          sessionId={props.sessionId}
          useSessions={props.useSessions}
          useInput={props.useInput as InputHook}
          inputActions={props.inputActions}
          t={props.t}
          dismissalStore={dismissalStore}
        />
      )
    },
    { getResetKeys: (props) => [props.sessionId] },
  )
}
