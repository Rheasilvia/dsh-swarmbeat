import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { LlmAdapter, LlmRuntime, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { provideDsh03Runtime } from '@fixtures/dsh-runtime'
import * as hostPlugin from '@host'
import { KeyedAsyncLock, retrySqliteBusy } from '@host/platform'

describe('HostIoService and session executor HTTP/SQLite contract', () => {
  const dirs: string[] = []
  const contexts: Context[] = []

  afterEach(async () => {
    while (contexts.length > 0) await contexts.pop()?.fiber.dispose()
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('serializes same-key work in FIFO order, runs distinct keys concurrently, and supports queued abort', async () => {
    const lock = new KeyedAsyncLock()
    const order: string[] = []
    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })

    const p1 = lock.withLock('k1', async () => {
      order.push('k1:1:start')
      await gateA
      order.push('k1:1:end')
      return 1
    })
    const abortCtrl = new AbortController()
    const p2 = lock.withLock(
      'k1',
      () => {
        order.push('k1:2:aborted')
        return 2
      },
      abortCtrl.signal,
    )
    const p3 = lock.withLock('k1', () => {
      order.push('k1:3')
      return 3
    })
    const pOther = lock.withLock('k2', () => {
      order.push('k2:1')
      return 'other'
    })

    expect(await pOther).toBe('other')
    abortCtrl.abort(new Error('cancelled while queued'))
    await expect(p2).rejects.toThrow('cancelled while queued')

    releaseA()
    expect(await p1).toBe(1)
    expect(await p3).toBe(3)
    expect(order).toEqual(['k1:1:start', 'k2:1', 'k1:1:end', 'k1:3'])
    await lock.drainAll()
  })

  it('keeps the active owner when the last queued SQLite operation aborts', async () => {
    const lock = new KeyedAsyncLock()
    const gate = Promise.withResolvers<void>()
    const order: string[] = []
    const active = lock.withLock('sqlite', async () => {
      await gate.promise
      order.push('commit')
    })
    const ctrl = new AbortController()
    const queued = lock.withLock('sqlite', () => order.push('cancelled'), ctrl.signal)
    ctrl.abort(new Error('cancelled'))
    await expect(queued).rejects.toThrow('cancelled')
    const next = lock.withLock('sqlite', () => order.push('write'))
    gate.resolve()
    await Promise.all([active, next, lock.drainAll()])
    expect(order).toEqual(['commit', 'write'])
  })

  it.each([5, 6, 261, 262])(
    'retries SQLite lock code %i once before succeeding',
    async (errcode) => {
      let attempts = 0
      const result = retrySqliteBusy(() => {
        if (++attempts === 1) throw Object.assign(new Error('database is locked'), { errcode })
        return 'ok'
      }, [1, 0])
      await expect(result).resolves.toBe('ok')
      expect(attempts).toBe(2)
    },
  )

  it('retries consecutive extended and base SQLITE_BUSY errors within the same budget', async () => {
    let attempts = 0
    const res = await retrySqliteBusy(() => {
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error('database is locked'), { errcode: 261 })
      if (attempts === 2) throw Object.assign(new Error('database is locked'), { errcode: 5 })
      return 'ok'
    }, [1, 1, 0])
    expect(res).toBe('ok')
    expect(attempts).toBe(3)
  })

  it('propagates the original SQLite constraint error 19 without retrying', async () => {
    const error = Object.assign(new Error('constraint'), { errcode: 19 })
    const action = vi.fn(() => {
      throw error
    })
    const failed = retrySqliteBusy(action, [1, 1, 0])
    await expect(failed).rejects.toThrow('constraint')
    await expect(failed).rejects.toBe(error)
    expect(action).toHaveBeenCalledTimes(1)
  })

  async function openWriteProbe() {
    const home = mkdtempSync(join(tmpdir(), 'swarmbeat-sqlite-retry-'))
    dirs.push(home)
    const dir = join(home, 'profiles', 'default')
    mkdirSync(dir, { recursive: true })
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, dir })
    await ctx.plugin(hostPlugin.HostIoService)
    const io = ctx.agySwarmIo!.io
    await io.runSqliteWrite((db) =>
      db.exec(
        'CREATE TABLE probe(id INTEGER PRIMARY KEY, n INTEGER NOT NULL) STRICT; INSERT INTO probe VALUES(1,0)',
      ),
    )
    return io
  }

  it('commits one update after a competing real SQLite writer releases its lock', async () => {
    const io = await openWriteProbe()
    const locker = new DatabaseSync(io.sqliteFilePath()!)
    const attempts = io.readSqliteSync((db) => vi.spyOn(db, 'exec'))
    const write = vi.fn((db: DatabaseSync) => db.prepare('UPDATE probe SET n=n+1').run().changes)
    try {
      locker.exec('BEGIN IMMEDIATE')
      const pending = io.runSqliteWrite(write)
      locker.exec('ROLLBACK')
      await expect(pending).resolves.toBe(1)
      expect(attempts.mock.results[0]).toMatchObject({ type: 'throw', value: { errcode: 5 } })
      expect(write).toHaveBeenCalledTimes(1)
      expect(locker.prepare('SELECT n FROM probe').all()).toEqual([{ n: 1 }])
    } finally {
      attempts.mockRestore()
      locker.close()
    }
  })

  it('does not retry a real SQLite primary key violation', async () => {
    const io = await openWriteProbe()
    const insert = vi.fn((db: DatabaseSync) => db.exec('INSERT INTO probe VALUES(1,1)'))
    await expect(io.runSqliteWrite(insert)).rejects.toMatchObject({ errcode: 1555 })
    expect(insert).toHaveBeenCalledTimes(1)
    expect(io.readSqliteSync((db) => db.prepare('SELECT n FROM probe').all())).toEqual([{ n: 0 }])
  })

  it('registers HostIoService on Cordis, locks config/json/sqlite I/O, verifies session durability, and disposes cleanly', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-io-svc-'))
    const profileDir = join(root, 'profiles', 'default')
    mkdirSync(profileDir, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home: root, dir: profileDir })
    const flush = vi.fn(async () => true)
    let persistedCreatedAt = 1_700_000_000_000
    const open = vi.fn(async (id: string) => ({
      header: { id, createdAt: persistedCreatedAt },
      close: vi.fn(async () => undefined),
    }))
    ctx.provide('sessions', { flush })
    ctx.provide('sessionPersistence', { open })
    await ctx.plugin(hostPlugin.HostIoService)

    const io = ctx.agySwarmIo!.io
    expect(io.hasProfile()).toBe(true)

    const configOrder: string[] = []
    let releaseCfg!: () => void
    const cfgGate = new Promise<void>((r) => {
      releaseCfg = r
    })
    const c1 = io.mutateConfig('swarmbeat', async () => {
      configOrder.push('c1:start')
      await cfgGate
      configOrder.push('c1:end')
    })
    const c2 = io.mutateConfig('swarmbeat', () => {
      configOrder.push('c2')
    })
    releaseCfg()
    await Promise.all([c1, c2])
    expect(configOrder).toEqual(['c1:start', 'c1:end', 'c2'])

    const jsonTarget = join(root, 'nested', 'state.json')
    await io.writeJsonFile(jsonTarget, { ok: true, count: 2 })
    expect(JSON.parse(readFileSync(jsonTarget, 'utf8'))).toEqual({ ok: true, count: 2 })

    const value = await io.runSqliteWrite((db) => {
      db.exec('CREATE TABLE IF NOT EXISTS probe(id TEXT PRIMARY KEY, n INTEGER NOT NULL) STRICT')
      db.prepare('INSERT INTO probe VALUES(?, ?)').run('a', 42)
      return (db.prepare('SELECT n FROM probe WHERE id=?').get('a') as { n: number }).n
    })
    expect(value).toBe(42)

    const fakeAgent = {
      id: 'root-durable' as SessionId,
      session: {
        header: {
          ...buildSessionHeader('root-durable' as SessionId),
          createdAt: persistedCreatedAt,
        },
      },
    } as unknown as Agent
    await expect(io.confirmSessionDurable(fakeAgent)).resolves.toBeUndefined()

    persistedCreatedAt += 100
    await expect(io.confirmSessionDurable(fakeAgent)).rejects.toThrow()
  })

  it('refuses future swarmbeat_schema without mutating database bytes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-future-schema-'))
    const profileDir = join(root, 'profiles', 'default')
    const swarmbeatDir = join(root, 'swarmbeat')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(swarmbeatDir, { recursive: true })
    dirs.push(root)

    const dbPath = join(swarmbeatDir, 'swarmbeat.sqlite')
    const seedDb = new DatabaseSync(dbPath)
    seedDb.exec(
      'CREATE TABLE swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT',
    )
    seedDb.exec("INSERT INTO swarmbeat_schema VALUES('executor', 99)")
    seedDb.close()
    const bytesBefore = readFileSync(dbPath)

    const ctx = new Context()
    contexts.push(ctx)
    provideDsh03Runtime(ctx)
    const routes = new Map<string, ConnectionFetchRoute>()
    const header = buildSessionHeader('root-future' as SessionId)
    const fakeAgent = { id: 'root-future' as SessionId, session: { header } } as unknown as Agent
    ctx.provide('profileContext', { home: root, dir: profileDir })
    ctx.provide('agents', { get: (id: string) => (id === 'root-future' ? fakeAgent : undefined) })
    ctx.provide('sessions', { flush: async () => true })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id, createdAt: header.createdAt },
        close: async () => undefined,
      }),
    })
    ctx.provide('connection', {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    })
    await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })

    const route = routes.get('/api/agy-swarm/executor')!
    const res = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor?sessionId=root-future'),
    )
    expect(res.status).toBe(503)
    expect(readFileSync(dbPath).equals(bytesBefore)).toBe(true)
  })

  it('validates /api/agy-swarm/executor HTTP contract including 405, 415, 400, 404, 409, and 422', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-exec-http-'))
    const profileDir = join(root, 'profiles', 'default')
    mkdirSync(profileDir, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    provideDsh03Runtime(ctx)
    const routes = new Map<string, ConnectionFetchRoute>()
    const header = buildSessionHeader('root-http' as SessionId)
    const fakeAgent = {
      id: 'root-http' as SessionId,
      session: { header },
      model: { current: () => ({ provider: 'prov-a', model: 'model-a ' }) },
    } as unknown as Agent
    ctx.provide('profileContext', { home: root, dir: profileDir })
    ctx.provide('agents', { get: (id: string) => (id === 'root-http' ? fakeAgent : undefined) })
    ctx.provide('sessions', { flush: async () => true })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id, createdAt: header.createdAt },
        close: async () => undefined,
      }),
    })
    await ctx.plugin(LlmRuntime)
    class ProbeAdapter extends LlmAdapter {
      override async listModels(provider: string) {
        return [{ provider, id: 'model-a ', name: 'Model A' }]
      }
      override async resolveModel(provider: string, id: string) {
        return {
          provider,
          id,
          name: id,
          reasoning: { efforts: [{ id: ReasoningEffortId('high'), name: 'High' }] },
        }
      }
      override stream(): never {
        throw new Error('unused')
      }
    }
    ctx.llm.registerAdapter(['prov-a'], new ProbeAdapter())
    ctx.provide('connection', {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    })
    await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })

    const route = routes.get('/api/agy-swarm/executor')!
    const putRes = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor', { method: 'PUT' }),
    )
    expect(putRes.status).toBe(405)
    expect(putRes.headers.get('allow')).toBe('GET, POST')

    const badCt = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '{}',
      }),
    )
    expect(badCt.status).toBe(415)

    for (const body of [
      'not-json',
      '[]',
      JSON.stringify({ sessionId: 'root-http', provider: '', model: '', effort: '' }),
      JSON.stringify({
        sessionId: 'root-http',
        provider: '',
        model: '',
        effort: '',
        createdAt: header.createdAt,
        rev: 1.5,
      }),
      JSON.stringify({
        sessionId: 'root-http',
        provider: '',
        model: '',
        effort: '',
        createdAt: 'bad',
        rev: 0,
      }),
    ]) {
      const res = await route.fetch(
        new Request('http://localhost/api/agy-swarm/executor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        }),
      )
      expect(res.status, `body=${body}`).toBe(400)
    }

    const missingRes = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor?sessionId=unknown'),
    )
    expect(missingRes.status).toBe(404)

    const initialRes = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor?sessionId=root-http'),
    )
    expect(initialRes.status).toBe(200)
    expect(await initialRes.json()).toEqual({
      provider: '',
      model: '',
      effort: '',
      createdAt: header.createdAt,
      rev: 0,
    })

    for (const badChoice of [
      { provider: 'prov-a', model: '', effort: '' },
      { provider: 'prov-a', model: '   ', effort: '' },
      { provider: 'prov-a', model: 'model-a ', effort: 'ultra' },
    ]) {
      const res = await route.fetch(
        new Request('http://localhost/api/agy-swarm/executor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: 'root-http',
            ...badChoice,
            createdAt: header.createdAt,
            rev: 0,
          }),
        }),
      )
      expect(res.status).toBe(422)
    }

    const saveRes = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'root-http',
          provider: 'prov-a',
          model: 'model-a ',
          effort: 'high',
          createdAt: header.createdAt,
          rev: 0,
        }),
      }),
    )
    expect(saveRes.status).toBe(200)
    expect(await saveRes.json()).toEqual({
      provider: 'prov-a',
      model: 'model-a ',
      effort: 'high',
      createdAt: header.createdAt,
      rev: 1,
    })

    const staleRes = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'root-http',
          provider: '',
          model: '',
          effort: '',
          createdAt: header.createdAt,
          rev: 0,
        }),
      }),
    )
    expect(staleRes.status).toBe(409)
  })

  it('shares remembered new-Root defaults across profiles in the same DSH_HOME, resets recall on explicit Follow Root, and isolates separate homes', async () => {
    const homeA = mkdtempSync(join(tmpdir(), 'swarmbeat-home-a-'))
    const homeB = mkdtempSync(join(tmpdir(), 'swarmbeat-home-b-'))
    dirs.push(homeA, homeB)

    const bootProfile = async (home: string, profileName: string) => {
      const profileDir = join(home, 'profiles', profileName)
      mkdirSync(profileDir, { recursive: true })
      const ctx = new Context()
      contexts.push(ctx)
      provideDsh03Runtime(ctx)
      const routes = new Map<string, ConnectionFetchRoute>()
      const liveAgents = new Map<string, Agent>()
      const sessionListeners: Array<(session: Agent['session']) => void> = []
      const agentListeners: Array<
        (payload: { agent: Agent; source: string }) => Promise<void> | void
      > = []
      const origOn = ctx.on.bind(ctx)
      vi.spyOn(ctx, 'on').mockImplementation(((name: string, listener: never) => {
        if (name === 'session/created') {
          sessionListeners.push(listener)
          return () => undefined
        }
        if (name === 'agent/created') {
          agentListeners.push(listener)
          return () => undefined
        }
        return origOn(name as never, listener)
      }) as typeof ctx.on)
      ctx.provide('profileContext', { home, dir: profileDir })
      ctx.provide('agents', { get: (id: string) => liveAgents.get(id) })
      ctx.provide('sessions', { flush: async () => true })
      ctx.provide('sessionPersistence', {
        open: async (id: string) => ({
          header: { id, createdAt: liveAgents.get(id)?.session.header.createdAt ?? 0 },
          close: async () => undefined,
        }),
      })
      await ctx.plugin(LlmRuntime)
      class Adapter extends LlmAdapter {
        override async listModels(provider: string) {
          return [{ provider, id: 'model-a ', name: 'Model A' }]
        }
        override async resolveModel(provider: string, id: string) {
          return {
            provider,
            id,
            name: id,
            reasoning: { efforts: [{ id: ReasoningEffortId('high'), name: 'High' }] },
          }
        }
        override stream(): never {
          throw new Error('unused')
        }
      }
      ctx.llm.registerAdapter(['prov-a'], new Adapter())
      ctx.provide('connection', {
        fetch: {
          register: (route: ConnectionFetchRoute) => {
            routes.set(route.path, route)
            return async () => {
              routes.delete(route.path)
            }
          },
        },
      })
      await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(home, 'data') })
      const createRoot = async (id: string) => {
        const header = buildSessionHeader(id as SessionId)
        const session = { header } as unknown as Agent['session']
        const agent = {
          id: id as SessionId,
          session,
          model: { current: () => ({ provider: 'prov-a', model: 'model-a ' }) },
        } as unknown as Agent
        liveAgents.set(id, agent)
        for (const fn of sessionListeners) fn(session)
        for (const fn of agentListeners) await fn({ agent, source: 'startup' })
        return agent
      }
      const route = () => routes.get('/api/agy-swarm/executor')!
      return { createRoot, route }
    }

    const web = await bootProfile(homeA, 'web')
    const desktop = await bootProfile(homeA, 'desktop')
    const otherHome = await bootProfile(homeB, 'web')

    const existingDesktop = await desktop.createRoot('root-existing-desktop')
    const webRoot = await web.createRoot('root-web')
    const saveWeb = await web.route().fetch(
      new Request('http://localhost/api/agy-swarm/executor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'root-web',
          provider: 'prov-a',
          model: 'model-a ',
          effort: 'high',
          createdAt: webRoot.session.header.createdAt,
          rev: 0,
        }),
      }),
    )
    expect(saveWeb.status).toBe(200)

    const newDesktop = await desktop.createRoot('root-new-desktop')
    expect(
      await (
        await desktop
          .route()
          .fetch(new Request('http://localhost/api/agy-swarm/executor?sessionId=root-new-desktop'))
      ).json(),
    ).toEqual({
      provider: 'prov-a',
      model: 'model-a ',
      effort: 'high',
      createdAt: newDesktop.session.header.createdAt,
      rev: 0,
    })

    expect(
      await (
        await desktop
          .route()
          .fetch(
            new Request('http://localhost/api/agy-swarm/executor?sessionId=root-existing-desktop'),
          )
      ).json(),
    ).toEqual({
      provider: '',
      model: '',
      effort: '',
      createdAt: existingDesktop.session.header.createdAt,
      rev: 0,
    })

    await otherHome.createRoot('root-other-home')
    expect(
      await (
        await otherHome
          .route()
          .fetch(new Request('http://localhost/api/agy-swarm/executor?sessionId=root-other-home'))
      ).json(),
    ).toMatchObject({ provider: '', model: '', effort: '', rev: 0 })

    const followRes = await desktop.route().fetch(
      new Request('http://localhost/api/agy-swarm/executor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'root-new-desktop',
          provider: '',
          model: '',
          effort: '',
          createdAt: newDesktop.session.header.createdAt,
          rev: 0,
        }),
      }),
    )
    expect(followRes.status).toBe(200)

    await web.createRoot('root-web-after-follow')
    expect(
      await (
        await web
          .route()
          .fetch(
            new Request('http://localhost/api/agy-swarm/executor?sessionId=root-web-after-follow'),
          )
      ).json(),
    ).toMatchObject({ provider: '', model: '', effort: '', rev: 0 })
  })

  it('shares HostIoService locks with AgySwarmService and awaits in-flight I/O on plugin disposal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-shared-io-'))
    const profileDir = join(root, 'profiles', 'default')
    mkdirSync(profileDir, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    provideDsh03Runtime(ctx)
    const routes = new Map<string, ConnectionFetchRoute>()
    let releaseFlush!: () => void
    const flushGate = new Promise<void>((resolve) => {
      releaseFlush = resolve
    })
    let flushEnteredResolve!: () => void
    const flushEntered = new Promise<void>((resolve) => {
      flushEnteredResolve = resolve
    })
    let shouldHoldFlush = false
    let disposed = false
    let continuedAfterDispose = false

    const header = buildSessionHeader('root-shared' as SessionId)
    const fakeAgent = {
      id: 'root-shared' as SessionId,
      session: { header },
      model: { current: () => ({ provider: 'prov-a', model: 'model-a' }) },
    } as unknown as Agent

    ctx.provide('profileContext', { home: root, dir: profileDir })
    ctx.provide('agents', { get: (id: string) => (id === 'root-shared' ? fakeAgent : undefined) })
    ctx.provide('sessions', {
      flush: async () => {
        if (shouldHoldFlush) {
          flushEnteredResolve()
          await flushGate
          if (disposed) continuedAfterDispose = true
        }
        return true
      },
    })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id, createdAt: header.createdAt },
        close: async () => undefined,
      }),
    })
    ctx.provide('connection', {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    })

    const fork = await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })
    const route = routes.get('/api/agy-swarm/executor')!

    const events: string[] = []
    let releaseLock!: () => void
    const lockGate = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const lockEntered = new Promise<void>((resolve) => {
      void ctx.agySwarmIo!.io.withLock('session:root-shared', async () => {
        events.push('hostIo:held')
        resolve()
        await lockGate
        events.push('hostIo:released')
      })
    })
    await lockEntered

    const postWhileLocked = route
      .fetch(
        new Request('http://localhost/api/agy-swarm/executor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: 'root-shared',
            provider: '',
            model: '',
            effort: '',
            createdAt: header.createdAt,
            rev: 0,
          }),
        }),
      )
      .then((res) => {
        events.push(`post:${res.status}`)
        return res
      })

    await new Promise((r) => setTimeout(r, 20))
    expect(events).toEqual(['hostIo:held'])
    releaseLock()
    expect((await postWhileLocked).status).toBe(200)
    expect(events).toEqual(['hostIo:held', 'hostIo:released', 'post:200'])

    shouldHoldFlush = true
    const inFlightSave = route.fetch(
      new Request('http://localhost/api/agy-swarm/executor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'root-shared',
          provider: '',
          model: '',
          effort: '',
          createdAt: header.createdAt,
          rev: 1,
        }),
      }),
    )
    await flushEntered

    let disposeSettled = false
    const disposePromise = fork.dispose().then(() => {
      disposeSettled = true
      disposed = true
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(disposeSettled).toBe(false)

    releaseFlush()
    await disposePromise
    await inFlightSave
    expect(continuedAfterDispose).toBe(false)
  })

  it('activates /api/agy-swarm/executor dynamically when profileContext mounts after plugin init', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-late-profile-'))
    const profileDir = join(root, 'profiles', 'default')
    mkdirSync(profileDir, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    provideDsh03Runtime(ctx)
    const routes = new Map<string, ConnectionFetchRoute>()
    const header = buildSessionHeader('root-late' as SessionId)
    const fakeAgent = {
      id: 'root-late' as SessionId,
      session: { header },
      model: { current: () => ({ provider: 'prov-a', model: 'model-a' }) },
    } as unknown as Agent
    ctx.provide('agents', { get: (id: string) => (id === 'root-late' ? fakeAgent : undefined) })
    ctx.provide('sessions', { flush: async () => true })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id, createdAt: header.createdAt },
        close: async () => undefined,
      }),
    })
    ctx.provide('connection', {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    })
    await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })

    const route = routes.get('/api/agy-swarm/executor')!
    const before = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor?sessionId=root-late'),
    )
    expect(before.status).toBe(503)

    ctx.provide('profileContext', { home: root, dir: profileDir })
    const after = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor?sessionId=root-late'),
    )
    expect(after.status).toBe(200)
    expect(await after.json()).toEqual({
      provider: '',
      model: '',
      effort: '',
      createdAt: header.createdAt,
      rev: 0,
    })
  })

  it('recovers from transient SQLITE_BUSY during session/created and awaits in-flight startup flush', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-busy-recover-'))
    const profileDir = join(root, 'profiles', 'default')
    const swarmbeatDir = join(root, 'swarmbeat')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(swarmbeatDir, { recursive: true })
    dirs.push(root)

    const blocker = new DatabaseSync(join(swarmbeatDir, 'swarmbeat.sqlite'))
    blocker.exec(
      'PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS external_tmp(id INTEGER PRIMARY KEY); BEGIN IMMEDIATE',
    )

    const ctx = new Context()
    contexts.push(ctx)
    provideDsh03Runtime(ctx)
    const routes = new Map<string, ConnectionFetchRoute>()
    const agents = new Map<string, Agent>()
    let holdFlush = false
    let releaseFlush!: () => void
    let flushEntered!: () => void
    const flushGate = new Promise<void>((r) => {
      releaseFlush = r
    })
    const flushStarted = new Promise<void>((r) => {
      flushEntered = r
    })

    ctx.provide('profileContext', { home: root, dir: profileDir })
    ctx.provide('agents', {
      get: (id: string) => agents.get(id),
      list: () => [...agents.values()],
    })
    ctx.provide('sessions', {
      flush: async () => {
        if (holdFlush) {
          flushEntered()
          await flushGate
        }
        return true
      },
    })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id, createdAt: agents.get(id)!.session.header.createdAt },
        close: async () => undefined,
      }),
    })
    ctx.provide('connection', {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    })
    await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })

    const route = routes.get('/api/agy-swarm/executor')!
    const busyHeader = buildSessionHeader('root-busy' as SessionId)
    const busySession = {
      header: busyHeader,
      append: () => undefined,
      snapshotEvents: () => [],
    } as unknown as Agent['session']
    const busyAgent = {
      id: 'root-busy' as SessionId,
      session: busySession,
      model: { current: () => ({ provider: 'p', model: 'm' }) },
    } as unknown as Agent
    agents.set(busyAgent.id, busyAgent)

    ctx.emit('session/created', busySession)
    await ctx.serial('agent/created', { agent: busyAgent, source: 'startup' })
    blocker.exec('COMMIT')
    blocker.close()

    const recoveredGet = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor?sessionId=root-busy'),
    )
    expect(recoveredGet.status).toBe(200)
    const recoveredPost = await route.fetch(
      new Request('http://localhost/api/agy-swarm/executor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'root-busy',
          provider: '',
          model: '',
          effort: '',
          createdAt: busyHeader.createdAt,
          rev: 0,
        }),
      }),
    )
    expect(recoveredPost.status).toBe(200)

    holdFlush = true
    const inflightHeader = buildSessionHeader('root-inflight' as SessionId)
    const inflightSession = { header: inflightHeader } as unknown as Agent['session']
    const inflightAgent = {
      id: 'root-inflight' as SessionId,
      session: inflightSession,
      model: { current: () => ({ provider: 'p', model: 'm' }) },
    } as unknown as Agent
    agents.set(inflightAgent.id, inflightAgent)

    ctx.emit('session/created', inflightSession)
    const startupDone = ctx.serial('agent/created', { agent: inflightAgent, source: 'startup' })
    await flushStarted

    const duringFlush = route.fetch(
      new Request('http://localhost/api/agy-swarm/executor?sessionId=root-inflight'),
    )
    releaseFlush()
    await startupDone
    expect((await duringFlush).status).toBe(200)
  })

  it('sets promptCapabilities.skills from optional ctx.skills and inlines narrator schema when skills service is absent', async () => {
    const runMount = async (withSkills: boolean) => {
      const root = mkdtempSync(join(tmpdir(), `swarmbeat-skills-${withSkills ? 'on' : 'off'}-`))
      const profileDir = join(root, 'profiles', 'default')
      mkdirSync(profileDir, { recursive: true })
      dirs.push(root)

      const ctx = new Context()
      contexts.push(ctx)
      provideDsh03Runtime(ctx)
      await ctx.plugin(LlmRuntime)
      class StubLlm extends LlmAdapter {
        override async listModels(provider: string) {
          return [{ provider, id: 'model-a', name: 'Model A' }]
        }
        override async resolveModel(provider: string, id: string) {
          return { provider, id, name: id }
        }
        override stream(): never {
          throw new Error('unused')
        }
      }
      ctx.llm.registerAdapter(['prov-a'], new StubLlm())
      if (withSkills) {
        ctx.provide('skills', { register: () => () => undefined })
      }

      const agents = new Map<
        string,
        { readonly agent: Agent; readonly sections: Array<{ readonly text: string }> }
      >()
      const mkAgent = (id: string, parentSession?: string): Agent => {
        const sections: Array<{ readonly text: string }> = []
        const header = {
          ...buildSessionHeader(id as SessionId),
          cwd: root,
          ...(parentSession !== undefined ? { parentSession: parentSession as SessionId } : {}),
        }
        const agentCtx = Object.create(ctx) as Context
        Object.defineProperties(agentCtx, {
          tools: {
            value: {
              register: () => () => undefined,
              restrict: () => () => undefined,
              guard: () => () => undefined,
            },
          },
          systemPrompt: {
            value: {
              section: (spec: { readonly text: string }) => {
                sections.push(spec)
                return () => undefined
              },
            },
          },
          on: { value: () => () => undefined },
        })
        const agent = {
          id: id as SessionId,
          ctx: agentCtx,
          session: { header, append: () => undefined, snapshotEvents: () => [] },
          status: 'idle',
          model: {
            current: () => ({ provider: 'prov-a', model: 'model-a' }),
            select: () => undefined,
          },
          followup: () => undefined,
          inject: () => undefined,
          steer: () => undefined,
          cancel: () => undefined,
        } as unknown as Agent
        agents.set(id, { agent, sections })
        return agent
      }

      ctx.provide('profileContext', { home: root, dir: profileDir })
      ctx.provide('agents', {
        get: (id: string) => agents.get(id)?.agent,
        list: () => [...agents.values()].map((e) => e.agent),
      })
      ctx.provide('sessions', { flush: async () => true })
      ctx.provide('sessionPersistence', {
        open: async (id: string) => ({
          header: { id, createdAt: agents.get(id)?.agent.session.header.createdAt ?? 0 },
          close: async () => undefined,
        }),
      })
      ctx.provide('subagents', {
        rootOf: (a: Agent) => a,
        startActivation: async (spec: { readonly parent: Agent; readonly childId?: string }) => {
          const cid = spec.childId ?? 'narr-1'
          const child = mkAgent(cid, spec.parent.id)
          await ctx.serial('agent/created', { agent: child, source: 'startup' })
          return {
            childId: cid,
            result: Promise.resolve({ status: 'completed', output: [] }),
            dispose: async () => undefined,
          }
        },
      })

      await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })
      const rootAgent = mkAgent(`root-skills-${withSkills ? 'on' : 'off'}`)
      const { orchestrator } = await ctx.agySwarm.activateForAgent(rootAgent, 'track overview')
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'narrator',
        role: 'narrator',
        brief: 'Maintain view.json',
      })
      const sid = orchestrator.board.member('narrator')!.dsh_session_id!
      const prompt = agents
        .get(sid)!
        .sections.map((s) => s.text)
        .join('\n\n')
      return { skillsCap: orchestrator.promptCapabilities.skills, prompt }
    }

    const withoutSkills = await runMount(false)
    expect(withoutSkills.skillsCap).toBe(false)
    expect(withoutSkills.prompt).toContain('as_of_seq')
    expect(withoutSkills.prompt).toContain('workstreams')
    expect(withoutSkills.prompt).not.toContain('load skill `swarm-narrator-schema`')

    const withSkills = await runMount(true)
    expect(withSkills.skillsCap).toBe(true)
    expect(withSkills.prompt).toContain('load skill `swarm-narrator-schema`')
    expect(withSkills.prompt).not.toContain('feedback_ack')
  })
})
