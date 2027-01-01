import { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  type SessionEvent,
  type SessionId,
  type SessionSeq,
} from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as hostPlugin from '@host'
import * as commandsPlugin from '@host/commands'
import { Board, buildWorkerMentionCardsContext } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { WakeEngine, type WakeDelivery } from '@host/wake'

type PreStepListener = (
  payload: {
    readonly step: number
    readonly messages: readonly UserMessage[]
    readonly signal: AbortSignal
  },
  next: () => Promise<PreStepDecision>,
) => Promise<PreStepDecision>

function createMockAgent(ws: string, sessionId: string) {
  const events: SessionEvent[] = []
  const header = buildSessionHeader(sessionId as SessionId, { cwd: ws })
  const sessionData = {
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
      throw new Error('not implemented')
    },
    append(added: readonly SessionEvent[]) {
      events.push(...added)
    },
    readonlyView() {
      return sessionData as never
    },
  }
  const session = Session.fromData(sessionData as never, { mode: 'create' })
  const preStepListeners: PreStepListener[] = []
  const followups: UserMessage[] = []
  const agentCtx = {
    tools: {
      register: () => () => undefined,
      restrict: () => () => undefined,
    },
    systemPrompt: {
      section: () => () => undefined,
    },
    effect: (fn: () => (() => void) | void) => fn(),
    on: (event: string, listener: (...args: never[]) => unknown) => {
      if (event === 'agent/pre-step') {
        const fn = listener as unknown as PreStepListener
        preStepListeners.push(fn)
        return () => {
          const idx = preStepListeners.indexOf(fn)
          if (idx >= 0) preStepListeners.splice(idx, 1)
        }
      }
      return () => undefined
    },
  }
  const agent = {
    id: sessionId as SessionId,
    ctx: agentCtx,
    session,
    status: 'idle' as const,
    model: {
      current: () => ({ provider: 'mock', model: 'mock-fast' }),
      list: () => [],
      set: () => undefined,
    },
    followup: (msg: UserMessage) => {
      followups.push(msg)
    },
    on: () => () => undefined,
    steer: () => undefined,
    abort: () => undefined,
    dispose: () => undefined,
  } as unknown as Agent
  return { agent, preStepListeners, followups }
}

async function runPreStep(
  listeners: readonly PreStepListener[],
  messages: readonly UserMessage[],
  innerTransform?: (msgs: readonly UserMessage[]) => readonly UserMessage[],
  step = 1,
): Promise<PreStepDecision> {
  const signal = new AbortController().signal
  const dispatch = async (index: number): Promise<PreStepDecision> => {
    const listener = listeners[index]
    if (listener === undefined) {
      const admitted = innerTransform !== undefined ? innerTransform(messages) : messages
      return { kind: 'enter', messages: [...admitted] }
    }
    return listener({ step, messages: [...messages], signal }, () => dispatch(index + 1))
  }
  return dispatch(0)
}

describe('worker mention cards and /tell host execution', () => {
  const dirs: string[] = []
  const contexts: Context[] = []

  afterEach(async () => {
    for (const ctx of contexts.splice(0).reverse()) {
      await ctx.fiber.dispose()
    }
    for (const dir of dirs.splice(0).reverse()) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function mountHost(rootDir: string, sessionId: string) {
    const ws = join(rootDir, 'ws')
    const dataDir = join(rootDir, 'data')
    mkdirSync(ws, { recursive: true })
    const ctx = new Context()
    contexts.push(ctx)
    const commands = new Map<string, CommandDefinition>()
    ctx.provide('profileContext', { home: rootDir, runtimeVersion: '0.4.0-rc.1' })
    ctx.provide('commands', {
      register: (def: CommandDefinition) => {
        commands.set(def.name, def)
        return () => {
          if (commands.get(def.name) === def) commands.delete(def.name)
        }
      },
    })
    ctx.provide('tools', {
      register: () => () => undefined,
      restrict: () => () => undefined,
    })
    ctx.provide('connection', { fetch: { register: () => () => undefined } })
    ctx.provide('sessionProjections', {
      register: async () => ({ dispose: () => undefined }),
    })
    ctx.provide('systemPrompt', { section: () => () => undefined })

    const root = createMockAgent(ws, sessionId)
    const child = createMockAgent(ws, `${sessionId}-child`)
    ctx.provide('agents', {
      get: (id: SessionId) =>
        id === root.agent.id ? root.agent : id === child.agent.id ? child.agent : undefined,
      list: () => [root.agent],
      turnBoundaryOf: () => ({
        openTurnStartSeq: null,
        lastStepStartSeq: null,
        lastStepBoundary: null,
        lastTurn: 0,
      }),
    })

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(commandsPlugin)
    return { ctx, ws, dataDir, commands, root, child }
  }

  it('builds compact CQRS cards from active and finished boards and skips excluded session ids', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'swarmbeat-worker-card-'))
    dirs.push(rootDir)
    const boardDir = join(rootDir, 'board')
    const board = new Board({ dir: boardDir, swarmId: 'session-card', workspaceRoot: rootDir })
    try {
      board.addMember({ name: 'coordinator', role: 'coordinator', status: 'working' })
      board.addMember({
        name: 'fix-worker',
        role: 'worker',
        status: 'working',
        dsh_session_id: 'child-fix-1',
      })
      board.addMember({ name: 'verifier', role: 'worker', duty: 'verifier', status: 'stopped' })
      board.addMember({ name: 'killed-w', role: 'worker', status: 'stopped' })
      board.transitionMember('killed-w', { type: 'kill' })

      await board.append({
        agent: 'coordinator',
        to: ['@fix-worker'],
        kind: 'brief',
        text: '@fix-worker fix rate limiter race condition',
      })
      await board.append({
        agent: 'fix-worker',
        to: ['@coordinator'],
        kind: 'done',
        text: '@coordinator [done] fixed mutex lock and passed unit tests',
      })

      const built = buildWorkerMentionCardsContext(
        board,
        '@fix-worker和@verifier以及@killed-w进展如何？',
      )
      expect(built).not.toBeNull()
      expect(built?.members).toEqual(['fix-worker', 'verifier'])
      expect(built?.text).toContain('## SwarmBeat worker context (board #2, active)')
      expect(built?.text).toContain('### @fix-worker (worker, working')
      expect(built?.text).toContain('fix rate limiter race condition')
      expect(built?.text).toContain('fixed mutex lock and passed unit tests')
      expect(built?.text).toContain('### @verifier (verifier, stopped')
      expect(built?.text).not.toContain('killed-w')

      const excluded = buildWorkerMentionCardsContext(board, '@fix-worker 进展', {
        excludeSessionIds: new Set(['child-fix-1']),
      })
      expect(excluded).toBeNull()

      board.addMember({
        name: 'legacy-w',
        role: 'worker',
        status: 'stopped',
        conversation_id: 'conv-legacy-1',
      })
      for (const name of ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8', 'w9']) {
        board.addMember({
          name,
          role: 'worker',
          status: 'working',
          dsh_session_id: `sess-${name}`,
        })
      }
      expect(
        buildWorkerMentionCardsContext(board, '@legacy-w status', {
          excludeSessionIds: new Set(['conv-legacy-1']),
        }),
      ).toBeNull()

      const excludedBeforeCap = buildWorkerMentionCardsContext(board, '@w1 @w2 @w3 @w4 status', {
        excludeSessionIds: new Set(['sess-w1']),
        maxRefs: 3,
      })
      expect(excludedBeforeCap?.members).toEqual(['w2', 'w3', 'w4'])

      const defaultEight = buildWorkerMentionCardsContext(
        board,
        '@w1 @w2 @w3 @w4 @w5 @w6 @w7 @w8 @w9 status',
      )
      expect(defaultEight?.members).toEqual(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8'])
      expect(Buffer.byteLength(defaultEight?.text ?? '', 'utf8')).toBeLessThanOrEqual(12_000)
    } finally {
      board.close()
    }
  })

  it('injects CQRS worker card on root pre-step even on cold finished boards and avoids double injection with dsh-session links', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'swarmbeat-prestep-cold-'))
    dirs.push(rootDir)
    const sessionId = 'root-cold-finished'
    const dataDir = join(rootDir, 'data')
    const coldBoard = new Board({
      dir: join(dataDir, sessionId),
      swarmId: sessionId,
      workspaceRoot: join(rootDir, 'ws'),
    })
    coldBoard.addMember({ name: 'coordinator', role: 'coordinator', status: 'waiting' })
    coldBoard.addMember({
      name: 'fix-worker',
      role: 'worker',
      status: 'stopped',
      dsh_session_id: 'child-cold-1',
    })
    await coldBoard.append({
      agent: 'coordinator',
      to: ['@fix-worker'],
      kind: 'brief',
      text: '@fix-worker inspect timeout handler',
    })
    await coldBoard.append({
      agent: 'fix-worker',
      to: ['@coordinator'],
      kind: 'done',
      text: '@coordinator [done] updated timeout guard in src/net.ts',
    })
    coldBoard.setFinished(true, 2)
    coldBoard.close()

    const { ctx, root } = await mountHost(rootDir, sessionId)
    expect(ctx.agySwarm.getSwarm(sessionId)).toBeNull()

    const plainMsg = createUserMessage({
      content: [{ type: 'text', text: '@fix-worker 刚才改了哪个文件？' }],
      source: { kind: 'user' },
    })
    const decision = await runPreStep(root.preStepListeners, [plainMsg])
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(2)
    const cardMsg = decision.messages[1]
    expect(cardMsg?.source.kind).toBe('agy-swarm/worker-card')
    const cardText = cardMsg?.content[0]?.type === 'text' ? cardMsg.content[0].text : ''
    expect(cardText).toContain('board #2, finished')
    expect(cardText).toContain('updated timeout guard in src/net.ts')
    expect(ctx.agySwarm.getSwarm(sessionId)).toBeNull()

    const encodedCold = Buffer.from(JSON.stringify('child-cold-1'), 'utf8').toString('base64url')
    const nativeRefMsg = createUserMessage({
      content: [
        {
          type: 'text',
          text: `@[[bug\\] @fix-worker](dsh-session:${encodedCold}) and @fix-worker 刚才改了啥？`,
        },
      ],
      source: { kind: 'user' },
    })
    const nativeDecision = await runPreStep(root.preStepListeners, [nativeRefMsg], (admitted) => [
      createUserMessage({
        content: [{ type: 'text', text: '@fix-worker 刚才改了啥？' }],
        source: { kind: 'user' },
      }),
      ...admitted.slice(1),
    ])
    expect(nativeDecision.kind).toBe('enter')
    if (nativeDecision.kind === 'enter') {
      expect(nativeDecision.messages.some((m) => m.source.kind === 'agy-swarm/worker-card')).toBe(
        false,
      )
    }

    const recallRefDecision = await runPreStep(
      root.preStepListeners,
      [
        createUserMessage({
          content: [{ type: 'text', text: '@fix-worker summarize' }],
          source: { kind: 'user' },
        }),
      ],
      (admitted) => [
        ...admitted,
        createUserMessage({
          content: [{ type: 'text', text: '## Referenced sessions' }],
          source: {
            kind: 'session-reference',
            form: 'recall',
            version: 1,
            references: [{ sessionId: 'child-cold-1', label: 'fix-worker' }],
          } as unknown as UserMessage['source'],
        }),
      ],
    )
    expect(recallRefDecision.kind).toBe('enter')
    if (recallRefDecision.kind === 'enter') {
      expect(
        recallRefDecision.messages.some((m) => m.source.kind === 'agy-swarm/worker-card'),
      ).toBe(false)
    }

    const steeredDecision = await runPreStep(
      root.preStepListeners,
      [
        createUserMessage({
          content: [{ type: 'text', text: '@fix-worker how far along?' }],
          source: { kind: 'user' },
        }),
      ],
      undefined,
      2,
    )
    expect(steeredDecision.kind).toBe('enter')
    if (steeredDecision.kind === 'enter') {
      expect(steeredDecision.messages.map((m) => m.source.kind)).toEqual([
        'user',
        'agy-swarm/worker-card',
      ])
    }

    const dirRefDecision = await runPreStep(root.preStepListeners, [
      createUserMessage({
        content: [{ type: 'text', text: 'Inspect @fix-worker/ for snapshots' }],
        source: { kind: 'user' },
      }),
    ])
    expect(dirRefDecision.kind).toBe('enter')
    if (dirRefDecision.kind === 'enter') {
      expect(dirRefDecision.messages.map((m) => m.source.kind)).toEqual(['user'])
    }

    expect(root.preStepListeners).toHaveLength(1)
    await ctx.fiber.dispose()
    expect(root.preStepListeners).toHaveLength(0)
  })

  it('executes /tell on active swarm for working/waiting/stopped workers without waking coordinator, and enforces all lifecycle guards', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'swarmbeat-tell-cmd-'))
    dirs.push(rootDir)
    const sessionId = 'root-tell-active'
    const { ctx, commands, root } = await mountHost(rootDir, sessionId)

    const tellCmd = commands.get('tell')
    expect(tellCmd).toBeDefined()
    const invokeTell = (rawInput: string, agent: Agent = root.agent) =>
      tellCmd!.handler({
        commandId: 'cmd-tell' as never,
        agent,
        rawInput,
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)

    const beforeSwarmBare = await invokeTell('')
    expect(beforeSwarmBare.kind).toBe('error')
    expect(beforeSwarmBare.text).toContain('/swarmit')

    const beforeSwarm = await invokeTell('fix-worker hello')
    expect(beforeSwarm.kind).toBe('error')
    expect(beforeSwarm.text).toContain('/swarmit')

    const { orchestrator } = await ctx.agySwarm.activateForAgent(root.agent, 'ship feature')
    const board = orchestrator.board
    board.addMember({ name: 'fix-worker', role: 'worker', status: 'stopped' })
    board.addMember({ name: 'narrator', role: 'narrator', status: 'waiting' })
    board.addMember({ name: 'paused-w', role: 'worker', status: 'waiting' })
    board.transitionMember('paused-w', {
      type: 'hold',
      pause: {
        id: 'mp-1',
        session: 'child-paused',
        turn: 1,
        state: 'paused',
        brief: 'paused by test',
      },
    })
    board.addMember({ name: 'killed-w', role: 'worker', status: 'stopped' })
    board.transitionMember('killed-w', { type: 'kill' })
    board.addMember({ name: 'retired-w', role: 'worker', status: 'stopped' })
    board.transitionMember('retired-w', {
      type: 'retire',
      retiredAt: new Date().toISOString(),
      retiredSeq: 0,
    })

    const woken: Array<{ readonly seq: number; readonly members: readonly string[] }> = []
    board.onWake((msg) => {
      woken.push({ seq: msg.seq, members: msg.addressed_members ?? msg.mentions })
    })
    const coordinatorFollowupsBefore = root.followups.length
    const coordCursorBefore = board.member('coordinator')!.last_read_seq

    const ok = await invokeTell('@fix-worker add boundary test for 0-byte payload')
    expect(ok).toEqual({ kind: 'success', text: 'Sent #1 to @fix-worker.' })
    expect(root.followups).toHaveLength(coordinatorFollowupsBefore)
    expect(woken).toEqual([{ seq: 1, members: ['fix-worker'] }])
    expect(board.member('coordinator')!.last_read_seq).toBe(coordCursorBefore)

    const coordRead = board.read('coordinator', { since: coordCursorBefore })
    expect(coordRead.messages).toHaveLength(1)
    expect(coordRead.messages[0]?.text).toBe(
      '[user] @fix-worker add boundary test for 0-byte payload',
    )

    expect(await invokeTell('fix-worker')).toMatchObject({ kind: 'error', text: /Usage: \/tell/ })
    expect(await invokeTell('ghost hi')).toMatchObject({ kind: 'error', text: /Unknown SwarmBeat/ })
    expect(await invokeTell('coordinator hi')).toMatchObject({
      kind: 'error',
      text: /cannot be targeted/,
    })
    expect(await invokeTell('narrator hi')).toMatchObject({
      kind: 'error',
      text: /cannot be targeted/,
    })
    expect(await invokeTell('killed-w hi')).toMatchObject({
      kind: 'error',
      text: /has been killed/,
    })
    expect(await invokeTell('retired-w hi')).toMatchObject({ kind: 'error', text: /is retired/ })
    expect(await invokeTell('paused-w hi')).toMatchObject({
      kind: 'error',
      text: /manually paused/,
    })

    board.setFinished(true, 1)
    expect(await invokeTell('fix-worker after done')).toMatchObject({
      kind: 'error',
      text: /Swarm is finished/,
    })
  })

  it('delivers /tell posts in coordinator next wake, blocks coordinator self_read jump, and revives stopped workers even if coordinator is manually paused', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'swarmbeat-tell-wake-'))
    dirs.push(rootDir)
    const board = new Board({
      dir: join(rootDir, 'board'),
      swarmId: 's-wake',
      workspaceRoot: rootDir,
    })
    const deliveries: Array<{ readonly to: string; readonly delivery: WakeDelivery }> = []
    const engine = new WakeEngine({
      board,
      swarmId: 's-wake',
      coordinatorCoalesceMs: 0,
      onWake: (member, delivery) => {
        deliveries.push({ to: member.name, delivery })
      },
    })
    try {
      board.addMember({
        name: 'coordinator',
        role: 'coordinator',
        status: 'waiting',
        wake_mode: 'mentions',
        wait_since: 0,
        last_read_seq: 0,
      })
      board.addMember({
        name: 'fix-worker',
        role: 'worker',
        status: 'waiting',
        wake_mode: 'mentions',
        wait_since: 0,
        last_read_seq: 0,
      })
      board.addMember({
        name: 'stopped-worker',
        role: 'worker',
        status: 'stopped',
        wait_since: 0,
        last_read_seq: 0,
      })

      await board.append({
        agent: 'coordinator',
        to: ['@fix-worker'],
        kind: 'update',
        text: '[user] @fix-worker switch to atomic counter',
        skipSelfRead: true,
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(deliveries.map((d) => ({ to: d.to, seqs: d.delivery.seqs }))).toEqual([
        { to: 'fix-worker', seqs: [1] },
      ])
      expect(board.member('coordinator')?.last_read_seq).toBe(0)
      deliveries.length = 0

      await board.append({
        agent: 'fix-worker',
        to: ['@coordinator'],
        kind: 'done',
        text: '@coordinator [done] switched to atomic counter',
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(deliveries).toHaveLength(1)
      expect(deliveries[0]?.to).toBe('coordinator')
      expect(deliveries[0]?.delivery.seqs).toEqual([1, 2])
      expect(deliveries[0]?.delivery.text).toContain('[user] @fix-worker switch to atomic counter')
      deliveries.length = 0

      board.markRead('coordinator', 2)
      await board.append({
        agent: 'coordinator',
        to: ['@fix-worker'],
        kind: 'update',
        text: '[user] @fix-worker keep public API stable',
        skipSelfRead: true,
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(board.member('coordinator')?.last_read_seq).toBe(2)

      await board.append({
        agent: 'coordinator',
        to: [],
        kind: 'update',
        text: 'coordinator status note',
      })
      expect(board.member('coordinator')?.last_read_seq).toBe(2)
      deliveries.length = 0

      board.transitionMember('coordinator', {
        type: 'hold',
        pause: { id: 'cp-1', session: 'root', turn: 1, state: 'paused', brief: 'coord paused' },
      })
      await board.append({
        agent: 'coordinator',
        to: ['@stopped-worker'],
        kind: 'update',
        text: '[user] @stopped-worker re-check migration',
        skipSelfRead: true,
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(deliveries).toHaveLength(1)
      expect(deliveries[0]?.to).toBe('stopped-worker')
      expect(deliveries[0]?.delivery.reason).toBe('revive')
      expect(deliveries[0]?.delivery.seqs).toEqual([5])
    } finally {
      engine.close()
      board.close()
    }
  })

  it('never falsely wakes, interrupts, or blocks a working coordinator on unread /tell posts', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'swarmbeat-tell-no-false-wake-'))
    dirs.push(rootDir)
    const board = new Board({
      dir: join(rootDir, 'board'),
      swarmId: 's-no-false-wake',
      workspaceRoot: rootDir,
    })
    const deliveries: Array<{ readonly to: string; readonly delivery: WakeDelivery }> = []
    const engine = new WakeEngine({
      board,
      swarmId: 's-no-false-wake',
      coordinatorCoalesceMs: 0,
      onWake: (member, delivery) => {
        deliveries.push({ to: member.name, delivery })
      },
    })
    try {
      board.addMember({
        name: 'coordinator',
        role: 'coordinator',
        status: 'working',
        wake_mode: 'working',
        last_read_seq: 0,
      })
      board.addMember({
        name: 'fix-worker',
        role: 'worker',
        status: 'waiting',
        wake_mode: 'mentions',
        wait_since: 0,
        last_read_seq: 0,
      })

      await board.append({
        agent: 'coordinator',
        to: ['@fix-worker'],
        kind: 'update',
        text: '[user] @fix-worker check edge case',
        skipSelfRead: true,
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(deliveries.map((d) => d.to)).toEqual(['fix-worker'])
      deliveries.length = 0

      expect(engine.unreadMentions(board.member('coordinator')!)).toEqual([])
      expect(engine.checkStop('coordinator')).toEqual({ allow: true })
      const settled = await engine.settleAfterTurn('coordinator')
      expect(settled).toEqual({ action: 'parked' })
      expect(deliveries).toEqual([])
      expect(engine.park('coordinator', { since: 0, mentionsOnly: false })).toMatchObject({
        parked: true,
      })
    } finally {
      engine.close()
      board.close()
    }
  })

  it('refreshes host-restart recovery notice dynamically when /tell revives a stopped worker before coordinator wakes', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'swarmbeat-restart-recovery-tell-'))
    dirs.push(rootDir)
    const boardDir = join(rootDir, 'board')
    const initial = new Board({ dir: boardDir, swarmId: 's-restart', workspaceRoot: rootDir })
    initial.addMember({
      name: 'coordinator',
      role: 'coordinator',
      status: 'waiting',
      wake_mode: 'mentions',
      wait_since: 2,
      last_read_seq: 2,
    })
    initial.transitionMember('coordinator', { type: 'unlock_board_tools' })
    initial.addMember({
      name: 'doc-worker',
      role: 'worker',
      status: 'waiting',
      wake_mode: 'mentions',
      wait_since: 2,
      last_read_seq: 2,
    })
    initial.addMember({
      name: 'verifier',
      role: 'worker',
      duty: 'verifier',
      status: 'waiting',
      wake_mode: 'mentions',
      wait_since: 2,
      last_read_seq: 2,
    })
    await initial.append({
      agent: 'coordinator',
      to: ['@doc-worker'],
      kind: 'brief',
      text: '@doc-worker read README',
    })
    await initial.append({
      agent: 'doc-worker',
      to: ['@coordinator'],
      kind: 'done',
      text: '@coordinator done reading README',
    })
    initial.close()

    const orchestrator = new SwarmOrchestrator({
      dir: boardDir,
      swarmId: 's-restart',
      workspaceRoot: rootDir,
      coordinatorCoalesceMs: 0,
      adapter: {
        createMember: () => ({ conversationId: 'stub' }),
        deliverTurn: () => undefined,
        prepareModelSwitch: () => ({ select: () => undefined, notify: () => undefined }),
        stopMember: () => undefined,
        currentModel: () => undefined,
        listModels: () => ({ models: [], defaultModel: 'mock' }),
      },
    })
    try {
      orchestrator.queueHostRestartRecoveryNotice()
      expect(orchestrator.board.member('doc-worker')?.status).toBe('stopped')
      expect(orchestrator.board.member('verifier')?.status).toBe('stopped')

      await orchestrator.board.append({
        agent: 'coordinator',
        to: ['@doc-worker'],
        kind: 'update',
        text: '[user] @doc-worker continue',
        skipSelfRead: true,
      })
      orchestrator.board.transitionMember('doc-worker', { type: 'wake' })
      await orchestrator.board.append({
        agent: 'doc-worker',
        to: ['@coordinator'],
        kind: 'update',
        text: '@coordinator resumed and ready',
      })
      orchestrator.board.transitionMember('doc-worker', {
        type: 'park',
        since: 4,
        mentionsOnly: true,
      })

      const preStep = orchestrator.onPreStep('coordinator', {
        step: 1,
        messages: [
          createUserMessage({
            content: [{ type: 'text', text: '[board] 2 messages' }],
            source: {
              kind: 'agy-swarm/board-wake',
              form: 'notice',
              summary: '2 updates',
              seqs: [3, 4],
            },
          }),
        ],
      })
      expect(preStep?.recoveryNoticeText).toContain('latest message is #4 (read up to #2)')
      expect(preStep?.recoveryNoticeText).toContain('Previously waiting (now stopped): @verifier.')
      expect(preStep?.recoveryNoticeText).not.toContain(
        'Previously waiting (now stopped): @doc-worker',
      )
      expect(preStep?.recoveryNoticeText).toContain('Still live and re-attached: @doc-worker.')
    } finally {
      orchestrator.close()
    }
  })
})
