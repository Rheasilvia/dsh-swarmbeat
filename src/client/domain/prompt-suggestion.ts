import {
  normalizePromptSuggestionText,
  type DecoratedBoardMessage,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
} from '@shared'
import { en, type SwarmLocaleKey } from './locales/index.ts'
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

export interface PromptSuggestionSessionDismissal {
  readonly origin: PromptSuggestionOrigin
  readonly seq: number
  readonly text: string
  readonly head: number
  readonly finished: boolean
  readonly artifactSignature?: string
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
    context?: ResolvePromptSuggestionContext,
  ): void
}

type TranslateFn = (key: SwarmLocaleKey) => string
type AttentionItemView = SwarmOverviewView['attention'][number]

type ScanMessage = { readonly seq: number; readonly agent: string; readonly text: string }
type BlockerHit = { readonly seq: number; readonly member: string | null; readonly detail: string }

const COORD = 'coordinator'
const LEADING_MENTIONS = /^(?:@[#a-z0-9][a-z0-9_-]*\s+)*/iu
const LEADING_TAG =
  /^\[(blocked|error|failed|decision|stuck|done|progress|checkpoint)\](?:\s+(.*)|$)$/iu
const BLOCKER_ATTN_KIND = /^(?:decision|failure|stuck|error)$/u
const SYSTEM_FAIL_MEMBER = /^([a-z0-9_-]+)\s+failed its turn\b/iu

function compareTimestamps(a: string, b: string): number {
  const da = Date.parse(a)
  const db = Date.parse(b)
  if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db
  return a > b ? 1 : a < b ? -1 : 0
}

function firstCleanLine(text: string): string {
  const nl = text.indexOf('\n')
  const line = nl >= 0 ? text.slice(0, nl) : text
  return line.replace(/\r$/u, '').trimStart().replace(LEADING_MENTIONS, '')
}

function parseLeadingTag(text: string) {
  const m = LEADING_TAG.exec(firstCleanLine(text))
  return m?.[1] !== undefined ? { tag: m[1].toLowerCase(), rest: (m[2] ?? '').trim() } : null
}

function isSettled(tag: string | undefined, doneOnly = false): boolean {
  return tag === 'done' || (!doneOnly && (tag === 'progress' || tag === 'checkpoint'))
}

function hasReplyAfter(
  messages: readonly ScanMessage[],
  member: string,
  minSeq: number,
  doneOnly = false,
): boolean {
  return messages.some(
    (msg) =>
      msg.seq > minSeq &&
      msg.agent.toLowerCase() === member &&
      isSettled(parseLeadingTag(msg.text)?.tag, doneOnly),
  )
}

function cleanMemberName(raw: string | null | undefined, omitCoord = false): string {
  const clean = raw?.trim().replace(/^@/u, '') ?? ''
  return omitCoord && clean.toLowerCase() === COORD ? '' : clean
}

function extractAttentionMeta(item: AttentionItemView, fallbackSeq: number) {
  let seq = -1
  const members: string[] = []
  for (const ref of item.refs) {
    for (const m of ref.matchAll(/#(\d+)/gu)) seq = Math.max(seq, Number(m[1]))
    const at = /^@([^\s#]+)$/u.exec(ref.trim())
    if (at?.[1] !== undefined) members.push(at[1].toLowerCase())
  }
  for (const act of item.actions ?? []) {
    if (act.kind === 'board_post' && act.seq > seq) seq = act.seq
    else if (act.kind === 'open_conv' && members.length === 0) {
      const target = act.target.trim().toLowerCase()
      if (target && target !== COORD) members.push(target)
    }
  }
  return { seq: seq >= 0 ? seq : fallbackSeq, members }
}

function pickAttentionBlocker(
  overview: SwarmOverviewView | null | undefined,
  coordSeq: number,
  scanMessages: readonly ScanMessage[],
): BlockerHit | null {
  if (overview == null) return null
  let winner: BlockerHit | null = null
  let bestRank = 0
  for (const item of overview.attention) {
    if (item.severity === 'low' || !BLOCKER_ATTN_KIND.test(item.kind)) continue
    const meta = extractAttentionMeta(item, overview.as_of_seq)
    if (meta.seq <= coordSeq) continue
    const minDoneSeq = Math.max(meta.seq, overview.as_of_seq)
    if (
      meta.members.length > 0 &&
      meta.members.every((m) => hasReplyAfter(scanMessages, m, minDoneSeq, true))
    ) {
      continue
    }
    const rank = item.severity === 'high' ? 2 : 1
    if (winner === null || rank > bestRank || (rank === bestRank && meta.seq >= winner.seq)) {
      bestRank = rank
      winner = {
        seq: meta.seq,
        member: meta.members.find((n) => n !== COORD && n !== 'system') ?? null,
        detail: item.short.title.trim() || item.short.line,
      }
    }
  }
  return winner
}

function pickMessageBlocker(
  scanMessages: readonly ScanMessage[],
  coordSeq: number,
): BlockerHit | null {
  let winner: BlockerHit | null = null
  for (const msg of scanMessages) {
    if (msg.seq <= coordSeq) continue
    const parsed = parseLeadingTag(msg.text)
    const isBlockerTag = parsed !== null && !isSettled(parsed.tag)
    const isSystem = msg.agent.toLowerCase() === 'system'
    const lowerText = isSystem && !isBlockerTag ? msg.text.toLowerCase() : ''
    if (!isBlockerTag && !lowerText.includes('failed its turn') && !lowerText.includes('[error]')) {
      continue
    }
    const detail = isBlockerTag ? parsed.rest : firstCleanLine(msg.text).trim()
    const subject = isSystem ? (SYSTEM_FAIL_MEMBER.exec(detail)?.[1] ?? null) : msg.agent
    if (subject !== null && hasReplyAfter(scanMessages, subject.toLowerCase(), msg.seq)) {
      continue
    }
    if (winner === null || msg.seq >= winner.seq) winner = { seq: msg.seq, member: subject, detail }
  }
  return winner
}

function resolveBlockerCandidate(
  snapshot: SwarmProjectionSnapshot,
  messages: readonly DecoratedBoardMessage[] | undefined,
  overview: SwarmOverviewView | null | undefined,
  coordSeq: number,
  t: TranslateFn,
): ResolvedPromptSuggestion | null {
  const base = messages ?? []
  const latest = snapshot.latest_post
  const scanMessages: readonly ScanMessage[] =
    latest != null && !base.some((m) => m.seq >= latest.seq)
      ? [...base, { seq: latest.seq, agent: latest.agent, text: latest.preview }]
      : base
  let winner = pickAttentionBlocker(overview, coordSeq, scanMessages)
  const postWinner = pickMessageBlocker(scanMessages, coordSeq)
  if (postWinner !== null && (winner === null || postWinner.seq > winner.seq)) winner = postWinner
  if (winner === null && snapshot.head > coordSeq) {
    const paused = snapshot.members.find((m) => m.role !== COORD && !m.killed && m.paused)
    if (paused !== undefined) winner = { seq: snapshot.head, member: paused.name, detail: '' }
  }
  if (winner === null) return null
  const detail = winner.detail.trim()
  const member = cleanMemberName(winner.member, true)
  const raw = detail
    ? t('input.placeholder.blocker')
        .replace('{target}', member ? ` @${member} ` : '')
        .replace('{detail}', detail)
    : member
      ? t('input.placeholder.blockerMember').replace('{member}', member)
      : t('input.placeholder.blockerGeneric')
  const text = normalizePromptSuggestionText(raw)
  return text !== undefined ? { text, origin: 'blocker', seq: winner.seq } : null
}

function resolveArtifactCandidate(
  stage: StageSnapshot | null | undefined,
  coordSeq: number,
  coordUpdatedAt: string | undefined,
  t: TranslateFn,
): ResolvedPromptSuggestion | null {
  let latest: StageArtifactView | null = null
  for (const a of stage?.artifacts ?? []) {
    if (a.workspaceReleased) continue
    const newer =
      coordSeq < 0 ||
      a.seq > coordSeq ||
      (a.seq === coordSeq &&
        coordUpdatedAt !== undefined &&
        compareTimestamps(a.updatedAt, coordUpdatedAt) > 0)
    if (
      newer &&
      (latest === null ||
        a.seq > latest.seq ||
        (a.seq === latest.seq && compareTimestamps(a.updatedAt, latest.updatedAt) >= 0))
    ) {
      latest = a
    }
  }
  if (latest === null) return null
  const member = cleanMemberName(latest.member)
  const text = normalizePromptSuggestionText(
    t('input.placeholder.artifact')
      .replace('{target}', member ? ` @${member} ` : '')
      .replace('{title}', latest.title.trim()),
  )
  return text !== undefined
    ? {
        text,
        origin: 'artifact',
        seq: latest.seq,
        artifactSignature: `${latest.id}:${String(latest.revision)}:${latest.updatedAt}`,
      }
    : null
}

function resolveFallbackCandidate(
  snapshot: SwarmProjectionSnapshot,
  t: TranslateFn,
): ResolvedPromptSuggestion | null {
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
  return text !== undefined ? { text, origin: 'fallback', seq: snapshot.head } : null
}

function selectWinningCandidate(
  snapshot: SwarmProjectionSnapshot,
  context: ResolvePromptSuggestionContext | undefined,
): ResolvedPromptSuggestion | null {
  const coordRaw = snapshot.prompt_suggestion
  const coordText = coordRaw != null ? normalizePromptSuggestionText(coordRaw.text) : undefined
  const coordSeq = coordRaw != null && coordText !== undefined ? coordRaw.seq : -1
  if (snapshot.finished) {
    return coordText !== undefined && coordSeq >= 0
      ? { text: coordText, origin: 'post-done', seq: coordSeq }
      : null
  }
  const t: TranslateFn = context?.t ?? ((key: SwarmLocaleKey) => en[key])
  const overview = context?.overview
  const blocker = resolveBlockerCandidate(snapshot, context?.messages, overview, coordSeq, t)
  if (blocker !== null) return blocker
  const artifact = resolveArtifactCandidate(
    context?.stage,
    coordSeq,
    coordSeq >= 0 ? coordRaw?.updatedAt : undefined,
    t,
  )
  if (artifact !== null) return artifact
  const overviewPrompt =
    overview != null ? normalizePromptSuggestionText(overview.suggested_prompt) : undefined
  const overviewBeatsCoord =
    overview != null &&
    overviewPrompt !== undefined &&
    (overview.as_of_seq > coordSeq ||
      (overview.as_of_seq === coordSeq &&
        (coordRaw?.updatedAt === undefined ||
          compareTimestamps(overview.updated_at, coordRaw.updatedAt) > 0)))
  if (overviewBeatsCoord) {
    return { text: overviewPrompt, origin: COORD, seq: overview.as_of_seq }
  }
  if (coordText !== undefined && coordSeq >= 0) {
    return { text: coordText, origin: COORD, seq: coordSeq }
  }
  return resolveFallbackCandidate(snapshot, t)
}

function matchesDismissal(
  dismissal: PromptSuggestionSessionDismissal,
  candidate: ResolvedPromptSuggestion,
  finished: boolean,
): boolean {
  return (
    dismissal.finished === finished &&
    dismissal.origin === candidate.origin &&
    dismissal.seq === candidate.seq &&
    dismissal.text === candidate.text &&
    dismissal.artifactSignature === candidate.artifactSignature
  )
}

export function resolvePromptSuggestion(
  snapshot: SwarmProjectionSnapshot | null | undefined,
  dismissal?: PromptSuggestionSessionDismissal | null,
  context?: ResolvePromptSuggestionContext,
): ResolvedPromptSuggestion | null {
  if (snapshot == null) return null
  const candidate = selectWinningCandidate(snapshot, context)
  if (candidate === null) return null
  const suppressed =
    dismissal != null &&
    matchesDismissal(dismissal, candidate, snapshot.finished) &&
    (snapshot.finished || snapshot.head <= dismissal.head)
  return suppressed ? null : candidate
}

export function createPromptSuggestionDismissalStore(): PromptSuggestionDismissalStore {
  const sessions = new Map<string, PromptSuggestionSessionDismissal>()
  const listeners = new Set<() => void>()

  const record = (
    sessionId: string,
    snapshot: SwarmProjectionSnapshot,
    resolved: ResolvedPromptSuggestion,
  ) => {
    const prev = sessions.get(sessionId)
    if (
      prev !== undefined &&
      prev.head === snapshot.head &&
      matchesDismissal(prev, resolved, snapshot.finished)
    ) {
      return
    }
    sessions.set(sessionId, {
      origin: resolved.origin,
      seq: resolved.seq,
      text: resolved.text,
      head: snapshot.head,
      finished: snapshot.finished,
      ...(resolved.artifactSignature !== undefined
        ? { artifactSignature: resolved.artifactSignature }
        : {}),
    })
    for (const listener of listeners) listener()
  }

  return {
    getSession: (sessionId) => sessions.get(sessionId) ?? null,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dismiss: record,
    consumeOnSubmit(sessionId, snapshot, context) {
      if (snapshot == null) return
      const resolved = selectWinningCandidate(snapshot, context)
      if (resolved !== null) record(sessionId, snapshot, resolved)
    },
  }
}
