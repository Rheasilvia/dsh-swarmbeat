import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  buildStreamCaptureInitScript,
  groupStreamFrames,
  installStreamCaptureInPage,
  summarizeReviewFrames,
  type CapturedStreamRecord,
} from './desktop/stream-capture.ts'

it('scopes sequence numbers to each swarm and preserves duplicate delivery within one swarm', () => {
  const message = { kind: 'frame', event: 'message', seq: 5, enveloped: true } as const
  const snapshot = { kind: 'frame', event: 'snapshot', head: 9, enveloped: true } as const
  const frames = groupStreamFrames([
    { ...message, swarmId: 'review' },
    { ...message, swarmId: 'tell' },
    { ...snapshot, swarmId: 'review' },
    { ...message, swarmId: 'tell' },
  ])
  expect(frames.get('review')).toEqual(['message #5', 'snapshot #9'])
  expect(frames.get('tell')).toEqual(['message #5', 'message #5'])
  expect(summarizeReviewFrames(['message #5', 'snapshot #9', 'snapshot #9', 'message #5'])).toEqual(
    ['message #5', 'snapshot #9', 'message #5'],
  )
})

function loadSerializedInstaller(): typeof installStreamCaptureInPage {
  const source = `(${installStreamCaptureInPage.toString()})`
  return runInNewContext(source, {
    URL,
    Request,
    Response,
    Headers,
    TextDecoder,
  }) as typeof installStreamCaptureInPage
}

function createChunkedResponse(
  chunks: readonly string[],
  headers: Record<string, string> = { 'content-type': 'text/event-stream; charset=utf-8' },
  status = 200,
): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
        await Promise.resolve()
      }
      controller.close()
    },
  })
  return new Response(stream, { status, headers })
}

async function waitForRecords(
  records: readonly CapturedStreamRecord[],
  predicate: (items: readonly CapturedStreamRecord[]) => boolean,
): Promise<void> {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (predicate(records)) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('desktop fetch SSE stream capture', () => {
  it('serializes cleanly and captures multiplexed frames and keepalives without consuming the caller stream', async () => {
    const records: CapturedStreamRecord[] = []
    const chunks = [
      'event: snapshot\r\ndata: {"swarmId":"s1","data":{"head":9,"secret":"omit-me"}}\r\n\r\n',
      ': keepa',
      'live\n\n',
      'event: message\nid: s1:5\ndata: {"swarmId":"s1",',
      '"data":{"seq":5,"text":"private-body"}}\n\n',
      'event: stage\ndata: {"swarmId":"s1","data":{"stageVersion":2}}\n\n',
    ]
    const mockFetch: typeof globalThis.fetch = async () => createChunkedResponse(chunks)
    const mockTarget = {
      fetch: mockFetch,
      location: { href: 'dsh-app://app/' },
      __capture: (record: CapturedStreamRecord) => {
        records.push(record)
      },
    }

    const installer = loadSerializedInstaller()
    installer.call(mockTarget, '__capture')

    const response = await mockTarget.fetch(
      'dsh-app://app/api/agy-swarm/events?swarmIds=s1,s2&token=secret',
      {
        method: 'GET',
        headers: { 'Last-Event-ID': 's1:4' },
      },
    )
    const callerText = await response.text()
    expect(callerText).toBe(chunks.join(''))

    await waitForRecords(records, (items) => items.length >= 5)

    expect(records).toHaveLength(5)
    expect(records[0]).toEqual({
      kind: 'open',
      method: 'GET',
      pathname: '/api/agy-swarm/events',
      hasSwarmIds: true,
      swarmIds: ['s1', 's2'],
      hasLastEventId: true,
      status: 200,
      isEventStream: true,
    })
    expect(records[1]).toEqual({
      kind: 'frame',
      event: 'snapshot',
      enveloped: true,
      swarmId: 's1',
      head: 9,
    })
    expect(records[2]?.kind).toBe('keepalive')
    expect(records[3]).toEqual({
      kind: 'frame',
      event: 'message',
      enveloped: true,
      swarmId: 's1',
      id: 's1:5',
      seq: 5,
    })
    expect(records[4]).toEqual({
      kind: 'frame',
      event: 'stage',
      enveloped: true,
      swarmId: 's1',
    })
    const serialized = JSON.stringify(records)
    expect(serialized).not.toContain('omit-me')
    expect(serialized).not.toContain('private-body')
    expect(serialized).not.toContain('token=secret')
  })

  it('ignores non-events endpoints and non-SSE responses, and stays idempotent when installed twice', async () => {
    const records: CapturedStreamRecord[] = []
    let fetchCalls = 0
    const mockFetch: typeof globalThis.fetch = async (input) => {
      fetchCalls += 1
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/snapshot')) {
        return new Response('{"head":1}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{"error":"missing"}', {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
    const mockTarget = {
      fetch: mockFetch,
      location: { href: 'dsh-app://app/' },
      __capture: (record: CapturedStreamRecord) => {
        records.push(record)
      },
    }

    const installer = loadSerializedInstaller()
    installer.call(mockTarget, '__capture')
    installer.call(mockTarget, '__capture')

    const snapResp = await mockTarget.fetch('/api/agy-swarm/snapshot?swarmId=s1')
    expect(await snapResp.text()).toBe('{"head":1}')

    const missingResp = await mockTarget.fetch('/api/agy-swarm/events?swarmIds=missing')
    expect(missingResp.status).toBe(404)
    expect(await missingResp.text()).toBe('{"error":"missing"}')
    expect(fetchCalls).toBe(2)
    expect(records).toEqual([
      {
        kind: 'open',
        method: 'GET',
        pathname: '/api/agy-swarm/events',
        hasSwarmIds: true,
        swarmIds: ['missing'],
        hasLastEventId: false,
        status: 404,
        isEventStream: false,
      },
    ])
  })

  it('handles legacy un-enveloped frames, malformed JSON, and caller abort signals cleanly', async () => {
    const records: CapturedStreamRecord[] = []
    const controller = new AbortController()
    const encoder = new TextEncoder()
    const mockFetch: typeof globalThis.fetch = async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(encoder.encode('event: snapshot\ndata: {bad-json}\n\n'))
          ctrl.enqueue(encoder.encode('event: message\nid: 10\ndata: {"seq":10}\n\n'))
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    const mockTarget = {
      fetch: mockFetch,
      location: { href: 'dsh-app://app/' },
      __capture: (record: CapturedStreamRecord) => {
        records.push(record)
      },
    }

    const installer = loadSerializedInstaller()
    installer.call(mockTarget, '__capture')

    const response = await mockTarget.fetch('/api/agy-swarm/events?swarmId=s1', {
      signal: controller.signal,
    })
    const reader = response.body?.getReader()
    expect(reader).toBeDefined()
    await reader?.read()
    await waitForRecords(records, (items) => items.length >= 2)
    controller.abort()
    await reader?.cancel().catch(() => undefined)

    expect(records[0]).toEqual({
      kind: 'open',
      method: 'GET',
      pathname: '/api/agy-swarm/events',
      hasSwarmIds: false,
      swarmIds: [],
      hasLastEventId: false,
      status: 200,
      isEventStream: true,
    })
    expect(records[1]).toEqual({
      kind: 'frame',
      event: 'message',
      enveloped: false,
      id: '10',
      seq: 10,
    })
  })

  it('parses Request inputs with headers, URL inputs, and CRLF line splits at chunk boundaries', async () => {
    const records: CapturedStreamRecord[] = []
    const mockFetch: typeof globalThis.fetch = async () =>
      createChunkedResponse([
        'event: snapshot\r',
        '\ndata: {"swarmId":"alpha","data":{"head":1}}\r',
        '\n\r',
        '\n',
        'event: message\r\nid: alpha:12\r\ndata: {"swarmId":"alpha","data":{"seq":12}}\r\n\r\n',
      ])
    const mockTarget = {
      fetch: mockFetch,
      location: { href: 'http://127.0.0.1:4000/sub/page' },
      __capture: (record: CapturedStreamRecord) => {
        records.push(record)
      },
    }

    const installer = loadSerializedInstaller()
    installer.call(mockTarget, '__capture')

    const req = new Request('http://127.0.0.1:4000/api/agy-swarm/events?swarmIds=alpha', {
      method: 'GET',
      headers: { 'last-event-id': 'alpha:11' },
    })
    const resp = await mockTarget.fetch(req)
    await resp.text()
    await waitForRecords(records, (items) => items.length >= 3)

    expect(records).toEqual([
      {
        kind: 'open',
        method: 'GET',
        pathname: '/api/agy-swarm/events',
        hasSwarmIds: true,
        swarmIds: ['alpha'],
        hasLastEventId: true,
        status: 200,
        isEventStream: true,
      },
      {
        kind: 'frame',
        event: 'snapshot',
        enveloped: true,
        swarmId: 'alpha',
        head: 1,
      },
      {
        kind: 'frame',
        event: 'message',
        enveloped: true,
        swarmId: 'alpha',
        id: 'alpha:12',
        seq: 12,
      },
    ])
  })

  it('executes buildStreamCaptureInitScript cleanly inside an isolated VM context without global __name', async () => {
    const records: CapturedStreamRecord[] = []
    const sandbox: Record<string, unknown> = {
      fetch: async () =>
        createChunkedResponse([
          ': keepalive\n\n',
          'event: snapshot\ndata: {"swarmId":"s9","data":{"head":3}}\n\n',
        ]),
      location: { href: 'dsh-app://app/' },
      URL,
      Request,
      Response,
      Headers,
      TextDecoder,
      __capture: (record: CapturedStreamRecord) => {
        records.push(record)
      },
    }
    sandbox['globalThis'] = sandbox
    runInNewContext(buildStreamCaptureInitScript('__capture'), sandbox)

    const fetchFn = sandbox['fetch'] as typeof globalThis.fetch
    const response = await fetchFn('dsh-app://app/api/agy-swarm/events?swarmIds=s9')
    await response.text()
    await waitForRecords(records, (items) => items.length >= 3)

    expect(records[0]?.kind).toBe('open')
    expect(records[1]?.kind).toBe('keepalive')
    expect(records[2]).toEqual({
      kind: 'frame',
      event: 'snapshot',
      enveloped: true,
      swarmId: 's9',
      head: 3,
    })
  })
})
