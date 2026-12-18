import { normalizePromptSuggestionText, type SwarmProjectionSnapshot } from '@shared'

export type PromptSuggestionOrigin = 'coordinator' | 'post-done'

export interface ResolvedPromptSuggestion {
  readonly text: string
  readonly origin: PromptSuggestionOrigin
  readonly seq: number
}

export interface PromptSuggestionSessionDismissal {
  readonly seq: number
  readonly text: string
  readonly head: number
  readonly finished: boolean
}

export interface PromptSuggestionDismissalStore {
  getSession(this: void, sessionId: string): PromptSuggestionSessionDismissal | null
  subscribe(this: void, listener: () => void): () => void
  dismiss(
    this: void,
    sessionId: string,
    snapshot: SwarmProjectionSnapshot,
    resolved: ResolvedPromptSuggestion,
  ): void
  consumeOnSubmit(
    this: void,
    sessionId: string,
    snapshot: SwarmProjectionSnapshot | null | undefined,
  ): void
}

export function resolvePromptSuggestion(
  snapshot: SwarmProjectionSnapshot | null | undefined,
  dismissal?: PromptSuggestionSessionDismissal | null,
): ResolvedPromptSuggestion | null {
  const raw = snapshot?.prompt_suggestion
  if (snapshot == null || raw == null) {
    return null
  }
  const text = normalizePromptSuggestionText(raw.text)
  if (text === undefined) {
    return null
  }
  const origin: PromptSuggestionOrigin = snapshot.finished ? 'post-done' : 'coordinator'
  if (
    dismissal != null &&
    dismissal.seq === raw.seq &&
    dismissal.text === text &&
    dismissal.finished === snapshot.finished &&
    (snapshot.finished || snapshot.head <= dismissal.head)
  ) {
    return null
  }
  return { text, origin, seq: raw.seq }
}

function isSameDismissal(
  prev: PromptSuggestionSessionDismissal | undefined,
  next: PromptSuggestionSessionDismissal,
): boolean {
  return (
    prev !== undefined &&
    prev.seq === next.seq &&
    prev.text === next.text &&
    prev.head === next.head &&
    prev.finished === next.finished
  )
}

export function createPromptSuggestionDismissalStore(): PromptSuggestionDismissalStore {
  const sessions = new Map<string, PromptSuggestionSessionDismissal>()
  const listeners = new Set<() => void>()

  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }

  const record = (sessionId: string, entry: PromptSuggestionSessionDismissal) => {
    const prev = sessions.get(sessionId)
    if (isSameDismissal(prev, entry)) {
      return
    }
    sessions.set(sessionId, entry)
    notify()
  }

  return {
    getSession(sessionId) {
      return sessions.get(sessionId) ?? null
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dismiss(sessionId, snapshot, resolved) {
      record(sessionId, {
        seq: resolved.seq,
        text: resolved.text,
        head: snapshot.head,
        finished: snapshot.finished,
      })
    },
    consumeOnSubmit(sessionId, snapshot) {
      const raw = snapshot?.prompt_suggestion
      if (snapshot == null || raw == null) {
        return
      }
      const text = normalizePromptSuggestionText(raw.text)
      if (text === undefined) {
        return
      }
      record(sessionId, {
        seq: raw.seq,
        text,
        head: snapshot.head,
        finished: snapshot.finished,
      })
    },
  }
}
