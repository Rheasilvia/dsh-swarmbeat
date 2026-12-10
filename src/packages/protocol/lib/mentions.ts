import {
  SWARM_PLACEHOLDER_NAMES,
  SWARM_RESERVED_CHANNELS,
  SWARM_RESERVED_NAMES,
} from './constants.ts'
import type { SwarmMemberRole } from './types.ts'

const NAME_CHAR_PATTERN = /[A-Za-z0-9_-]/
const WORKER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,23}$/
const CHANNEL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,23}$/
const DSH_SUBAGENT_MAX_LENGTH = 32
const PLACEHOLDER_SET = new Set<string>(SWARM_PLACEHOLDER_NAMES)
const RESERVED_CHANNEL_SET = new Set<string>(SWARM_RESERVED_CHANNELS)
const RESERVED_WORKER_SET = new Set<string>(SWARM_RESERVED_NAMES)

export type MentionToken =
  | { readonly type: 'channel'; readonly value: string }
  | { readonly type: 'all'; readonly value: 'all' }
  | { readonly type: 'name'; readonly value: string }
  | { readonly type: 'placeholder'; readonly value: string }
  | { readonly type: 'unknown'; readonly value: string }

export interface ParsedMentions {
  readonly names: readonly string[]
  readonly channels: readonly string[]
  readonly all: boolean
  readonly placeholders: readonly string[]
  readonly unknown: readonly string[]
  readonly ordered: readonly MentionToken[]
}

export interface ParseMentionsOptions {
  readonly roster?: Iterable<string>
  readonly channels?: Iterable<string>
  readonly acceptUnknownChannels?: boolean
}

export interface MentionTargetMember {
  readonly name: string
  readonly role?: SwarmMemberRole
  readonly channels?: readonly string[]
  readonly sees_all_channels?: boolean
}

export function isNarratorName(name: string): boolean {
  return /^narrator(-\d+)?$/.test(name.toLowerCase())
}

export function isMonitorName(name: string): boolean {
  return /^monitor(-\d+)?$/.test(name.toLowerCase())
}

export function seesAllChannels(member: MentionTargetMember | null | undefined): boolean {
  if (member === null || member === undefined) return false
  if (member.role === 'coordinator' || member.role === 'narrator' || member.role === 'monitor') {
    return true
  }
  if (member.sees_all_channels === true) return true
  return isNarratorName(member.name) || isMonitorName(member.name)
}

export function isNameCharacter(ch: string | undefined): boolean {
  return typeof ch === 'string' && ch.length > 0 && NAME_CHAR_PATTERN.test(ch)
}

export function stripCode(text: string): string {
  const lines = text.split('\n')
  let activeFence: string | null = null
  const out: string[] = []

  for (const line of lines) {
    const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (activeFence !== null) {
      const candidate = match?.[1]
      if (
        candidate !== undefined &&
        candidate[0] === activeFence[0] &&
        candidate.length >= activeFence.length
      ) {
        activeFence = null
      }
      out.push('')
      continue
    }
    if (match?.[1] !== undefined) {
      activeFence = match[1]
      out.push('')
      continue
    }
    out.push(line.replace(/`[^`\n]*`/g, ''))
  }

  return out.join('\n')
}

export function parseMentions(text: string, options: ParseMentionsOptions = {}): ParsedMentions {
  const rosterNames = new Set([...(options.roster ?? [])].map((entry) => entry.toLowerCase()))
  const channelNames = new Set([...(options.channels ?? [])].map((entry) => entry.toLowerCase()))
  const clean = stripCode(text)
  const names: string[] = []
  const channels: string[] = []
  const placeholders: string[] = []
  const unknown: string[] = []
  const ordered: MentionToken[] = []
  let all = false

  const pattern = /@(#?)([A-Za-z0-9][A-Za-z0-9_-]{0,23})/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(clean)) !== null) {
    const atIndex = match.index
    const before = atIndex > 0 ? clean[atIndex - 1] : undefined
    const after = clean[atIndex + match[0].length]
    if (isNameCharacter(before) || isNameCharacter(after)) continue

    const isChannel = match[1] === '#'
    const rawGroup = match[2]
    if (rawGroup === undefined) continue
    const rawName = rawGroup.toLowerCase()

    if (isChannel) {
      if (rawName === 'main') continue
      if (channelNames.has(rawName) || options.acceptUnknownChannels === true) {
        channels.push(rawName)
        ordered.push({ type: 'channel', value: rawName })
      } else {
        unknown.push(`#${rawName}`)
      }
      continue
    }

    if (rawName === 'all') {
      all = true
      ordered.push({ type: 'all', value: 'all' })
      continue
    }

    if (rosterNames.has(rawName)) {
      names.push(rawName)
      ordered.push({ type: 'name', value: rawName })
      continue
    }

    const prefix = `${rawName}-`
    const isGroup = [...rosterNames].some(
      (candidate) => candidate.startsWith(prefix) && /^\d+$/.test(candidate.slice(prefix.length)),
    )
    if (isGroup) {
      names.push(rawName)
      ordered.push({ type: 'name', value: rawName })
      continue
    }

    if (PLACEHOLDER_SET.has(rawName)) {
      placeholders.push(rawName)
      ordered.push({ type: 'placeholder', value: rawName })
    } else {
      unknown.push(rawName)
      ordered.push({ type: 'unknown', value: rawName })
    }
  }

  return {
    names: [...new Set(names)],
    channels: [...new Set(channels)],
    all,
    placeholders: [...new Set(placeholders)],
    unknown: [...new Set(unknown)],
    ordered,
  }
}

export function baseNameOf(name: string): string {
  return name.replace(/-\d+$/, '')
}

export function addressesMember(
  parsed: ParsedMentions | null | undefined,
  member: MentionTargetMember | null | undefined,
): boolean {
  if (parsed === null || parsed === undefined || member === null || member === undefined) {
    return false
  }
  if (parsed.all) return true
  const lower = member.name.toLowerCase()
  const base = baseNameOf(lower)
  if (parsed.names.includes(lower)) return true
  if (base.length > 0 && parsed.names.includes(base)) return true
  return false
}

export function addressesChannel(
  parsed: ParsedMentions | null | undefined,
  member: MentionTargetMember | null | undefined,
): boolean {
  if (
    parsed === null ||
    parsed === undefined ||
    member === null ||
    member === undefined ||
    parsed.channels.length === 0
  ) {
    return false
  }
  if (seesAllChannels(member)) return true
  const subscribed = new Set((member.channels ?? []).map((ch) => ch.toLowerCase()))
  return parsed.channels.some((ch) => subscribed.has(ch.toLowerCase()))
}

export function isReservedMemberName(name: string): boolean {
  const lower = name.toLowerCase()
  return RESERVED_WORKER_SET.has(lower) || lower.startsWith('coordinator-')
}

export function isValidMemberName(name: string): boolean {
  return WORKER_NAME_PATTERN.test(name) && !isReservedMemberName(name)
}

export function isReservedChannelName(name: string): boolean {
  return RESERVED_CHANNEL_SET.has(name.toLowerCase())
}

export function isValidChannelName(name: string): boolean {
  return CHANNEL_NAME_PATTERN.test(name) && !isReservedChannelName(name)
}

export function isPlaceholderName(name: string): boolean {
  return PLACEHOLDER_SET.has(name.toLowerCase())
}

export function normalizeDshSubagentName(
  swarmName: string,
  existingNames: ReadonlySet<string> = new Set(),
): string {
  const dashed = swarmName
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  const letterPrefixed = /^[a-z]/.test(dashed)
    ? dashed
    : `w-${dashed.length > 0 ? dashed : 'agent'}`
  const base = letterPrefixed.slice(0, DSH_SUBAGENT_MAX_LENGTH)
  const reservedLeadAdjusted = base === 'lead' ? 'w-lead' : base

  if (!existingNames.has(reservedLeadAdjusted)) {
    return reservedLeadAdjusted
  }

  for (let suffixIndex = 2; suffixIndex < 10000; suffixIndex++) {
    const suffix = `-${String(suffixIndex)}`
    const truncated = reservedLeadAdjusted.slice(0, DSH_SUBAGENT_MAX_LENGTH - suffix.length)
    const candidate = `${truncated}${suffix}`
    if (!existingNames.has(candidate)) {
      return candidate
    }
  }
  throw new Error(`Unable to allocate unique DSH subagent name for ${swarmName}`)
}
