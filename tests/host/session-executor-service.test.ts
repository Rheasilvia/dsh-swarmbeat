import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SwarmExecutorModelConfig } from '@shared'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHostIo, createSessionExecutorRepository } from '@host/persistence'
import { createSessionExecutorService, type SessionExecutorRepositoryPort } from '@host/service'

interface MemoryRow {
  rev: number
  raw: string
}

function parseRawConfig(raw: string): SwarmExecutorModelConfig {
  if (!raw) return { provider: '', model: '', effort: '' }
  return JSON.parse(raw) as SwarmExecutorModelConfig
}

function createFakeRepository(initialDefault = ''): {
  readonly repository: SessionExecutorRepositoryPort
  readonly rows: Map<string, MemoryRow>
} {
  let homeDefault = initialDefault
  const rows = new Map<string, MemoryRow>()
  return {
    rows,
    repository: {
      readHomeDefaultSync: () => homeDefault,
      readHomeDefault: async () => homeDefault,
      readRootSync: (key) => {
        const r = rows.get(key)
        return { rev: r?.rev ?? 0, ...parseRawConfig(r?.raw ?? '') }
      },
      readRoot: async (key) => {
        const r = rows.get(key)
        return { rev: r?.rev ?? 0, ...parseRawConfig(r?.raw ?? '') }
      },
      initRoot: async (key, rawValue) => {
        if (!rows.has(key)) rows.set(key, { rev: 0, raw: rawValue })
      },
      saveRootCas: async (input) => {
        if (input.signal?.aborted || input.canCommit?.() === false) return false
        const cur = rows.get(input.key) ?? { rev: 0, raw: '' }
        if (cur.rev !== input.rev) return false
        rows.set(input.key, { rev: cur.rev + 1, raw: input.rawValue })
        homeDefault = input.rawValue
        return true
      },
      deleteRootSession: async (rootSessionId) => {
        for (const key of [...rows.keys()]) {
          const parsed: unknown = JSON.parse(key)
          if (Array.isArray(parsed) && parsed[0] === rootSessionId) rows.delete(key)
        }
      },
    },
  }
}

function createStubAgent(id: string, createdAt: number): Agent {
  const session = {
    header: { id, createdAt },
  } as unknown as Session
  return {
    id: id as SessionId,
    session,
    model: {
      current: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    },
  } as unknown as Agent
}

function createStubContext(agentsMap: Map<string, Agent>): Context {
  const ctx = new Context()
  const record = ctx as unknown as Record<string, unknown>
  record['agents'] = {
    get: (id: SessionId) => agentsMap.get(id),
  }
  return ctx
}

describe('createSessionExecutorService (in-memory Hexagonal port tests)', () => {
  it('returns 503 for reads/writes and empty lookup when runtime ports are unavailable', async () => {
    const agent = createStubAgent('root-1', 1000)
    const ctx = createStubContext(new Map([[agent.id, agent]]))
    const service = createSessionExecutorService(ctx, null, () => true)
    expect(service.available).toBe(false)
    expect(service.lookup(agent)).toEqual({
      rev: 0,
      createdAt: 1000,
      provider: '',
      model: '',
      effort: '',
    })
    expect(await service.getForSession('root-1')).toEqual({ ok: false, status: 503 })
    expect(
      await service.saveForSession({
        sessionId: 'root-1',
        rev: 0,
        createdAt: 1000,
        provider: 'deepseek',
        model: 'deepseek-chat',
        effort: '',
      }),
    ).toEqual({ ok: false, status: 503 })
    service.dispose()
  })

  it.each([
    { field: 'creation time', createdAt: 999, rev: 0 },
    { field: 'revision', createdAt: 1000, rev: 1 },
  ])(
    'rejects a mismatched $field before writing any executor settings',
    async ({ createdAt, rev }) => {
      const root = createStubAgent('root', 1000)
      const ctx = createStubContext(new Map([[root.id, root]]))
      const initial = JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat', effort: '' })
      const { repository } = createFakeRepository(initial)
      const save = vi.spyOn(repository, 'saveRootCas')
      const confirmSessionDurable = vi.fn(async () => undefined)
      const service = createSessionExecutorService(
        ctx,
        { repository, confirmSessionDurable, validateConfig: async () => null },
        () => true,
      )
      try {
        const input = {
          sessionId: root.id,
          createdAt,
          rev,
          provider: 'deepseek',
          model: 'deepseek-reasoner',
          effort: 'high',
        }
        expect(await service.saveForSession(input)).toEqual({ ok: false, status: 409 })
        expect(confirmSessionDurable).not.toHaveBeenCalled()
        expect(save).not.toHaveBeenCalled()
        expect(await service.getForSession(root.id)).toEqual({
          ok: true,
          snapshot: { createdAt: 1000, rev: 0, provider: '', model: '', effort: '' },
        })
        expect(await repository.readHomeDefault()).toBe(initial)
      } finally {
        service.dispose()
      }
    },
  )

  it('orchestrates lookup, CAS save, optimistic conflict, validator errors, and home-default seeding without SQLite or HTTP', async () => {
    const rootA = createStubAgent('root-a', 1000)
    const workerChild = createStubAgent('child-1', 1001)
    const agents = new Map<string, Agent>([
      [rootA.id, rootA],
      [workerChild.id, workerChild],
    ])
    const ctx = createStubContext(agents)
    const fake = createFakeRepository(
      JSON.stringify({ provider: 'deepseek', model: 'deepseek-reasoner', effort: 'high' }),
    )
    const confirmSessionDurable = vi.fn(async () => undefined)
    const validateConfig = vi.fn(
      async (_live: ModelSelection | undefined, config: SwarmExecutorModelConfig) =>
        config.model === 'bad-model' ? (422 as const) : null,
    )

    const service = createSessionExecutorService(
      ctx,
      { repository: fake.repository, confirmSessionDurable, validateConfig },
      (a) => a.id !== workerChild.id,
    )

    try {
      expect(await service.getForSession('missing')).toEqual({ ok: false, status: 404 })
      expect(await service.getForSession('child-1')).toEqual({ ok: false, status: 404 })

      const initial = await service.getForSession('root-a')
      expect(initial).toEqual({
        ok: true,
        snapshot: { rev: 0, createdAt: 1000, provider: '', model: '', effort: '' },
      })

      expect(
        await service.saveForSession({
          sessionId: 'root-a',
          rev: 99,
          createdAt: 1000,
          provider: 'deepseek',
          model: 'deepseek-chat',
          effort: '',
        }),
      ).toEqual({ ok: false, status: 409 })

      expect(
        await service.saveForSession({
          sessionId: 'root-a',
          rev: 0,
          createdAt: 1000,
          provider: 'deepseek',
          model: '',
          effort: '',
        }),
      ).toEqual({ ok: false, status: 422 })

      expect(
        await service.saveForSession({
          sessionId: 'root-a',
          rev: 0,
          createdAt: 1000,
          provider: 'deepseek',
          model: 'bad-model',
          effort: '',
        }),
      ).toEqual({ ok: false, status: 422 })

      const saved = await service.saveForSession({
        sessionId: 'root-a',
        rev: 0,
        createdAt: 1000,
        provider: 'deepseek',
        model: 'deepseek-chat',
        effort: 'medium',
      })
      expect(saved).toEqual({
        ok: true,
        snapshot: {
          rev: 1,
          createdAt: 1000,
          provider: 'deepseek',
          model: 'deepseek-chat',
          effort: 'medium',
        },
      })
      expect(confirmSessionDurable).toHaveBeenCalledTimes(1)
      expect(service.lookup(rootA)).toEqual({
        rev: 1,
        createdAt: 1000,
        provider: 'deepseek',
        model: 'deepseek-chat',
        effort: 'medium',
      })

      const rootB = createStubAgent('root-b', 2000)
      agents.set(rootB.id, rootB)
      ctx.emit('session/created', rootB.session)
      expect(() => service.lookup(rootB)).toThrow()
      await ctx.serial('agent/created', { agent: rootB, source: 'startup' })
      const seeded = await service.getForSession('root-b')
      expect(seeded).toEqual({
        ok: true,
        snapshot: {
          rev: 0,
          createdAt: 2000,
          provider: 'deepseek',
          model: 'deepseek-chat',
          effort: 'medium',
        },
      })
    } finally {
      service.dispose()
    }
  })

  it('recovers from an initial durability flush failure when a subsequent read arrives', async () => {
    const rootC = createStubAgent('root-c', 3000)
    const agents = new Map<string, Agent>([[rootC.id, rootC]])
    const ctx = createStubContext(agents)
    const fake = createFakeRepository(
      JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat', effort: '' }),
    )
    let failFirst = true
    const confirmSessionDurable = vi.fn(async () => {
      if (failFirst) {
        failFirst = false
        throw new Error('disk busy')
      }
    })
    const service = createSessionExecutorService(
      ctx,
      { repository: fake.repository, confirmSessionDurable, validateConfig: async () => null },
      () => true,
    )
    try {
      ctx.emit('session/created', rootC.session)
      await ctx.serial('agent/created', { agent: rootC, source: 'startup' })
      const recovered = await service.getForSession('root-c')
      expect(recovered).toEqual({
        ok: true,
        snapshot: {
          rev: 0,
          createdAt: 3000,
          provider: 'deepseek',
          model: 'deepseek-chat',
          effort: '',
        },
      })
      expect(confirmSessionDurable).toHaveBeenCalledTimes(2)
    } finally {
      service.dispose()
    }
  })

  it('recovers from transient readHomeDefaultSync failure during session/created once storage is readable', async () => {
    const rootD = createStubAgent('root-d', 4000)
    const agents = new Map<string, Agent>([[rootD.id, rootD]])
    const ctx = createStubContext(agents)
    const seededRaw = JSON.stringify({
      provider: 'deepseek',
      model: 'deepseek-chat',
      effort: 'high',
    })
    const fake = createFakeRepository(seededRaw)
    let busy = true
    const repository: SessionExecutorRepositoryPort = {
      ...fake.repository,
      readHomeDefaultSync: () => {
        if (busy) throw Object.assign(new Error('database is locked'), { errcode: 5 })
        return fake.repository.readHomeDefaultSync()
      },
      readHomeDefault: async () => {
        if (busy) throw Object.assign(new Error('database is locked'), { errcode: 5 })
        return fake.repository.readHomeDefault()
      },
    }
    const service = createSessionExecutorService(
      ctx,
      {
        repository,
        confirmSessionDurable: async () => undefined,
        validateConfig: async () => null,
      },
      () => true,
    )
    try {
      ctx.emit('session/created', rootD.session)
      await ctx.serial('agent/created', { agent: rootD, source: 'startup' })
      busy = false

      const got = await service.getForSession('root-d')
      expect(got).toEqual({
        ok: true,
        snapshot: {
          rev: 0,
          createdAt: 4000,
          provider: 'deepseek',
          model: 'deepseek-chat',
          effort: 'high',
        },
      })
      expect(service.lookup(rootD)).toEqual({
        rev: 0,
        createdAt: 4000,
        provider: 'deepseek',
        model: 'deepseek-chat',
        effort: 'high',
      })
    } finally {
      service.dispose()
    }
  })

  it('awaits in-flight startup durability completion on concurrent getForSession and honors caller abort', async () => {
    const rootE = createStubAgent('root-e', 5000)
    const agents = new Map<string, Agent>([[rootE.id, rootE]])
    const ctx = createStubContext(agents)
    const fake = createFakeRepository(
      JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat', effort: '' }),
    )
    let releaseFlush!: () => void
    let flushEntered!: () => void
    const flushGate = new Promise<void>((r) => {
      releaseFlush = r
    })
    const flushStarted = new Promise<void>((r) => {
      flushEntered = r
    })
    const service = createSessionExecutorService(
      ctx,
      {
        repository: fake.repository,
        confirmSessionDurable: async () => {
          flushEntered()
          await flushGate
        },
        validateConfig: async () => null,
      },
      () => true,
    )
    try {
      ctx.emit('session/created', rootE.session)
      const startupDone = ctx.serial('agent/created', { agent: rootE, source: 'startup' })
      await flushStarted

      const abortCtrl = new AbortController()
      const abortedRead = service.getForSession('root-e', abortCtrl.signal)
      const waitingRead = service.getForSession('root-e')

      abortCtrl.abort()
      expect(await abortedRead).toEqual({ ok: false, status: 409 })

      releaseFlush()
      await startupDone
      expect(await waitingRead).toEqual({
        ok: true,
        snapshot: {
          rev: 0,
          createdAt: 5000,
          provider: 'deepseek',
          model: 'deepseek-chat',
          effort: '',
        },
      })
    } finally {
      service.dispose()
    }
  })

  it('awaits in-flight startup durability completion before deleting root executor rows', async () => {
    const rootF = createStubAgent('root-f', 6000)
    const ctx = createStubContext(new Map([[rootF.id, rootF]]))
    const fake = createFakeRepository(
      JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat', effort: '' }),
    )
    let releaseFlush!: () => void
    let flushEntered!: () => void
    const flushGate = new Promise<void>((r) => {
      releaseFlush = r
    })
    const flushStarted = new Promise<void>((r) => {
      flushEntered = r
    })
    const service = createSessionExecutorService(
      ctx,
      {
        repository: fake.repository,
        confirmSessionDurable: async () => {
          flushEntered()
          await flushGate
        },
        validateConfig: async () => null,
      },
      () => true,
    )
    try {
      ctx.emit('session/created', rootF.session)
      const startupDone = ctx.serial('agent/created', { agent: rootF, source: 'startup' })
      await flushStarted

      const deleteDone = service.deleteRootSession('root-f')
      releaseFlush()
      await Promise.all([startupDone, deleteDone])

      expect([...fake.rows.keys()]).toEqual([])
    } finally {
      service.dispose()
    }
  })
})

describe('createSessionExecutorRepository.deleteRootSession (SQLite)', () => {
  const dirs: string[] = []
  const ios: Array<ReturnType<typeof createHostIo>> = []

  afterEach(async () => {
    for (const io of ios.splice(0)) await io.dispose()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function setupSqliteRepo() {
    const home = mkdtempSync(join(tmpdir(), 'swarmbeat-exec-del-'))
    dirs.push(home)
    const ctx = new Context()
    ctx.provide('profileContext', { home })
    const io = createHostIo(ctx)
    ios.push(io)
    const repo = createSessionExecutorRepository(io)
    return { home, io, repo }
  }

  it('no-ops without creating a SQLite file when none exists', async () => {
    const { home, repo } = setupSqliteRepo()
    await repo.deleteRootSession('missing-root')
    expect(existsSync(join(home, 'swarmbeat', 'swarmbeat.sqlite'))).toBe(false)
  })

  it('deletes all createdAt generations for the target root session while preserving sibling sessions and home default', async () => {
    const { repo } = setupSqliteRepo()
    const cfgA = JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat', effort: 'high' })
    const cfgB = JSON.stringify({ provider: 'openai', model: 'gpt-5', effort: '' })
    await repo.saveRootCas({ key: JSON.stringify(['sess-1', 1000]), rev: 0, rawValue: cfgA })
    await repo.initRoot(JSON.stringify(['sess-1', 2000]), cfgB)
    await repo.initRoot(JSON.stringify(['sess-10', 1000]), cfgB)
    await repo.initRoot(JSON.stringify(['other', 1000]), cfgA)

    await repo.deleteRootSession('sess-1')

    expect(await repo.readRoot(JSON.stringify(['sess-1', 1000]))).toEqual({
      rev: 0,
      provider: '',
      model: '',
      effort: '',
    })
    expect(await repo.readRoot(JSON.stringify(['sess-1', 2000]))).toEqual({
      rev: 0,
      provider: '',
      model: '',
      effort: '',
    })
    expect(await repo.readRoot(JSON.stringify(['sess-10', 1000]))).toEqual({
      rev: 0,
      provider: 'openai',
      model: 'gpt-5',
      effort: '',
    })
    expect(await repo.readRoot(JSON.stringify(['other', 1000]))).toEqual({
      rev: 0,
      provider: 'deepseek',
      model: 'deepseek-chat',
      effort: 'high',
    })
    expect(await repo.readHomeDefault()).toBe(cfgA)
  })
})
