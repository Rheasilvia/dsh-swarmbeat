import { Context } from '@deepseek-ai/cordis'
import type { Agent, TurnBoundaryProjection } from '@deepseek-ai/dsh-agent'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import {
  buildSessionHeader,
  type Session as SessionInterface,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionLogOffset,
  type SessionSeq,
} from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import * as hostPlugin from '@host'
import { createHostIo, createTurnIndexRepository } from '@host/persistence'
import { createTurnIndexService, type TurnIndexRepositoryPort } from '@host/service'
import { SwarmTurnIndexResponseSchema } from '@shared'

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) {
    await ctx.fiber.dispose()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function makeFakeSession(
  header: SessionHeader,
  events: SessionEvent[] = [],
  inheritedEventCount = 0,
): Session {
  const data = {
    header,
    inheritedEventCount: inheritedEventCount as SessionLogOffset,
    get seq() {
      return events.length as SessionLogOffset
    },
    get isEmpty() {
      return events.length === 0
    },
    async readEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(from as number, to as number))
    },
    eventAt(seq: SessionSeq) {
      return events[seq as number]
    },
    snapshotEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(from as number, to as number))
    },
    evaluateState() {
      return undefined as never
    },
    async fork() {
      throw new Error('not implemented')
    },
    append(added: readonly SessionEvent[]) {
      for (const item of added) events.push(item)
    },
    readonlyView() {
      return data
    },
  }
  return Session.fromData(data as never, { mode: 'create' })
}

function makeFakeAgent(
  ctx: Context,
  id: string,
  ws: string,
  options: {
    readonly createdAt?: number
    readonly origin?: 'subagent' | 'side' | 'rewind'
    readonly parentSession?: string
    readonly isSeeded?: boolean
    readonly inheritedEventCount?: number
    readonly events?: SessionEvent[]
  } = {},
): {
  readonly agent: Agent
  readonly tools: Map<
    string,
    { readonly execute: (args: Record<string, unknown>, ctx: unknown) => Promise<unknown> }
  >
} {
  const header = buildSessionHeader(id as SessionId, {
    cwd: ws,
    createdAt: options.createdAt ?? 1_700_000_000_000,
    ...(options.origin !== undefined ? { origin: options.origin } : {}),
    ...(options.parentSession !== undefined
      ? { parentSession: options.parentSession as SessionId }
      : {}),
    ...(options.isSeeded !== undefined ? { isSeeded: options.isSeeded } : {}),
  })
  const session = makeFakeSession(header, options.events ?? [], options.inheritedEventCount ?? 0)
  const tools = new Map<
    string,
    { readonly execute: (args: Record<string, unknown>, ctx: unknown) => Promise<unknown> }
  >()
  const agent = {
    id: id as SessionId,
    status: 'idle' as const,
    session,
    ctx: {
      on: ctx.on.bind(ctx),
      tools: {
        register: (def: {
          readonly name: string
          readonly execute: (args: Record<string, unknown>, ctx: unknown) => Promise<unknown>
        }) => {
          tools.set(def.name, def)
          return () => {
            if (tools.get(def.name) === def) tools.delete(def.name)
          }
        },
        restrict: () => () => undefined,
      },
      systemPrompt: {
        section: () => () => undefined,
      },
    },
    model: {
      current: () => ({ provider: 'mock', model: 'mock-fast' }),
      select: () => undefined,
    },
    options: {},
    followup: vi.fn(),
    inject: vi.fn(),
    steer: vi.fn(),
    cancel: vi.fn(),
  } as unknown as Agent
  return { agent, tools }
}

function provideDsh03Host(
  ctx: Context,
  options: {
    readonly profileHome?: string
    readonly agents: Map<string, Agent>
    readonly boundaries?: Map<SessionInterface, TurnBoundaryProjection>
    readonly omitTurnBoundaryOf?: boolean
    readonly persisted?: Map<
      string,
      {
        readonly header: SessionHeader
        readonly events?: readonly SessionEvent[]
        readonly inheritedEventCount?: number
        closeCalls?: number
      }
    >
  },
) {
  const routes = new Map<string, ConnectionFetchRoute>()
  ctx.provide('pluginPackages', {
    resolution: {
      entries: [
        {
          name: '@deepseek-ai/dsh-app-boot',
          scope: 'installation',
          version: '0.3.0-rc.5',
          packageDir: '/fake',
          declarer: '@deepseek-ai/dsh',
        },
      ],
    },
  })
  if (options.profileHome !== undefined) {
    ctx.provide('profileContext', { home: options.profileHome })
  }
  ctx.provide('connection', {
    fetch: {
      register: (route: ConnectionFetchRoute) => {
        routes.set(route.path, route)
        return () => {
          if (routes.get(route.path) === route) routes.delete(route.path)
        }
      },
    },
  })
  ctx.provide('agents', {
    get: (id: SessionId) => options.agents.get(id),
    list: () => [...options.agents.values()],
    ...(options.omitTurnBoundaryOf === true
      ? {}
      : {
          turnBoundaryOf: (session: SessionInterface): TurnBoundaryProjection =>
            options.boundaries?.get(session) ?? {
              openTurnStartSeq: null,
              lastStepStartSeq: null,
              lastStepBoundary: null,
              lastTurn: 0,
            },
        }),
  })
  if (options.persisted !== undefined) {
    ctx.provide('sessionPersistence', {
      open: async (id: string) => {
        const entry = options.persisted!.get(id)
        if (entry === undefined) throw new Error(`missing session ${id}`)
        return {
          header: entry.header,
          ...(entry.inheritedEventCount !== undefined
            ? { inheritedEventCount: entry.inheritedEventCount }
            : {}),
          read: async () => ({ events: entry.events ?? [] }),
          close: async () => {
            entry.closeCalls = (entry.closeCalls ?? 0) + 1
          },
        }
      },
    })
  }
  return { routes }
}

describe('Turn index service boundaries', () => {
  const own = { turnNumber: 1, openingSeq: 2 }
  const inherited = { turnNumber: 1, openingSeq: 1 }
  const snapshot = SWARM_SCENARIO_FIXTURES.default.snapshot

  function setup(openingSeq: number | null = 2, parentSession?: string) {
    const ctx = new Context()
    contexts.push(ctx)
    const { agent } = makeFakeAgent(ctx, 'root', '/ws', {
      createdAt: 1000,
      isSeeded: true,
      inheritedEventCount: 2,
      ...(parentSession ? { parentSession } : {}),
    })
    ctx.provide('agents', {
      get: () => agent,
      turnBoundaryOf: () => ({ openTurnStartSeq: openingSeq, lastTurn: 1 }),
    })
    const upsert = vi.fn<TurnIndexRepositoryPort['upsert']>().mockResolvedValue(undefined)
    const readBatch = vi.fn<TurnIndexRepositoryPort['readBatch']>().mockResolvedValue({})
    const deleteRootSession = vi
      .fn<TurnIndexRepositoryPort['deleteRootSession']>()
      .mockResolvedValue(undefined)
    const index = createTurnIndexService(ctx, { upsert, readBatch, deleteRootSession })
    return { index, agent, upsert, readBatch, deleteRootSession }
  }

  it.each([
    ['an inherited opening', 1, undefined],
    ['a closed turn', null, undefined],
    ['a child session', 2, 'parent'],
  ] as const)('skips writes for %s', async (_label, opening, parent) => {
    const { index, agent, upsert } = setup(opening, parent)
    index.recordConfirmedState(agent, snapshot)
    await index.readBatch(agent.id, [own])
    expect(upsert).not.toHaveBeenCalled()
  })

  it('records workers for a turn opening exactly at the inherited boundary', async () => {
    const { index, agent, upsert } = setup()
    index.recordConfirmedState(agent, snapshot)
    await index.readBatch(agent.id, [own])
    expect(upsert.mock.calls).toEqual([
      [
        { rootSessionId: agent.id, sessionCreatedAt: 1000, ...own },
        { finished: true, hasWorkers: true },
      ],
    ])
  })

  it('records no workers for a coordinator-only turn', async () => {
    const { index, agent, upsert } = setup()
    const members = snapshot.members.filter((member) => member.role === 'coordinator')
    expect(members).toHaveLength(1)
    index.recordConfirmedState(agent, {
      ...snapshot,
      members,
      counts: { members: 1, live: 1, waiting: 1, working: 0, killed: 0 },
      finished: false,
    })
    await index.readBatch(agent.id, [own])
    expect(upsert.mock.calls).toEqual([
      [
        { rootSessionId: agent.id, sessionCreatedAt: 1000, ...own },
        { finished: false, hasWorkers: false },
      ],
    ])
  })

  it('reads only root turns starting at the inherited boundary', async () => {
    const { index, agent, readBatch } = setup()
    await index.readBatch(agent.id, [inherited, own], { createdAt: 1000 })
    expect(readBatch.mock.calls).toEqual([[agent.id, 1000, [own], undefined]])
  })

  it('rejects reads for a different creation time before querying the repository', async () => {
    const { index, agent, readBatch } = setup()
    expect(await index.readBatch(agent.id, [own], { createdAt: 999 })).toEqual({ turns: {} })
    expect(readBatch).not.toHaveBeenCalled()
  })

  it('awaits pending writes and clears dedup state on TurnIndexService.deleteRootSession', async () => {
    const { index, agent, upsert, deleteRootSession } = setup()
    let releaseUpsert!: () => void
    let markStarted!: () => void
    const upsertStarted = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const upsertOrder: string[] = []
    upsert.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          upsertOrder.push('upsert-start')
          markStarted()
          releaseUpsert = () => {
            upsertOrder.push('upsert-end')
            resolve()
          }
        }),
    )
    deleteRootSession.mockImplementation(async () => {
      upsertOrder.push('delete')
    })

    index.recordConfirmedState(agent, snapshot)
    await upsertStarted
    const delPromise = index.deleteRootSession(agent.id)
    releaseUpsert()
    await delPromise

    expect(upsertOrder).toEqual(['upsert-start', 'upsert-end', 'delete'])
    expect(deleteRootSession).toHaveBeenCalledWith(agent.id, undefined)

    await index.deleteRootSession('../unsafe')
    expect(deleteRootSession).toHaveBeenCalledTimes(1)

    index.recordConfirmedState(agent, snapshot)
    await index.readBatch(agent.id, [own])
    expect(upsert).toHaveBeenCalledTimes(2)
  })
})

describe('SwarmBeat-owned Turn Index', () => {
  it('records only { finished, hasWorkers } for the last confirmed state within each open root Turn in SQLite and serves batch reads', async () => {
    const root = makeTempDir('swarmbeat-turn-idx-')
    const ws = join(root, 'ws')
    const home = join(root, 'home')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    mkdirSync(home, { recursive: true })

    const ctx = new Context()
    contexts.push(ctx)
    const agents = new Map<string, Agent>()
    const boundaries = new Map<SessionInterface, TurnBoundaryProjection>()
    const createdAt = 1_700_100_000_000
    const { agent: rootAgent } = makeFakeAgent(ctx, 'root-ti', ws, { createdAt })
    agents.set(rootAgent.id, rootAgent)
    const { routes } = provideDsh03Host(ctx, { profileHome: home, agents, boundaries })

    await ctx.plugin(hostPlugin, { enabled: true, dataDir, variant: 'sizing' })

    expect(ctx.agySwarmMigration!.getSqliteComponentStatus('turn_index').state).toBe('absent')
    const turnsRoute = routes.get('/api/agy-swarm/turns')!
    expect(turnsRoute).toBeDefined()

    const preWriteRes = await turnsRoute.fetch(
      new Request('http://localhost/api/agy-swarm/turns?swarmId=root-ti&turns=1:2'),
    )
    expect(preWriteRes.status).toBe(200)
    expect(SwarmTurnIndexResponseSchema.parse(await preWriteRes.json())).toEqual({ turns: {} })
    expect(existsSync(join(home, 'swarmbeat', 'swarmbeat.sqlite'))).toBe(false)

    const { orchestrator } = await ctx.agySwarm.activateForAgent(rootAgent, 'coordinate turns')

    boundaries.set(rootAgent.session, {
      openTurnStartSeq: 2 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    })
    orchestrator.onTurnStart('coordinator')
    const firstTurn = await turnsRoute.fetch(
      new Request('http://localhost/api/agy-swarm/turns?swarmId=root-ti&turns=1:2'),
    )
    expect(firstTurn.status).toBe(200)
    expect(SwarmTurnIndexResponseSchema.parse(await firstTurn.json())).toEqual({
      turns: { '1:2': { finished: false, hasWorkers: false } },
    })

    orchestrator.board.addMember({
      name: 'alpha',
      role: 'worker',
      conversation_id: 'conv-alpha',
      model: 'mock-fast',
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 0,
      last_read_seq: 0,
      added_by: 'coordinator',
      workspace: { kind: 'inherit', path: ws, owned: false },
    })
    await orchestrator.board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha start slice 1',
      kind: 'brief',
    })
    orchestrator.onTurnStart('alpha')

    boundaries.set(rootAgent.session, {
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    })
    orchestrator.onTurnEnd('coordinator', 1)
    await orchestrator.board.append({
      agent: 'alpha',
      to: ['@coordinator'],
      text: '@coordinator done with slice 1',
    })

    boundaries.set(rootAgent.session, {
      openTurnStartSeq: 9 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 2,
    })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] round 1',
    })

    boundaries.set(rootAgent.session, {
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 2,
    })
    orchestrator.onTurnEnd('coordinator', 2)

    await orchestrator.reopen({ model: 'mock-fast' })

    boundaries.set(rootAgent.session, {
      openTurnStartSeq: 15 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 3,
    })
    orchestrator.onTurnStart('coordinator')

    const batchRes = await turnsRoute.fetch(
      new Request(
        'http://localhost/api/agy-swarm/turns?swarmId=root-ti&turns=1:2,2:9,3:15,1:99,4:20',
      ),
    )
    expect(batchRes.status).toBe(200)
    expect(SwarmTurnIndexResponseSchema.parse(await batchRes.json())).toEqual({
      turns: {
        '1:2': { finished: false, hasWorkers: true },
        '2:9': { finished: true, hasWorkers: true },
        '3:15': { finished: false, hasWorkers: true },
      },
    })

    const mismatchCreatedAtRes = await turnsRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/turns?swarmId=root-ti&createdAt=${String(createdAt + 1)}&turns=1:2`,
      ),
    )
    expect(SwarmTurnIndexResponseSchema.parse(await mismatchCreatedAtRes.json())).toEqual({
      turns: {},
    })

    const badMethodRes = await turnsRoute.fetch(
      new Request('http://localhost/api/agy-swarm/turns?swarmId=root-ti&turns=1:2', {
        method: 'POST',
      }),
    )
    expect(badMethodRes.status).toBe(405)

    const badIdRes = await turnsRoute.fetch(
      new Request('http://localhost/api/agy-swarm/turns?swarmId=../escape&turns=1:2'),
    )
    expect(badIdRes.status).toBe(400)

    await ctx.fiber.dispose()

    const ctx2 = new Context()
    contexts.push(ctx2)
    const persisted = new Map([
      [
        'root-ti',
        {
          header: buildSessionHeader('root-ti' as SessionId, { cwd: ws, createdAt }),
          events: [] as readonly SessionEvent[],
          closeCalls: 0,
        },
      ],
    ])
    const { routes: routes2 } = provideDsh03Host(ctx2, {
      profileHome: home,
      agents: new Map(),
      persisted,
    })
    await ctx2.plugin(hostPlugin, { enabled: true, dataDir })

    const coldRes = await routes2
      .get('/api/agy-swarm/turns')!
      .fetch(new Request('http://localhost/api/agy-swarm/turns?swarmId=root-ti&turns=1:2,2:9'))
    expect(coldRes.status).toBe(200)
    expect(SwarmTurnIndexResponseSchema.parse(await coldRes.json())).toEqual({
      turns: {
        '1:2': { finished: false, hasWorkers: true },
        '2:9': { finished: true, hasWorkers: true },
      },
    })
    expect(persisted.get('root-ti')?.closeCalls).toBe(1)

    const unknownRes = await routes2
      .get('/api/agy-swarm/turns')!
      .fetch(new Request('http://localhost/api/agy-swarm/turns?swarmId=unknown-root&turns=1:2'))
    expect(SwarmTurnIndexResponseSchema.parse(await unknownRes.json())).toEqual({ turns: {} })
  })

  it('excludes non-root sessions and inherited turns while surviving missing turnBoundaryOf, corrupt/future SQLite, and profile-free fallback', async () => {
    const root = makeTempDir('swarmbeat-turn-idx-guard-')
    const ws = join(root, 'ws')
    const home = join(root, 'home')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    mkdirSync(join(home, 'swarmbeat'), { recursive: true })

    const dbPath = join(home, 'swarmbeat', 'swarmbeat.sqlite')
    const seed = new DatabaseSync(dbPath)
    seed.exec(
      "CREATE TABLE swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT; INSERT INTO swarmbeat_schema VALUES('turn_index', 99);",
    )
    seed.close()
    const bytesBefore = readFileSync(dbPath)

    const ctxFuture = new Context()
    contexts.push(ctxFuture)
    const futureAgents = new Map<string, Agent>()
    const futureBoundaries = new Map<SessionInterface, TurnBoundaryProjection>()
    const { agent: futureRoot } = makeFakeAgent(ctxFuture, 'root-future', ws, {
      createdAt: 2_000,
    })
    futureAgents.set(futureRoot.id, futureRoot)
    const { routes: futureRoutes } = provideDsh03Host(ctxFuture, {
      profileHome: home,
      agents: futureAgents,
      boundaries: futureBoundaries,
    })

    await ctxFuture.plugin(hostPlugin, { enabled: true, dataDir })
    expect(ctxFuture.agySwarmMigration!.getSqliteComponentStatus('turn_index')).toMatchObject({
      state: 'unsupported_version',
      version: 99,
    })

    const { orchestrator: futureOrch } = await ctxFuture.agySwarm.activateForAgent(
      futureRoot,
      'must not crash on future turn index',
    )
    futureBoundaries.set(futureRoot.session, {
      openTurnStartSeq: 1 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    })
    futureOrch.onTurnStart('coordinator')
    await futureOrch.board.append({ agent: 'coordinator', to: [], text: 'still collaborating' })

    const futureReadRes = await futureRoutes
      .get('/api/agy-swarm/turns')!
      .fetch(new Request('http://localhost/api/agy-swarm/turns?swarmId=root-future&turns=1:1'))
    expect(futureReadRes.status).toBe(200)
    expect(SwarmTurnIndexResponseSchema.parse(await futureReadRes.json())).toEqual({ turns: {} })
    await ctxFuture.fiber.dispose()
    expect(readFileSync(dbPath)).toEqual(bytesBefore)

    const dataFallback = join(root, 'data-fallback')
    const ctxFallback = new Context()
    contexts.push(ctxFallback)
    const fallbackAgents = new Map<string, Agent>()
    const fallbackBoundaries = new Map<SessionInterface, TurnBoundaryProjection>()
    const { agent: seededRoot } = makeFakeAgent(ctxFallback, 'root-seeded', ws, {
      createdAt: 3_000,
      isSeeded: true,
      inheritedEventCount: 5,
    })
    const { agent: childAgent } = makeFakeAgent(ctxFallback, 'child-sub', ws, {
      createdAt: 3_000,
      origin: 'subagent',
      parentSession: 'root-seeded',
    })
    fallbackAgents.set(seededRoot.id, seededRoot)
    fallbackAgents.set(childAgent.id, childAgent)
    const { routes: fallbackRoutes } = provideDsh03Host(ctxFallback, {
      agents: fallbackAgents,
      boundaries: fallbackBoundaries,
    })

    await ctxFallback.plugin(hostPlugin, { enabled: true, dataDir: dataFallback })
    const { orchestrator: seededOrch } = await ctxFallback.agySwarm.activateForAgent(
      seededRoot,
      'fallback with inherited cut',
    )
    seededOrch.board.addMember({
      name: 'beta',
      role: 'worker',
      conversation_id: 'conv-beta',
      model: 'mock-fast',
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 0,
      last_read_seq: 0,
      workspace: { kind: 'inherit', path: ws, owned: false },
    })
    fallbackBoundaries.set(seededRoot.session, {
      openTurnStartSeq: 2 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    })
    seededOrch.onTurnStart('coordinator')

    fallbackBoundaries.set(seededRoot.session, {
      openTurnStartSeq: 6 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 2,
    })
    seededOrch.onTurnStart('coordinator')

    const seededRes = await fallbackRoutes
      .get('/api/agy-swarm/turns')!
      .fetch(new Request('http://localhost/api/agy-swarm/turns?swarmId=root-seeded&turns=1:2,2:6'))
    expect(SwarmTurnIndexResponseSchema.parse(await seededRes.json())).toEqual({
      turns: {
        '2:6': { finished: false, hasWorkers: true },
      },
    })

    const childRes = await fallbackRoutes
      .get('/api/agy-swarm/turns')!
      .fetch(new Request('http://localhost/api/agy-swarm/turns?swarmId=child-sub&turns=2:6'))
    expect(SwarmTurnIndexResponseSchema.parse(await childRes.json())).toEqual({ turns: {} })

    writeFileSync(join(dataFallback, 'root-seeded', 'turn-index.json'), '{not-valid-json', 'utf8')
    const corruptFallbackRes = await fallbackRoutes
      .get('/api/agy-swarm/turns')!
      .fetch(new Request('http://localhost/api/agy-swarm/turns?swarmId=root-seeded&turns=2:6'))
    expect(corruptFallbackRes.status).toBe(200)
    expect(SwarmTurnIndexResponseSchema.parse(await corruptFallbackRes.json())).toEqual({
      turns: {},
    })

    const ctxMinimal = new Context()
    contexts.push(ctxMinimal)
    const minAgents = new Map<string, Agent>()
    const { agent: minRoot } = makeFakeAgent(ctxMinimal, 'root-min', ws, { createdAt: 4_000 })
    minAgents.set(minRoot.id, minRoot)
    provideDsh03Host(ctxMinimal, { agents: minAgents, omitTurnBoundaryOf: true })
    await ctxMinimal.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data-min') })
    const { orchestrator: minOrch } = await ctxMinimal.agySwarm.activateForAgent(
      minRoot,
      'minimal mock without turnBoundaryOf',
    )
    expect(() => minOrch.onTurnStart('coordinator')).not.toThrow()
  })

  it('deletes root session rows in SQLite and fallback JSON without creating missing storage', async () => {
    const root = makeTempDir('swarmbeat-turn-del-')
    const profileHome = join(root, 'profile')
    mkdirSync(profileHome, { recursive: true })
    const sqliteCtx = new Context()
    contexts.push(sqliteCtx)
    sqliteCtx.provide('profileContext', { home: profileHome })
    const sqliteIo = createHostIo(sqliteCtx)
    const sqliteRepo = createTurnIndexRepository(sqliteIo, {
      resolveBoardDir: (id) => join(root, 'boards-sqlite', id),
    })

    try {
      await sqliteRepo.deleteRootSession('absent-root')
      expect(existsSync(join(profileHome, 'swarmbeat', 'swarmbeat.sqlite'))).toBe(false)

      await sqliteRepo.upsert(
        { rootSessionId: 'root-a', sessionCreatedAt: 1000, turnNumber: 1, openingSeq: 0 },
        { finished: false, hasWorkers: true },
      )
      await sqliteRepo.upsert(
        { rootSessionId: 'root-a', sessionCreatedAt: 2000, turnNumber: 2, openingSeq: 4 },
        { finished: true, hasWorkers: true },
      )
      await sqliteRepo.upsert(
        { rootSessionId: 'root-b', sessionCreatedAt: 1000, turnNumber: 1, openingSeq: 0 },
        { finished: false, hasWorkers: false },
      )

      await sqliteRepo.deleteRootSession('root-a')

      expect(
        await sqliteRepo.readBatch('root-a', 1000, [{ turnNumber: 1, openingSeq: 0 }]),
      ).toEqual({})
      expect(
        await sqliteRepo.readBatch('root-a', 2000, [{ turnNumber: 2, openingSeq: 4 }]),
      ).toEqual({})
      expect(
        await sqliteRepo.readBatch('root-b', 1000, [{ turnNumber: 1, openingSeq: 0 }]),
      ).toEqual({ '1:0': { finished: false, hasWorkers: false } })
    } finally {
      await sqliteIo.dispose()
    }

    const fallbackCtx = new Context()
    contexts.push(fallbackCtx)
    const fallbackIo = createHostIo(fallbackCtx)
    const fallbackBoards = join(root, 'boards-fallback')
    const fallbackRepo = createTurnIndexRepository(fallbackIo, {
      resolveBoardDir: (id) => join(fallbackBoards, id),
    })
    try {
      await fallbackRepo.deleteRootSession('missing-fallback')
      expect(existsSync(join(fallbackBoards, 'missing-fallback'))).toBe(false)

      await fallbackRepo.upsert(
        { rootSessionId: 'fb-a', sessionCreatedAt: 1000, turnNumber: 1, openingSeq: 0 },
        { finished: false, hasWorkers: true },
      )
      expect(existsSync(join(fallbackBoards, 'fb-a', 'turn-index.json'))).toBe(true)

      await fallbackRepo.deleteRootSession('fb-a')
      expect(existsSync(join(fallbackBoards, 'fb-a', 'turn-index.json'))).toBe(false)
      expect(
        await fallbackRepo.readBatch('fb-a', 1000, [{ turnNumber: 1, openingSeq: 0 }]),
      ).toEqual({})
    } finally {
      await fallbackIo.dispose()
    }
  })
})
