import {
  isCoordinatorMember,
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

export interface PromptSuggestionSessionDismissal extends ResolvedPromptSuggestion {
  readonly head: number
  readonly finished: boolean
}

export interface PromptSuggestionDismissalStore {
  getSession(this: void, sessionId: string): PromptSuggestionSessionDismissal | null
  subscribe(this: void, listener: () => void): () => void
  dismiss(
    this: void,
    id: string,
    snap: SwarmProjectionSnapshot,
    res: ResolvedPromptSuggestion,
  ): void
  consumeOnSubmit(
    this: void,
    id: string,
    snap: SwarmProjectionSnapshot | null | undefined,
    ctx?: ResolvePromptSuggestionContext,
  ): void
}

interface RoundBounds {
  readonly coordSeq: number
  readonly floor: number
  readonly roundStart: number
  readonly coordAt: string | undefined
}

type TranslateFn = (key: SwarmLocaleKey) => string
type AttentionItemView = SwarmOverviewView['attention'][number]

type ScanMessage = { readonly seq: number; readonly agent: string; readonly text: string }
type BlockerHit = { readonly seq: number; readonly member: string | null; readonly detail: string }

const COORD = 'coordinator'
const LEADING_MENTIONS = /^(?:@[#a-z0-9][a-z0-9_-]*\s+)*/iu
const LEADING_TAG =
  /^\[(blocked|error|failed|decision|stuck|stall|quota|done|progress|checkpoint)\](?:\s+(.*)|$)$/iu
const BLOCKER_ATTN_KIND = /^(?:decision|failure|stuck|error|quota)$/u
const SYSTEM_FAIL_MEMBER = /^([a-z0-9_-]+)\s+failed its turn\b/iu

function inferRoundStart(messages: readonly DecoratedBoardMessage[] | undefined): number {
  if (messages === undefined) return 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.agent.toLowerCase() === 'system' && /^\s*\[reopened\]/i.test(msg.text)) return msg.seq
  }
  return 0
}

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
    (m) =>
      m.seq > minSeq &&
      m.agent.toLowerCase() === member &&
      isSettled(parseLeadingTag(m.text)?.tag, doneOnly),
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
  bounds: RoundBounds,
  scanMessages: readonly ScanMessage[],
): BlockerHit | null {
  if (overview == null || (bounds.roundStart > 0 && overview.as_of_seq <= bounds.roundStart)) {
    return null
  }
  let winner: BlockerHit | null = null
  let bestRank = 0
  for (const item of overview.attention) {
    if (item.severity === 'low' || !BLOCKER_ATTN_KIND.test(item.kind)) continue
    const meta = extractAttentionMeta(item, overview.as_of_seq)
    if (meta.seq <= bounds.floor) continue
    const minDone = Math.max(meta.seq, overview.as_of_seq)
    if (
      meta.members.length > 0 &&
      meta.members.every((m) => hasReplyAfter(scanMessages, m, minDone, true))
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
  floor: number,
): BlockerHit | null {
  let winner: BlockerHit | null = null
  for (const msg of scanMessages) {
    if (msg.seq <= floor) continue
    const parsed = parseLeadingTag(msg.text)
    const isBlockerTag = parsed !== null && !isSettled(parsed.tag)
    const isSystem = msg.agent.toLowerCase() === 'system'
    const lowerText = isSystem && !isBlockerTag ? msg.text.toLowerCase() : ''
    if (!isBlockerTag && !lowerText.includes('failed its turn') && !lowerText.includes('[error]')) {
      continue
    }
    const detail = isBlockerTag ? parsed.rest : firstCleanLine(msg.text).trim()
    const subject = isSystem ? (SYSTEM_FAIL_MEMBER.exec(detail)?.[1] ?? null) : msg.agent
    if (subject !== null && hasReplyAfter(scanMessages, subject.toLowerCase(), msg.seq)) continue
    if (winner === null || msg.seq >= winner.seq) winner = { seq: msg.seq, member: subject, detail }
  }
  return winner
}

function resolveBlockerCandidate(
  snapshot: SwarmProjectionSnapshot,
  ctx: ResolvePromptSuggestionContext | undefined,
  bounds: RoundBounds,
  t: TranslateFn,
): ResolvedPromptSuggestion | null {
  const base = ctx?.messages ?? []
  const latest = snapshot.latest_post
  const scanMessages =
    latest != null && !base.some((m) => m.seq >= latest.seq)
      ? [...base, { seq: latest.seq, agent: latest.agent, text: latest.preview }]
      : base
  let winner = pickAttentionBlocker(ctx?.overview, bounds, scanMessages)
  const postWinner = pickMessageBlocker(scanMessages, bounds.floor)
  if (postWinner !== null && (winner === null || postWinner.seq > winner.seq)) winner = postWinner
  if (winner === null) {
    const paused =
      snapshot.members.find((m) => !isCoordinatorMember(m) && !m.killed && m.paused) ??
      snapshot.members.find((m) => isCoordinatorMember(m) && !m.killed && m.paused)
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

function isArtifactNewer(a: StageArtifactView, bounds: RoundBounds): boolean {
  if (a.workspaceReleased || (bounds.roundStart > 0 && a.seq <= bounds.roundStart)) return false
  return (
    bounds.floor < 0 ||
    a.seq > bounds.floor ||
    (a.seq === bounds.floor &&
      bounds.coordSeq >= 0 &&
      bounds.coordAt !== undefined &&
      compareTimestamps(a.updatedAt, bounds.coordAt) > 0)
  )
}

function resolveArtifactCandidate(
  stage: StageSnapshot | null | undefined,
  bounds: RoundBounds,
  t: TranslateFn,
): ResolvedPromptSuggestion | null {
  let latest: StageArtifactView | null = null
  for (const a of stage?.artifacts ?? []) {
    if (!isArtifactNewer(a, bounds)) continue
    if (
      latest === null ||
      a.seq > latest.seq ||
      (a.seq === latest.seq && compareTimestamps(a.updatedAt, latest.updatedAt) >= 0)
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
  const roundStart = snapshot.round_start_seq ?? inferRoundStart(context?.messages)
  const floor = roundStart > 0 ? Math.max(coordSeq, roundStart) : coordSeq
  const bounds: RoundBounds = {
    coordSeq,
    floor,
    roundStart,
    coordAt: coordSeq >= 0 ? coordRaw?.updatedAt : undefined,
  }
  const blocker = resolveBlockerCandidate(snapshot, context, bounds, t)
  if (blocker !== null) return blocker
  const artifact = resolveArtifactCandidate(context?.stage, bounds, t)
  if (artifact !== null) return artifact
  const overviewPrompt =
    overview != null ? normalizePromptSuggestionText(overview.suggested_prompt) : undefined
  const overviewNewer =
    overview != null &&
    overviewPrompt !== undefined &&
    (roundStart === 0 || overview.as_of_seq > roundStart) &&
    (overview.as_of_seq > floor ||
      (overview.as_of_seq === floor &&
        (coordRaw?.updatedAt === undefined ||
          compareTimestamps(overview.updated_at, coordRaw.updatedAt) > 0)))
  if (overviewNewer) return { text: overviewPrompt, origin: COORD, seq: overview.as_of_seq }
  if (coordText !== undefined && coordSeq >= 0 && (roundStart === 0 || coordSeq >= roundStart)) {
    return { text: coordText, origin: COORD, seq: coordSeq }
  }
  return resolveFallbackCandidate(snapshot, t)
}

function matchesDismissal(
  d: PromptSuggestionSessionDismissal,
  c: ResolvedPromptSuggestion,
  finished: boolean,
): boolean {
  if (
    d.finished !== finished ||
    d.origin !== c.origin ||
    d.seq !== c.seq ||
    d.artifactSignature !== c.artifactSignature
  ) {
    return false
  }
  return c.origin === COORD || c.origin === 'post-done' ? d.text === c.text : true
}

export function resolvePromptSuggestion(
  snapshot: SwarmProjectionSnapshot | null | undefined,
  dismissal?: PromptSuggestionSessionDismissal | null,
  context?: ResolvePromptSuggestionContext,
): ResolvedPromptSuggestion | null {
  if (snapshot == null) return null
  const candidate = selectWinningCandidate(snapshot, context)
  if (candidate === null) return null
  return dismissal != null && matchesDismissal(dismissal, candidate, snapshot.finished)
    ? null
    : candidate
}

export function createPromptSuggestionDismissalStore(): PromptSuggestionDismissalStore {
  const sessions = new Map<string, PromptSuggestionSessionDismissal>()
  const listeners = new Set<() => void>()
  const record = (id: string, snap: SwarmProjectionSnapshot, res: ResolvedPromptSuggestion) => {
    const prev = sessions.get(id)
    if (prev !== undefined && prev.head === snap.head && matchesDismissal(prev, res, snap.finished))
      return
    sessions.set(id, {
      origin: res.origin,
      seq: res.seq,
      text: res.text,
      head: snap.head,
      finished: snap.finished,
      ...(res.artifactSignature !== undefined ? { artifactSignature: res.artifactSignature } : {}),
    })
    for (const listener of listeners) listener()
  }
  return {
    getSession: (id) => sessions.get(id) ?? null,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dismiss: record,
    consumeOnSubmit(id, snap, ctx) {
      if (snap == null) return
      const resolved = selectWinningCandidate(snap, ctx)
      if (resolved !== null) record(id, snap, resolved)
    },
  }
}
