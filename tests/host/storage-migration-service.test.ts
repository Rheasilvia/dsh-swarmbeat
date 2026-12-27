import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import {
  buildSessionHeader,
  type SessionEvent,
  type SessionId,
  type SessionSeq,
} from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { provideDsh03Runtime } from '@fixtures/dsh-runtime'
import * as hostPlugin from '@host'
import { Board } from '@host/board'
import {
  BOARD_MIGRATION_DIR,
  BOARD_MIGRATION_JOURNAL_REL,
  BoardWriterLease,
  migrateBoardUnderLease,
  StorageMigrationService,
  type BoardFormatConverter,
} from '@host/persistence'

const dirs: string[] = []
const contexts: Context[] = []

function makeTempDir(prefix = 'swarmbeat-svc-mig-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function snapshotDirBytes(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(full, rel)
      else if (entry.isFile()) out[rel] = readFileSync(full).toString('base64')
    }
  }
  if (existsSync(dir)) walk(dir, '')
  return out
}

function makeFakeAgent(
  ctx: Context,
  id: string,
  ws: string,
  options: { readonly parentSession?: string; readonly origin?: string } = {},
): Agent {
  const events: SessionEvent[] = []
  const header = {
    ...buildSessionHeader(id as SessionId, { cwd: ws }),
    ...(options.parentSession !== undefined
      ? { parentSession: options.parentSession as SessionId }
      : {}),
    ...(options.origin !== undefined ? { origin: options.origin } : {}),
  }
  const data = {
    header,
    inheritedEventCount: 0 as never,
    get seq() {
      return events.length as never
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
      throw new Error('unused')
    },
    append(added: readonly SessionEvent[]) {
      for (const item of added) events.push(item)
    },
    readonlyView() {
      return data as never
    },
  }
  const session = Session.fromData(data as never, { mode: 'create' })
  const agentCtx = Object.create(ctx) as Context
  Object.defineProperties(agentCtx, {
    tools: {
      value: {
        register: () => () => undefined,
        restrict: () => () => undefined,
        guard: () => () => undefined,
      },
    },
    systemPrompt: { value: { section: () => () => undefined } },
    effect: { value: (fn: () => (() => void) | void) => fn() },
    on: { value: () => () => undefined },
  })
  let current: ModelSelection = { provider: 'mock', model: 'mock-fast' }
  return {
    id: id as SessionId,
    ctx: agentCtx,
    session,
    options: { provider: 'mock', model: 'mock-fast' },
    status: 'idle',
    model: {
      current: () => ({ ...current }),
      select: (next: ModelSelection) => {
        current = { ...next }
      },
    },
    inbox: {
      nextTurn: [],
      nextStep: [],
      clear: () => undefined,
      append: () => undefined,
      prepend: () => undefined,
      replace: () => false,
      remove: () => false,
      splice: () => [],
    },
    cancel: vi.fn(),
    whenIdle: async () => undefined,
    runMaintenance: async <T>(task: (signal: AbortSignal) => Promise<T>) =>
      task(new AbortController().signal),
    send: () => undefined,
    followup: () => undefined,
    steer: () => undefined,
    inject: () => undefined,
  } as unknown as Agent
}

function createV1ToV2Converter(): BoardFormatConverter {
  return {
    fromVersion: 1,
    toVersion: 2,
    affectedFiles: ['members.json', 'runtime.json'],
    convert: ({ files }) => {
      const members = JSON.parse(files['members.json']!.toString('utf8')) as {
        title: string
        members: Record<string, Record<string, unknown>>
      }
      const runtime = JSON.parse(files['runtime.json']!.toString('utf8')) as {
        members: Record<string, Record<string, unknown>>
      }
      const nextRuntimeMembers: Record<string, Record<string, unknown>> = {}
      for (const [name, nat] of Object.entries(members.members)) {
        nextRuntimeMembers[name] = {
          ...(runtime.members[name] ?? {}),
          public_role: nat['role'] === 'coordinator' ? 'coordinator' : String(nat['role']),
        }
      }
      return {
        'members.json': Buffer.from(`${JSON.stringify(members, null, 2)}\n`, 'utf8'),
        'runtime.json': Buffer.from(
          `${JSON.stringify({ ...runtime, format_version: 2, members: nextRuntimeMembers }, null, 2)}\n`,
          'utf8',
        ),
      }
    },
  }
}

function seedV1Swarm(
  dir: string,
  ws: string,
  swarmId: string,
  options: { readonly finished?: boolean } = {},
): void {
  const board = new Board({ dir, swarmId, workspaceRoot: ws })
  board.addMember({
    name: 'coordinator',
    role: 'coordinator',
    conversation_id: swarmId,
    dsh_session_id: swarmId,
    status: 'waiting',
  })
  board.addMember({
    name: 'alpha',
    role: 'worker',
    conversation_id: `${swarmId}-alpha`,
    dsh_session_id: `${swarmId}-alpha`,
    status: 'waiting',
  })
  board.close()
  if (options.finished) {
    const reopen = new Board({ dir, swarmId, workspaceRoot: ws })
    reopen.setFinished(true)
    reopen.close()
  }
}

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()?.fiber.dispose()
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Common Cordis StorageMigrationService and end-to-end host storage isolation', () => {
  it('mounts StorageMigrationService only on admitted hosts after HostIoService and before AgySwarmService without creating SQLite or scanning idle boards', async () => {
    const root = makeTempDir('swarmbeat-mig-admit-')
    const dataDir = join(root, 'data')
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })

    const unmountedV1Dir = join(dataDir, 'idle-v1-board')
    seedV1Swarm(unmountedV1Dir, ws, 'idle-v1-board')
    const idleV1Before = snapshotDirBytes(unmountedV1Dir)

    const rejectedCtx = new Context()
    contexts.push(rejectedCtx)
    vi.spyOn(rejectedCtx.logger, 'warn').mockImplementation(() => undefined)
    rejectedCtx.provide('profileContext', { home: root, runtimeVersion: '0.4.1-rc.1' })
    await rejectedCtx.plugin(hostPlugin, { enabled: true, dataDir })
    expect(rejectedCtx.get('agySwarmMigration')).toBeUndefined()
    expect(rejectedCtx.get('agySwarmIo')).toBeUndefined()
    expect(rejectedCtx.get('agySwarm')).toBeUndefined()
    expect(existsSync(join(root, 'swarmbeat', 'swarmbeat.sqlite'))).toBe(false)

    const admittedCtx = new Context()
    contexts.push(admittedCtx)
    const mountOrder: string[] = []
    const origPlugin = admittedCtx.plugin.bind(admittedCtx)
    vi.spyOn(admittedCtx, 'plugin').mockImplementation(((plugin: unknown, ...rest: unknown[]) => {
      if (plugin === hostPlugin.HostIoService) mountOrder.push('HostIoService')
      else if (plugin === StorageMigrationService) mountOrder.push('StorageMigrationService')
      else if (plugin === hostPlugin.AgySwarmService) mountOrder.push('AgySwarmService')
      return origPlugin(plugin as never, ...(rest as [never]))
    }) as typeof admittedCtx.plugin)

    provideDsh03Runtime(admittedCtx)
    admittedCtx.provide('profileContext', { home: root, dir: join(root, 'profiles', 'default') })
    await admittedCtx.plugin(hostPlugin, { enabled: true, dataDir })

    expect(mountOrder).toEqual(['HostIoService', 'StorageMigrationService', 'AgySwarmService'])
    expect(admittedCtx.get('agySwarmMigration')).toBeDefined()
    expect(existsSync(join(root, 'swarmbeat', 'swarmbeat.sqlite'))).toBe(false)
    expect(snapshotDirBytes(unmountedV1Dir)).toEqual(idleV1Before)
  })

  it('returns HTTP 503 for v99 boards, isolates neighboring boards in HTTP/SSE/resume, and invalidates cold cache across interrupted and completed migrations', async () => {
    const root = makeTempDir('swarmbeat-mig-http-')
    const dataDir = join(root, 'data')
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })

    const v99Dir = join(dataDir, 'board-v99')
    mkdirSync(v99Dir, { recursive: true })
    writeFileSync(
      join(v99Dir, 'runtime.json'),
      JSON.stringify({
        format_version: 99,
        swarm_id: 'board-v99',
        created_at: '2026-12-27T00:00:00.000Z',
        finished: false,
        members: { alpha: { dsh_session_id: 'child-v99' } },
      }),
      'utf8',
    )
    const v99Before = snapshotDirBytes(v99Dir)

    const okDir = join(dataDir, 'board-ok')
    seedV1Swarm(okDir, ws, 'board-ok')

    const migDir = join(dataDir, 'board-mig')
    seedV1Swarm(migDir, ws, 'board-mig')
    const migBefore = snapshotDirBytes(migDir)

    const ctx = new Context()
    contexts.push(ctx)
    provideDsh03Runtime(ctx)
    const routes = new Map<string, ConnectionFetchRoute>()
    const liveAgents = new Map<string, Agent>()
    ctx.provide('profileContext', { home: root, dir: join(root, 'profiles', 'default') })
    ctx.provide('agents', {
      get: (id: SessionId) => liveAgents.get(id),
      list: () => [...liveAgents.values()],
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

    await ctx.plugin(hostPlugin, { enabled: true, dataDir })

    for (const path of [
      '/api/agy-swarm/snapshot',
      '/api/agy-swarm/messages',
      '/api/agy-swarm/tasks',
      '/api/agy-swarm/events',
    ]) {
      const res = await routes
        .get(path)!
        .fetch(new Request(`http://localhost${path}?swarmId=board-v99`))
      expect(res.status, path).toBe(503)
      const body = (await res.json()) as { diagnostic?: { code?: string } }
      expect(body.diagnostic?.code, path).toBe('unsupported_format')
    }
    expect(snapshotDirBytes(v99Dir)).toEqual(v99Before)

    const okRes = await routes
      .get('/api/agy-swarm/snapshot')!
      .fetch(new Request('http://localhost/api/agy-swarm/snapshot?swarmId=board-ok'))
    expect(okRes.status).toBe(200)

    const muxAbort = new AbortController()
    const muxRes = await routes.get('/api/agy-swarm/events')!.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmIds=board-v99,board-ok', {
        signal: muxAbort.signal,
      }),
    )
    expect(muxRes.status).toBe(200)
    const reader = muxRes.body!.getReader()
    const firstChunk = await reader.read()
    expect(new TextDecoder().decode(firstChunk.value)).toContain('board-ok')
    muxAbort.abort()
    await reader.cancel().catch(() => undefined)

    const childV99 = makeFakeAgent(ctx, 'child-v99', ws, {
      parentSession: 'board-v99',
      origin: 'subagent',
    })
    await expect(
      ctx.serial('agent/created', { agent: childV99, source: 'resume' }),
    ).rejects.toThrow(/format_version 99/i)
    expect(snapshotDirBytes(v99Dir)).toEqual(v99Before)

    const childOk = makeFakeAgent(ctx, 'board-ok-alpha', ws, {
      parentSession: 'board-ok',
      origin: 'subagent',
    })
    await expect(
      ctx.serial('agent/created', { agent: childOk, source: 'resume' }),
    ).resolves.toBeUndefined()

    const migrationSvc = ctx.agySwarmMigration!
    migrationSvc.registerBoardFormatConverter(createV1ToV2Converter())
    migrationSvc.setBoardCompatibleVersions([2])

    const cachedRes = await routes
      .get('/api/agy-swarm/snapshot')!
      .fetch(new Request('http://localhost/api/agy-swarm/snapshot?swarmId=board-mig'))
    expect(cachedRes.status).toBe(200)
    expect(snapshotDirBytes(migDir)).toEqual(migBefore)

    const crashLease = BoardWriterLease.acquire(migDir)
    try {
      expect(() =>
        migrateBoardUnderLease({
          dir: migDir,
          swarmId: 'board-mig',
          lease: crashLease,
          policy: migrationSvc.getBoardFormatPolicy(),
          faultHooks: {
            onAfterReplaceFile: (_file, idx) => {
              if (idx === 0) throw new Error('crash mid replace')
            },
          },
        }),
      ).toThrow(/crash mid replace/i)
    } finally {
      crashLease.release()
    }
    expect(existsSync(join(migDir, BOARD_MIGRATION_JOURNAL_REL))).toBe(true)

    const interruptedRes = await routes
      .get('/api/agy-swarm/snapshot')!
      .fetch(new Request('http://localhost/api/agy-swarm/snapshot?swarmId=board-mig'))
    expect(interruptedRes.status).toBe(503)
    expect(
      ((await interruptedRes.json()) as { diagnostic?: { code?: string } }).diagnostic?.code,
    ).toBe('migration_incomplete')

    const rootMigAgent = makeFakeAgent(ctx, 'board-mig', ws)
    liveAgents.set('board-mig', rootMigAgent)
    await ctx.agySwarm.activateForAgent(rootMigAgent)
    expect(existsSync(join(migDir, BOARD_MIGRATION_JOURNAL_REL))).toBe(false)
    const afterMigRes = await routes
      .get('/api/agy-swarm/snapshot')!
      .fetch(new Request('http://localhost/api/agy-swarm/snapshot?swarmId=board-mig'))
    expect(afterMigRes.status).toBe(200)
  })

  it('converts unfinished live roots on automatic Restart Recovery while leaving Finished and v99 boards untouched', async () => {
    const root = makeTempDir('swarmbeat-mig-restart-')
    const dataDir = join(root, 'data')
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })

    const unfinishedDir = join(dataDir, 'root-unfinished')
    seedV1Swarm(unfinishedDir, ws, 'root-unfinished')

    const finishedDir = join(dataDir, 'root-finished')
    seedV1Swarm(finishedDir, ws, 'root-finished', { finished: true })
    const finishedBefore = snapshotDirBytes(finishedDir)

    const v99Dir = join(dataDir, 'root-v99')
    mkdirSync(v99Dir, { recursive: true })
    writeFileSync(
      join(v99Dir, 'runtime.json'),
      JSON.stringify({ format_version: 99, swarm_id: 'root-v99', finished: false, members: {} }),
      'utf8',
    )
    const v99Before = snapshotDirBytes(v99Dir)

    const ctx = new Context()
    contexts.push(ctx)
    const warnings: string[] = []
    vi.spyOn(ctx.logger, 'warn').mockImplementation((msg: unknown) => {
      warnings.push(String(msg))
    })
    provideDsh03Runtime(ctx)
    ctx.provide('profileContext', { home: root, dir: join(root, 'profiles', 'default') })

    const rootUnfinished = makeFakeAgent(ctx, 'root-unfinished', ws)
    const rootFinished = makeFakeAgent(ctx, 'root-finished', ws)
    const rootV99 = makeFakeAgent(ctx, 'root-v99', ws)
    const allRoots = [rootUnfinished, rootFinished, rootV99]
    ctx.provide('agents', {
      get: (id: SessionId) => allRoots.find((a) => a.id === id),
      list: () => allRoots,
    })

    await ctx.plugin(hostPlugin.HostIoService)
    await ctx.plugin(StorageMigrationService)
    ctx.agySwarmMigration!.registerBoardFormatConverter(createV1ToV2Converter())
    ctx.agySwarmMigration!.setBoardCompatibleVersions([2])

    const origPlugin = ctx.plugin.bind(ctx)
    vi.spyOn(ctx, 'plugin').mockImplementation(((plugin: unknown, ...rest: unknown[]) => {
      if (plugin === hostPlugin.HostIoService || plugin === StorageMigrationService) {
        return Promise.resolve() as unknown as ReturnType<typeof origPlugin>
      }
      return origPlugin(plugin as never, ...(rest as [never]))
    }) as typeof ctx.plugin)

    await ctx.plugin(hostPlugin, { enabled: true, dataDir })
    await new Promise((r) => setTimeout(r, 40))

    expect(ctx.agySwarm.getSwarm('root-unfinished')).not.toBeNull()
    const unfinishedRt = JSON.parse(readFileSync(join(unfinishedDir, 'runtime.json'), 'utf8')) as {
      format_version: number
    }
    expect(unfinishedRt.format_version).toBe(2)
    expect(existsSync(join(unfinishedDir, BOARD_MIGRATION_DIR))).toBe(true)

    expect(ctx.agySwarm.getSwarm('root-finished')).toBeNull()
    expect(snapshotDirBytes(finishedDir)).toEqual(finishedBefore)

    expect(ctx.agySwarm.getSwarm('root-v99')).toBeNull()
    expect(snapshotDirBytes(v99Dir)).toEqual(v99Before)
    expect(warnings.some((w) => w.includes('root-v99'))).toBe(true)
  })

  it('distinguishes a Profile without optional Executor capability from a damaged/unsupported SQLite store and rejects new workers with invalid_request before creation', async () => {
    const ws = makeTempDir('swarmbeat-exec-ws-')
    const dataNoProfile = makeTempDir('swarmbeat-exec-noprof-')
    const ctxNoProfile = new Context()
    contexts.push(ctxNoProfile)
    provideDsh03Runtime(ctxNoProfile)
    const noProfRoutes = new Map<string, ConnectionFetchRoute>()
    const rootNoProf = makeFakeAgent(ctxNoProfile, 'root-noprof', ws)
    ctxNoProfile.provide('agents', {
      get: (id: SessionId) => (id === 'root-noprof' ? rootNoProf : undefined),
      list: () => [rootNoProf],
    })
    ctxNoProfile.provide('connection', {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          noProfRoutes.set(route.path, route)
          return async () => undefined
        },
      },
    })
    await ctxNoProfile.plugin(hostPlugin, { enabled: true, dataDir: dataNoProfile })

    expect(ctxNoProfile.agySwarmMigration!.getSqliteComponentStatus('executor').state).toBe(
      'unavailable_capability',
    )
    const noProfExecRes = await noProfRoutes
      .get('/api/agy-swarm/executor')!
      .fetch(new Request('http://localhost/api/agy-swarm/executor?sessionId=root-noprof'))
    expect(noProfExecRes.status).toBe(503)
    expect(await noProfExecRes.json()).toMatchObject({ reason: 'capability_unavailable' })

    const homeDamaged = makeTempDir('swarmbeat-exec-damaged-')
    const profileDir = join(homeDamaged, 'profiles', 'default')
    const swarmbeatDir = join(homeDamaged, 'swarmbeat')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(swarmbeatDir, { recursive: true })
    const dbPath = join(swarmbeatDir, 'swarmbeat.sqlite')
    const seed = new DatabaseSync(dbPath)
    seed.exec(
      "CREATE TABLE swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT; CREATE TABLE other_comp(k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT; INSERT INTO swarmbeat_schema VALUES('executor', 99), ('other_comp', 1); INSERT INTO other_comp VALUES('ok', 'yes');",
    )
    seed.close()
    const dbBytesBefore = readFileSync(dbPath)

    const ctxDamaged = new Context()
    contexts.push(ctxDamaged)
    vi.spyOn(ctxDamaged.logger, 'warn').mockImplementation(() => undefined)
    provideDsh03Runtime(ctxDamaged)
    const damagedRoutes = new Map<string, ConnectionFetchRoute>()
    const createdWorkers: string[] = []
    const rootDamaged = makeFakeAgent(ctxDamaged, 'root-damaged', ws)
    ctxDamaged.provide('profileContext', { home: homeDamaged, dir: profileDir })
    ctxDamaged.provide('agents', {
      get: (id: SessionId) => (id === 'root-damaged' ? rootDamaged : undefined),
      list: () => [rootDamaged],
      create: (id: string) => {
        createdWorkers.push(id)
        throw new Error('must never create worker when executor store is unreadable')
      },
    })
    ctxDamaged.provide('connection', {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          damagedRoutes.set(route.path, route)
          return async () => undefined
        },
      },
    })
    await ctxDamaged.plugin(hostPlugin, { enabled: true, dataDir: join(homeDamaged, 'data') })
    await new Promise((r) => setTimeout(r, 20))

    expect(ctxDamaged.agySwarmMigration!.getSqliteComponentStatus('executor')).toMatchObject({
      state: 'unsupported_version',
      version: 99,
    })
    const damagedExecRes = await damagedRoutes
      .get('/api/agy-swarm/executor')!
      .fetch(new Request('http://localhost/api/agy-swarm/executor?sessionId=root-damaged'))
    expect(damagedExecRes.status).toBe(503)
    expect(await damagedExecRes.json()).toMatchObject({ reason: 'unsupported_schema_version' })
    expect(readFileSync(dbPath).equals(dbBytesBefore)).toBe(true)

    const { orchestrator } = await ctxDamaged.agySwarm.activateForAgent(rootDamaged)
    const threadRes = await orchestrator.executeTool('coordinator', 'swarm_thread', {
      action: 'create',
      id: 'th-ok',
      title: 'Board stays usable despite unreadable Executor DB',
    })
    expect(threadRes.ok).toBe(true)

    const addRes = (await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker-a',
      brief: 'Should be rejected before creation',
    })) as { readonly ok: boolean; readonly code?: string; readonly reason?: string }
    expect(addRes.ok).toBe(false)
    expect(addRes.code).toBe('invalid_request')
    expect(addRes.reason ?? '').toMatch(/executor|version 99|unsupported/i)
    expect(createdWorkers).toEqual([])
    expect(orchestrator.board.member('worker-a')).toBeNull()
    expect(readFileSync(dbPath).equals(dbBytesBefore)).toBe(true)

    const checkOther = new DatabaseSync(dbPath, { readOnly: true })
    expect(checkOther.prepare("SELECT v FROM other_comp WHERE k='ok'").get()).toEqual({ v: 'yes' })
    checkOther.close()

    const homeCorrupt = makeTempDir('swarmbeat-exec-corrupt-')
    const corruptProfileDir = join(homeCorrupt, 'profiles', 'default')
    const corruptSwarmbeatDir = join(homeCorrupt, 'swarmbeat')
    mkdirSync(corruptProfileDir, { recursive: true })
    mkdirSync(corruptSwarmbeatDir, { recursive: true })
    writeFileSync(join(corruptSwarmbeatDir, 'swarmbeat.sqlite'), 'NOT_A_SQLITE_FILE', 'utf8')
    const ctxCorrupt = new Context()
    contexts.push(ctxCorrupt)
    vi.spyOn(ctxCorrupt.logger, 'warn').mockImplementation(() => undefined)
    provideDsh03Runtime(ctxCorrupt)
    const corruptRoutes = new Map<string, ConnectionFetchRoute>()
    const rootCorrupt = makeFakeAgent(ctxCorrupt, 'root-corrupt', ws)
    ctxCorrupt.provide('profileContext', { home: homeCorrupt, dir: corruptProfileDir })
    ctxCorrupt.provide('agents', {
      get: (id: SessionId) => (id === 'root-corrupt' ? rootCorrupt : undefined),
      list: () => [rootCorrupt],
    })
    ctxCorrupt.provide('connection', {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          corruptRoutes.set(route.path, route)
          return async () => undefined
        },
      },
    })
    await ctxCorrupt.plugin(hostPlugin, { enabled: true, dataDir: join(homeCorrupt, 'data') })
    await new Promise((r) => setTimeout(r, 20))
    expect(ctxCorrupt.agySwarmMigration!.getSqliteComponentStatus('executor').state).toBe('damaged')
    const corruptExecRes = await corruptRoutes
      .get('/api/agy-swarm/executor')!
      .fetch(new Request('http://localhost/api/agy-swarm/executor?sessionId=root-corrupt'))
    expect(corruptExecRes.status).toBe(503)
    expect(await corruptExecRes.json()).toMatchObject({ reason: 'store_damaged' })
  })

  it('recovers an interrupted migration during automatic Restart Recovery and honors custom dataDir and $DSH_HOME paths without touching DSH files', async () => {
    const prevDshHome = process.env['DSH_HOME']
    const root = makeTempDir('swarmbeat-dsh-paths-')
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    const dshSessionsFile = join(root, 'sessions.sqlite')
    const dshWorkspaceReg = join(root, 'workspaces.json')
    writeFileSync(dshSessionsFile, 'dsh-owned-sessions-db-bytes', 'utf8')
    writeFileSync(dshWorkspaceReg, '{"workspaces":[]}', 'utf8')

    try {
      process.env['DSH_HOME'] = root
      const defaultResolved = hostPlugin.resolveSwarmRootDir(
        {
          enabled: true,
          dataDir: '.swarm-data',
          maxLiveWorkers: 8,
          defaultWorkspaceMode: 'inherit',
          channels: true,
          variant: 'base',
        },
        'root-interrupted',
      )
      expect(defaultResolved).toBe(join(root, 'agy-swarm', 'root-interrupted'))

      const customResolved = hostPlugin.resolveSwarmRootDir(
        {
          enabled: true,
          dataDir: join(root, 'custom-boards'),
          maxLiveWorkers: 8,
          defaultWorkspaceMode: 'inherit',
          channels: true,
          variant: 'base',
        },
        'root-interrupted',
      )
      expect(customResolved).toBe(join(root, 'custom-boards', 'root-interrupted'))

      seedV1Swarm(defaultResolved, ws, 'root-interrupted')
      const policy = {
        readableVersions: new Set([1, 2]),
        compatibleVersions: new Set([2]),
        readers: new Map(),
        converters: [createV1ToV2Converter()],
      }
      const crashLease = BoardWriterLease.acquire(defaultResolved)
      try {
        expect(() =>
          migrateBoardUnderLease({
            dir: defaultResolved,
            swarmId: 'root-interrupted',
            lease: crashLease,
            policy,
            faultHooks: {
              onAfterReplaceFile: (_file, idx) => {
                if (idx === 0) throw new Error('simulated crash before restart')
              },
            },
          }),
        ).toThrow(/simulated crash before restart/i)
      } finally {
        crashLease.release()
      }
      expect(existsSync(join(defaultResolved, BOARD_MIGRATION_JOURNAL_REL))).toBe(true)

      const ctx = new Context()
      contexts.push(ctx)
      provideDsh03Runtime(ctx)
      ctx.provide('profileContext', { home: root, dir: join(root, 'profiles', 'default') })
      const liveRoot = makeFakeAgent(ctx, 'root-interrupted', ws)
      ctx.provide('agents', {
        get: (id: SessionId) => (id === 'root-interrupted' ? liveRoot : undefined),
        list: () => [liveRoot],
      })

      await ctx.plugin(hostPlugin.HostIoService)
      await ctx.plugin(StorageMigrationService)
      ctx.agySwarmMigration!.registerBoardFormatConverter(createV1ToV2Converter())
      ctx.agySwarmMigration!.setBoardCompatibleVersions([2])

      const origPlugin = ctx.plugin.bind(ctx)
      vi.spyOn(ctx, 'plugin').mockImplementation(((plugin: unknown, ...rest: unknown[]) => {
        if (plugin === hostPlugin.HostIoService || plugin === StorageMigrationService) {
          return Promise.resolve() as unknown as ReturnType<typeof origPlugin>
        }
        return origPlugin(plugin as never, ...(rest as [never]))
      }) as typeof ctx.plugin)

      await ctx.plugin(hostPlugin, { enabled: true, dataDir: '.swarm-data' })
      await new Promise((r) => setTimeout(r, 40))

      expect(ctx.agySwarm.getSwarm('root-interrupted')).not.toBeNull()
      expect(existsSync(join(defaultResolved, BOARD_MIGRATION_JOURNAL_REL))).toBe(false)
      expect(readFileSync(dshSessionsFile, 'utf8')).toBe('dsh-owned-sessions-db-bytes')
      expect(readFileSync(dshWorkspaceReg, 'utf8')).toBe('{"workspaces":[]}')
    } finally {
      if (prevDshHome === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = prevDshHome
    }
  })
})
