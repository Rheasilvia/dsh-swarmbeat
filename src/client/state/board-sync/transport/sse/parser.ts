export interface ParsedSseFrame {
  readonly event: string
  readonly data: string
  readonly id?: string
}

export interface SseStreamParser {
  feed(chunk: string): readonly ParsedSseFrame[]
  finish(): void
}

export type DecodedMultiplexedFrame =
  | { readonly kind: 'forward'; readonly swarmId: string; readonly rawData: string }
  | { readonly kind: 'ignore' }

const BOARD_STREAM_EVENTS = new Set(['snapshot', 'message', 'stage'])

export function createSseStreamParser(): SseStreamParser {
  let buffer = ''
  let sawFirstChunk = false
  let pendingCr = false
  let eventType = ''
  let dataLines: string[] = []
  let frameId: string | undefined = undefined

  function processLine(line: string, out: ParsedSseFrame[]): void {
    if (line.length === 0) {
      if (dataLines.length > 0) {
        out.push({
          event: eventType.length > 0 ? eventType : 'message',
          data: dataLines.join('\n'),
          ...(frameId !== undefined ? { id: frameId } : {}),
        })
      }
      eventType = ''
      dataLines = []
      frameId = undefined
      return
    }
    if (line.startsWith(':')) {
      return
    }
    const colonIdx = line.indexOf(':')
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
    const rawValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue
    if (field === 'event') {
      eventType = value
    } else if (field === 'data') {
      dataLines.push(value)
    } else if (field === 'id' && !value.includes('\0')) {
      frameId = value
    }
  }

  return {
    feed(chunk) {
      if (chunk.length === 0) return []
      let input = chunk
      if (!sawFirstChunk) {
        sawFirstChunk = true
        if (input.startsWith('\uFEFF')) {
          input = input.slice(1)
        }
      }
      if (pendingCr) {
        pendingCr = false
        if (input.startsWith('\n')) {
          input = input.slice(1)
        }
      }
      const out: ParsedSseFrame[] = []
      let cursor = 0
      while (cursor < input.length) {
        const ch = input[cursor]
        if (ch === '\r' || ch === '\n') {
          const line = buffer + input.slice(0, cursor)
          buffer = ''
          processLine(line, out)
          if (ch === '\r') {
            if (cursor + 1 < input.length) {
              input = input.slice(input[cursor + 1] === '\n' ? cursor + 2 : cursor + 1)
            } else {
              pendingCr = true
              input = ''
            }
          } else {
            input = input.slice(cursor + 1)
          }
          cursor = 0
          continue
        }
        cursor += 1
      }
      if (input.length > 0) {
        buffer += input
      }
      return out
    },

    finish() {
      buffer = ''
      pendingCr = false
      eventType = ''
      dataLines = []
      frameId = undefined
    },
  }
}

export function decodeMultiplexedFrame(
  event: string,
  rawData: string,
  allowedSwarmIds: ReadonlySet<string>,
  fallbackSwarmId?: string,
): DecodedMultiplexedFrame {
  if (!BOARD_STREAM_EVENTS.has(event)) {
    return { kind: 'ignore' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawData)
  } catch {
    return fallbackSwarmId !== undefined
      ? { kind: 'forward', swarmId: fallbackSwarmId, rawData }
      : { kind: 'ignore' }
  }
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>
    const envelopeSwarmId = record['swarmId']
    if (typeof envelopeSwarmId === 'string' && 'data' in record) {
      if (!allowedSwarmIds.has(envelopeSwarmId)) {
        return { kind: 'ignore' }
      }
      return {
        kind: 'forward',
        swarmId: envelopeSwarmId,
        rawData: JSON.stringify(record['data']),
      }
    }
  }
  return fallbackSwarmId !== undefined
    ? { kind: 'forward', swarmId: fallbackSwarmId, rawData }
    : { kind: 'ignore' }
}

export function isValidMultiplexedEventId(id: string | undefined, swarmId: string): id is string {
  if (id === undefined) return false
  const prefix = `${swarmId}:`
  if (!id.startsWith(prefix)) return false
  const seqPart = id.slice(prefix.length)
  return /^\d+$/u.test(seqPart)
}
