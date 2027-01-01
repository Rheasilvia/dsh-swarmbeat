import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { Dsh03CreateAgentOptions as CreateAgentOptions } from '@host/adapter/dsh-03'
import {
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { provideDsh03Runtime, provideDsh03RuntimeProvider } from '@fixtures/dsh-runtime'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as hostPlugin from '@host'
import { Board } from '@host/board'
import {
  buildBlockedSwarmMemberResumeError,
  createBlockedSwarmMemberResumeError,
  DshAgentAdapter,
  type DshAdapterRuntime,
} from '@host/adapter'
import type { SwarmMemberRecord } from '@shared'

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  while (contexts.length > 0) {
    const ctx = contexts.pop()
    if (ctx !== undefined) {
      await ctx.fiber.dispose()
    }
  }
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeSession(id: string, cwd: string, parentSession?: string): Session {
  const header = Object.freeze({
    version: 4 as const,
    id: id as SessionId,
    createdAt: Date.now(),
    cwd,
    ...(parentSession !== undefined ? { parentSession: parentSession as SessionId } : {}),
  }) as SessionHeader
  const events: SessionEvent[] = []
  return {
    id: id as SessionId,
    header,
    data: {
      header,
      inheritedEventCount: 0 as never,
      get seq() {
        return events.length as never
      },
      get isEmpty() {
        return events.length === 0
      },
      readEvents: async () => Object.freeze([...events]),
    },
    events,
    get seq() {
      return events.length as never
    },
    append: (event: SessionEvent) => {
      events.push(event)
      return (events.length - 1) as never
    },
    record: () => {},
  } as unknown as Session
}

function makeAgent(
  id: string,
  cwd: string,
  parentSession?: string,
): { readonly agent: Agent; readonly followups: unknown[] } {
  const followups: unknown[] = []
  let currentSelection: ModelSelection = { provider: 'mock', model: 'mock-fast' }
  const agentCtx = {
    effect: (fn: () => (() => void) | void) => fn(),
    on: () => () => {},
    tools: {
      register: () => () => {},
      restrict: () => () => {},
    },
    systemPrompt: {
      getSectionOrder: () => 600,
      section: () => () => {},
    },
  }
  const agent = {
    id: id as SessionId,
    options: { provider: 'mock', model: 'mock-fast' },
    session: makeSession(id, cwd, parentSession),
    status: 'idle' as const,
    ctx: agentCtx as unknown as Context,
    model: {
      current: () => currentSelection,
      select: (selection: Readonly<ModelSelection>) => {
        currentSelection = { ...selection }
      },
    },
    inbox: {
      nextTurn: [],
      nextStep: [],
      clear: () => {},
      append: () => {},
      prepend: () => {},
      replace: () => false,
      remove: () => false,
      splice: () => [],
    },
    cancel: vi.fn(),
    whenIdle: async () => {},
    runMaintenance: async <T>(task: (signal: AbortSignal) => Promise<T>) =>
      task(new AbortController().signal),
    send: () => {},
    followup: (message: unknown) => {
      followups.push(message)
    },
    steer: () => {},
    inject: () => {},
  } as unknown as Agent
  return { agent, followups }
}

function makeMember(
  overrides: Partial<SwarmMemberRecord> & {
    readonly name: string
    readonly dsh_session_id: string
  },
): SwarmMemberRecord {
  const now = new Date().toISOString()
  return {
    conversation_id: overrides.dsh_session_id,
    model: 'mock-fast',
    role: 'worker',
    wake_mode: 'mentions',
    wait_since: 0,
    last_read_seq: 0,
    last_nudged_seq: 0,
    last_park_blocked_seq: 0,
    killed: false,
    added_by: 'coordinator',
    channels: [],
    desired_state: 'idle',
    desired_model: 'mock-fast',
    applied_model: 'mock-fast',
    phase: 'waiting',
    status: 'stopped',
    paused: false,
    finished: false,
    fork_of: null,
    workspace: null,
    boardToolsUnlocked: true,
    step_count: 0,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

async function expectNotResumable(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(SubagentError)
  if (caught instanceof SubagentError) {
    expect(caught.code).toBe('NOT_RESUMABLE')
    expect(caught.message).toMatch(pattern)
  }
}

function makeCreatedHarness(ctx: Context, cwd: string) {
  provideDsh03Runtime(ctx)
  const createdListeners: Array<
    (payload: { agent: Agent; source: 'startup' | 'resume' }) => Promise<void> | void
  > = []
  const agentsMap = new Map<string, Agent>()
  const originalOn = ctx.on.bind(ctx)
  vi.spyOn(ctx, 'on').mockImplementation(((event: string, listener: unknown) => {
    if (event === 'agent/created') {
      const typed = listener as (payload: {
        agent: Agent
        source: 'startup' | 'resume'
      }) => Promise<void> | void
      createdListeners.push(typed)
      return () => {
        const index = createdListeners.indexOf(typed)
        if (index >= 0) createdListeners.splice(index, 1)
      }
    }
    return originalOn(event as never, listener as never)
  }) as typeof ctx.on)

  const emitCreated = async (agent: Agent, source: 'startup' | 'resume' = 'resume') => {
    for (const listener of [...createdListeners]) {
      await listener({ agent, source })
    }
  }

  ctx.provide('agents', {
    get: (id: string) => agentsMap.get(id),
    list: () => [...agentsMap.values()],
    create: async (opts: CreateAgentOptions) => {
      const id = String(opts.sessionId ?? 'child')
      const parent =
        typeof opts.meta?.parentSession === 'string' ? opts.meta.parentSession : undefined
      const { agent } = makeAgent(id, cwd, parent)
      await emitCreated(agent, 'startup')
      agentsMap.set(id, agent)
      return {
        agent,
        dispose: async () => {
          agentsMap.delete(id)
        },
      }
    },
    resume: async (opts: {
      readonly resumeSessionId: string
      readonly setup?: (childCtx: Context, childAgent: Agent) => Promise<void> | void
    }) => {
      const { agent } = makeAgent(opts.resumeSessionId, cwd)
      await opts.setup?.(agent.ctx, agent)
      await emitCreated(agent, 'resume')
      agentsMap.set(opts.resumeSessionId, agent)
      return {
        agent,
        dispose: async () => {
          agentsMap.delete(opts.resumeSessionId)
        },
      }
    },
  })

  return { emitCreated, agentsMap }
}

function mountedAdapter(
  ctx: Context,
  rootAgent: Agent,
  members: ReadonlyMap<string, SwarmMemberRecord>,
  finished: boolean,
) {
  const bySession = new Map<string, SwarmMemberRecord>(
    [...members.values()].map((member) => [member.dsh_session_id!, member]),
  )
  const runtime: DshAdapterRuntime = {
    isFinished: () => finished,
    resolveMember: (name) => members.get(name) ?? null,
    resolveMemberBySessionId: (sessionId) => bySession.get(sessionId) ?? null,
    assembleMemberPrompt: ({ name }) => ({
      fullText: `Prompt for ${name}`,
      sections: [],
    }),
    recordLastTurnEnd: () => {},
    onTurnStart: () => {},
    onTurnStopping: async () => {},
    onTurnError: async () => {},
    onTurnAborted: () => {},
    executeTool: async () => {
      throw new Error('executeTool is not used in member resume guard tests')
    },
  }

  provideDsh03RuntimeProvider(ctx)
  const adapter = new DshAgentAdapter(ctx, rootAgent, { runtime })
  onTestFinished(() => adapter.dispose())
  return adapter
}

describe('member resume guard SubagentError', () => {
  it('constructs NOT_RESUMABLE SubagentError instances with actionable guidance', () => {
    const finishedError = createBlockedSwarmMemberResumeError('verifier', 'finished')
    expect(finishedError).toBeInstanceOf(SubagentError)
    expect(finishedError.code).toBe('NOT_RESUMABLE')
    expect(finishedError.message).toBe(buildBlockedSwarmMemberResumeError('verifier', 'finished'))
    expect(finishedError.message).toMatch(/finished SwarmBeat board/i)
    expect(finishedError.message).toMatch(/\/swarmit/)
    expect(finishedError.message).toMatch(/fresh independent subagent/i)

    const killedError = createBlockedSwarmMemberResumeError('alpha', 'killed')
    expect(killedError).toBeInstanceOf(SubagentError)
    expect(killedError.code).toBe('NOT_RESUMABLE')
    expect(killedError.message).toBe(buildBlockedSwarmMemberResumeError('alpha', 'killed'))
    expect(killedError.message).toMatch(/permanently killed/i)
    expect(killedError.message).toMatch(/\/swarmit/)
    expect(killedError.message).toMatch(/add a new worker/i)
    expect(killedError.message).toMatch(/fresh independent subagent/i)
  })

  function finishedGuard() {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-resume-mounted-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    const { emitCreated, agentsMap } = makeCreatedHarness(ctx, root)
    const { agent: rootAgent } = makeAgent('root-mounted', root)

    const members = new Map<string, SwarmMemberRecord>([
      ['verifier', makeMember({ name: 'verifier', dsh_session_id: 'sess-verifier' })],
      ['alpha', makeMember({ name: 'alpha', dsh_session_id: 'sess-alpha', killed: true })],
      [
        'narrator',
        makeMember({ name: 'narrator', role: 'narrator', dsh_session_id: 'sess-narrator' }),
      ],
    ])
    const adapter = mountedAdapter(ctx, rootAgent, members, true)
    return { root, members, adapter, emitCreated, agentsMap }
  }

  it('rejects mounted finished and killed resumes with NOT_RESUMABLE', async () => {
    const { root, emitCreated, agentsMap } = finishedGuard()
    await expectNotResumable(
      emitCreated(makeAgent('sess-verifier', root, 'root-mounted').agent),
      /finished SwarmBeat board.*\/swarmit.*fresh independent subagent/i,
    )
    await expectNotResumable(
      emitCreated(makeAgent('sess-alpha', root, 'root-mounted').agent),
      /permanently killed.*\/swarmit.*add a new worker.*fresh independent subagent/i,
    )
    expect(agentsMap.has('sess-verifier')).toBe(false)
    expect(agentsMap.has('sess-alpha')).toBe(false)
  })

  it('blocks external narrator resume on a finished board but permits an internal wake', async () => {
    const { root, emitCreated, adapter, members, agentsMap } = finishedGuard()
    await expectNotResumable(
      emitCreated(makeAgent('sess-narrator', root, 'root-mounted').agent),
      /finished SwarmBeat board.*\/swarmit/i,
    )

    const narrator = members.get('narrator')!
    await expect(
      adapter.deliverTurn(narrator, {
        kind: 'wake',
        reason: 'board_post',
        text: 'final overview sync',
        messages: [],
        triggerSeq: 8,
        seqs: [8],
      }),
    ).resolves.toBeUndefined()
    expect(agentsMap.has('sess-narrator')).toBe(true)
    expect(agentsMap.has('sess-verifier')).toBe(false)
    expect(agentsMap.has('sess-alpha')).toBe(false)
  })

  it.each(['mounted', 'after restart'])(
    'blocks a retired worker on an unfinished board %s',
    async (phase) => {
      const root = mkdtempSync(join(tmpdir(), 'swarmbeat-retired-'))
      dirs.push(root)
      const ctx = new Context()
      contexts.push(ctx)
      const { emitCreated } = makeCreatedHarness(ctx, root)
      const member = makeMember({ name: 'writer', dsh_session_id: 'child', retired: true })
      if (phase === 'mounted') {
        mountedAdapter(ctx, makeAgent('root', root).agent, new Map([[member.name, member]]), false)
      } else {
        const dataDir = join(root, 'data')
        const board = new Board({ dir: join(dataDir, 'root'), swarmId: 'root' })
        try {
          board.addMember({ name: 'coordinator', role: 'coordinator', dsh_session_id: 'root' })
          board.addMember({ name: member.name, role: 'worker', dsh_session_id: 'child' })
          board.transitionMember(member.name, {
            type: 'retire',
            retiredAt: new Date().toISOString(),
            retiredSeq: 0,
          })
          expect(board.finished).toBe(false)
          expect(board.member(member.name)).toMatchObject({ retired: true, killed: false })
        } finally {
          board.close()
        }
        ctx.provide('connection', { fetch: { register: () => () => undefined } })
        await ctx.plugin(hostPlugin, { enabled: true, dataDir })
      }
      await expectNotResumable(
        emitCreated(makeAgent('child', root, 'root').agent),
        /@writer was retired.*fresh worker/i,
      )
    },
  )

  it('rejects unmounted post-restart finished and killed members via parentSession fallback with NOT_RESUMABLE', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-resume-unmounted-'))
    dirs.push(root)
    const dataDir = join(root, 'data')
    const boardDir = join(dataDir, 'root-restart')
    mkdirSync(boardDir, { recursive: true })
    const verifier = makeMember({ name: 'verifier', dsh_session_id: 'sess-verifier' })
    const alpha = makeMember({ name: 'alpha', dsh_session_id: 'sess-alpha', killed: true })
    const depth2 = makeMember({ name: 'helper', dsh_session_id: 'sess-helper' })
    writeFileSync(
      join(boardDir, 'members.json'),
      JSON.stringify({
        title: 'restart guard',
        members: {
          verifier: { ...verifier },
          alpha: { ...alpha },
          helper: { ...depth2 },
        },
      }),
      'utf8',
    )
    writeFileSync(
      join(boardDir, 'runtime.json'),
      JSON.stringify({
        swarm_id: 'root-restart',
        workspace_root: root,
        created_at: new Date().toISOString(),
        finished: true,
        members: {
          verifier: { ...verifier },
          alpha: { ...alpha },
          helper: { ...depth2 },
        },
      }),
      'utf8',
    )

    const ctx = new Context()
    contexts.push(ctx)
    const { emitCreated } = makeCreatedHarness(ctx, root)
    ctx.provide('subagents', {
      rootOf: () => {
        throw new Error('agent has no active runtime owner')
      },
    })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: id === 'sess-verifier' ? { id, parentSession: 'root-restart' } : { id },
        read: async () => ({ events: [] }),
        close: async () => {},
      }),
    })
    ctx.provide('sessionProjections', {
      register: async () => ({
        dispose: async () => {},
        stateOf: () => null,
        readerFor: () => () => null,
      }),
    })
    ctx.provide('connection', {
      fetch: {
        register: () => () => {},
      },
    })

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })

    await expectNotResumable(
      emitCreated(makeAgent('sess-verifier', root, 'root-restart').agent),
      /finished SwarmBeat board.*\/swarmit.*fresh independent subagent/i,
    )
    await expectNotResumable(
      emitCreated(makeAgent('sess-alpha', root, 'root-restart').agent),
      /permanently killed.*\/swarmit.*add a new worker.*fresh independent subagent/i,
    )
    await expectNotResumable(
      emitCreated(makeAgent('sess-helper', root, 'sess-verifier').agent),
      /finished SwarmBeat board.*\/swarmit/i,
    )
    await expect(
      emitCreated(makeAgent('sess-independent', root, 'root-restart').agent),
    ).resolves.toBeUndefined()
  })
})

it.each([
  [1, 'completed', 'child', true],
  [2, 'completed', 'child', false],
  [1, 'running', 'child', false],
  [1, 'completed', 'other', false],
] as const)(
  'stopped check awaits end of turn %i with job %s and pause session %s',
  async (turn, status, session, expected) => {
    const ctx = new Context()
    contexts.push(ctx)
    const { agentsMap } = makeCreatedHarness(ctx, tmpdir())
    const member = makeMember({ name: 'writer', dsh_session_id: 'child' })
    const { agent } = makeAgent('child', tmpdir(), 'root')
    const read = vi.fn<Session['readEvents']>().mockResolvedValue([])
    Object.assign(agent.session, { readEvents: read })
    agentsMap.set(agent.id, agent)
    ctx.provide('jobs', { list: () => [{ owner: agent.id, status }] })
    const adapter = mountedAdapter(
      ctx,
      makeAgent('root', tmpdir()).agent,
      new Map([[member.name, member]]),
      false,
    )
    await adapter.reattachLiveMembers([member])
    const events = Promise.withResolvers<readonly SessionEvent[]>()
    read.mockClear().mockReturnValueOnce(events.promise)
    const result = adapter.isMemberStopped(member, {
      id: 'hold',
      state: 'unconfirmed',
      session,
      turn: 1,
      brief: 'pause',
    })
    expect(read).toHaveBeenCalledOnce()
    events.resolve([
      {
        type: 'turn/end',
        seq: SessionSeq(1),
        time: 1000,
        data: { turn, reason: { kind: 'completed' } },
      },
    ])
    expect(await result).toBe(expected)
  },
)

it('binds a released waiting member to its actual turn end and rechecks the job owner before stop', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  const { agentsMap } = makeCreatedHarness(ctx, tmpdir())
  const member = makeMember({ name: 'writer', dsh_session_id: 'child', status: 'waiting' })
  const { agent } = makeAgent('child', tmpdir(), 'root')
  const cancel = vi.spyOn(agent, 'cancel')
  type Listener = (session: Session, event: unknown) => void
  const listeners: Listener[] = []
  Object.assign(agent.ctx, {
    on: (key: string, listener: Listener) => {
      if (key === 'session/event') listeners.push(listener)
      return () => {}
    },
  })
  const emit = (type: 'turn/start' | 'turn/end', turn: number) => {
    for (const listener of listeners)
      listener(agent.session, {
        type,
        seq: SessionSeq(83),
        data: { turn, reason: { kind: 'completed' } },
      })
  }
  agentsMap.set(agent.id, agent)
  const adapter = mountedAdapter(
    ctx,
    makeAgent('root', tmpdir()).agent,
    new Map([[member.name, member]]),
    false,
  )
  await adapter.reattachLiveMembers([member])
  const pause = { id: 'stop', state: 'stopping', session: agent.id, turn: 6, brief: '' } as const
  const interrupt = () => adapter.interruptMember(member, pause)
  agentsMap.delete(agent.id)
  expect(adapter.memberTurn(member)).toBeNull()
  expect(await interrupt()).toBe(false)
  agentsMap.set(agent.id, agent)
  emit('turn/start', 6)
  emit('turn/end', 6)
  agentsMap.delete(agent.id)
  expect(adapter.memberTurn(member)).toBe(6)
  expect(adapter.memberTurn({ ...member, status: 'working' })).toBeNull()
  expect(adapter.memberTurn({ ...member, dsh_session_id: 'another' })).toBeNull()
  expect(await interrupt()).toBe(false)
  expect(await adapter.isMemberStopped(member, { ...pause, state: 'unconfirmed' })).toBe(false)
  let owner = 'child'
  ctx.provide('jobs', { list: () => [{ owner, status: 'running' }] })
  expect(await interrupt()).toBe(false)
  owner = 'other'
  expect(await adapter.interruptMember(member, { ...pause, session: 'other' })).toBe(false)
  expect(await adapter.interruptMember(member, { ...pause, turn: 5 })).toBe(false)
  expect(await interrupt()).toBe(true)
  agentsMap.set(agent.id, agent)
  emit('turn/start', 7)
  agentsMap.delete(agent.id)
  expect(adapter.memberTurn(member)).toBeNull()
  expect(await interrupt()).toBe(false)
  expect(cancel).not.toHaveBeenCalled()
})

describe('release checks for killed members', () => {
  it('requires a known session, no live agent and stopped jobs before releasing files', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const { agentsMap } = makeCreatedHarness(ctx, tmpdir())
    provideDsh03RuntimeProvider(ctx)
    const adapter = new DshAgentAdapter(ctx, makeAgent('root', tmpdir()).agent)
    const member = makeMember({ name: 'worker', dsh_session_id: 'child', killed: true })
    try {
      expect(await adapter.isMemberStopped({ ...member, killed: false })).toBe(true)
      expect(await adapter.isMemberStopped(member)).toBe(false)
      let running = true
      ctx.provide('jobs', { list: () => (running ? [{ owner: 'child', status: 'running' }] : []) })
      expect(await adapter.isMemberStopped(member)).toBe(false)
      running = false
      expect(
        await adapter.isMemberStopped({ ...member, dsh_session_id: '', conversation_id: null }),
      ).toBe(false)
      agentsMap.set('child', makeAgent('child', tmpdir(), 'root').agent)
      expect(await adapter.isMemberStopped(member)).toBe(false)
      agentsMap.delete('child')
      expect(await adapter.isMemberStopped(member)).toBe(true)
    } finally {
      adapter.dispose()
    }
  })
})
