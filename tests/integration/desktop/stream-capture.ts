import { z } from 'zod'

export const STREAM_CAPTURE_BINDING = '__swarmbeatStreamCapture'

export const StreamOpenRecordSchema = z.object({
  kind: z.literal('open'),
  method: z.string(),
  pathname: z.string(),
  hasSwarmIds: z.boolean(),
  swarmIds: z.array(z.string()),
  hasLastEventId: z.boolean(),
  status: z.number(),
  isEventStream: z.boolean(),
})

export const StreamKeepaliveRecordSchema = z.object({
  kind: z.literal('keepalive'),
  at: z.number(),
})

export const StreamFrameRecordSchema = z.object({
  kind: z.literal('frame'),
  event: z.string(),
  enveloped: z.boolean(),
  swarmId: z.string().optional(),
  id: z.string().optional(),
  head: z.number().optional(),
  seq: z.number().optional(),
})

export const CapturedStreamRecordSchema = z.discriminatedUnion('kind', [
  StreamOpenRecordSchema,
  StreamKeepaliveRecordSchema,
  StreamFrameRecordSchema,
])

export type StreamOpenRecord = z.infer<typeof StreamOpenRecordSchema>
export type StreamKeepaliveRecord = z.infer<typeof StreamKeepaliveRecordSchema>
export type StreamFrameRecord = z.infer<typeof StreamFrameRecordSchema>
export type CapturedStreamRecord = z.infer<typeof CapturedStreamRecordSchema>

export function groupStreamFrames(records: readonly StreamFrameRecord[]) {
  const groups = new Map<string, string[]>()
  for (const { swarmId, event, head, seq } of records) {
    if (!swarmId) continue
    const position = event === 'message' ? seq : event === 'snapshot' ? head : undefined
    if (position === undefined) continue
    const frames = groups.get(swarmId) ?? []
    frames.push(event + ' #' + position)
    groups.set(swarmId, frames)
  }
  return groups
}

export function summarizeReviewFrames(frames: readonly string[]) {
  const snapshots = new Set<string>()
  return frames.filter((frame) => {
    if (!frame.startsWith('snapshot ')) return true
    if (snapshots.has(frame)) return false
    snapshots.add(frame)
    return true
  })
}

interface StreamCaptureGlobal {
  fetch?: typeof globalThis.fetch
  location?: { readonly href?: string }
  document?: { readonly baseURI?: string }
  __swarmbeatStreamCaptureInstalled?: boolean
  [key: string]: unknown
}

export function installStreamCaptureInPage(this: unknown, bindingName: string): void {
  const host = (this !== undefined && this !== null ? this : globalThis) as StreamCaptureGlobal
  if (host.__swarmbeatStreamCaptureInstalled) return
  const originalFetch = host.fetch
  if (typeof originalFetch !== 'function') return
  host.__swarmbeatStreamCaptureInstalled = true

  const emit = (record: Record<string, unknown>): void => {
    const sink = host[bindingName]
    if (typeof sink === 'function') {
      ;(sink as (payload: Record<string, unknown>) => void)(record)
    }
  }

  const hasHeader = (headers: HeadersInit | undefined, target: string): boolean => {
    if (headers === undefined) return false
    const needle = target.toLowerCase()
    if (typeof Headers !== 'undefined' && headers instanceof Headers) {
      return headers.has(needle)
    }
    if (Array.isArray(headers)) {
      return headers.some((entry) => entry[0].toLowerCase() === needle)
    }
    return Object.keys(headers).some((key) => key.toLowerCase() === needle)
  }

  const resolveRequestMeta = (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const base =
      host.document?.baseURI ??
      host.location?.href ??
      (typeof globalThis.location === 'object' ? globalThis.location.href : 'http://localhost/')
    let parsed: URL
    try {
      parsed = new URL(rawUrl, base)
    } catch {
      return null
    }
    if (parsed.pathname !== '/api/agy-swarm/events') return null
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const hasSwarmIds = parsed.searchParams.has('swarmIds')
    const rawIds = parsed.searchParams.get('swarmIds') ?? ''
    const swarmIds = hasSwarmIds
      ? rawIds
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : []
    const hasLastEventId =
      hasHeader(init?.headers, 'last-event-id') ||
      (input instanceof Request && input.headers.has('last-event-id'))
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    return { pathname: parsed.pathname, method, hasSwarmIds, swarmIds, hasLastEventId, signal }
  }

  const emitFrame = (eventName: string, data: string, frameId: string | undefined): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const record = parsed as Record<string, unknown>
    const enveloped = typeof record['swarmId'] === 'string' && 'data' in record
    const swarmId = enveloped ? (record['swarmId'] as string) : undefined
    const body =
      enveloped &&
      record['data'] !== null &&
      typeof record['data'] === 'object' &&
      !Array.isArray(record['data'])
        ? (record['data'] as Record<string, unknown>)
        : record
    const payload: Record<string, unknown> = {
      kind: 'frame',
      event: eventName,
      enveloped,
    }
    if (swarmId !== undefined) payload['swarmId'] = swarmId
    if (frameId !== undefined) payload['id'] = frameId
    if (eventName === 'snapshot' && typeof body['head'] === 'number') {
      payload['head'] = body['head']
    }
    if (eventName === 'message' && typeof body['seq'] === 'number') {
      payload['seq'] = body['seq']
    }
    emit(payload)
  }

  const pumpStream = async (
    stream: ReadableStream<Uint8Array>,
    signal: AbortSignal | null | undefined,
  ): Promise<void> => {
    const reader = stream.getReader()
    const onAbort = (): void => {
      void reader.cancel().catch(() => undefined)
    }
    if (signal !== null && signal !== undefined) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let pendingCr = false
    let eventType = ''
    let dataLines: string[] = []
    let frameId: string | undefined = undefined

    const handleLine = (line: string): void => {
      if (line.length === 0) {
        if (dataLines.length > 0) {
          emitFrame(eventType.length > 0 ? eventType : 'message', dataLines.join('\n'), frameId)
        }
        eventType = ''
        dataLines = []
        frameId = undefined
        return
      }
      if (line.startsWith(':')) {
        if (line.slice(1).trim().startsWith('keepalive')) {
          emit({ kind: 'keepalive', at: Date.now() })
        }
        return
      }
      const colonIdx = line.indexOf(':')
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
      const rawValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
      const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue
      if (field === 'event') eventType = value
      else if (field === 'data') dataLines.push(value)
      else if (field === 'id' && !value.includes('\0')) frameId = value
    }

    const feedText = (chunk: string): void => {
      let input = chunk
      if (pendingCr) {
        pendingCr = false
        if (input.startsWith('\n')) input = input.slice(1)
      }
      let cursor = 0
      while (cursor < input.length) {
        const ch = input[cursor]
        if (ch === '\r' || ch === '\n') {
          const line = buffer + input.slice(0, cursor)
          buffer = ''
          handleLine(line)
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
      if (input.length > 0) buffer += input
    }

    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        if (chunk.value.byteLength === 0) continue
        feedText(decoder.decode(chunk.value, { stream: true }))
      }
    } catch {
      return
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  host.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const meta = resolveRequestMeta(input, init)
    if (meta === null) {
      return originalFetch.call(host, input, init)
    }
    const response = await originalFetch.call(host, input, init)
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    const isEventStream = contentType.includes('text/event-stream')
    emit({
      kind: 'open',
      method: meta.method,
      pathname: meta.pathname,
      hasSwarmIds: meta.hasSwarmIds,
      swarmIds: meta.swarmIds,
      hasLastEventId: meta.hasLastEventId,
      status: response.status,
      isEventStream,
    })
    if (!response.ok || !isEventStream || response.body === null) {
      return response
    }
    const [appBranch, captureBranch] = response.body.tee()
    void pumpStream(captureBranch, meta.signal)
    return new Response(appBranch, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
}

export function buildStreamCaptureInitScript(bindingName: string): string {
  return `(() => { const __name = (target) => target; (${installStreamCaptureInPage.toString()}).call(globalThis, ${JSON.stringify(bindingName)}); })()`
}
