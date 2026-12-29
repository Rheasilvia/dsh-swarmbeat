import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { SwarmMultiplexedSseFrameSchema } from '@shared'
import { Board, RateLimiter } from '@host/board'
import { registerSwarmHttpRoutes, type SwarmLookupProvider } from '@host'
import { afterEach, describe, expect, it, vi } from 'vitest'

async function createSseTestHarness(options: { readonly heartbeatIntervalMs?: number } = {}) {
  const ctx = new Context()
  const routes = new Map<string, ConnectionFetchRoute>()
  const boards = new Map<string, Board>()
  const liveSwarmIds = new Set<string>()
  const activationListeners = new Map<string, Set<(live: Board) => void>>()
  const warnings: string[] = []

  const mockConnection = {
    fetch: {
      register(route: ConnectionFetchRoute) {
        routes.set(route.path, route)
        return () => {
          routes.delete(route.path)
        }
      },
    },
  }
  ctx.provide('connection', mockConnection as never)
  const loggerWarn = vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => {
    warnings.push(String(message))
  })

  const provider: SwarmLookupProvider = {
    getSwarm(swarmId?: string | null) {
      const targetId = swarmId ?? (boards.size === 1 ? [...boards.keys()][0] : null)
      if (targetId === null || targetId === undefined || !liveSwarmIds.has(targetId)) return null
      const board = boards.get(targetId)
      return board !== undefined ? ({ board } as never) : null
    },
    getBoard(swarmId?: string | null) {
      if (swarmId !== undefined && swarmId !== null && swarmId.length > 0) {
        return boards.get(swarmId) ?? null
      }
      if (boards.size === 1) {
        return [...boards.values()][0] ?? null
      }
      return null
    },
    onBoardActivation(swarmId: string, listener: (live: Board) => void) {
      const set = activationListeners.get(swarmId) ?? new Set<(live: Board) => void>()
      set.add(listener)
      activationListeners.set(swarmId, set)
      return () => {
        set.delete(listener)
        if (set.size === 0) activationListeners.delete(swarmId)
      }
    },
  }

  let disposeRoutes: (() => void) | undefined
  await ctx.plugin({
    name: 'sse-test-routes',
    apply(pluginCtx: Context) {
      disposeRoutes = registerSwarmHttpRoutes(
        pluginCtx,
        provider,
        options.heartbeatIntervalMs !== undefined
          ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
          : undefined,
      )
    },
  })

  return {
    ctx,
    routes,
    boards,
    warnings,
    loggerWarn,
    registerLiveBoard(board: Board) {
      boards.set(board.swarmId, board)
      liveSwarmIds.add(board.swarmId)
    },
    registerColdBoard(board: Board) {
      boards.set(board.swarmId, board)
      liveSwarmIds.delete(board.swarmId)
    },
    activateBoard(board: Board) {
      boards.set(board.swarmId, board)
      liveSwarmIds.add(board.swarmId)
      const listeners = activationListeners.get(board.swarmId)
      activationListeners.delete(board.swarmId)
      for (const listener of listeners ?? []) listener(board)
    },
    async dispose() {
      disposeRoutes?.()
      await ctx.fiber.dispose()
      loggerWarn.mockRestore()
    },
  }
}

function createTempBoard(dirs: string[], swarmId: string): Board {
  const safeName = swarmId.replace(/[^a-zA-Z0-9_-]/gu, '_')
  const root = mkdtempSync(join(tmpdir(), `dsh-sse-${safeName}-`))
  dirs.push(root)
  const board = new Board({
    dir: join(root, safeName),
    swarmId,
    workspaceRoot: root,
    rateLimiter: new RateLimiter({ capacity: 1000, ratePerSecond: 1000 }),
  })
  board.addMember({ name: 'coordinator', role: 'coordinator' })
  board.addMember({ name: 'alpha', role: 'worker' })
  return board
}

describe('host SSE stream', () => {
  const dirs: string[] = []
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    vi.useRealTimers()
    while (cleanups.length > 0) {
      const run = cleanups.pop()
      await run?.()
    }
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a snapshot POST before looking up a board and advertises GET and HEAD', async () => {
    const harness = await createSseTestHarness()
    cleanups.push(() => harness.dispose())
    const route = harness.routes.get('/api/agy-swarm/snapshot')!
    const response = await route.fetch(
      new Request('http://localhost/api/agy-swarm/snapshot?swarmId=missing', { method: 'POST' }),
    )
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET, HEAD')
  })

  it('sends anti-buffering headers on GET/HEAD, rejects POST, and shares one unref keepalive timer', async () => {
    vi.useFakeTimers()
    const unrefSpy = vi.fn()
    const realSetInterval = globalThis.setInterval
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
      fn: (...args: unknown[]) => void,
      ms?: number,
    ) => {
      const handle = realSetInterval(fn, ms)
      const origUnref = handle.unref?.bind(handle)
      handle.unref = () => {
        unrefSpy()
        return origUnref?.() ?? handle
      }
      return handle
    }) as typeof globalThis.setInterval)

    const harness = await createSseTestHarness()
    cleanups.push(async () => {
      setIntervalSpy.mockRestore()
      await harness.dispose()
    })
    const boardA = createTempBoard(dirs, 'alpha-keepalive')
    const boardB = createTempBoard(dirs, 'beta-keepalive')
    cleanups.push(() => {
      boardA.close()
      boardB.close()
    })
    harness.registerLiveBoard(boardA)
    harness.registerLiveBoard(boardB)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const postResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=alpha-keepalive', {
        method: 'POST',
      }),
    )
    expect(postResp.status).toBe(405)

    const headResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=alpha-keepalive', {
        method: 'HEAD',
      }),
    )
    expect(headResp.status).toBe(200)
    expect(headResp.headers.get('Content-Type')).toBe('text/event-stream; charset=utf-8')
    expect(headResp.headers.get('Cache-Control')).toBe('no-cache, no-transform')
    expect(headResp.headers.get('X-Accel-Buffering')).toBe('no')

    const abortA = new AbortController()
    const abortB = new AbortController()
    const respA = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=alpha-keepalive', {
        signal: abortA.signal,
      }),
    )
    const respB = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=beta-keepalive', {
        signal: abortB.signal,
      }),
    )
    expect(respA.headers.get('Cache-Control')).toBe('no-cache, no-transform')
    expect(respA.headers.get('X-Accel-Buffering')).toBe('no')
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(unrefSpy).toHaveBeenCalledTimes(1)

    const decoder = new TextDecoder()
    const readerA = respA.body!.getReader()
    const readerB = respB.body!.getReader()
    expect(decoder.decode((await readerA.read()).value)).toContain('event: snapshot')
    expect(decoder.decode((await readerB.read()).value)).toContain('event: snapshot')

    await vi.advanceTimersByTimeAsync(20_000)
    expect(decoder.decode((await readerA.read()).value)).toBe(': keepalive\n\n')
    expect(decoder.decode((await readerB.read()).value)).toBe(': keepalive\n\n')

    abortA.abort()
    abortB.abort()
    await readerA.cancel()
    await readerB.cancel()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('supports injectable heartbeatIntervalMs for deterministic keepalive cadence', async () => {
    vi.useFakeTimers()
    const harness = await createSseTestHarness({ heartbeatIntervalMs: 500 })
    cleanups.push(() => harness.dispose())
    const board = createTempBoard(dirs, 'custom-hb')
    cleanups.push(() => board.close())
    harness.registerLiveBoard(board)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const abort = new AbortController()
    const resp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=custom-hb', {
        signal: abort.signal,
      }),
    )
    const reader = resp.body!.getReader()
    const decoder = new TextDecoder()
    expect(decoder.decode((await reader.read()).value)).toContain('event: snapshot')

    await vi.advanceTimersByTimeAsync(500)
    expect(decoder.decode((await reader.read()).value)).toBe(': keepalive\n\n')
    await vi.advanceTimersByTimeAsync(500)
    expect(decoder.decode((await reader.read()).value)).toBe(': keepalive\n\n')

    abort.abort()
    await reader.cancel()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves legacy single-swarm frames, adds id markers, resumes via scalar Last-Event-ID, and ignores afterSeq', async () => {
    const harness = await createSseTestHarness()
    cleanups.push(() => harness.dispose())
    const board = createTempBoard(dirs, 'single-resume')
    cleanups.push(() => board.close())
    await board.append({ agent: 'coordinator', to: [], text: 'msg-1' })
    await board.append({ agent: 'alpha', to: [], text: 'msg-2' })
    await board.append({ agent: 'coordinator', to: [], text: 'msg-3' })
    harness.registerLiveBoard(board)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const decoder = new TextDecoder()

    const queryOnlyAbort = new AbortController()
    const queryOnlyResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=single-resume&afterSeq=1', {
        signal: queryOnlyAbort.signal,
      }),
    )
    const queryReader = queryOnlyResp.body!.getReader()
    const firstSnapshot = decoder.decode((await queryReader.read()).value)
    expect(firstSnapshot).toContain('event: snapshot')
    expect(firstSnapshot).not.toContain('event: message')
    expect(firstSnapshot).not.toContain('"swarmId":"single-resume","data"')
    await board.append({ agent: 'alpha', to: [], text: 'msg-4' })
    const liveMsg = decoder.decode((await queryReader.read()).value)
    expect(liveMsg).toContain('event: message\n')
    expect(liveMsg).toContain('id: 4\n')
    expect(liveMsg).toContain('"seq":4')
    expect(liveMsg).toContain('"text":"msg-4"')
    expect(liveMsg).not.toContain('"swarmId":"single-resume","data"')
    queryOnlyAbort.abort()
    await queryReader.cancel()

    const resumeAbort = new AbortController()
    const resumeResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=single-resume', {
        headers: { 'Last-Event-ID': '2' },
        signal: resumeAbort.signal,
      }),
    )
    const resumeReader = resumeResp.body!.getReader()
    const received: string[] = []
    for (let i = 0; i < 3; i += 1) {
      const next = await resumeReader.read()
      if (next.done) break
      received.push(decoder.decode(next.value))
    }
    const combined = received.join('')
    expect(received[0]).toContain('event: snapshot')
    expect(combined).toContain('id: 3\n')
    expect(combined).toContain('"text":"msg-3"')
    expect(combined).toContain('id: 4\n')
    expect(combined).toContain('"text":"msg-4"')
    expect(combined).not.toContain('"text":"msg-2"')
    resumeAbort.abort()
    await resumeReader.cancel()
  })

  it('multiplexes ?swarmIds= with SwarmMultiplexedSseFrame envelopes, vector Last-Event-ID, and safe fallbacks', async () => {
    const harness = await createSseTestHarness()
    cleanups.push(() => harness.dispose())
    const boardOne = createTempBoard(dirs, 'mux:one')
    const boardTwo = createTempBoard(dirs, 'mux-two')
    cleanups.push(() => {
      boardOne.close()
      boardTwo.close()
    })
    await boardOne.append({ agent: 'coordinator', to: [], text: 'one-1' })
    await boardOne.append({ agent: 'alpha', to: [], text: 'one-2' })
    await boardTwo.append({ agent: 'coordinator', to: [], text: 'two-1' })
    await boardTwo.append({ agent: 'alpha', to: [], text: 'two-2' })
    harness.registerLiveBoard(boardOne)
    harness.registerLiveBoard(boardTwo)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const emptyResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmIds='),
    )
    expect(emptyResp.status).toBe(404)
    const missingResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmIds=missing-a,missing-b'),
    )
    expect(missingResp.status).toBe(404)

    const decoder = new TextDecoder()
    const parseFrames = (raw: string) =>
      raw
        .split('\n\n')
        .map((block) => block.trim())
        .filter((block) => block.length > 0 && !block.startsWith(':'))
        .map((block) => {
          let event = ''
          let id: string | undefined
          let data = ''
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('id:')) id = line.slice(3).trim()
            else if (line.startsWith('data:')) data += line.slice(5).trim()
          }
          const payload = JSON.parse(data) as { readonly swarmId: string; readonly data: unknown }
          return {
            id,
            parsed: SwarmMultiplexedSseFrameSchema.parse({
              event,
              swarmId: payload.swarmId,
              data: payload.data,
            }),
          }
        })

    const singleMuxAbort = new AbortController()
    const singleMuxResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmIds=mux-two,missing&afterSeq=0', {
        signal: singleMuxAbort.signal,
      }),
    )
    expect(singleMuxResp.status).toBe(200)
    const singleMuxReader = singleMuxResp.body!.getReader()
    const singleMuxFrames = parseFrames(decoder.decode((await singleMuxReader.read()).value))
    expect(singleMuxFrames).toHaveLength(1)
    expect(singleMuxFrames[0]?.parsed.event).toBe('snapshot')
    expect(singleMuxFrames[0]?.parsed.swarmId).toBe('mux-two')
    singleMuxAbort.abort()
    await singleMuxReader.cancel()

    const muxAbort = new AbortController()
    const muxResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmIds=mux%3Aone,mux-two', {
        headers: { 'Last-Event-ID': 'mux:one:1,bad-token,unknown:9,mux-two:abc' },
        signal: muxAbort.signal,
      }),
    )
    expect(muxResp.status).toBe(200)
    const muxReader = muxResp.body!.getReader()
    const collected: ReturnType<typeof parseFrames> = []
    for (let i = 0; i < 3; i += 1) {
      const next = await muxReader.read()
      if (next.done) break
      collected.push(...parseFrames(decoder.decode(next.value)))
    }
    const snapshots = collected.filter((f) => f.parsed.event === 'snapshot')
    expect(snapshots.map((f) => f.parsed.swarmId).sort()).toEqual(['mux-two', 'mux:one'])
    const messages = collected.filter((f) => f.parsed.event === 'message')
    expect(messages).toHaveLength(1)
    expect(messages[0]?.id).toBe('mux:one:2')
    expect(messages[0]?.parsed.swarmId).toBe('mux:one')
    expect(messages[0]?.parsed.event === 'message' ? messages[0].parsed.data.text : null).toBe(
      'one-2',
    )

    muxAbort.abort()
    await muxReader.cancel()
  })

  it('bounds inline Last-Event-ID replay to 200 messages and 1 MiB per swarm', async () => {
    const harness = await createSseTestHarness()
    cleanups.push(() => harness.dispose())
    const countBoard = createTempBoard(dirs, 'replay-count')
    const byteBoard = createTempBoard(dirs, 'replay-bytes')
    cleanups.push(() => {
      countBoard.close()
      byteBoard.close()
    })

    for (let i = 1; i <= 201; i += 1) {
      await countBoard.append({ agent: 'alpha', to: [], text: `entry-${String(i)}` })
    }
    countBoard.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:out.png',
      target: 'out.png',
      kind: 'image',
    })

    const largeText = 'x'.repeat(24_000)
    for (let i = 1; i <= 48; i += 1) {
      await byteBoard.append({ agent: 'alpha', to: [], text: largeText })
    }
    byteBoard.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:big.png',
      target: 'big.png',
      kind: 'image',
    })
    harness.registerLiveBoard(countBoard)
    harness.registerLiveBoard(byteBoard)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const decoder = new TextDecoder()

    const readAvailableEvents = async (url: string, lastEventId: string, expected: number) => {
      const abort = new AbortController()
      const resp = await route.fetch(
        new Request(url, { headers: { 'Last-Event-ID': lastEventId }, signal: abort.signal }),
      )
      const reader = resp.body!.getReader()
      const chunks: string[] = []
      for (let i = 0; i < expected; i += 1) {
        const next = await reader.read()
        if (next.done) break
        chunks.push(decoder.decode(next.value))
      }
      abort.abort()
      await reader.cancel()
      return chunks.join('')
    }

    const withinCount = await readAvailableEvents(
      'http://localhost/api/agy-swarm/events?swarmId=replay-count',
      '1',
      202,
    )
    expect(withinCount).toContain('event: snapshot')
    expect(withinCount).toContain('id: 2\n')
    expect(withinCount).toContain('id: 201\n')
    expect(withinCount).toContain('event: stage')

    const overCount = await readAvailableEvents(
      'http://localhost/api/agy-swarm/events?swarmId=replay-count',
      '0',
      2,
    )
    expect(overCount).toContain('event: snapshot')
    expect(overCount).not.toContain('event: message')
    expect(overCount).toContain('event: stage')

    const overBytes = await readAvailableEvents(
      'http://localhost/api/agy-swarm/events?swarmId=replay-bytes',
      '0',
      2,
    )
    expect(overBytes).toContain('event: snapshot')
    expect(overBytes).not.toContain('event: message')
    expect(overBytes).toContain('event: stage')
  })

  it.each([
    { bytes: 1_048_576, replayed: 44 },
    { bytes: 1_048_577, replayed: 0 },
  ])(
    'replays $replayed messages for $bytes UTF-8 bytes of SSE frames',
    async ({ bytes, replayed }) => {
      const harness = await createSseTestHarness()
      cleanups.push(() => harness.dispose())
      const board = createTempBoard(dirs, 'utf8-replay')
      cleanups.push(() => board.close())
      harness.registerLiveBoard(board)
      const append = (text: string) => board.append({ agent: 'alpha', to: [], text })
      const frameBytes = () =>
        board
          .posts()
          .map((post) => {
            const data = JSON.stringify(board.decorateMessage(post))
            return Buffer.byteLength(`event: message\nid: ${String(post.seq)}\ndata: ${data}\n\n`)
          })
          .reduce((sum, n) => sum + n, 0)
      const text = '蜂'.repeat(8_000)
      for (let i = 0; i < 43; i += 1) await append(text)
      const last = board.posts().at(-1)!
      const overhead = Buffer.byteLength(
        `event: message\nid: 44\ndata: ${JSON.stringify({ ...board.decorateMessage(last), seq: 44, text: '' })}\n\n`,
      )
      await append('x'.repeat(bytes - frameBytes() - overhead))
      expect(frameBytes()).toBe(bytes)
      board.upsertStageArtifact({
        member: 'alpha',
        workspaceMode: 'inherit',
        dedupeKey: 'inherit:file.png',
        target: 'file.png',
        kind: 'image',
      })
      const route = harness.routes.get('/api/agy-swarm/events')!
      const response = await route.fetch(
        new Request('http://localhost/api/agy-swarm/events?swarmId=utf8-replay', {
          headers: { 'Last-Event-ID': '0' },
        }),
      )
      const reader = response.body!.getReader()
      try {
        const decoder = new TextDecoder()
        const read = async () => decoder.decode((await reader.read()).value)
        expect(await read()).toContain('event: snapshot')
        let actualBytes = 0
        for (let seq = 1; seq <= replayed; seq += 1) {
          const frame = await read()
          expect(frame.startsWith(`event: message\nid: ${String(seq)}\n`)).toBe(true)
          actualBytes += Buffer.byteLength(frame)
        }
        expect((await read()).startsWith('event: stage\n')).toBe(true)
        expect(actualBytes).toBe(replayed === 0 ? 0 : bytes)
      } finally {
        await reader.cancel()
      }
    },
  )

  it('bounds memory under backpressure without closing: drops heartbeats, coalesces snapshot/stage, and collapses >200 lagged messages per swarm', async () => {
    vi.useFakeTimers()
    const harness = await createSseTestHarness({ heartbeatIntervalMs: 1_000 })
    cleanups.push(() => harness.dispose())
    const slowBoard = createTempBoard(dirs, 'bp-slow')
    const fastBoard = createTempBoard(dirs, 'bp-fast')
    cleanups.push(() => {
      slowBoard.close()
      fastBoard.close()
    })
    harness.registerLiveBoard(slowBoard)
    harness.registerLiveBoard(fastBoard)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const abort = new AbortController()
    const resp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmIds=bp-slow,bp-fast', {
        signal: abort.signal,
      }),
    )
    await vi.advanceTimersByTimeAsync(3_000)

    slowBoard.setTitle('t1')
    slowBoard.setTitle('t2')
    slowBoard.setTitle('t3')
    await Promise.resolve()

    slowBoard.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:s1.png',
      target: 's1.png',
      kind: 'image',
    })
    slowBoard.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:s2.png',
      target: 's2.png',
      kind: 'image',
    })
    slowBoard.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:s3.png',
      target: 's3.png',
      kind: 'image',
    })

    for (let i = 1; i <= 205; i += 1) {
      await slowBoard.append({ agent: 'alpha', to: [], text: `slow-${String(i)}` })
    }
    await fastBoard.append({ agent: 'alpha', to: [], text: 'fast-1' })
    await fastBoard.append({ agent: 'alpha', to: [], text: 'fast-2' })
    await Promise.resolve()

    expect(harness.warnings).toHaveLength(1)
    expect(harness.warnings[0]).toContain('bp-slow')

    const reader = resp.body!.getReader()
    const decoder = new TextDecoder()
    const drained: string[] = []
    for (let i = 0; i < 6; i += 1) {
      const next = await reader.read()
      expect(next.done).toBe(false)
      drained.push(decoder.decode(next.value))
    }
    const combined = drained.join('')
    expect(combined).not.toContain(': keepalive')
    expect(combined).not.toContain('id: bp-slow:')
    expect(combined).not.toContain('"text":"slow-205"')
    expect(combined).toContain('"title":"t3"')
    expect(combined).toContain('"head":205')
    expect(combined).toContain('"stageVersion":3')
    expect(combined).not.toContain('"stageVersion":1')
    expect(combined).not.toContain('"stageVersion":2')
    expect(combined).toContain('bp-fast:1')
    expect(combined).toContain('bp-fast:2')
    expect(combined).toContain('"text":"fast-1"')
    expect(combined).toContain('"text":"fast-2"')

    await slowBoard.append({ agent: 'alpha', to: [], text: 'slow-206' })
    const resumed = decoder.decode((await reader.read()).value)
    expect(resumed).toContain('bp-slow:206')
    expect(resumed).toContain('"text":"slow-206"')

    abort.abort()
    await reader.cancel()
  })

  it('coalesces same-tick onChange notifications into one snapshot push', async () => {
    const harness = await createSseTestHarness()
    cleanups.push(() => harness.dispose())
    const board = createTempBoard(dirs, 'coalesce-tick')
    cleanups.push(() => board.close())
    harness.registerLiveBoard(board)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const abort = new AbortController()
    const resp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=coalesce-tick', {
        signal: abort.signal,
      }),
    )
    const reader = resp.body!.getReader()
    const decoder = new TextDecoder()
    expect(decoder.decode((await reader.read()).value)).toContain('event: snapshot')

    board.setTitle('one')
    board.setTitle('two')
    board.setTitle('three')
    await Promise.resolve()

    const nextChunk = decoder.decode((await reader.read()).value)
    expect(nextChunk).toContain('event: snapshot')
    expect(nextChunk).toContain('"title":"three"')
    expect(nextChunk).not.toContain('"title":"one"')
    expect(nextChunk).not.toContain('"title":"two"')

    board.setTitle('four')
    await Promise.resolve()
    const followChunk = decoder.decode((await reader.read()).value)
    expect(followChunk).toContain('"title":"four"')

    abort.abort()
    await reader.cancel()
  })

  it('closes streams deterministically on Board.close, partial multiplexed close, route disposal, and supports >12 concurrent subscribers', async () => {
    const emitWarningSpy = vi.spyOn(process, 'emitWarning')
    cleanups.push(() => emitWarningSpy.mockRestore())

    const harness = await createSseTestHarness()
    cleanups.push(() => harness.dispose())
    const boardOne = createTempBoard(dirs, 'close-one')
    const boardTwo = createTempBoard(dirs, 'close-two')
    const coldBoard = createTempBoard(dirs, 'close-cold')
    harness.registerLiveBoard(boardOne)
    harness.registerLiveBoard(boardTwo)
    harness.registerColdBoard(coldBoard)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const decoder = new TextDecoder()

    const concurrentReaders: ReadableStreamDefaultReader<Uint8Array>[] = []
    for (let i = 0; i < 14; i += 1) {
      const resp = await route.fetch(
        new Request('http://localhost/api/agy-swarm/events?swarmId=close-one'),
      )
      const reader = resp.body!.getReader()
      expect(decoder.decode((await reader.read()).value)).toContain('event: snapshot')
      concurrentReaders.push(reader)
    }
    const maxListenerWarnings = emitWarningSpy.mock.calls.filter((call) =>
      String(call[0]).includes('MaxListenersExceededWarning'),
    )
    expect(maxListenerWarnings).toHaveLength(0)

    const muxResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmIds=close-one,close-two'),
    )
    const muxReader = muxResp.body!.getReader()
    expect(decoder.decode((await muxReader.read()).value)).toContain('close-one')
    expect(decoder.decode((await muxReader.read()).value)).toContain('close-two')

    boardOne.close()
    for (const reader of concurrentReaders) {
      expect((await reader.read()).done).toBe(true)
    }

    await boardTwo.append({ agent: 'alpha', to: [], text: 'still-alive' })
    const aliveChunk = decoder.decode((await muxReader.read()).value)
    expect(aliveChunk).toContain('still-alive')
    expect(decoder.decode((await muxReader.read()).value)).toContain('event: snapshot')

    boardTwo.close()
    expect((await muxReader.read()).done).toBe(true)

    const coldResp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=close-cold'),
    )
    const coldReader = coldResp.body!.getReader()
    expect(decoder.decode((await coldReader.read()).value)).toContain('close-cold')

    await harness.dispose()
    expect((await coldReader.read()).done).toBe(true)
    coldBoard.close()
  })

  it('keeps a waiting cold-board SSE stream alive across cold board close and upgrades on activation', async () => {
    const harness = await createSseTestHarness()
    cleanups.push(() => harness.dispose())
    const coldBoard = createTempBoard(dirs, 'cold-upgrade')
    const liveBoard = createTempBoard(dirs, 'cold-upgrade')
    cleanups.push(() => liveBoard.close())
    harness.registerColdBoard(coldBoard)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const decoder = new TextDecoder()
    const abort = new AbortController()
    const resp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=cold-upgrade', {
        signal: abort.signal,
      }),
    )
    const reader = resp.body!.getReader()
    expect(decoder.decode((await reader.read()).value)).toContain('cold-upgrade')

    coldBoard.close()
    await liveBoard.append({ agent: 'alpha', to: [], text: 'reopened-msg' })
    harness.activateBoard(liveBoard)

    const upgraded = decoder.decode((await reader.read()).value)
    expect(upgraded).toContain('event: snapshot')
    expect(upgraded).toContain('"head":1')

    await liveBoard.append({ agent: 'alpha', to: [], text: 'after-upgrade' })
    const liveChunk = decoder.decode((await reader.read()).value)
    expect(liveChunk).toContain('after-upgrade')
    const snapshotAfterMsg = decoder.decode((await reader.read()).value)
    expect(snapshotAfterMsg).toContain('event: snapshot')

    liveBoard.close()
    expect((await reader.read()).done).toBe(true)
    abort.abort()
  })

  it('logs a warning via ctx.logger.warn and closes cleanly when controller.enqueue throws while open', async () => {
    const harness = await createSseTestHarness()
    cleanups.push(() => harness.dispose())
    const board = createTempBoard(dirs, 'abnormal-close')
    cleanups.push(() => board.close())
    harness.registerLiveBoard(board)

    const route = harness.routes.get('/api/agy-swarm/events')!
    const abort = new AbortController()
    const resp = await route.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=abnormal-close', {
        signal: abort.signal,
      }),
    )
    const reader = resp.body!.getReader()
    const decoder = new TextDecoder()
    expect(decoder.decode((await reader.read()).value)).toContain('event: snapshot')

    const enqueueSpy = vi
      .spyOn(ReadableStreamDefaultController.prototype, 'enqueue')
      .mockImplementationOnce(() => {
        throw new TypeError('controller exploded')
      })
    try {
      await board.append({ agent: 'alpha', to: [], text: 'boom' })
    } finally {
      enqueueSpy.mockRestore()
    }

    expect(harness.warnings.some((msg) => msg.includes('controller exploded'))).toBe(true)
    expect((await reader.read()).done).toBe(true)
    abort.abort()
  })
})
