import {
  isCoordinatorMember,
  normalizePromptSuggestionText,
  type DecoratedBoardMessage,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'

export type TranslatePromptKey = (key: SwarmLocaleKey) => string

export interface PromptRoundBounds {
  readonly coordSeq: number
  readonly floor: number
  readonly roundStart: number
  readonly coordAt: string | undefined
}

type AttentionItemView = SwarmOverviewView['attention'][number]
type ScanMessage = { readonly seq: number; readonly agent: string; readonly text: string }
type BlockerHit = {
  readonly seq: number
  readonly member: string | null
  readonly detail: string
  readonly pausedKey?: string
}

const COORD = 'coordinator'
const LEADING_MENTIONS = /^(?:@[#a-z0-9][a-z0-9_-]*\s+)*/iu
const LEADING_TAG =
  /^\[(blocked|error|failed|decision|stuck|stall|quota|done|progress|checkpoint)\](?:\s+(.*)|$)$/iu
const BLOCKER_ATTN_KIND = /^(?:decision|failure|stuck|error|quota)$/u
const SYSTEM_FAIL_MEMBER = /^([a-z0-9_-]+)\s+failed its turn\b/iu

export function inferPromptRoundStart(
  messages: readonly DecoratedBoardMessage[] | undefined,
): number {
  if (messages === undefined) return 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.agent.toLowerCase() === 'system' && /^\s*\[reopened\]/i.test(msg.text)) return msg.seq
  }
  return 0
}

export function compareIsoTimestamps(a: string, b: string): number {
  const da = Date.parse(a)
  const db = Date.parse(b)
  if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db
  return a > b ? 1 : a < b ? -1 : 0
}

export function cleanPromptMemberName(raw: string | null | undefined, omitCoord = false): string {
  const clean = raw?.trim().replace(/^@/u, '') ?? ''
  return omitCoord && clean.toLowerCase() === COORD ? '' : clean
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
  bounds: PromptRoundBounds,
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

export function resolveBlockerSuggestion(
  snapshot: SwarmProjectionSnapshot,
  messages: readonly DecoratedBoardMessage[] | undefined,
  overview: SwarmOverviewView | null | undefined,
  bounds: PromptRoundBounds,
  t: TranslatePromptKey,
): { readonly text: string; readonly seq: number; readonly stateKey?: string } | null {
  const base = messages ?? []
  const latest = snapshot.latest_post
  const scanMessages =
    latest != null && !base.some((m) => m.seq >= latest.seq)
      ? [...base, { seq: latest.seq, agent: latest.agent, text: latest.preview }]
      : base
  let winner = pickAttentionBlocker(overview, bounds, scanMessages)
  const postWinner = pickMessageBlocker(scanMessages, bounds.floor)
  if (postWinner !== null && (winner === null || postWinner.seq > winner.seq)) winner = postWinner
  if (winner === null) {
    const paused =
      snapshot.members.find(
        (m) => !isCoordinatorMember(m) && !m.killed && m.paused && !m.pauseState,
      ) ??
      snapshot.members.find((m) => isCoordinatorMember(m) && !m.killed && m.paused && !m.pauseState)
    if (paused !== undefined) {
      winner = {
        seq: snapshot.head,
        member: paused.name,
        detail: '',
        pausedKey: `paused:${paused.name}`,
      }
    }
  }
  if (winner === null) return null
  const detail = winner.detail.trim()
  const member = cleanPromptMemberName(winner.member, true)
  const raw = detail
    ? t('input.placeholder.blocker')
        .replace('{target}', member ? ` @${member} ` : '')
        .replace('{detail}', detail)
    : member
      ? t('input.placeholder.blockerMember').replace('{member}', member)
      : t('input.placeholder.blockerGeneric')
  const text = normalizePromptSuggestionText(raw)
  if (text === undefined) return null
  return {
    text,
    seq: winner.seq,
    ...(winner.pausedKey !== undefined ? { stateKey: winner.pausedKey } : {}),
  }
}
