import {
  SWARM_PLACEHOLDER_NAMES,
  SWARM_RESERVED_CHANNELS,
  SWARM_RESERVED_NAMES,
} from './constants.ts'
import { seesAllChannels, type RoleTargetMember } from './role-policy.ts'

const NAME_CHAR_PATTERN = /^[\p{L}\p{N}_-]$/u
const NAME_START_CHAR_PATTERN = /^[\p{L}\p{N}]$/u
const DOT_SUFFIX_PATTERN = /^[\p{L}\p{N}_]$/u
const GROUP_MEMBER_SUFFIX_PATTERN = /^[1-9]\d*$/
const GROUP_MEMBER_TAIL_PATTERN = /-[1-9]\d*$/
const WORKER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,23}$/
const CHANNEL_NAME_PATTERN = /^[a-z][a-z0-9-]{0,23}$/
const PLACEHOLDER_SET = new Set<string>(SWARM_PLACEHOLDER_NAMES)
const RESERVED_CHANNEL_SET = new Set<string>(SWARM_RESERVED_CHANNELS)
const RESERVED_WORKER_SET = new Set<string>(SWARM_RESERVED_NAMES)

export type MentionToken =
  | { readonly type: 'channel'; readonly value: string }
  | { readonly type: 'main-channel'; readonly value: 'main' }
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

export type MentionTargetMember = RoleTargetMember

function isNameCharacter(ch: string | undefined): boolean {
  return typeof ch === 'string' && ch.length > 0 && NAME_CHAR_PATTERN.test(ch)
}

function isNonMentionSuffix(name: string, chars: readonly TextRune[], afterIndex: number): boolean {
  const first = chars[afterIndex]?.ch
  if (first === undefined) return false
  const second = chars[afterIndex + 1]?.ch
  if (first === '/' && second === '/') return true
  if (first === '(') {
    return !PLACEHOLDER_SET.has(name)
  }
  if (first === '/' && second !== undefined) {
    return isNameCharacter(second) || second === '.'
  }
  if (first === '.' && second !== undefined) {
    return DOT_SUFFIX_PATTERN.test(second)
  }
  return false
}

function isFenceStart(line: string): string | null {
  const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
  const fence = match?.[1]
  if (fence === undefined) return null
  if (fence[0] === '`' && match !== null && line.slice(match[0].length).includes('`')) {
    return null
  }
  return fence
}

function isFenceClose(line: string, activeFence: string): boolean {
  const match = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line)
  const candidate = match?.[1]
  return (
    candidate !== undefined &&
    candidate[0] === activeFence[0] &&
    candidate.length >= activeFence.length
  )
}

function findClosingBacktickRun(line: string, fromIndex: number, expectedRun: number): number {
  let i = fromIndex
  while (i < line.length) {
    if (line[i] === '`') {
      let run = 1
      while (line[i + run] === '`') run += 1
      if (run === expectedRun) return i
      i += run
      continue
    }
    i += 1
  }
  return -1
}

function transformInlineCode(line: string, mode: 'strip' | 'mask'): string {
  let result = ''
  let i = 0
  while (i < line.length) {
    if (line[i] === '`') {
      let run = 1
      while (line[i + run] === '`') run += 1
      const ticks = line.slice(i, i + run)
      const close = findClosingBacktickRun(line, i + run, run)
      if (close !== -1) {
        if (mode === 'mask') {
          result += '\0'.repeat(close + run - i)
        }
        i = close + run
        continue
      }
      result += ticks
      i += run
      continue
    }
    result += line[i]
    i += 1
  }
  return result
}

function transformCode(text: string, mode: 'strip' | 'mask'): string {
  const lines = text.split('\n')
  let activeFence: string | null = null
  const out: string[] = []

  for (const line of lines) {
    if (activeFence !== null) {
      if (isFenceClose(line, activeFence)) {
        activeFence = null
      }
      out.push(mode === 'mask' ? '\0'.repeat(line.length) : '')
      continue
    }
    const fence = isFenceStart(line)
    if (fence !== null) {
      activeFence = fence
      out.push(mode === 'mask' ? '\0'.repeat(line.length) : '')
      continue
    }
    out.push(transformInlineCode(line, mode))
  }

  return out.join('\n')
}

export function stripCode(text: string): string {
  return transformCode(text, 'strip')
}

interface TextRune {
  readonly ch: string
  readonly start: number
  readonly end: number
}

function splitRunes(text: string): readonly TextRune[] {
  const chars: TextRune[] = []
  for (let i = 0; i < text.length;) {
    const codePoint = text.codePointAt(i)
    if (codePoint === undefined) break
    const ch = String.fromCodePoint(codePoint)
    chars.push({ ch, start: i, end: i + ch.length })
    i += ch.length
  }
  return chars
}

export function parseMentions(text: string, options: ParseMentionsOptions = {}): ParsedMentions {
  const rosterNames = new Set([...(options.roster ?? [])].map((entry) => entry.toLowerCase()))
  const channelNames = new Set([...(options.channels ?? [])].map((entry) => entry.toLowerCase()))
  const masked = transformCode(text, 'mask')
  const chars = splitRunes(text)
  const names: string[] = []
  const channels: string[] = []
  const placeholders: string[] = []
  const unknown: string[] = []
  const ordered: MentionToken[] = []
  let all = false

  for (let idx = 0; idx < chars.length; idx += 1) {
    const current = chars[idx]
    if (current === undefined || current.ch !== '@') continue
    if (idx > 0 && isNameCharacter(chars[idx - 1]?.ch)) continue
    const inCode = masked[current.start] === '\0'
    const nextRune = chars[idx + 1]
    if (!inCode && nextRune !== undefined && nextRune.ch === '<') {
      const angle = /^<(mention|name)>/i.exec(text.slice(nextRune.start, nextRune.start + 10))
      if (angle?.[1] !== undefined) {
        const value = `<${angle[1].toLowerCase()}>`
        placeholders.push(value)
        ordered.push({ type: 'placeholder', value })
        idx += angle[0].length
        continue
      }
    }

    let sharp = false
    let start = idx + 1
    if (start < chars.length && chars[start]?.ch === '#') {
      sharp = true
      start += 1
    }
    const startRune = chars[start]
    if (startRune === undefined || !NAME_START_CHAR_PATTERN.test(startRune.ch)) continue
    let end = start
    while (end < chars.length && isNameCharacter(chars[end]?.ch)) end += 1
    const lastRune = chars[end - 1]
    if (lastRune === undefined) continue
    const rawName = text.slice(startRune.start, lastRune.end).toLowerCase()

    if (sharp) {
      if (rawName === 'main') {
        ordered.push({ type: 'main-channel', value: 'main' })
        idx = end - 1
        continue
      }
      if (!CHANNEL_NAME_PATTERN.test(rawName) || rawName === 'all' || rawName === 'here') {
        idx = end - 1
        continue
      }
      if (channelNames.has(rawName) || options.acceptUnknownChannels === true) {
        channels.push(rawName)
        ordered.push({ type: 'channel', value: rawName })
      } else {
        const unknownChannel = `#${rawName}`
        unknown.push(unknownChannel)
        ordered.push({ type: 'unknown', value: unknownChannel })
      }
      idx = end - 1
      continue
    }

    if (inCode) {
      idx = end - 1
      continue
    }

    if (isNonMentionSuffix(rawName, chars, end)) {
      idx = end - 1
      continue
    }

    if (rawName === 'all') {
      all = true
      ordered.push({ type: 'all', value: 'all' })
      idx = end - 1
      continue
    }

    if (rosterNames.has(rawName)) {
      names.push(rawName)
      ordered.push({ type: 'name', value: rawName })
      idx = end - 1
      continue
    }

    const isGroup = matchGroupMembers(rawName, rosterNames).length > 0
    if (isGroup) {
      names.push(rawName)
      ordered.push({ type: 'name', value: rawName })
      idx = end - 1
      continue
    }

    if (PLACEHOLDER_SET.has(rawName)) {
      placeholders.push(rawName)
      ordered.push({ type: 'placeholder', value: rawName })
    } else {
      unknown.push(rawName)
      ordered.push({ type: 'unknown', value: rawName })
    }
    idx = end - 1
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

export function matchGroupMembers(
  baseName: string,
  candidates: Iterable<string>,
): readonly string[] {
  const base = baseName.toLowerCase()
  if (base.length === 0) return []
  const prefix = `${base}-`
  const matches: string[] = []
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase()
    if (lower.startsWith(prefix) && GROUP_MEMBER_SUFFIX_PATTERN.test(lower.slice(prefix.length))) {
      matches.push(candidate)
    }
  }
  return matches
}

function baseNameOf(name: string): string {
  return name.replace(GROUP_MEMBER_TAIL_PATTERN, '')
}

export function addressesMember(
  parsed: Pick<ParsedMentions, 'names' | 'all'> | null | undefined,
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

function isReservedMemberName(name: string): boolean {
  const lower = name.toLowerCase()
  return RESERVED_WORKER_SET.has(lower) || lower.startsWith('coordinator-')
}

export function isValidMemberName(name: string): boolean {
  return WORKER_NAME_PATTERN.test(name) && !name.includes('--') && !isReservedMemberName(name)
}

function isReservedChannelName(name: string): boolean {
  return RESERVED_CHANNEL_SET.has(name.toLowerCase())
}

export function isValidChannelName(name: string): boolean {
  return CHANNEL_NAME_PATTERN.test(name) && !isReservedChannelName(name)
}
