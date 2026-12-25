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

  it('retries SQLITE_BUSY/LOCKED errors including extended WAL codes and propagates non-busy errors immediately', async () => {
    let attempts = 0
    const res = await retrySqliteBusy(() => {
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error('database is locked'), { errcode: 261 })
      if (attempts === 2) throw Object.assign(new Error('database is locked'), { errcode: 5 })
      return 'ok'
    }, [1, 1, 0])
    expect(res).toBe('ok')
    expect(attempts).toBe(3)

    let nonBusyCalls = 0
    await expect(
      retrySqliteBusy(() => {
        nonBusyCalls += 1
        throw Object.assign(new Error('constraint'), { errcode: 19 })
      }, [1, 1, 0]),
    ).rejects.toThrow('constraint')
    expect(nonBusyCalls).toBe(1)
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
})
