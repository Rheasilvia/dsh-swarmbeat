import { SWARM_USER_TELL_PREFIX, SWARM_WORKER_CARD_MAX_REFS } from './constants.ts'
import { stripCode } from './mentions.ts'
import { isAuxiliaryMember, isCoordinatorMember, type RoleTargetMember } from './roles.ts'
import type {
  MemberManualPause,
  MemberManualPauseState,
  SwarmMemberState,
  SwarmMemberView,
} from './types.ts'

export interface MentionableMemberInput extends RoleTargetMember {
  readonly killed: boolean
  readonly retired?: boolean
  readonly state?: SwarmMemberState
  readonly status?: SwarmMemberView['status']
  readonly paused?: boolean
  readonly pauseState?: MemberManualPauseState
  readonly manual_pause?: MemberManualPause | null
  readonly last_post?: string
}

export interface ParsedTellCommandInput {
  readonly target: string
  readonly message: string
}

const ASCII_WORD_OR_DASH = /^[a-z0-9_-]$/iu
const MARKDOWN_AT_LINK_PATTERN = /@\[(?:\\.|[^\\\]])*\]\([^)]+\)/gu
const DSH_SESSION_URI_PATTERN =
  /@\[(?:\\.|[^\\\]])*\]\((dsh-session:[A-Za-z0-9_-]+)\)|(dsh-session:[A-Za-z0-9_-]+)/gu
const WORKER_TOKEN_PATTERN = /@([a-z0-9][a-z0-9_-]{0,23})/giu
const BASE64URL_PAYLOAD_PATTERN = /^[A-Za-z0-9_-]+$/u

function memberStateOf(member: MentionableMemberInput): SwarmMemberState {
  if (member.state !== undefined) return member.state
  if (member.killed) return 'killed'
  if (member.status === 'starting' || member.status === 'working') return 'working'
  if (member.status === 'waiting') return 'waiting'
  return 'stopped'
}

function stateRank(state: SwarmMemberState): number {
  switch (state) {
    case 'working':
      return 0
    case 'waiting':
      return 1
    case 'stopped':
      return 2
    case 'killed':
      return 3
  }
}

export function isUserTellPost(post: { readonly agent: string; readonly text: string }): boolean {
  return post.agent === 'coordinator' && post.text.startsWith(SWARM_USER_TELL_PREFIX)
}

export function isWorkerMentionCandidate(member: MentionableMemberInput): boolean {
  return (
    !member.killed &&
    member.retired !== true &&
    !isCoordinatorMember(member) &&
    !isAuxiliaryMember(member)
  )
}

export function isWorkerTellCandidate(member: MentionableMemberInput): boolean {
  if (!isWorkerMentionCandidate(member)) return false
  if (member.manual_pause != null) return false
  if (member.pauseState !== undefined) return false
  return true
}

function compareCandidates(left: MentionableMemberInput, right: MentionableMemberInput): number {
  const rankDiff = stateRank(memberStateOf(left)) - stateRank(memberStateOf(right))
  if (rankDiff !== 0) return rankDiff
  return left.name.localeCompare(right.name)
}

export function selectMentionableMembers<T extends MentionableMemberInput>(
  members: readonly T[],
): readonly T[] {
  return members.filter(isWorkerMentionCandidate).sort(compareCandidates)
}

export function selectTellableMembers<T extends MentionableMemberInput>(
  members: readonly T[],
): readonly T[] {
  return members.filter(isWorkerTellCandidate).sort(compareCandidates)
}

export function parseTellCommandInput(rawInput: string): ParsedTellCommandInput | null {
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) return null
  const splitAt = trimmed.search(/\s/u)
  if (splitAt === -1) return null
  const rawTarget = trimmed.slice(0, splitAt).trim()
  const message = trimmed.slice(splitAt).trim()
  const target = (rawTarget.startsWith('@') ? rawTarget.slice(1) : rawTarget).toLowerCase()
  if (target.length === 0 || message.length === 0) return null
  return { target, message }
}

function decodeDshSessionUri(uri: string): string | null {
  const prefix = 'dsh-session:'
  if (!uri.startsWith(prefix)) return null
  const payload = uri.slice(prefix.length)
  if (!BASE64URL_PAYLOAD_PATTERN.test(payload) || typeof globalThis.atob !== 'function') {
    return null
  }
  const padded = payload
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(Math.ceil(payload.length / 4) * 4, '=')
  try {
    const binary = globalThis.atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const decoded = typeof TextDecoder === 'function' ? new TextDecoder().decode(bytes) : binary
    const parsed: unknown = JSON.parse(decoded)
    return typeof parsed === 'string' && parsed.length > 0 ? parsed : null
  } catch {
    return null
  }
}

export function extractDshSessionReferenceIds(text: string): ReadonlySet<string> {
  const ids = new Set<string>()
  if (!text.includes('dsh-session:')) return ids
  for (const hit of text.matchAll(DSH_SESSION_URI_PATTERN)) {
    const uri = hit[1] ?? hit[2]
    if (uri === undefined) continue
    const decoded = decodeDshSessionUri(uri)
    if (decoded !== null) ids.add(decoded)
  }
  return ids
}

export function extractPlainWorkerMentions(
  text: string,
  rosterNames: Iterable<string>,
  maxRefs = SWARM_WORKER_CARD_MAX_REFS,
): readonly string[] {
  if (maxRefs <= 0 || text.indexOf('@') === -1) return []
  const roster = new Set<string>()
  for (const name of rosterNames) {
    const normalized = name.trim().toLowerCase()
    if (normalized.length > 0) roster.add(normalized)
  }
  if (roster.size === 0) return []
  const cleaned = stripCode(text.replace(MARKDOWN_AT_LINK_PATTERN, ' '))
  const matched: string[] = []
  const seen = new Set<string>()
  for (const hit of cleaned.matchAll(WORKER_TOKEN_PATTERN)) {
    const index = hit.index ?? 0
    const prev = index > 0 ? cleaned.charAt(index - 1) : ''
    if (prev.length > 0 && (ASCII_WORD_OR_DASH.test(prev) || prev === '/' || prev === '@')) {
      continue
    }
    const rawName = hit[1]
    if (rawName === undefined) continue
    const end = index + hit[0].length
    const next = cleaned.charAt(end)
    const afterNext = cleaned.charAt(end + 1)
    if (next.length > 0) {
      if (ASCII_WORD_OR_DASH.test(next) || next === '(' || next === '/') continue
      if (next === '.' && afterNext.length > 0 && ASCII_WORD_OR_DASH.test(afterNext)) continue
    }
    const lower = rawName.toLowerCase()
    if (!roster.has(lower) || seen.has(lower)) continue
    seen.add(lower)
    matched.push(lower)
    if (matched.length >= maxRefs) break
  }
  return matched
}
