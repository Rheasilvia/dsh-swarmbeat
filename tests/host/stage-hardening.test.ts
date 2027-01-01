import { mockLlm } from '@fixtures/llm'
import { randomUUID, createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { Dsh03CreateAgentOptions as CreateAgentOptions } from '@host/adapter/dsh-03'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { provideDsh03Runtime } from '@fixtures/dsh-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as hostPlugin from '@host'
import * as toolsPlugin from '@host/tools'
import * as commandsPlugin from '@host/commands'
import { Board, type BoardOptions } from '@host/board'
import { SwarmOrchestrator, type SwarmAgentAdapter, type SwarmTurnDelivery } from '@host/swarm'
import type { WakeLogger } from '@host/wake'

interface MockAgentHandle {
  readonly agent: Agent
  readonly tools: Map<string, ToolDefinition>
  readonly followups: UserMessage[]
}

function createHarness(ctx: Context, workspaceDir: string) {
  provideDsh03Runtime(ctx)
  const routes = new Map<string, ConnectionFetchRoute>()
  const commands = new Map<string, CommandDefinition>()
  const agents = new Map<string, MockAgentHandle>()
  const createdListeners = new Set<
    (payload: { readonly agent: Agent; readonly source: string }) => Promise<void> | void
  >()
  let childCounter = 0

  const createMockAgent = (
    sessionId: string,
    meta?: {
      readonly parentSession?: SessionId
      readonly origin?: NonNullable<Parameters<typeof buildSessionHeader>[1]>['origin']
    },
  ): MockAgentHandle => {
    const tools = new Map<string, ToolDefinition>()
    const followups: UserMessage[] = []
    const session = {
      id: sessionId as SessionId,
      header: buildSessionHeader(sessionId as SessionId, {
        cwd: workspaceDir,
        isSeeded: false,
        ...(meta?.parentSession !== undefined
          ? { parentSession: meta.parentSession as SessionId }
          : {}),
        ...(meta?.origin !== undefined ? { origin: meta.origin } : {}),
      }),
      entries: () => [],
      snapshotEvents: () => [],
    } as unknown as Session

    const agentCtx = {
      effect: (fn: () => (() => void) | void) => fn(),
      on: () => () => undefined,
      tools: {
        register: (def: ToolDefinition) => {
          tools.set(def.name, def)
          return () => {
            tools.delete(def.name)
          }
        },
        restrict: () => () => undefined,
      },
      systemPrompt: {
        getSectionOrder: () => 600,
        section: () => () => undefined,
      },
    }

    const agent = {
      id: sessionId as SessionId,
      ctx: agentCtx,
      session,
      status: 'idle',
      model: {
        current: (): ModelSelection => ({ provider: 'mock', model: 'mock-fast' }),
        select: () => undefined,
      },
      on: () => () => undefined,
      followup: (msg: UserMessage) => {
        followups.push(msg)
      },
      inject: () => undefined,
      cancel: () => undefined,
      whenIdle: async () => undefined,
    } as unknown as Agent

    const handle: MockAgentHandle = { agent, tools, followups }
    agents.set(sessionId, handle)
    return handle
  }

  const services: Record<string, unknown> = {
    tools: { register: () => () => undefined, restrict: () => () => undefined },
    commands: {
      register: (def: CommandDefinition) => {
        commands.set(def.name, def)
        return () => {
          commands.delete(def.name)
        }
      },
    },
    systemPrompt: { getSectionOrder: () => 600, section: () => () => undefined },
    llm: mockLlm(),
    workingDirectory: {
      get: (session: Session) => session.header.cwd ?? workspaceDir,
      set: async () => workspaceDir,
    },
    sandboxPolicy: { registerWritableRoot: () => () => undefined },
    sessionProjections: {
      register: (_def: ProjectionDefinition<'agySwarm', unknown>) =>
        Promise.resolve({
          dispose: async () => undefined,
          stateOf: () => null,
          readerFor: () => () => null,
        }),
    },
    connection: {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    },
    agents: {
      get: (id: string) => agents.get(id)?.agent,
      list: () => [...agents.values()].map((entry) => entry.agent),
      create: async (opts: CreateAgentOptions) => {
        const handle = createMockAgent(opts.sessionId)
        await opts.setup?.(handle.agent.ctx, handle.agent)
        return {
          agent: handle.agent,
          dispose: async () => {
            agents.delete(opts.sessionId)
          },
        }
      },
      resume: async (opts: { readonly resumeSessionId: string }) => ({
        agent: (agents.get(opts.resumeSessionId) ?? createMockAgent(opts.resumeSessionId)).agent,
        dispose: async () => undefined,
      }),
    },
    subagents: {
      startActivation: async (spec: {
        readonly childId?: string
        readonly name?: string
        readonly parent: Agent
      }) => {
        childCounter += 1
        const id = spec.childId ?? `child-${String(childCounter)}`
        const handle = createMockAgent(id, {
          parentSession: spec.parent.id,
          origin: 'subagent',
        })
        for (const listener of createdListeners) {
          await listener({ agent: handle.agent, source: 'startup' })
        }
        return {
          childId: id,
          name: spec.name ?? 'builder',
          messageId: 'msg-1',
          result: new Promise(() => undefined),
          dispose: async () => {
            agents.delete(id)
          },
        }
      },
    },
  }
  for (const [key, value] of Object.entries(services)) {
    ctx.provide(key, value)
  }
  const origOn = ctx.on.bind(ctx)
  ctx.on = ((event: string, listener: (...args: never[]) => unknown) => {
    if (event === 'agent/created') {
      const fn = listener as (payload: {
        readonly agent: Agent
        readonly source: string
      }) => Promise<void> | void
      createdListeners.add(fn)
      return () => {
        createdListeners.delete(fn)
      }
    }
    return origOn(event as never, listener as never)
  }) as typeof ctx.on

  return { routes, commands, agents, createMockAgent }
}

function createOrchAdapter(overrides: Partial<SwarmAgentAdapter> = {}): {
  readonly adapter: SwarmAgentAdapter
  readonly deliveries: Array<{ readonly member: string; readonly delivery: SwarmTurnDelivery }>
} {
  const deliveries: Array<{ readonly member: string; readonly delivery: SwarmTurnDelivery }> = []
  const adapter: SwarmAgentAdapter = {
    createCoordinator: ({ workspace }) => ({
      conversationId: `conv-coordinator-${workspace.kind}`,
    }),
    createMember: ({ name }) => ({ conversationId: `conv-${name}` }),
    deliverTurn: (member, delivery) => {
      deliveries.push({ member: member.name, delivery })
    },
    prepareModelSwitch: () => ({ select: () => undefined, notify: () => undefined }),
    stopMember: () => undefined,
    currentModel: () => ({ provider: 'mock', model: 'mock-fast' }),
    listModels: () => ({ models: [] }),
    ...overrides,
  }
  return { adapter, deliveries }
}

describe('host stage & runtime hardening', () => {
  const tempDirs: string[] = []
  const contexts: Context[] = []
  const orchestrators: SwarmOrchestrator[] = []

  afterEach(async () => {
    for (const orch of orchestrators.splice(0)) {
      orch.close()
    }
    for (const ctx of contexts.splice(0)) {
      await ctx.fiber.dispose()
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function stageOrigins() {
    const root = mkdtempSync(join(tmpdir(), 'dsh-origin-'))
    tempDirs.push(root)
    const ws = join(root, 'ws')
    mkdirSync(ws)
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createHarness(ctx, ws)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)
    const swarmId = 'stage-origins'
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-origins' as never,
      agent: mock.createMockAgent(swarmId).agent,
      rawInput: 'verify stage origins',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const swarm = ctx.agySwarm.getSwarm(swarmId)!
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'builder',
      brief: 'stage views',
      workspace: 'inherit',
    })
    const createRoot = (body: string) => {
      const path = join(root, body)
      mkdirSync(path)
      writeFileSync(join(path, 'output.html'), body)
      writeFileSync(join(path, 'script.js'), body + '-script')
      return { kind: 'share' as const, owned: true, path, id: randomUUID() }
    }
    const a = createRoot('A')
    const b = createRoot('B')
    const { board } = swarm
    board.updateMemberMetadata('builder', { workspace: a, workspaces: [a, b] })
    const publish = (path: string) => swarm.executeTool('builder', 'stage_artifact', { path })
    const content = (id: string, asset = '') =>
      mock.routes
        .get('/api/agy-swarm/stage/content')!
        .fetch(
          new Request(
            `http://localhost/api/agy-swarm/stage/content?swarmId=${swarmId}&artifactId=${id}${asset}`,
          ),
        )
    return { a, b, board, swarm, publish, content, ws }
  }

  it('binds absolute stage publication, evidence and HTTP bytes to the requested private root', async () => {
    const { a, b, board, publish, content } = await stageOrigins()
    const first = await publish(join(a.path, 'output.html'))
    const second = await publish(join(b.path, 'output.html'))
    expect.soft(second.artifactId).not.toBe(first.artifactId)
    expect.soft(second.unchanged).not.toBe(true)
    expect.soft(await (await content(first.artifactId!)).text()).toBe('A')
    expect.soft(await (await content(second.artifactId!)).text()).toBe('B')
    expect
      .soft(await (await content(second.artifactId!, '&asset=script.js')).text())
      .toBe('B-script')
    expect
      .soft(board.stageArtifactFingerprint(second.artifactId!)?.sha256)
      .toBe(createHash('sha256').update('B').digest('hex'))
    await expect(publish('output.html')).rejects.toThrow(/ambiguous.*absolute/i)
  })

  it('pins a private origin through restart, descriptor reordering, loss and replacement', async () => {
    const { a, b, board, ws, publish, content } = await stageOrigins()
    const published = await publish(join(b.path, 'output.html'))
    const id = published.artifactId!
    board.updateMemberMetadata('builder', { workspaces: [b, a] })
    const cold = new Board({ swarmId: board.swarmId, dir: board.dir, readOnly: true })
    try {
      const sha256 = createHash('sha256').update('B').digest('hex')
      expect(cold.stageArtifact(id)).toMatchObject({
        workspaceId: b.id,
        dedupeKey: `${b.id}:output.html`,
      })
      expect(cold.stageArtifactFingerprint(id)?.sha256).toBe(sha256)
      expect(cold.verifyStageEvidence({ artifact_id: id, content_sha256: sha256 })?.id).toBe(id)
      expect(await (await content(id)).text()).toBe('B')
      rmSync(join(b.path, 'script.js'))
      expect((await content(id, '&asset=script.js')).status).toBe(404)
      writeFileSync(join(ws, 'output.html'), 'old-project-file')
      renameSync(b.path, b.path + '-moved')
      expect((await content(id)).status).toBe(404)
      mkdirSync(b.path)
      writeFileSync(join(b.path, 'output.html'), 'unrelated replacement')
      expect((await content(id)).status).toBe(404)
      expect(cold.stageArtifact(id)).toBeNull()
      expect(board.stageArtifactFingerprint(id)).toBeNull()
      expect(() => board.verifyStageEvidence({ artifact_id: id })).toThrow(/missing|stale/)
      await expect(publish(join(b.path, 'output.html'))).rejects.toThrow(/origin/)
    } finally {
      cold.close()
    }
  })

  it('distinguishes new publications from legacy roots and suppresses old ambiguous entries', async () => {
    const { a, b, board, publish, content } = await stageOrigins()
    const legacyA = { path: a.path, kind: a.kind, owned: true }
    const legacyB = { path: b.path, kind: b.kind, owned: true }
    board.updateMemberMetadata('builder', { workspace: legacyA, workspaces: [legacyA, legacyB] })
    const prior = board.upsertStageArtifact({
      member: 'builder',
      workspaceMode: 'share',
      dedupeKey: 'share:@builder:output.html',
      target: 'output.html',
      kind: 'html',
    })
    const first = await publish(join(a.path, 'output.html'))
    const second = await publish(join(b.path, 'output.html'))
    expect(first.artifactId).not.toBe(second.artifactId)
    expect((await content(prior.artifact.id)).status).toBe(404)
    expect(await (await content(second.artifactId!)).text()).toBe('B')
    const cold = new Board({ swarmId: board.swarmId, dir: board.dir, readOnly: true })
    try {
      expect(cold.stageArtifact(prior.artifact.id)).toBeNull()
      expect(cold.stageSnapshot().artifacts.map((artifact) => artifact.id)).toEqual([
        first.artifactId,
        second.artifactId,
      ])
      expect(cold.stageArtifactFingerprint(second.artifactId!)?.sha256).toBe(
        createHash('sha256').update('B').digest('hex'),
      )
    } finally {
      cold.close()
    }
  })

  it('skips ambiguous done-post references and watches each private root independently', async () => {
    const { a, b, board, swarm, content } = await stageOrigins()
    writeFileSync(join(b.path, 'only-b.svg'), '<svg>B</svg>')
    await swarm.executeTool('builder', 'post_message', {
      to: ['@coordinator'],
      text: '[done] output.html and only-b.svg',
    })
    expect(board.stageSnapshot().artifacts).toMatchObject([
      { workspaceId: b.id, target: 'only-b.svg' },
    ])
    swarm.onTurnStart('builder')
    writeFileSync(join(a.path, 'fresh.png'), 'first')
    writeFileSync(join(b.path, 'fresh.png'), 'second')
    const fresh = () =>
      board.stageSnapshot().artifacts.filter((artifact) => artifact.target === 'fresh.png')
    await vi.waitFor(() => expect(fresh()).toHaveLength(2))
    const first = fresh().find((artifact) => artifact.workspaceId === a.id)!
    const second = fresh().find((artifact) => artifact.workspaceId === b.id)!
    expect(await (await content(first.id)).text()).toBe('first')
    expect(await (await content(second.id)).text()).toBe('second')
    writeFileSync(join(b.path, 'fresh.png'), 'second updated')
    await vi.waitFor(() =>
      expect(board.stageArtifact(second.id)?.revision).toBe(second.revision + 1),
    )
    expect(board.stageArtifact(first.id)?.revision).toBe(first.revision)
    expect(await (await content(second.id)).text()).toBe('second updated')
  })

  it('never redirects a killed private Stage link to an unrelated project file', async () => {
    const { a, board, swarm, ws, publish, content } = await stageOrigins()
    board.updateMemberMetadata('builder', { workspaces: [a] })
    writeFileSync(join(ws, 'output.html'), 'old-project-file')
    const staged = await publish(join(a.path, 'output.html'))
    swarm.acceptUserInput('user-kill', 'confirm kill @builder')
    await swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: 'builder' })
    const response = await content(staged.artifactId!)
    expect.soft(await response.text()).not.toBe('old-project-file')
    expect.soft(response.status).toBe(404)
    expect(board.stageArtifact(staged.artifactId!)).toBeNull()
    expect(
      board.events.all().find((event) => event.object_id === staged.artifactId)?.data,
    ).toMatchObject({
      workspace_id: a.id,
      content_sha256: createHash('sha256').update('A').digest('hex'),
    })
  })

  it('isolates exceptions in flushFile, board.onPost reconciliation, and reconcileOverview with logger warnings', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-hardening-exc-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    tempDirs.push(root)

    const warnings: string[] = []
    const errors: string[] = []
    const logger: WakeLogger = {
      warn: (msg) => warnings.push(msg),
      error: (msg) => errors.push(msg),
    }

    const { adapter } = createOrchAdapter()
    const orch = new SwarmOrchestrator({
      dir: join(root, 'swarm-data'),
      swarmId: 'exc-isolation',
      workspaceRoot: ws,
      stageWatchDebounceMs: 25,
      logger,
      adapter,
    })
    orchestrators.push(orch)

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker',
      brief: 'Produce boom output',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Maintain view',
    })
    await orch.settleAfterTurn('coordinator')

    const upsertSpy = vi.spyOn(orch.board, 'upsertStageArtifact').mockImplementation(() => {
      throw new Error('simulated stage disk write failure')
    })

    writeFileSync(join(ws, 'boom.png'), 'png-bytes', 'utf8')
    await vi.waitFor(() => {
      expect(warnings.some((entry) => entry.includes('simulated stage disk write failure'))).toBe(
        true,
      )
    })

    orch.onTurnStart('worker')
    await expect(
      orch.executeTool('worker', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator [done] Check boom.png',
      }),
    ).resolves.toMatchObject({ ok: true })
    expect(
      warnings.filter((entry) => entry.includes('simulated stage disk write failure')).length,
    ).toBeGreaterThanOrEqual(2)

    await orch.reopen()
    const warningsBeforeOverview = warnings.length
    expect(() =>
      orch.writeView('narrator', {
        version: 1,
        as_of_seq: orch.board.head,
        updated_at: '2026-12-18T12:00:00.000Z',
        headline: 'Overview',
        phase: { label: 'Run', index: 1, total: 1 },
        goal: { title: 'Goal', line: 'Line' },
        running_summary: 'Running',
        threads: [],
        workstreams: [],
        attention: [],
        milestones: [],
        risks: [],
        reel: {
          frames: [{ path: 'boom.png', seq: 1, caption: 'Boom' }],
        },
        now: {},
      }),
    ).not.toThrow()
    expect(warnings.length).toBeGreaterThan(warningsBeforeOverview)

    upsertSpy.mockRestore()
    expect(errors).toEqual([])
  })

  it('enforces asset allowlists, dot-segment and board.dir exclusion, If-Range, abort handling, and HTTP nosniff headers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-hardening-http-'))
    const ws = join(root, 'ws')
    const dataDir = join(ws, '.swarm-data')
    mkdirSync(join(ws, 'app', 'sub'), { recursive: true })
    mkdirSync(join(ws, '.hidden'), { recursive: true })
    mkdirSync(join(ws, '.git'), { recursive: true })
    tempDirs.push(root)

    writeFileSync(join(ws, 'app', 'index.html'), '<h1>App</h1>', 'utf8')
    writeFileSync(join(ws, 'app', 'scene.gltf'), '{"asset":{"version":"2.0"}}', 'utf8')
    writeFileSync(
      join(ws, 'app', 'icon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      'utf8',
    )
    writeFileSync(join(ws, 'app', 'sub', 'style.css'), 'body { color: #111; }', 'utf8')
    writeFileSync(join(ws, 'app', 'sub', 'data.bin'), Uint8Array.from([1, 2, 3, 4]))
    writeFileSync(join(ws, 'app', 'sub', 'notes.md'), '# Secret doc', 'utf8')
    writeFileSync(join(ws, 'app', 'sub', 'table.csv'), 'a,b\n1,2\n', 'utf8')
    writeFileSync(join(ws, 'app', 'sub', 'nested.html'), '<p>Nested</p>', 'utf8')
    writeFileSync(join(ws, 'app', 'empty.html'), '', 'utf8')
    writeFileSync(join(ws, '.hidden', 'secret.png'), 'hidden-png', 'utf8')
    writeFileSync(join(ws, '.git', 'logo.png'), 'git-png', 'utf8')

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-hardening-http')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-h1' as never,
      agent: rootSession.agent,
      rawInput: 'verify stage content security',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'builder', brief: 'stage app assets' }, rootExec)
    const builderId = ctx.agySwarm
      .getSwarm('root-hardening-http')!
      .board.member('builder')!.dsh_session_id!
    const builderHandle = mock.agents.get(builderId)!
    const execCtx = {
      agent: builderHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    const htmlStage = (await builderHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'app/index.html', title: 'App' }, execCtx)) as {
      readonly artifactId: string
    }
    const gltfStage = (await builderHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'app/scene.gltf', title: 'Scene' }, execCtx)) as {
      readonly artifactId: string
    }
    const svgStage = (await builderHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'app/icon.svg', title: 'Icon' }, execCtx)) as {
      readonly artifactId: string
    }
    const emptyStage = (await builderHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'app/empty.html', title: 'Empty' }, execCtx)) as {
      readonly artifactId: string
    }

    const contentRoute = mock.routes.get('/api/agy-swarm/stage/content')!
    const snapshotRoute = mock.routes.get('/api/agy-swarm/snapshot')!

    const snapResp = await snapshotRoute.fetch(
      new Request('http://localhost/api/agy-swarm/snapshot?swarmId=root-hardening-http'),
    )
    expect(snapResp.status).toBe(200)
    expect(snapResp.headers.get('X-Content-Type-Options')).toBe('nosniff')

    const notFoundResp = await snapshotRoute.fetch(
      new Request('http://localhost/api/agy-swarm/snapshot?swarmId=missing-swarm'),
    )
    expect(notFoundResp.status).toBe(404)
    expect(notFoundResp.headers.get('X-Content-Type-Options')).toBe('nosniff')

    const methodNotAllowed = await snapshotRoute.fetch(
      new Request('http://localhost/api/agy-swarm/snapshot?swarmId=root-hardening-http', {
        method: 'POST',
        body: '{}',
      }),
    )
    expect(methodNotAllowed.status).toBe(405)
    expect(methodNotAllowed.headers.get('X-Content-Type-Options')).toBe('nosniff')

    const svgAssetReject = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${svgStage.artifactId}&asset=sub/style.css`,
      ),
    )
    expect(svgAssetReject.status).toBe(403)

    const gltfBinOk = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${gltfStage.artifactId}&asset=sub/data.bin`,
      ),
    )
    expect(gltfBinOk.status).toBe(200)
    expect(new Uint8Array(await gltfBinOk.arrayBuffer())).toEqual(Uint8Array.from([1, 2, 3, 4]))

    const cssOk = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${htmlStage.artifactId}&asset=sub/style.css`,
      ),
    )
    expect(cssOk.status).toBe(200)
    const cssEtag = cssOk.headers.get('ETag')!
    expect(await cssOk.text()).toBe('body { color: #111; }')

    const ifRangeMatch = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${htmlStage.artifactId}&asset=sub/style.css`,
        { headers: { Range: 'bytes=0-3', 'If-Range': cssEtag } },
      ),
    )
    expect(ifRangeMatch.status).toBe(206)
    expect(await ifRangeMatch.text()).toBe('body')

    for (const nonMatchingIfRange of ['"stale-etag"', `W/${cssEtag}`]) {
      const ifRangeMiss = await contentRoute.fetch(
        new Request(
          `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${htmlStage.artifactId}&asset=sub/style.css`,
          { headers: { Range: 'bytes=0-3', 'If-Range': nonMatchingIfRange } },
        ),
      )
      expect(ifRangeMiss.status).toBe(200)
      expect(await ifRangeMiss.text()).toBe('body { color: #111; }')
    }

    for (const forbiddenAsset of [
      'sub/notes.md',
      'sub/table.csv',
      'sub/nested.html',
      '../.hidden/secret.png',
      '../.git/logo.png',
      '../.swarm-data/root-hardening-http/stage.json',
      '../.swarm-data/root-hardening-http/runtime.json',
    ]) {
      const resp = await contentRoute.fetch(
        new Request(
          `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${htmlStage.artifactId}&asset=${encodeURIComponent(forbiddenAsset)}`,
        ),
      )
      expect(resp.status, forbiddenAsset).toBe(403)
    }

    const emptyResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${emptyStage.artifactId}`,
      ),
    )
    expect(emptyResp.status).toBe(200)
    expect(emptyResp.headers.get('Content-Length')).toBe('0')
    expect(new Uint8Array(await emptyResp.arrayBuffer())).toEqual(new Uint8Array(0))

    const abortedController = new AbortController()
    abortedController.abort()
    const abortedResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${htmlStage.artifactId}`,
        { signal: abortedController.signal },
      ),
    )
    expect(abortedResp.status).toBe(499)

    symlinkSync(
      join(ws, '.swarm-data', 'root-hardening-http', 'members.json'),
      join(ws, 'app', 'sub', 'leak.json'),
    )
    const symlinkBoardDirResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-hardening-http&artifactId=${htmlStage.artifactId}&asset=sub/leak.json`,
      ),
    )
    expect(symlinkBoardDirResp.status).toBe(403)
  })

  it('serves code and diff artifacts as nosniff text/plain including dotfiles and bounded 512KB ranges while enforcing containment', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-hardening-code-http-'))
    const ws = join(root, 'ws')
    const dataDir = join(ws, '.swarm-data')
    mkdirSync(join(ws, 'src'), { recursive: true })
    mkdirSync(join(ws, 'app', 'sub'), { recursive: true })
    tempDirs.push(root)

    const outsideSecret = join(root, 'outside.ts')
    writeFileSync(outsideSecret, 'export const secret = 1\n', 'utf8')
    const largeSource = 'x'.repeat(600 * 1024)
    writeFileSync(join(ws, 'src', 'app.ts'), 'export const answer = 42\n', 'utf8')
    writeFileSync(join(ws, 'src', 'script.js'), 'console.log("hi")\n', 'utf8')
    writeFileSync(join(ws, 'src', 'style.css'), 'body { margin: 0; }\n', 'utf8')
    writeFileSync(join(ws, '.env'), 'PORT=8080\n', 'utf8')
    writeFileSync(join(ws, '.dockerfile'), 'FROM node:24-alpine\n', 'utf8')
    writeFileSync(join(ws, 'src', 'fix.diff'), '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n', 'utf8')
    writeFileSync(join(ws, 'src', 'empty.patch'), '', 'utf8')
    writeFileSync(join(ws, 'src', 'large.ts'), largeSource, 'utf8')
    writeFileSync(join(ws, 'src', 'plain.txt'), 'not code\n', 'utf8')
    writeFileSync(join(ws, 'app', 'index.html'), '<h1>App</h1>', 'utf8')
    writeFileSync(join(ws, 'app', 'sub', 'main.js'), 'export default 1\n', 'utf8')
    writeFileSync(join(ws, 'app', 'sub', 'app.ts'), 'export const x = 1\n', 'utf8')

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const swarmId = 'root-code-http'
    const rootSession = mock.createMockAgent(swarmId)
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-code-http' as never,
      agent: rootSession.agent,
      rawInput: 'verify code stage http route',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const swarm = ctx.agySwarm.getSwarm(swarmId)!
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'coder',
      brief: 'stage code artifacts',
      workspace: 'inherit',
    })
    const stageOne = async (path: string) =>
      (await swarm.executeTool('coder', 'stage_artifact', { path })) as {
        readonly artifactId: string
      }

    const tsArt = await stageOne('src/app.ts')
    const jsArt = await stageOne('src/script.js')
    const cssArt = await stageOne('src/style.css')
    const envArt = await stageOne('.env')
    const dockerArt = await stageOne('.dockerfile')
    const diffArt = await stageOne('src/fix.diff')
    const emptyPatchArt = await stageOne('src/empty.patch')
    const largeTsArt = await stageOne('src/large.ts')
    const htmlArt = await stageOne('app/index.html')

    const contentRoute = mock.routes.get('/api/agy-swarm/stage/content')!
    const fetchArtifact = (artifactId: string, init?: RequestInit, extraQuery = '') =>
      contentRoute.fetch(
        new Request(
          `http://localhost/api/agy-swarm/stage/content?swarmId=${swarmId}&artifactId=${artifactId}${extraQuery}`,
          init,
        ),
      )

    for (const [label, artifactId, expectedBody] of [
      ['ts', tsArt.artifactId, 'export const answer = 42\n'],
      ['js', jsArt.artifactId, 'console.log("hi")\n'],
      ['css', cssArt.artifactId, 'body { margin: 0; }\n'],
      ['env', envArt.artifactId, 'PORT=8080\n'],
      ['dockerfile', dockerArt.artifactId, 'FROM node:24-alpine\n'],
      ['diff', diffArt.artifactId, '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n'],
    ] as const) {
      const resp = await fetchArtifact(artifactId)
      expect(resp.status, label).toBe(200)
      expect(resp.headers.get('Content-Type'), label).toBe('text/plain; charset=utf-8')
      expect(resp.headers.get('X-Content-Type-Options'), label).toBe('nosniff')
      expect(await resp.text(), label).toBe(expectedBody)
    }

    const boundedRange = await fetchArtifact(largeTsArt.artifactId, {
      headers: { Range: 'bytes=0-524287' },
    })
    expect(boundedRange.status).toBe(206)
    expect(boundedRange.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(boundedRange.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(boundedRange.headers.get('Content-Range')).toBe(`bytes 0-524287/${String(600 * 1024)}`)
    expect((await boundedRange.text()).length).toBe(524288)

    const emptyRange = await fetchArtifact(emptyPatchArt.artifactId, {
      headers: { Range: 'bytes=0-524287' },
    })
    expect(emptyRange.status).toBe(416)
    expect(emptyRange.headers.get('Content-Range')).toBe('bytes */0')

    const codeSubresourceReject = await fetchArtifact(
      tsArt.artifactId,
      undefined,
      '&asset=script.js',
    )
    expect(codeSubresourceReject.status).toBe(403)

    const htmlJsAsset = await fetchArtifact(htmlArt.artifactId, undefined, '&asset=sub/main.js')
    expect(htmlJsAsset.status).toBe(200)
    expect(htmlJsAsset.headers.get('Content-Type')).toBe('text/javascript; charset=utf-8')

    const htmlTsAssetReject = await fetchArtifact(
      htmlArt.artifactId,
      undefined,
      '&asset=sub/app.ts',
    )
    expect(htmlTsAssetReject.status).toBe(403)

    const mismatchedCode = swarm.board.upsertStageArtifact({
      member: 'coordinator',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:src/plain.txt',
      target: 'src/plain.txt',
      kind: 'code',
    }).artifact
    expect((await fetchArtifact(mismatchedCode.id)).status).toBe(403)

    symlinkSync(outsideSecret, join(ws, 'src', 'escaped.ts'))
    const escapedCode = swarm.board.upsertStageArtifact({
      member: 'coordinator',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:src/escaped.ts',
      target: 'src/escaped.ts',
      kind: 'code',
    }).artifact
    expect((await fetchArtifact(escapedCode.id)).status).toBe(403)
  })

  it('validates strict swarmIds, caches cold boards by mtime/size up to 4 LRU entries, fails closed without root, and emits initial cold SSE stage', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-hardening-cold-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    tempDirs.push(root)

    for (const badId of [
      '',
      '.',
      '..',
      'trailing.',
      'bad/id',
      'bad\\id',
      'colon:id',
      'CON',
      'con.json',
      'PRN',
      'AUX',
      'NUL',
      'COM1',
      'LPT9',
    ]) {
      expect(() =>
        hostPlugin.resolveSwarmRootDir(
          {
            enabled: true,
            dataDir,
            maxLiveWorkers: 4,
            defaultWorkspaceMode: 'inherit',
            channels: true,
            variant: 'base',
          },
          badId,
        ),
      ).toThrow(/unsafe swarm id/i)
    }

    const seedColdBoard = (id: string, targetFile: string): string => {
      const bDir = join(dataDir, id)
      const board = new Board({ dir: bDir, swarmId: id, workspaceRoot: ws })
      board.addMember({
        name: 'coordinator',
        role: 'coordinator',
        conversation_id: `c-${id}`,
        status: 'waiting',
      })
      mkdirSync(join(ws, 'renders'), { recursive: true })
      writeFileSync(join(ws, targetFile), `<svg>${id}</svg>`, 'utf8')
      board.upsertStageArtifact({
        member: 'coordinator',
        workspaceMode: 'inherit',
        dedupeKey: `inherit:${targetFile}`,
        target: targetFile,
        title: `Title ${id}`,
        kind: 'svg',
      })
      board.setFinished(true)
      board.close()
      return bDir
    }

    const boardDirs = ['cold-1', 'cold-2', 'cold-3', 'cold-4', 'cold-5'].map((id) =>
      seedColdBoard(id, `renders/${id}.svg`),
    )

    const noRootId = 'cold-no-root'
    const noRootDir = join(dataDir, noRootId)
    const noRootSeed = new Board({ dir: noRootDir, swarmId: noRootId, workspaceRoot: ws })
    noRootSeed.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c-no-root',
      status: 'waiting',
    })
    writeFileSync(join(ws, 'renders', 'secret-cwd.svg'), '<svg>ws</svg>', 'utf8')
    noRootSeed.upsertStageArtifact({
      member: 'coordinator',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:renders/secret-cwd.svg',
      target: 'renders/secret-cwd.svg',
      kind: 'svg',
    })
    noRootSeed.close()
    writeFileSync(
      join(noRootDir, 'runtime.json'),
      JSON.stringify({
        swarm_id: noRootId,
        created_at: '2026-12-18T00:00:00.000Z',
        finished: true,
        members: {},
      }),
      'utf8',
    )

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })

    const noRootBoard = ctx.agySwarm.getBoard(noRootId)!
    expect(noRootBoard.workspaceRoot).toBe('')
    const noRootArtifactId = noRootBoard.stageSnapshot().artifacts[0]!.id
    const contentRoute = mock.routes.get('/api/agy-swarm/stage/content')!
    const failClosedResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=${noRootId}&artifactId=${noRootArtifactId}`,
      ),
    )
    expect(failClosedResp.status).toBe(404)

    expect(ctx.agySwarm.getBoard('..')).toBeNull()
    expect(ctx.agySwarm.getBoard('CON')).toBeNull()

    const first1 = ctx.agySwarm.getBoard('cold-1')
    const second1 = ctx.agySwarm.getBoard('cold-1')
    expect(first1).not.toBeNull()
    expect(second1).toBe(first1)

    const stageJson1 = join(boardDirs[0]!, 'stage.json')
    const prevStat = statSync(stageJson1)
    writeFileSync(stageJson1, `${readFileSync(stageJson1, 'utf8')}`, 'utf8')
    const bumpedTime = new Date(prevStat.mtimeMs + 2000)
    utimesSync(stageJson1, bumpedTime, bumpedTime)
    const refreshed1 = ctx.agySwarm.getBoard('cold-1')
    expect(refreshed1).not.toBe(first1)

    ctx.agySwarm.getBoard('cold-2')
    ctx.agySwarm.getBoard('cold-3')
    ctx.agySwarm.getBoard('cold-4')
    ctx.agySwarm.getBoard('cold-5')
    const evicted1 = ctx.agySwarm.getBoard('cold-1')
    expect(evicted1).not.toBe(refreshed1)

    const eventsRoute = mock.routes.get('/api/agy-swarm/events')!
    const abortedSse = new AbortController()
    abortedSse.abort()
    const abortedSseResp = await eventsRoute.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=cold-2', {
        signal: abortedSse.signal,
      }),
    )
    const abortedReader = abortedSseResp.body!.getReader()
    expect((await abortedReader.read()).done).toBe(true)

    const liveSse = new AbortController()
    const sseResp = await eventsRoute.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=cold-2', {
        signal: liveSse.signal,
      }),
    )
    const reader = sseResp.body!.getReader()
    const decoder = new TextDecoder()
    let combined = ''
    while (!combined.includes('event: stage')) {
      const next = await reader.read()
      if (next.done) break
      combined += decoder.decode(next.value)
    }
    expect(combined).toContain('event: snapshot')
    expect(combined).toContain('event: stage')
    expect(combined).toContain('Title cold-2')
    liveSse.abort()
    await reader.cancel()
  })

  it('caps watcher directory depth at 16 and prunes deleted keys from knownStats', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-hardening-watch-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    tempDirs.push(root)

    const { adapter } = createOrchAdapter()
    const orch = new SwarmOrchestrator({
      dir: join(root, 'swarm-data'),
      swarmId: 'watch-depth-prune',
      workspaceRoot: ws,
      stageWatchDebounceMs: 30,
      adapter,
    })
    orchestrators.push(orch)

    let deep16 = ws
    for (let i = 1; i <= 16; i += 1) {
      deep16 = join(deep16, `d${String(i)}`)
    }
    const deep17 = join(deep16, 'd17')
    mkdirSync(deep17, { recursive: true })

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'watcher',
      brief: 'Wait for baseline scan',
      workspace: 'inherit',
    })

    mkdirSync(join(ws, 'ephemeral'), { recursive: true })
    writeFileSync(join(ws, 'ephemeral', 'item.png'), 'same-content', 'utf8')
    writeFileSync(join(deep16, 'within16.png'), 'ok-16', 'utf8')
    writeFileSync(join(deep17, 'too-deep.png'), 'skip-17', 'utf8')

    await vi.waitFor(() => {
      const targets = orch.board.stageSnapshot().artifacts.map((a) => a.target)
      expect(targets.some((t) => t === 'ephemeral/item.png')).toBe(true)
      expect(targets.some((t) => t.endsWith('within16.png'))).toBe(true)
    })
    await sleep(60)
    expect(
      orch.board.stageSnapshot().artifacts.some((a) => a.target.endsWith('too-deep.png')),
    ).toBe(false)

    const initialItem = orch.board
      .stageSnapshot()
      .artifacts.find((a) => a.target === 'ephemeral/item.png')!
    expect(initialItem.revision).toBe(1)

    rmSync(join(ws, 'ephemeral'), { recursive: true, force: true })
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((a) => a.target === 'ephemeral/item.png'),
      ).toBeUndefined()
    })
    mkdirSync(join(ws, 'ephemeral'), { recursive: true })
    writeFileSync(join(ws, 'ephemeral', 'item.png'), 'same-content', 'utf8')
    await vi.waitFor(() => {
      const item = orch.board
        .stageSnapshot()
        .artifacts.find((a) => a.target === 'ephemeral/item.png')
      expect(item?.revision).toBe(1)
      expect(item?.id).not.toBe(initialItem.id)
    })
  })

  it('guards monitor ticks against failed phase, double-queuing before onTurnStart, token races, and deliverTurn failure', async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const root = mkdtempSync(join(tmpdir(), 'dsh-hardening-monitor-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    tempDirs.push(root)

    const errors: string[] = []
    const logger: WakeLogger = {
      warn: () => undefined,
      error: (msg) => errors.push(msg),
    }

    let resolveSlowTick: (() => void) | null = null
    let shouldRejectNext = false
    const { adapter, deliveries } = createOrchAdapter({
      deliverTurn: async (member, delivery) => {
        if (delivery.kind === 'monitor_tick') {
          if (shouldRejectNext) {
            shouldRejectNext = false
            throw new Error('monitor offline')
          }
          deliveries.push({ member: member.name, delivery })
          if (resolveSlowTick === null) {
            await new Promise<void>((resolve) => {
              resolveSlowTick = resolve
            })
          }
        } else {
          deliveries.push({ member: member.name, delivery })
        }
      },
    })

    const orch = new SwarmOrchestrator({
      dir: join(root, 'swarm-data'),
      swarmId: 'monitor-hardening',
      workspaceRoot: ws,
      monitorIntervalMs: 50,
      logger,
      adapter,
    })
    orchestrators.push(orch)

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker',
      brief: 'do work',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor',
      brief: 'watch stalls',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('monitor')
    await orch.executeTool('monitor', 'swarm_wait', { since: orch.board.head })
    await orch.settleAfterTurn('monitor')
    orch.onTurnStart('worker')
    await orch.executeTool('worker', 'post_message', { to: [], text: '[done] stalled work' })
    await orch.settleAfterTurn('worker')

    const deliveriesBefore = deliveries.length
    await vi.advanceTimersByTimeAsync(50)
    expect(deliveries.length).toBe(deliveriesBefore + 1)

    await vi.advanceTimersByTimeAsync(50)
    expect(deliveries.length).toBe(deliveriesBefore + 1)

    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'post_message', { to: [], text: '[done] finish round' })
    await orch.reopen({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'read_board', { since: 0 })
    await orch.executeTool('coordinator', 'swarm_wait', { since: orch.board.head })
    await orch.settleAfterTurn('coordinator')

    const slowRelease: (() => void) | null = resolveSlowTick
    if (slowRelease !== null) {
      ;(slowRelease as () => void)()
    }
    await vi.advanceTimersByTimeAsync(0)

    orch.onTurnStart('monitor')
    await orch.executeTool('monitor', 'read_board', { since: 0 })
    await orch.executeTool('monitor', 'swarm_wait', { since: orch.board.head })
    await orch.settleAfterTurn('monitor')

    const monitorCount = (): number =>
      deliveries.filter((item) => item.delivery.kind === 'monitor_tick').length
    await vi.advanceTimersByTimeAsync(50)
    expect(monitorCount()).toBe(1)
    orch.board.tasks.createThread('coordinator', { id: 'th', title: 'Another round' })
    orch.board.tasks.createTask('coordinator', {
      id: 't',
      thread_id: 'th',
      title: 'Unfinished',
      owner: 'worker',
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(monitorCount()).toBe(1)
    await orch.executeTool('coordinator', 'post_message', { to: [], text: 'New round evidence' })
    await vi.advanceTimersByTimeAsync(50)
    expect(monitorCount()).toBe(2)
    await vi.advanceTimersByTimeAsync(50)
    expect(monitorCount()).toBe(2)
    await vi.advanceTimersByTimeAsync(0)

    await orch.executeTool('coordinator', 'post_message', { to: [], text: 'New evidence' })
    orch.board.transitionMember('monitor', { type: 'fail_turn', waitSince: orch.board.head })
    await vi.advanceTimersByTimeAsync(50)
    expect(monitorCount()).toBe(2)

    orch.board.transitionMember('monitor', {
      type: 'park',
      since: orch.board.head,
      mentionsOnly: true,
    })
    shouldRejectNext = true
    await vi.advanceTimersByTimeAsync(50)
    await vi.advanceTimersByTimeAsync(0)
    expect(errors.some((entry) => entry.includes('monitor offline'))).toBe(true)
    expect(orch.board.member('monitor')?.status).toBe('waiting')
  })

  function seedApproval(options: BoardOptions, dedupeKey: string) {
    const seed = new Board(options)
    seed.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c0',
      status: 'waiting',
    })
    seed.addMember({ name: 'author', role: 'worker', conversation_id: 'c1', status: 'waiting' })
    seed.addMember({
      name: 'rev',
      role: 'worker',
      duty: 'verifier',
      public_role: 'verifier',
      confinement: 'verified',
      conversation_id: 'c2',
      status: 'waiting',
    })
    seed.tasks.createThread('coordinator', { id: 'th', title: 'Core' })
    seed.tasks.createTask('coordinator', {
      id: 't1',
      thread_id: 'th',
      title: 'Deliverable',
      owner: 'author',
      reviewer_id: 'rev',
      review_policy: 'independent',
    })
    const art = seed.upsertStageArtifact({
      member: 'author',
      workspaceMode: 'inherit',
      dedupeKey,
      target: 'deliverable.md',
      kind: 'markdown',
    }).artifact
    const fp = seed.stageArtifactFingerprint(art.id)!
    const sub = seed.tasks.recordSubmission('author', {
      task_id: 't1',
      evidence: [
        {
          artifact_id: art.id,
          revision: art.revision,
          generation_id: art.generationId,
          content_sha256: fp.sha256,
          file_identity: fp.identity,
        },
      ],
    })
    seed.tasks.recordVerdict('rev', {
      task_id: 't1',
      submission_id: sub.submission.id,
      expected_revision: sub.task.revision,
      assignment_version: sub.task.assignment_version,
      decision: 'accepted',
      reason: 'verified',
      evidence: [],
    })
    seed.close()
    return sub
  }

  it('reconciles cached read-only board acceptance on cache hit after offline artifact deletion without mutating tasks.json (D03)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-d03-cache-'))
    tempDirs.push(root)
    const dataDir = join(root, 'data')
    const boardId = 'd03-cold'
    const boardDir = join(dataDir, boardId)
    mkdirSync(boardDir, { recursive: true })
    const artPath = join(root, 'deliverable.md')
    writeFileSync(artPath, 'v1 content', 'utf8')

    const sub = seedApproval({ dir: boardDir, swarmId: boardId, workspaceRoot: root }, 'art:deliv')

    const ctx = new Context()
    contexts.push(ctx)
    createHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })

    const warm = ctx.agySwarm.getBoard(boardId)!
    expect(warm.tasks.getTask('t1')?.state).toBe('done')
    expect(warm.tasks.getTask('t1')?.accepted_submission_id).toBe(sub.submission.id)

    const tasksBytesBefore = readFileSync(join(boardDir, 'tasks.json'))
    rmSync(artPath)

    const cachedHit = ctx.agySwarm.getBoard(boardId)!
    expect(cachedHit).toBe(warm)
    expect(cachedHit.tasks.getTask('t1')?.state).toBe('in_progress')
    expect(cachedHit.tasks.getTask('t1')?.accepted_submission_id).toBeNull()
    expect(readFileSync(join(boardDir, 'tasks.json')).equals(tasksBytesBefore)).toBe(true)
  })

  it('keeps cached and fresh read-only boards consistent when approved evidence file is moved away and restored unchanged without reviving formally revoked acceptance (E15)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-e15-cache-'))
    tempDirs.push(root)
    const dataDir = join(root, 'data')
    const boardId = 'e15-cold'
    const boardDir = join(dataDir, boardId)
    mkdirSync(boardDir, { recursive: true })
    const artPath = join(root, 'deliverable.md')
    const backupPath = join(root, 'deliverable.md.bak')
    writeFileSync(artPath, 'v1 exact bytes', 'utf8')

    seedApproval({ dir: boardDir, swarmId: boardId, workspaceRoot: root }, 'art:e15')

    const ctx = new Context()
    contexts.push(ctx)
    createHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })

    const warm = ctx.agySwarm.getBoard(boardId)!
    expect(warm.tasks.getTask('t1')?.state).toBe('done')
    const tasksBytesBefore = readFileSync(join(boardDir, 'tasks.json'))

    renameSync(artPath, backupPath)
    const whileAway = ctx.agySwarm.getBoard(boardId)!
    expect(whileAway).toBe(warm)
    expect(whileAway.tasks.getTask('t1')?.state).toBe('in_progress')

    renameSync(backupPath, artPath)
    const cachedRestored = ctx.agySwarm.getBoard(boardId)!
    expect(cachedRestored).toBe(warm)
    const freshRo = new Board({
      dir: boardDir,
      swarmId: boardId,
      workspaceRoot: root,
      readOnly: true,
    })
    try {
      expect(cachedRestored.tasks.getTask('t1')?.state).toBe('done')
      expect(freshRo.tasks.getTask('t1')?.state).toBe('done')
      expect(readFileSync(join(boardDir, 'tasks.json')).equals(tasksBytesBefore)).toBe(true)
    } finally {
      freshRo.close()
    }

    renameSync(artPath, backupPath)
    const writableRevoke = new Board({ dir: boardDir, swarmId: boardId, workspaceRoot: root })
    expect(writableRevoke.tasks.getTask('t1')?.state).toBe('in_progress')
    writableRevoke.close()

    renameSync(backupPath, artPath)
    const afterRevoke = ctx.agySwarm.getBoard(boardId)!
    expect(afterRevoke.tasks.getTask('t1')?.state).toBe('in_progress')
  })
})
