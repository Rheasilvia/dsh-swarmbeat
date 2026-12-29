import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  buildSessionHeader,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionLogOffset,
  type SessionSeq,
} from '@deepseek-ai/dsh-session'
import type { ZodType } from 'zod'

interface RegisteredProjection {
  readonly key: string
  readonly stateSchema: ZodType<unknown>
  readonly init: (header: SessionHeader, inheritedEventCount: SessionLogOffset) => unknown
  readonly apply: (state: unknown, event: SessionEvent) => unknown
  readonly wire?: {
    readonly viewSchema: ZodType<unknown>
    readonly view: (state: unknown) => unknown
    readonly summary?: boolean
  }
}
import { pluginRecordOf, Session } from '@deepseek-ai/dsh-session-store'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as hostPlugin from '@host'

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

function makeCommandRun(seq: number, commandId: string, name: string, args?: string): SessionEvent {
  return {
    type: 'command/run',
    seq: seq as SessionSeq,
    time: 1_700_000_000_000 + seq,
    data: {
      commandId: commandId as never,
      name,
      ...(args !== undefined ? { args } : {}),
      source: { kind: 'user' },
    },
  } as SessionEvent
}

function makeCommandDone(
  seq: number,
  commandId: string,
  kind: 'success' | 'error',
  text?: string,
): SessionEvent {
  return {
    type: 'command/done',
    seq: seq as SessionSeq,
    time: 1_700_000_000_000 + seq,
    data: {
      commandId: commandId as never,
      kind,
      ...(text !== undefined ? { text } : {}),
    },
  } as SessionEvent
}

function makeEndSeed(seq: number, inherited?: true): SessionEvent {
  return {
    type: 'session/end-seed',
    seq: seq as SessionSeq,
    time: 1_700_000_000_000 + seq,
    data: inherited === true ? { inherited: true } : {},
  } as SessionEvent
}

function foldEvents(
  def: RegisteredProjection,
  header: SessionHeader,
  events: readonly SessionEvent[],
  inheritedEventCount = 0,
): { readonly state: unknown; readonly view: unknown } {
  let state = def.init(header, inheritedEventCount as SessionLogOffset)
  for (const event of events) {
    state = def.apply(state, event)
  }
  const validatedState = def.stateSchema.parse(state)
  const rawView = def.wire?.view(validatedState)
  const validatedView = def.wire ? def.wire.viewSchema.parse(rawView) : rawView
  return { state: validatedState, view: validatedView }
}

async function mountProjectionHost(ws: string, dataDir: string) {
  const ctx = new Context()
  contexts.push(ctx)
  const projections = new Map<string, RegisteredProjection>()
  const appendSpy = vi.fn()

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
  ctx.provide('sessionProjections', {
    register: async (def: RegisteredProjection) => {
      projections.set(def.key, def)
      return {
        dispose: async () => {
          if (projections.get(def.key) === def) projections.delete(def.key)
        },
      }
    },
  })

  ctx.provide('tools', {
    register: () => () => undefined,
    restrict: () => () => undefined,
  })
  ctx.provide('systemPrompt', {
    register: () => () => undefined,
  })

  const events: SessionEvent[] = []
  const rootHeader = buildSessionHeader('root-proj' as SessionId, { cwd: ws, createdAt: 1000 })
  const sessionData = {
    header: rootHeader,
    inheritedEventCount: 0 as SessionLogOffset,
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
      throw new Error('not implemented in test')
    },
    append(added: readonly SessionEvent[]) {
      for (const item of added) {
        appendSpy(item.type, item.data)
        events.push(item)
      }
    },
    readonlyView() {
      return sessionData
    },
  }
  const session = Session.fromData(sessionData as never, { mode: 'create' })
  const rootAgent = {
    id: 'root-proj' as SessionId,
    ctx: {
      on: ctx.on.bind(ctx),
      tools: {
        register: () => () => undefined,
        restrict: () => () => undefined,
      },
      systemPrompt: {
        section: () => () => undefined,
      },
    },
    status: 'idle' as const,
    model: { current: () => ({ provider: 'mock', model: 'mock-fast' }) },
    followup: vi.fn(),
    inject: vi.fn(),
    steer: vi.fn(),
    session,
  } as unknown as Agent

  ctx.provide('agents', {
    get: (id: SessionId) => (id === 'root-proj' ? rootAgent : undefined),
    list: () => [rootAgent],
  })

  await ctx.plugin(hostPlugin, { enabled: true, dataDir })
  return { ctx, projections, rootAgent, events, appendSpy }
}

describe('pure command-event Session Projection and legacy writer removal', () => {
  it('registers separate pure agySwarmActivation projection matching command/run and command/done in root events only', async () => {
    const root = makeTempDir('swarmbeat-act-proj-')
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    const { ctx, projections } = await mountProjectionHost(ws, join(root, 'data'))

    const activation = projections.get('agySwarmActivation')
    const legacy = projections.get('agySwarm')
    expect(activation).toBeDefined()
    expect(legacy).toBeDefined()
    expect(activation?.wire?.summary).not.toBe(false)
    expect(legacy?.wire?.summary).toBe(false)

    const rootHeader = buildSessionHeader('root-1' as SessionId, { cwd: ws, createdAt: 1000 })
    const initState = activation!.init(rootHeader, 0 as SessionLogOffset)
    expect(activation!.wire?.view(initState)).toBeNull()

    const unrelated = {
      type: 'user/message',
      seq: 0 as SessionSeq,
      time: 1000,
      data: { id: 'm1', role: 'user', content: [], source: { kind: 'user' } },
    } as unknown as SessionEvent
    expect(activation!.apply(initState, unrelated)).toBe(initState)

    expect(
      foldEvents(activation!, rootHeader, [
        makeCommandRun(0, 'cmd-bare', 'swarmit'),
        makeCommandDone(1, 'cmd-bare', 'success', 'activated'),
      ]).view,
    ).toBe(1)

    expect(
      foldEvents(activation!, rootHeader, [
        makeCommandRun(0, 'cmd-spaces', 'swarmit', '   \t  '),
        makeCommandDone(1, 'cmd-spaces', 'success'),
      ]).view,
    ).toBe(1)

    expect(
      foldEvents(activation!, rootHeader, [
        makeCommandRun(0, 'cmd-goal', 'swarmit', ' build feature '),
        makeCommandDone(2, 'cmd-goal', 'success'),
      ]).view,
    ).toBe(2)

    expect(
      foldEvents(activation!, rootHeader, [
        makeCommandRun(0, 'cmd-settings-goal', 'swarmit', ' settings migration plan'),
        makeCommandDone(1, 'cmd-settings-goal', 'success'),
      ]).view,
    ).toBe(1)

    expect(
      foldEvents(activation!, rootHeader, [
        makeCommandRun(0, 'cmd-ok', 'swarmit', 'round 1'),
        makeCommandDone(1, 'cmd-ok', 'success'),
        makeCommandRun(2, 'cmd-set-1', 'swarmit', 'settings'),
        makeCommandDone(3, 'cmd-set-1', 'success'),
        makeCommandRun(4, 'cmd-set-2', 'swarmit', '  \t SETTINGS \n '),
        makeCommandDone(5, 'cmd-set-2', 'success'),
        makeCommandRun(6, 'cmd-other', 'help'),
        makeCommandDone(7, 'cmd-other', 'success'),
        makeCommandRun(8, 'cmd-beat', 'beat', 'legacy'),
        makeCommandDone(9, 'cmd-beat', 'success'),
        makeCommandRun(10, 'cmd-fail', 'swarmit', 'fails'),
        makeCommandDone(11, 'cmd-fail', 'error', 'disabled'),
        makeCommandRun(12, 'cmd-open', 'swarmit', 'unmatched run'),
        makeCommandDone(13, 'cmd-unmatched-done', 'success'),
      ]).view,
    ).toBe(1)

    expect(
      foldEvents(
        activation!,
        rootHeader,
        [
          makeCommandRun(0, 'cmd-inh-1', 'swarmit', 'inherited'),
          makeCommandDone(1, 'cmd-inh-1', 'success'),
          makeEndSeed(2, true),
        ],
        2,
      ).view,
    ).toBeNull()

    expect(
      foldEvents(
        activation!,
        rootHeader,
        [
          makeCommandRun(0, 'cmd-inh-1', 'swarmit', 'inherited'),
          makeCommandDone(1, 'cmd-inh-1', 'success'),
          makeEndSeed(2, true),
          makeCommandRun(3, 'cmd-own-1', 'swarmit', 'own'),
          makeCommandDone(4, 'cmd-own-1', 'success'),
        ],
        0,
      ).view,
    ).toBe(4)

    expect(
      foldEvents(activation!, rootHeader, [
        makeCommandRun(0, 'cmd-pre-restart', 'swarmit', 'round 1'),
        makeCommandDone(1, 'cmd-pre-restart', 'success'),
        makeEndSeed(2),
      ]).view,
    ).toBe(1)

    const subagentHeader = buildSessionHeader('child-1' as SessionId, {
      cwd: ws,
      origin: 'subagent',
      parentSession: 'root-1' as SessionId,
    })
    expect(
      foldEvents(activation!, subagentHeader, [
        makeCommandRun(0, 'cmd-child', 'swarmit', 'child'),
        makeCommandDone(1, 'cmd-child', 'success'),
      ]).view,
    ).toBeNull()

    const sideHeader = buildSessionHeader('side-1' as SessionId, {
      cwd: ws,
      origin: 'side',
      parentSession: 'root-1' as SessionId,
    })
    expect(
      foldEvents(activation!, sideHeader, [
        makeCommandRun(0, 'cmd-side', 'swarmit'),
        makeCommandDone(1, 'cmd-side', 'success'),
      ]).view,
    ).toBeNull()

    expect(ctx.agySwarm.getSwarm('root-1')).toBeNull()
  })

  it('preserves the first successful activation across duplicate and out-of-order command IDs', async () => {
    const ws = makeTempDir('swarmbeat-projection-ids-')
    const { projections, rootAgent } = await mountProjectionHost(ws, join(ws, 'data'))
    const activation = projections.get('agySwarmActivation')!

    expect(
      foldEvents(activation, rootAgent.session.header, [
        makeCommandRun(0, 'cmd-1', 'swarmit', 'first'),
        makeCommandDone(1, 'cmd-1', 'success'),
        makeCommandDone(2, 'cmd-1', 'success'),
        makeCommandRun(3, 'cmd-1', 'swarmit', 'reused id'),
        makeCommandDone(4, 'cmd-1', 'success'),
        makeCommandRun(5, 'cmd-dup-open', 'swarmit', 'a'),
        makeCommandRun(6, 'cmd-dup-open', 'swarmit', 'b'),
        makeCommandDone(7, 'cmd-dup-open', 'success'),
        makeCommandDone(8, 'cmd-out-of-order', 'success'),
        makeCommandRun(9, 'cmd-out-of-order', 'swarmit', 'late'),
        makeCommandDone(10, 'cmd-out-of-order', 'success'),
      ]).view,
    ).toBe(1)
  })

  it('clears completed and pending commands at an inherited end-seed with no initial offset', async () => {
    const ws = makeTempDir('swarmbeat-projection-seed-')
    const { projections, rootAgent } = await mountProjectionHost(ws, join(ws, 'data'))
    const activation = projections.get('agySwarmActivation')!
    const header = rootAgent.session.header
    const events = [
      makeCommandRun(0, 'complete', 'swarmit'),
      makeCommandDone(1, 'complete', 'success'),
      makeCommandRun(2, 'pending', 'swarmit'),
    ]
    expect(foldEvents(activation, header, events, 0).view).toBe(1)
    events.push(makeEndSeed(3, true))
    expect(foldEvents(activation, header, events, 0).view).toBeNull()
    events.push(makeCommandDone(4, 'pending', 'success'))
    expect(foldEvents(activation, header, events, 0).view).toBeNull()
  })

  it('keeps legacy agySwarm projection read-only while never writing plugin:agy-swarm/state on live swarm transitions', async () => {
    const root = makeTempDir('swarmbeat-no-writer-')
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    const { ctx, projections, rootAgent, events } = await mountProjectionHost(
      ws,
      join(root, 'data'),
    )

    const { orchestrator } = await ctx.agySwarm.activateForAgent(rootAgent, 'verify no writer')
    orchestrator.onTurnStart('coordinator')
    await orchestrator.board.append({ agent: 'coordinator', to: [], text: 'working on it' })
    orchestrator.onTurnEnd('coordinator', 1)

    const writtenPluginRecords = events
      .map((event) => pluginRecordOf(event))
      .filter((record) => record?.type === 'plugin:agy-swarm/state')
    expect(writtenPluginRecords).toEqual([])

    const legacy = projections.get('agySwarm')!
    const snapshot = orchestrator.board.projectionSummary()
    const legacyEvent = {
      type: 'plugin:agy-swarm/state',
      seq: 0 as SessionSeq,
      time: 1000,
      ignorable: true,
      data: snapshot,
    } as unknown as SessionEvent
    const folded = foldEvents(legacy, rootAgent.session.header, [legacyEvent])
    expect(folded.view).toEqual(snapshot)
  })
})
