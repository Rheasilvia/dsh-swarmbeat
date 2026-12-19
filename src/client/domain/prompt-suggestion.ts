import {
  normalizePromptSuggestionText,
  type DecoratedBoardMessage,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
} from '@shared'
import { en, type SwarmLocaleKey } from './locales/index.ts'
import {
  cleanPromptMemberName,
  compareIsoTimestamps,
  inferPromptRoundStart,
  resolveBlockerSuggestion,
  type PromptRoundBounds,
  type TranslatePromptKey,
} from './prompt-suggestion-blockers.ts'
import { deriveWorkerSurfaceSummary } from './swarm-surface-state.ts'

export type PromptSuggestionOrigin =
  'blocker' | 'artifact' | 'coordinator' | 'fallback' | 'post-done'

export interface ResolvePromptSuggestionContext {
  readonly messages?: readonly DecoratedBoardMessage[] | undefined
  readonly overview?: SwarmOverviewView | null | undefined
  readonly stage?: StageSnapshot | null | undefined
  readonly t?: ((key: SwarmLocaleKey) => string) | undefined
}

export interface ResolvedPromptSuggestion {
  readonly text: string
  readonly origin: PromptSuggestionOrigin
  readonly seq: number
  readonly artifactSignature?: string
}

export interface PromptSuggestionSessionDismissal extends ResolvedPromptSuggestion {
  readonly head: number
  readonly finished: boolean
  readonly stateKey?: string
}

export interface PromptSuggestionDismissalStore {
  getSession(this: void, sessionId: string): PromptSuggestionSessionDismissal | null
  subscribe(this: void, listener: () => void): () => void
  dismiss(
    this: void,
    id: string,
    snap: SwarmProjectionSnapshot,
    res: ResolvedPromptSuggestion,
    ctx?: ResolvePromptSuggestionContext,
  ): void
  consumeOnSubmit(
    this: void,
    id: string,
    snap: SwarmProjectionSnapshot | null | undefined,
    ctx?: ResolvePromptSuggestionContext,
  ): void
}

type CandidateSelection = {
  readonly candidate: ResolvedPromptSuggestion
  readonly stateKey?: string
  readonly roundStart: number
}

const COORD = 'coordinator'

function isArtifactNewer(a: StageArtifactView, bounds: PromptRoundBounds): boolean {
  if (a.workspaceReleased || (bounds.roundStart > 0 && a.seq <= bounds.roundStart)) return false
  return (
    bounds.floor < 0 ||
    a.seq > bounds.floor ||
    (a.seq === bounds.floor &&
      bounds.coordSeq >= 0 &&
      bounds.coordAt !== undefined &&
      compareIsoTimestamps(a.updatedAt, bounds.coordAt) > 0)
  )
}

function resolveArtifactCandidate(
  stage: StageSnapshot | null | undefined,
  bounds: PromptRoundBounds,
  t: TranslatePromptKey,
): ResolvedPromptSuggestion | null {
  let latest: StageArtifactView | null = null
  for (const a of stage?.artifacts ?? []) {
    if (!isArtifactNewer(a, bounds)) continue
    if (
      latest === null ||
      a.seq > latest.seq ||
      (a.seq === latest.seq && compareIsoTimestamps(a.updatedAt, latest.updatedAt) >= 0)
    ) {
      latest = a
    }
  }
  if (latest === null) return null
  const member = cleanPromptMemberName(latest.member)
  const text = normalizePromptSuggestionText(
    t('input.placeholder.artifact')
      .replace('{target}', member ? ` @${member} ` : '')
      .replace('{title}', latest.title.trim()),
  )
  if (text === undefined) return null
  return {
    text,
    origin: 'artifact',
    seq: latest.seq,
    artifactSignature: `${latest.id}:${String(latest.revision)}:${latest.updatedAt}`,
  }
}

function resolveFallbackCandidate(
  snapshot: SwarmProjectionSnapshot,
  t: TranslatePromptKey,
): { readonly candidate: ResolvedPromptSuggestion; readonly stateKey: string } | null {
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (!summary.coordinatorWaitingForWorkers || summary.workingNames.length === 0) return null
  const shown = summary.workingNames.slice(0, 3).map((name) => `@${name}`)
  const remaining = summary.workingNames.length - shown.length
  const members =
    remaining > 0
      ? `${shown.join(', ')} +${String(remaining)} ${t('chat.turnTail.moreWorkers')}`
      : shown.join(', ')
  const text = normalizePromptSuggestionText(
    t('input.placeholder.fallback').replace('{members}', members),
  )
  if (text === undefined) return null
  return {
    candidate: { text, origin: 'fallback', seq: snapshot.head },
    stateKey: `fallback:${summary.workingNames.join(',')}`,
  }
}

function selectWinningCandidate(
  snapshot: SwarmProjectionSnapshot,
  context: ResolvePromptSuggestionContext | undefined,
): CandidateSelection | null {
  const coordRaw = snapshot.prompt_suggestion
  const coordText = coordRaw != null ? normalizePromptSuggestionText(coordRaw.text) : undefined
  const coordSeq = coordRaw != null && coordText !== undefined ? coordRaw.seq : -1
  const roundStart = snapshot.round_start_seq ?? inferPromptRoundStart(context?.messages)
  if (snapshot.finished) {
    return coordText !== undefined && coordSeq >= 0 && (roundStart === 0 || coordSeq >= roundStart)
      ? { candidate: { text: coordText, origin: 'post-done', seq: coordSeq }, roundStart }
      : null
  }
  const t: TranslatePromptKey = context?.t ?? ((key: SwarmLocaleKey) => en[key])
  const overview = context?.overview
  const floor = roundStart > 0 ? Math.max(coordSeq, roundStart) : coordSeq
  const bounds: PromptRoundBounds = {
    coordSeq,
    floor,
    roundStart,
    coordAt: coordSeq >= 0 ? coordRaw?.updatedAt : undefined,
  }
  const blocker = resolveBlockerSuggestion(snapshot, context?.messages, overview, bounds, t)
  if (blocker !== null) {
    const { stateKey, ...candidateFields } = blocker
    return {
      candidate: { ...candidateFields, origin: 'blocker' },
      ...(stateKey !== undefined ? { stateKey } : {}),
      roundStart,
    }
  }
  const artifact = resolveArtifactCandidate(context?.stage, bounds, t)
  if (artifact !== null) return { candidate: artifact, roundStart }
  const overviewPrompt =
    overview != null ? normalizePromptSuggestionText(overview.suggested_prompt) : undefined
  const overviewNewer =
    overview != null &&
    overviewPrompt !== undefined &&
    (roundStart === 0 || overview.as_of_seq > roundStart) &&
    (overview.as_of_seq > floor ||
      (overview.as_of_seq === floor &&
        (coordRaw?.updatedAt === undefined ||
          compareIsoTimestamps(overview.updated_at, coordRaw.updatedAt) > 0)))
  if (overviewNewer) {
    return {
      candidate: { text: overviewPrompt, origin: COORD, seq: overview.as_of_seq },
      roundStart,
    }
  }
  if (coordText !== undefined && coordSeq >= 0 && (roundStart === 0 || coordSeq >= roundStart)) {
    return { candidate: { text: coordText, origin: COORD, seq: coordSeq }, roundStart }
  }
  const fallback = resolveFallbackCandidate(snapshot, t)
  return fallback !== null ? { ...fallback, roundStart } : null
}

function matchesDismissal(
  d: PromptSuggestionSessionDismissal,
  c: ResolvedPromptSuggestion,
  finished: boolean,
  roundStart: number,
  stateKey: string | undefined,
): boolean {
  if (
    d.finished !== finished ||
    d.origin !== c.origin ||
    d.artifactSignature !== c.artifactSignature ||
    (roundStart > 0 && d.head < roundStart)
  ) {
    return false
  }
  if (c.origin === 'fallback') return (d.stateKey ?? d.text) === (stateKey ?? c.text)
  if (stateKey !== undefined || d.stateKey !== undefined) return d.stateKey === stateKey
  if (d.seq !== c.seq) return false
  return c.origin === COORD || c.origin === 'post-done' ? d.text === c.text : true
}

export function resolvePromptSuggestion(
  snapshot: SwarmProjectionSnapshot | null | undefined,
  dismissal?: PromptSuggestionSessionDismissal | null,
  context?: ResolvePromptSuggestionContext,
): ResolvedPromptSuggestion | null {
  if (snapshot == null) return null
  const selected = selectWinningCandidate(snapshot, context)
  if (selected === null) return null
  return dismissal != null &&
    matchesDismissal(
      dismissal,
      selected.candidate,
      snapshot.finished,
      selected.roundStart,
      selected.stateKey,
    )
    ? null
    : selected.candidate
}

export function createPromptSuggestionDismissalStore(): PromptSuggestionDismissalStore {
  const sessions = new Map<string, PromptSuggestionSessionDismissal>()
  const listeners = new Set<() => void>()
  const record = (
    id: string,
    snap: SwarmProjectionSnapshot,
    res: ResolvedPromptSuggestion,
    stateKey?: string,
    roundStart = 0,
  ) => {
    const prev = sessions.get(id)
    if (
      prev !== undefined &&
      prev.head === snap.head &&
      matchesDismissal(prev, res, snap.finished, roundStart, stateKey)
    ) {
      return
    }
    sessions.set(id, {
      origin: res.origin,
      seq: res.seq,
      text: res.text,
      head: snap.head,
      finished: snap.finished,
      ...(res.artifactSignature !== undefined ? { artifactSignature: res.artifactSignature } : {}),
      ...(stateKey !== undefined ? { stateKey } : {}),
    })
    for (const listener of listeners) listener()
  }
  return {
    getSession: (id) => sessions.get(id) ?? null,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dismiss(id, snap, res, ctx) {
      if (res.origin === 'fallback') {
        const names = deriveWorkerSurfaceSummary(snap).workingNames.join(',')
        record(
          id,
          snap,
          res,
          `fallback:${names}`,
          snap.round_start_seq ?? inferPromptRoundStart(ctx?.messages),
        )
        return
      }
      if (res.origin === 'blocker') {
        const selected = selectWinningCandidate(snap, ctx)
        const key =
          selected?.candidate.origin === 'blocker' &&
          selected.stateKey !== undefined &&
          selected.candidate.seq === res.seq
            ? selected.stateKey
            : undefined
        record(id, snap, res, key, selected?.roundStart ?? snap.round_start_seq ?? 0)
        return
      }
      record(id, snap, res, undefined, snap.round_start_seq ?? inferPromptRoundStart(ctx?.messages))
    },
    consumeOnSubmit(id, snap, ctx) {
      if (snap == null) return
      const selected = selectWinningCandidate(snap, ctx)
      if (selected !== null) {
        record(id, snap, selected.candidate, selected.stateKey, selected.roundStart)
      }
    },
  }
}
