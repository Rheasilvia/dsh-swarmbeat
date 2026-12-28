import { mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { provideDsh03RuntimeProvider } from '@fixtures/dsh-runtime'
import { afterEach, describe, expect, it } from 'vitest'
import { DshAgentAdapter } from '@host/adapter'
import { SwarmOrchestrator } from '@host/swarm'
import type { TaskRecord, TaskSubmission, TaskThread, TaskVerdict } from '@shared'
import { ScriptedSwarmAdapter } from './scripted/adapter.ts'

const TRUNK_SHORT_GET_BYTES = 8_692
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn()
})

function makeTempDir(prefix = 'swarmbeat-pr1-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function messageText(msg: UserMessage): string {
  return msg.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

interface EventBus {
  readonly listeners: Map<string, Array<(...args: unknown[]) => unknown>>
  emit: (name: string, ...args: unknown[]) => unknown[]
}

function makeEventBus(): EventBus {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  return {
    listeners,
    emit(name: string, ...args: unknown[]) {
      return (listeners.get(name) ?? []).map((fn) => fn(...args))
    },
  }
}

function makeDshHarness(workspaceRoot: string) {
  const ctx = new Context()
  provideDsh03RuntimeProvider(ctx)
  const followups: UserMessage[] = []
  const steers: UserMessage[] = []
  const tools = new Map<string, ToolDefinition>()
  const bus = makeEventBus()
  const session = {
    id: 'root-pr1' as SessionId,
    header: buildSessionHeader('root-pr1' as SessionId, { cwd: workspaceRoot, isSeeded: false }),
    inheritedEventCount: 0,
    readEvents: async () => [],
    snapshotEvents: () => [],
  } as unknown as Session
  const mutableAgent = {
    id: 'root-pr1' as SessionId,
    ctx: {
      on: (name: string, fn: (...args: unknown[]) => unknown) => {
        const list = bus.listeners.get(name) ?? []
        list.push(fn)
        bus.listeners.set(name, list)
        return () => {
          const idx = list.indexOf(fn)
          if (idx >= 0) list.splice(idx, 1)
        }
      },
      tools: {
        register: (def: ToolDefinition) => {
          tools.set(def.name, def)
          return () => tools.delete(def.name)
        },
        restrict: () => () => undefined,
      },
      systemPrompt: {
        getSectionOrder: () => 600,
        section: () => () => undefined,
      },
    },
    session,
    status: 'idle' as 'idle' | 'running',
    model: {
      current: (): ModelSelection => ({ provider: 'mock', model: 'mock-fast' }),
      select: () => undefined,
    },
    followup: (msg: UserMessage) => {
      followups.push(msg)
    },
    steer: (msg: UserMessage) => {
      steers.push(msg)
    },
    inject: () => undefined,
  }
  const rootAgent = mutableAgent as unknown as Agent
  ctx.provide('tools')
  ctx.provide('systemPrompt')
  ctx.provide('agents')
  ctx.set('tools', mutableAgent.ctx.tools)
  ctx.set('systemPrompt', mutableAgent.ctx.systemPrompt)
  ctx.set('agents', {
    get: (id: string) => (id === 'root-pr1' ? rootAgent : undefined),
    list: () => [rootAgent],
  })
  return { ctx, rootAgent, mutableAgent, session, bus, followups, steers, tools }
}

function bindSwarmToAdapter(adapter: DshAgentAdapter, swarm: SwarmOrchestrator): void {
  adapter.bindRuntime({
    channelsEnabled: swarm.channelsEnabled,
    resolveMember: (name) => swarm.board.member(name),
    assembleMemberPrompt: (target) => swarm.assembleMemberPrompt(target),
    recordLastTurnEnd: (name, end) => swarm.recordLastTurnEnd(name, end),
    onTurnStart: (name) => swarm.onTurnStart(name),
    onTurnEnd: (name, turn, aborted) => swarm.onTurnEnd(name, turn, aborted),
    onHandoff: (name, kind, deliveryId, detail) =>
      swarm.wake.handleHandoff(name, kind, deliveryId, detail),
    onMentionsAdmitted: (name, seqs, inTurn, deliveryId) =>
      swarm.recordAdmittedMentions(name, seqs, inTurn, deliveryId),
    onPreStep: (name, context) => swarm.onPreStep(name, context),
    onTurnStopping: (name, onBlocked) => {
      const guard = swarm.checkStop(name)
      if (!guard.allow) {
        onBlocked(guard.note, guard.reason)
        return Promise.resolve()
      }
      return swarm.settleAfterTurn(name).then(() => undefined)
    },
    onTurnError: (name, err) => swarm.handleTurnError(name, err),
    onTurnAborted: (name) => swarm.handleTurnAborted(name),
    isFinished: () => swarm.board.finished,
    executeTool: (name, tool, args) => swarm.executeTool(name, tool, args),
  })
}

interface TaskOutcome {
  readonly ok: true
  readonly task?: TaskRecord
  readonly tasks?: readonly TaskRecord[]
  readonly thread?: TaskThread
  readonly threads?: readonly TaskThread[]
  readonly submission?: TaskSubmission
  readonly verdict?: TaskVerdict
  readonly submissions?: readonly TaskSubmission[]
  readonly verdicts?: readonly TaskVerdict[]
  readonly brief_seq?: number
}

describe('PR-1 integrated lifecycle verification', () => {
  it('1. creates tasks via flat and legacy inputs, returns bounded get evidence, and supports full/filtered list', async () => {
    const root = makeTempDir()
    const dir = join(root, 'board')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 'pr1-tasks',
      workspaceRoot: root,
      maxLiveWorkers: 8,
      adapter,
    })
    cleanups.push(() => swarm.close())
    swarm.ensureCoordinator({ model: 'mock-fast' })
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'builder',
      role: 'worker',
      workspace: 'inherit',
      brief: 'Implement tasks',
    })
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'checker',
      role: 'verifier',
      workspace: 'inherit',
      brief: 'Review tasks',
    })
    swarm.onTurnStart('coordinator')
    swarm.board.updateMemberMetadata('checker', { confinement: 'verified' })

    const th1 = (await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'create_thread',
      title: 'Core work',
    })) as TaskOutcome
    const t1Created = (await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'create',
      thread_id: th1.thread!.id,
      title: 'Short fixture task',
      acceptance: 'Passes tests',
      review_policy: 'independent',
      owner: 'builder',
    })) as TaskOutcome
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'assign_reviewer',
      payload: JSON.stringify({ task_id: t1Created.task!.id, reviewer: 'checker' }),
    })

    for (let i = 2; i <= 8; i += 1) {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create',
        payload: JSON.stringify({
          id: `t-${String(i)}`,
          thread_id: th1.thread!.id,
          title: `Sibling ${String(i)}`,
          owner: 'builder',
        }),
      })
    }

    const post1 = await swarm.executeTool('builder', 'post_message', {
      to: ['@checker'],
      text: 'Initial attempt ready for @checker',
    })
    const t1Rev1 = swarm.board.tasks.getTask(t1Created.task!.id)!
    const sub1 = (await swarm.executeTool('builder', 'swarm', {
      action: 'task',
      task_op: 'submit',
      task_id: t1Rev1.id,
      expected_revision: t1Rev1.revision,
      payload: JSON.stringify({
        evidence: [{ seq: post1.seq, label: 'attempt-1' }],
      }),
    })) as TaskOutcome
    const t1AfterSub1 = swarm.board.tasks.getTask(t1Rev1.id)!
    await swarm.executeTool('checker', 'swarm', {
      action: 'task',
      task_op: 'verdict',
      task_id: t1AfterSub1.id,
      submission_id: sub1.submission!.id,
      decision: 'returned',
      expected_revision: t1AfterSub1.revision,
      payload: JSON.stringify({
        assignment_version: t1AfterSub1.assignment_version,
        reason: 'Missing boundary case',
      }),
    })

    const post2 = await swarm.executeTool('builder', 'post_message', {
      to: ['@checker'],
      text: 'Resubmitted attempt for @checker',
    })
    const t1AfterReturn = swarm.board.tasks.getTask(t1Rev1.id)!
    const sub2 = (await swarm.executeTool('builder', 'swarm', {
      action: 'task',
      task_op: 'submit',
      task_id: t1AfterReturn.id,
      expected_revision: t1AfterReturn.revision,
      payload: JSON.stringify({
        evidence: [{ seq: post2.seq, label: 'attempt-2' }],
      }),
    })) as TaskOutcome

    const getRes = (await swarm.executeTool('checker', 'swarm', {
      action: 'task',
      task_op: 'get',
      task_id: t1Rev1.id,
    })) as TaskOutcome
    expect(getRes.tasks).toBeUndefined()
    expect(getRes.threads).toBeUndefined()
    expect('assign_requests' in getRes).toBe(false)
    expect(getRes.submissions?.map((s) => s.id).sort()).toEqual(
      [sub1.submission!.id, sub2.submission!.id].sort(),
    )
    expect(getRes.verdicts).toHaveLength(1)
    expect(getRes.verdicts?.[0]?.decision).toBe('returned')

    const getBytes = Buffer.byteLength(JSON.stringify(getRes), 'utf8')
    expect(getBytes).toBeLessThan(1_500)
    expect(getBytes).toBeLessThanOrEqual(TRUNK_SHORT_GET_BYTES * 0.25)

    const accepted = (await swarm.executeTool('checker', 'swarm', {
      action: 'task',
      task_op: 'verdict',
      task_id: getRes.task!.id,
      submission_id: getRes.task!.active_submission_id!,
      decision: 'accepted',
      expected_revision: getRes.task!.revision,
      payload: JSON.stringify({
        assignment_version: getRes.task!.assignment_version,
        reason: 'Verified both submissions',
      }),
    })) as TaskOutcome
    expect(accepted.verdict?.decision).toBe('accepted')

    const fullList = (await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'list',
    })) as TaskOutcome
    expect(fullList.tasks).toHaveLength(8)
    expect('assign_requests' in fullList).toBe(false)

    const filteredList = (await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'list',
      thread_id: th1.thread!.id,
      state: 'done',
      owner: 'builder',
    })) as TaskOutcome
    expect(filteredList.tasks?.map((t) => t.id)).toEqual([t1Rev1.id])
  })

  it('2. bounds #13 single-post wake <= 1,300 B, protects omitted #6 across author reply #7, and returns delivery buckets', async () => {
    const cases = [
      { label: 'ascii', body: 'X'.repeat(14_563) },
      { label: 'chinese', body: '字'.repeat(Math.floor(14_563 / 3)) + 'a' },
      { label: 'emoji', body: '🚀'.repeat(Math.floor(14_563 / 4)) + 'abc' },
    ] as const
    for (const c of cases) {
      const root = makeTempDir()
      const dir = join(root, 'board')
      const { ctx, rootAgent, followups } = makeDshHarness(root)
      const adapter = new DshAgentAdapter(ctx, rootAgent)
      const swarm = new SwarmOrchestrator({
        dir,
        swarmId: `pr1-wake-${c.label}`,
        workspaceRoot: root,
        adapter,
      })
      cleanups.push(() => swarm.close())
      bindSwarmToAdapter(adapter, swarm)
      swarm.ensureCoordinator({ model: 'mock-fast' })
      swarm.board.addMember({ name: 'worker-a', role: 'worker' })
      swarm.board.transitionMember('coordinator', { type: 'unlock_board_tools' })
      for (let i = 1; i <= 12; i += 1) {
        await swarm.board.append({ agent: 'worker-a', to: [], text: `prep ${String(i)}` })
      }
      swarm.board.markRead('coordinator', 12)
      swarm.board.transitionMember('coordinator', { type: 'park', since: 12, mentionsOnly: true })
      const posted = await swarm.executeTool('worker-a', 'post_message', {
        to: ['@coordinator'],
        text: `@coordinator ${c.body}`,
      })
      expect(posted.seq).toBe(13)
      await new Promise((r) => setTimeout(r, 20))
      expect(followups).toHaveLength(1)
      const msg = followups[0]!
      const wireBytes = Buffer.byteLength(JSON.stringify(msg), 'utf8')
      expect(wireBytes).toBeLessThanOrEqual(1_300)
      expect(hasLoneSurrogate(messageText(msg))).toBe(false)
      expect(messageText(msg)).toContain('read_board with seqs=[13]')

      const exactRead = await swarm.executeTool('coordinator', 'read_board', { seqs: [13] })
      expect(exactRead.ok).toBe(true)
      if ('messages' in exactRead) {
        expect(exactRead.messages[0]?.text).toBe(`@coordinator ${c.body}`)
      }
    }

    const root = makeTempDir()
    const dir = join(root, 'board-omit')
    const { ctx, rootAgent } = makeDshHarness(root)
    const adapter = new DshAgentAdapter(ctx, rootAgent)
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 'pr1-omit',
      workspaceRoot: root,
      adapter,
    })
    cleanups.push(() => swarm.close())
    bindSwarmToAdapter(adapter, swarm)
    swarm.ensureCoordinator({ model: 'mock-fast' })
    swarm.board.addMember({
      name: 'sender',
      role: 'worker',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
    })
    swarm.board.addMember({ name: 'paused-w', role: 'worker' })
    swarm.board.transitionMember('coordinator', { type: 'unlock_board_tools' })
    swarm.board.transitionMember('paused-w', {
      type: 'retire',
      retiredAt: new Date().toISOString(),
      retiredSeq: 0,
    })
    await swarm.board.append({ agent: 'sender', to: [], text: 'seed #1' })
    swarm.board.markRead('coordinator', 1)
    swarm.board.transitionMember('coordinator', { type: 'park', since: 1, mentionsOnly: true })
    for (let i = 2; i <= 5; i += 1) {
      await swarm.board.append({
        agent: 'sender',
        to: ['@coordinator'],
        text: `@coordinator ${String(i)}-${'m'.repeat(878)}`,
      })
    }
    const text = '@coordinator @paused-w @ghost sixth important note'
    await expect(
      swarm.executeTool('sender', 'post_message', {
        to: ['@coordinator', '@paused-w', '@ghost'],
        text,
      }),
    ).rejects.toThrow(/unknown recipient.*@ghost/i)
    expect(swarm.board.head).toBe(5)
    const post6 = await swarm.executeTool('sender', 'post_message', {
      to: ['@coordinator', '@paused-w'],
      text,
    })
    expect(post6.seq).toBe(6)
    expect(post6.suppressed).toContain('paused-w')
    expect(post6.unresolved).toBeUndefined()
    expect(swarm.board.deliveryDetail(6).unresolved).toEqual([])
    await new Promise((r) => setTimeout(r, 20))
    expect(post6.read_seq).toBe(6)
    const post7 = await swarm.executeTool('coordinator', 'post_message', {
      to: ['@sender'],
      text: '@sender ack before reading',
    })
    expect(post7.seq).toBe(7)
    expect(post7.read_seq).toBe(1)
    expect(swarm.board.member('coordinator')!.last_read_seq).toBe(1)
    expect(
      swarm.board.isUnread(6, 'coordinator', swarm.board.member('coordinator')!.last_read_seq),
    ).toBe(true)

    const detail6 = swarm.board.deliveryDetail(6)
    expect(detail6.recipients.find((r) => r.recipient === 'coordinator')?.read_status).toBe(
      'unread',
    )
    await swarm.executeTool('coordinator', 'read_board', { seqs: [6] })
    expect(
      swarm.board.isUnread(6, 'coordinator', swarm.board.member('coordinator')!.last_read_seq),
    ).toBe(false)
    expect(
      swarm.board.deliveryDetail(6).recipients.find((r) => r.recipient === 'coordinator')
        ?.read_status,
    ).toBe('read')
  })

  it('3. deduplicates #31 across swarm_wait shutdown boundary and recovers failed/discarded/aborted handoffs', async () => {
    const root = makeTempDir()
    const dir = join(root, 'board')
    const { ctx, rootAgent, mutableAgent, session, bus, followups, steers } = makeDshHarness(root)
    const adapter = new DshAgentAdapter(ctx, rootAgent)
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 'pr1-handoff',
      workspaceRoot: root,
      adapter,
    })
    cleanups.push(() => swarm.close())
    bindSwarmToAdapter(adapter, swarm)
    swarm.ensureCoordinator({ model: 'mock-fast' })
    swarm.board.addMember({ name: 'peer', role: 'worker' })
    swarm.board.transitionMember('coordinator', { type: 'unlock_board_tools' })
    for (let i = 1; i <= 30; i += 1) {
      await swarm.board.append({ agent: 'peer', to: [], text: `msg ${String(i)}` })
    }
    swarm.board.markRead('coordinator', 30)
    mutableAgent.status = 'running'
    bus.emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
    const waitRes = await swarm.executeTool('coordinator', 'swarm_wait', {
      since: 30,
      mentions_only: true,
    })
    expect(waitRes.parked).toBe(true)

    const p31 = await swarm.executeTool('peer', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator #31 critical boundary update',
    })
    expect(p31.seq).toBe(31)
    await new Promise((r) => setTimeout(r, 20))
    expect(followups).toHaveLength(1)
    expect(followups[0]!.source.kind).toBe('agy-swarm/board-wake')
    const wake31 = followups[0]!
    const deliveryId31 =
      wake31.source.kind === 'agy-swarm/board-wake' ? wake31.source.deliveryId : undefined
    expect(deliveryId31).toBeTruthy()
    expect(messageText(wake31)).toContain('#31')

    const stopSignal = new AbortController().signal
    await Promise.all(
      bus.emit('agent/turn-stopping', { agent: rootAgent, turn: 1, signal: stopSignal }),
    )
    expect(steers).toHaveLength(0)

    await swarm.wake.settleAfterTurn('coordinator')
    expect(followups).toHaveLength(1)

    bus.emit('session/event', session, {
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'stop' } },
    })
    bus.emit('agent/inbox/claimed', { message: wake31, turn: 2 })
    bus.emit('session/event', session, { type: 'turn/start', data: { turn: 2 } })
    bus.emit('session/event', session, {
      type: 'user/message',
      data: { id: wake31.id, source: wake31.source, content: wake31.content },
    })
    expect(
      swarm.board.deliveryDetail(31).recipients.find((r) => r.recipient === 'coordinator')?.status,
    ).toBe('admitted')

    swarm.board.markRead('coordinator', 31)
    await swarm.executeTool('coordinator', 'swarm_wait', { since: 31, mentions_only: true })
    const p32 = await swarm.board.append({ agent: 'peer', to: [], text: 'ordinary neighbor #32' })
    const p33 = await swarm.executeTool('peer', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator addressed neighbor #33',
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(followups).toHaveLength(2)
    const wake33 = followups[1]!
    expect(messageText(wake33)).toContain('#32')
    expect(messageText(wake33)).toContain('#33')

    mutableAgent.status = 'idle'
    bus.emit('agent/inbox/discarded', { message: wake33 })
    await new Promise((r) => setTimeout(r, 20))
    expect(followups).toHaveLength(3)
    expect(messageText(followups[2]!)).toContain('#33')
    expect(p32.seq).toBe(32)
    expect(p33.seq).toBe(33)

    const wakeRetry = followups[2]!
    bus.emit('agent/inbox/claimed', { message: wakeRetry, turn: 3 })
    bus.emit('session/event', session, {
      type: 'turn/end',
      data: { turn: 3, reason: { kind: 'aborted' } },
    })
    expect(
      swarm.board.deliveryDetail(33).recipients.find((r) => r.recipient === 'coordinator')?.status,
    ).toBe('failed')
    expect(
      swarm.board.deliveryDetail(33).recipients.find((r) => r.recipient === 'coordinator')?.reason,
    ).toBe('turn_aborted')
  })

  it('4. keeps Stage approval across same-file republish and invalidates once across restart on edit or same-byte replace', async () => {
    const setup = () => {
      const ws = makeTempDir('swarmbeat-pr1-stage-')
      const dir = join(ws, 'board')
      const mount = () => {
        const adapter = new ScriptedSwarmAdapter({
          swarmDir: dir,
          workspaceRoot: ws,
          models: ['mock-fast'],
        })
        const swarm = new SwarmOrchestrator({
          dir,
          swarmId: 'pr1-stage',
          workspaceRoot: ws,
          adapter,
        })
        cleanups.push(() => swarm.close())
        swarm.ensureCoordinator({ model: 'mock-fast' })
        return swarm
      }
      const seed = async (swarm: SwarmOrchestrator) => {
        const th = (await swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'create_thread',
          title: 'Stage thread',
        })) as TaskOutcome
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'author',
          role: 'worker',
          workspace: 'inherit',
          brief: 'Build',
        })
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'verifier',
          role: 'verifier',
          workspace: 'inherit',
          brief: 'Verify',
        })
        swarm.onTurnStart('coordinator')
        swarm.board.updateMemberMetadata('verifier', { confinement: 'verified' })
        const created = (await swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'create',
          thread_id: th.thread!.id,
          title: 'Report',
          review_policy: 'independent',
          owner: 'author',
        })) as TaskOutcome
        const tid = created.task!.id
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'assign_reviewer',
          task_id: tid,
          reviewer_id: 'verifier',
        })
        writeFileSync(join(ws, 'report.html'), '<h1>stable</h1>', 'utf8')
        const staged = await swarm.executeTool('author', 'stage_artifact', {
          path: 'report.html',
          title: 'Report',
        })
        const t1 = swarm.board.tasks.getTask(tid)!
        const sub = (await swarm.executeTool('author', 'swarm', {
          action: 'task',
          task_op: 'submit',
          task_id: tid,
          expected_revision: t1.revision,
          payload: JSON.stringify({
            evidence: [{ artifact_id: staged.artifactId, revision: staged.revision }],
          }),
        })) as TaskOutcome
        const t1Sub = swarm.board.tasks.getTask(tid)!
        await swarm.executeTool('verifier', 'swarm', {
          action: 'task',
          task_op: 'verdict',
          task_id: tid,
          submission_id: sub.submission!.id,
          expected_revision: t1Sub.revision,
          decision: 'accepted',
          payload: JSON.stringify({
            assignment_version: t1Sub.assignment_version,
            reason: 'Looks good',
          }),
        })
        return staged
      }
      return { ws, mount, seed }
    }

    const sameFile = setup()
    const s1 = sameFile.mount()
    const art1 = await sameFile.seed(s1)
    const repeat = await s1.executeTool('author', 'stage_artifact', { path: 'report.html' })
    expect(repeat.unchanged).toBe(true)
    expect(repeat.revision).toBe(art1.revision)
    const closed = await s1.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] Complete',
      request_id: 'close-same',
    })
    expect(closed.ok).toBe(true)
    expect(s1.board.finished).toBe(true)

    const editCase = setup()
    const e1 = editCase.mount()
    await editCase.seed(e1)
    e1.close()
    writeFileSync(join(editCase.ws, 'report.html'), '<h1>edited</h1>', 'utf8')
    const e2 = editCase.mount()
    await expect(
      e2.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] Should fail',
        request_id: 'close-edit',
      }),
    ).rejects.toThrow()
    expect(e2.board.finished).toBe(false)
    const repubEdit = await e2.executeTool('author', 'stage_artifact', { path: 'report.html' })
    expect(repubEdit.unchanged).toBeUndefined()
    expect(
      e2.board.events.all().filter((e) => e.type === 'task_acceptance_invalidated'),
    ).toHaveLength(1)

    const replaceCase = setup()
    const r1 = replaceCase.mount()
    await replaceCase.seed(r1)
    r1.close()
    const raw = readFileSync(join(replaceCase.ws, 'report.html'), 'utf8')
    const tmp = join(replaceCase.ws, 'report.html.tmp')
    writeFileSync(tmp, raw, 'utf8')
    unlinkSync(join(replaceCase.ws, 'report.html'))
    renameSync(tmp, join(replaceCase.ws, 'report.html'))
    const r2 = replaceCase.mount()
    await expect(
      r2.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] Should fail after replace',
        request_id: 'close-replace',
      }),
    ).rejects.toThrow()
    expect(r2.board.finished).toBe(false)
    const repubReplace = await r2.executeTool('author', 'stage_artifact', { path: 'report.html' })
    expect(repubReplace.unchanged).toBeUndefined()
    expect(
      r2.board.events.all().filter((e) => e.type === 'task_acceptance_invalidated'),
    ).toHaveLength(1)
  })
})
