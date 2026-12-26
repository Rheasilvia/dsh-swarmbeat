import type { DecoratedBoardMessage } from '@shared'
import type { MemberDisplayRole } from './member-display.ts'

export interface AnnotatedBoardMessage {
  readonly message: DecoratedBoardMessage
  readonly statusTag: '[done]' | '[checkpoint]' | null
  readonly displayBody: string
  readonly collapsible: boolean
  readonly accent: string
  readonly displayRole: MemberDisplayRole | null
  readonly killed: boolean
  readonly lowerAgent: string
  readonly lowerText: string
  readonly seqToken: string
}

export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export interface ParsedBoardWakeItem {
  readonly seq: number
  readonly agent: string
  readonly channel: string
  readonly statusTag: '[done]' | '[checkpoint]' | null
  readonly body: string
  readonly preview: string
}

export interface ParsedBoardWakePayload {
  readonly header: string
  readonly wakeMode: 'mentions' | 'anything' | null
  readonly triggerSeq: number | null
  readonly cursorSeq: number | null
  readonly items: readonly ParsedBoardWakeItem[]
  readonly summary: string
  readonly raw: string
}

export function extractLeadingBoardStatusTag(text: string): {
  readonly statusTag: '[done]' | '[checkpoint]' | null
  readonly body: string
} {
  const normalized = text.replace(/\r\n/gu, '\n')
  const firstNewline = normalized.indexOf('\n')
  const firstLine = firstNewline >= 0 ? normalized.slice(0, firstNewline) : normalized
  const rest = firstNewline >= 0 ? normalized.slice(firstNewline) : ''

  const match = /^((?:@[#a-zA-Z0-9][a-zA-Z0-9_-]*\s+)*)\[(done|checkpoint)\](?:\s+(.*)|$)$/u.exec(
    firstLine.trimStart(),
  )
  if (match === null) {
    return { statusTag: null, body: text }
  }

  const mentionsPart = (match[1] ?? '').trimEnd()
  const tagName = match[2] === 'done' ? '[done]' : '[checkpoint]'
  const remainder = (match[3] ?? '').trimStart()
  const cleanedFirstLine = [mentionsPart, remainder].filter((part) => part.length > 0).join(' ')
  const body =
    rest.length > 0
      ? cleanedFirstLine.length > 0
        ? `${cleanedFirstLine}${rest}`
        : rest.slice(1)
      : cleanedFirstLine
  return { statusTag: tagName, body }
}

function makePreview(statusTag: '[done]' | '[checkpoint]' | null, body: string): string {
  const collapsed = body.replace(/\s+/gu, ' ').trim()
  const snippet = collapsed.length > 88 ? `${collapsed.slice(0, 87).trimEnd()}…` : collapsed
  if (statusTag === null) return snippet
  return snippet.length > 0 ? `${statusTag} ${snippet}` : statusTag
}

export function parseBoardWakePayload(text: string): ParsedBoardWakePayload | null {
  const normalized = text.replace(/\r\n/gu, '\n')
  const trimmed = normalized.trim()
  if (!trimmed.startsWith('[board] ')) return null

  const compactMatch =
    /^\[board\]\s+#(\d+)\s+@([a-zA-Z0-9_-]+)(?:\s+\[#([a-zA-Z0-9_-]+)\])?:\s*([\s\S]+)$/u.exec(
      trimmed,
    )
  if (compactMatch !== null && !/^\(wake mode:/mu.test(trimmed)) {
    const seq = Number(compactMatch[1])
    const agent = compactMatch[2] ?? 'unknown'
    const channel = compactMatch[3] ?? 'main'
    const rawBody = (compactMatch[4] ?? '').trim()
    const extracted = extractLeadingBoardStatusTag(rawBody)
    const preview = makePreview(extracted.statusTag, extracted.body)
    const item: ParsedBoardWakeItem = {
      seq,
      agent,
      channel,
      statusTag: extracted.statusTag,
      body: extracted.body.length > 0 ? extracted.body : rawBody,
      preview,
    }
    return {
      header: `1 message from ${agent} (#${String(seq)})`,
      wakeMode: null,
      triggerSeq: seq,
      cursorSeq: null,
      items: [item],
      summary: `#${String(seq)} @${agent}: ${preview}`,
      raw: text,
    }
  }

  const lines = trimmed.split('\n')
  const firstLine = lines[0] ?? ''
  const header = firstLine.slice('[board] '.length).trim()
  let wakeMode: 'mentions' | 'anything' | null = null
  let triggerSeq: number | null = null
  let cursorSeq: number | null = null

  const rawItems: Array<{
    readonly seq: number
    readonly agent: string
    readonly channel: string
    readonly lines: string[]
  }> = []

  let currentItem: {
    readonly seq: number
    readonly agent: string
    readonly channel: string
    readonly lines: string[]
  } | null = null

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    const trimmedLine = line.trim()

    if (currentItem === null) {
      const modeMatch = /^\(wake mode:\s*(mentions|anything)\)$/u.exec(trimmedLine)
      if (modeMatch?.[1] !== undefined) {
        wakeMode = modeMatch[1] === 'anything' ? 'anything' : 'mentions'
        continue
      }
      const triggerMatch = /^trigger:\s*#(\d+)$/u.exec(trimmedLine)
      if (triggerMatch?.[1] !== undefined) {
        triggerSeq = Number(triggerMatch[1])
        continue
      }
      if (trimmedLine === 'You still get every message since your cursor; nothing is lost.') {
        continue
      }
    }

    const cursorMatch = /^Cursor:\s*you have read up to #(\d+)\./u.exec(trimmedLine)
    if (cursorMatch?.[1] !== undefined) {
      cursorSeq = Number(cursorMatch[1])
      break
    }

    const itemHeaderMatch =
      /^\*\*#(\d+)\s+@([a-zA-Z0-9_-]+)\*\*(?:\s+\[#([a-zA-Z0-9_-]+)\])?:\s*(.*)$/u.exec(line)
    if (itemHeaderMatch !== null) {
      if (currentItem !== null) {
        rawItems.push(currentItem)
      }
      currentItem = {
        seq: Number(itemHeaderMatch[1]),
        agent: itemHeaderMatch[2] ?? 'unknown',
        channel: itemHeaderMatch[3] ?? 'main',
        lines: [itemHeaderMatch[4] ?? ''],
      }
      continue
    }

    if (currentItem !== null) {
      currentItem.lines.push(line)
    } else if (trimmedLine.length > 0 && rawItems.length === 0) {
      rawItems.push({
        seq: triggerSeq ?? 0,
        agent: 'board',
        channel: 'main',
        lines: [line],
      })
    }
  }

  if (currentItem !== null) {
    rawItems.push(currentItem)
  }

  if (rawItems.length === 0 && wakeMode === null && triggerSeq === null && cursorSeq === null) {
    return null
  }

  const items: ParsedBoardWakeItem[] = rawItems.map((entry) => {
    const rawBody = entry.lines.join('\n').trim()
    const extracted = extractLeadingBoardStatusTag(rawBody)
    const body = extracted.body.length > 0 ? extracted.body : rawBody
    const preview = makePreview(extracted.statusTag, body)
    return {
      seq: entry.seq,
      agent: entry.agent,
      channel: entry.channel,
      statusTag: extracted.statusTag,
      body,
      preview,
    }
  })

  let summary = header
  if (items.length === 1) {
    const only = items[0]
    if (only !== undefined) {
      const seqLabel = only.seq > 0 ? `#${String(only.seq)} ` : ''
      const agentLabel = only.agent !== 'board' ? `@${only.agent}: ` : ''
      summary = `${seqLabel}${agentLabel}${only.preview}`.trim()
    }
  } else if (items.length > 1) {
    const first = items[0]
    const last = items[items.length - 1]
    const senders = [...new Set(items.map((item) => `@${item.agent}`))]
    if (first !== undefined && last !== undefined && first.seq > 0 && last.seq > 0) {
      summary = `${String(items.length)} updates \u00b7 ${senders.join(', ')} (#${String(first.seq)}\u2013#${String(last.seq)})`
    }
  }

  return {
    header,
    wakeMode,
    triggerSeq,
    cursorSeq,
    items,
    summary,
    raw: text,
  }
}

export function isStrictLegacyBoardWakeEnvelope(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed.startsWith('[board] ')) return false
  const parsed = parseBoardWakePayload(trimmed)
  if (parsed === null) return false
  if (parsed.wakeMode !== null && parsed.cursorSeq !== null) return true
  return parsed.items.length > 0 && /^\*\*#\d+\s+@[a-zA-Z0-9_-]+\*\*/mu.test(trimmed)
}
