import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { provideDsh03RuntimeProvider } from '@fixtures/dsh-runtime'
import { DshAgentAdapter } from '@host/adapter'
import { Board } from '@host/board'
import { fitUtf8JsonSlice, sliceSafeUtf16, WakeEngine } from '@host/wake'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-t02-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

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

function makeFakeDshHarness(workspaceRoot: string) {
  const ctx = new Context()
  provideDsh03RuntimeProvider(ctx)
  const followups: UserMessage[] = []
  const tools = new Map<string, ToolDefinition>()
  const session = {
    id: 'root-t02' as SessionId,
    header: buildSessionHeader('root-t02' as SessionId, { cwd: workspaceRoot, isSeeded: false }),
    inheritedEventCount: 0,
    readEvents: async () => [],
    snapshotEvents: () => [],
  } as unknown as Session
  const rootAgent = {
    id: 'root-t02' as SessionId,
    ctx,
    session,
    status: 'idle',
    model: {
      current: (): ModelSelection => ({ provider: 'mock', model: 'mock-fast' }),
      select: () => undefined,
    },
    followup: (msg: UserMessage) => {
      followups.push(msg)
    },
    steer: () => undefined,
    inject: () => undefined,
  } as unknown as Agent
  ctx.provide('tools')
  ctx.provide('systemPrompt')
  ctx.provide('agents')
  ctx.set('tools', {
    register: (def: ToolDefinition) => {
      tools.set(def.name, def)
      return () => tools.delete(def.name)
    },
    restrict: () => () => undefined,
  })
  ctx.set('systemPrompt', {
    getSectionOrder: () => 600,
    section: () => () => undefined,
  })
  ctx.set('agents', {
    get: (id: string) => (id === 'root-t02' ? rootAgent : undefined),
    list: () => [rootAgent],
  })
  return { ctx, rootAgent, followups, tools }
}

function bindRuntime(adapter: DshAgentAdapter, swarm: SwarmOrchestrator) {
  adapter.bindRuntime({
    channelsEnabled: swarm.channelsEnabled,
    resolveMember: (name) => swarm.board.member(name),
    assembleMemberPrompt: (target) => swarm.assembleMemberPrompt(target),
    recordLastTurnEnd: (name, end) => swarm.recordLastTurnEnd(name, end),
    onTurnStart: (name) => swarm.onTurnStart(name),
    onTurnEnd: (name, turn, aborted) => swarm.onTurnEnd(name, turn, aborted),
    onHandoff: (name, kind, id, detail) => swarm.wake.handleHandoff(name, kind, id, detail),
    onMentionsAdmitted: (name, seqs, inTurn, id) =>
      swarm.recordAdmittedMentions(name, seqs, inTurn, id),
    onTurnStopping: () => Promise.resolve(),
    onTurnError: (name, err) => swarm.handleTurnError(name, err),
    onTurnAborted: (name) => swarm.handleTurnAborted(name),
    executeTool: (name, tool, args) => swarm.executeTool(name, tool, args),
  })
}

function messageText(msg: UserMessage): string {
  return msg.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

describe('Ticket 02 wake bounds, omitted protection, handoff, and post receipts', () => {
  it('never splits a surrogate pair at the wake preview boundary', () => {
    expect(sliceSafeUtf16('a🌊b', 2)).toBe('a')
    expect(sliceSafeUtf16('a🌊b', 3)).toBe('a🌊')
  })

  it.each([
    [6, 'a'],
    [7, 'a🌊'],
    [8, 'a🌊'],
    [9, 'a🌊"'],
    [10, 'a🌊"x'],
  ] as const)(
    'fits the longest escaped preview in a JSON byte budget of %i',
    (budget, expected) => {
      const preview = fitUtf8JsonSlice('a🌊"x', budget)
      expect(preview).toBe(expected)
      expect(Buffer.byteLength(JSON.stringify(preview))).toBeLessThanOrEqual(budget)
    },
  )

  it.each(['read', 'pause', 'reopen', 'admission'])(
    'rechecks %s after asynchronous attachment and before DSH followup',
    async (change) => {
      const root = makeTempDir()
      const { ctx, rootAgent, followups } = makeFakeDshHarness(root)
      const adapter = new DshAgentAdapter(ctx, rootAgent)
      const swarm = new SwarmOrchestrator({
        dir: join(root, 'board'),
        swarmId: 'refresh',
        workspaceRoot: root,
        adapter,
      })
      const board = swarm.board
      bindRuntime(adapter, swarm)
      try {
        swarm.ensureCoordinator({
          model: 'mock-fast',
          conversationId: rootAgent.id,
          dshSessionId: rootAgent.id,
        })
        board.addMember({ name: 'lead', role: 'worker' })
        const original = adapter.deliverTurn.bind(adapter)
        let changed = false
        vi.spyOn(adapter, 'deliverTurn').mockImplementation((...args) => {
          queueMicrotask(() => {
            if (change === 'read')
              board.read('coordinator', { seqs: [2], acknowledgeMentions: 'tool' })
            if (change === 'pause')
              board.transitionMember('coordinator', { type: 'pause_quota', waitSince: 2 })
            if (change === 'reopen') {
              board.setFinished(true)
              board.setFinished(false)
              board.transitionMember('coordinator', { type: 'reopen' })
            }
            if (change === 'admission') swarm.recordAdmittedMentions('coordinator', [2])
            changed = true
          })
          return original(...args)
        })
        const context = { agent: 'lead', text: 'context', to: [] }
        const trigger = { agent: 'lead', text: '@coordinator request', to: ['@coordinator'] }
        await board.append(context)
        await board.append(trigger)
        await new Promise((resolve) => setImmediate(resolve))
        expect(changed).toBe(true)
        expect(followups).toEqual([])
        expect(board.member('coordinator')?.last_nudged_seq).toBe(0)
        expect(board.member('coordinator')?.status).toBe(
          change === 'reopen' ? 'working' : 'waiting',
        )
        expect(board.member('coordinator')?.paused).toBe(change === 'pause')
      } finally {
        adapter.dispose()
        swarm.close()
      }
    },
  )

  it('bounds 14,563 B single-post wake UserMessage to <= 1,300 B across ASCII, Chinese, and emoji via DshAgentAdapter', async () => {
    const cases = [
      { label: 'ascii', body: 'A'.repeat(14_563) },
      { label: 'chinese', body: '测'.repeat(Math.floor(14_563 / 3)) + 'a' },
      { label: 'emoji', body: '😀'.repeat(Math.floor(14_563 / 4)) + 'abc' },
    ] as const
    for (const c of cases) {
      const root = makeTempDir()
      const dir = join(root, 'board')
      const { ctx, rootAgent, followups } = makeFakeDshHarness(root)
      const adapter = new DshAgentAdapter(ctx, rootAgent)
      const swarm = new SwarmOrchestrator({
        dir,
        swarmId: `t02-${c.label}`,
        workspaceRoot: root,
        adapter,
      })
      bindRuntime(adapter, swarm)
      try {
        swarm.ensureCoordinator({
          model: 'mock-fast',
          conversationId: rootAgent.id,
          dshSessionId: rootAgent.id,
        })
        swarm.board.addMember({ name: 'alpha', role: 'worker', model: 'mock-fast' })
        swarm.board.transitionMember('coordinator', { type: 'park', since: 0, mentionsOnly: true })
        const posted = await swarm.board.append({
          agent: 'alpha',
          to: ['@coordinator'],
          text: `@coordinator ${c.body}`,
        })
        await vi.waitFor(() => expect(followups).toHaveLength(1))
        const userMessage = followups[0]!
        const serializedBytes = Buffer.byteLength(JSON.stringify(userMessage), 'utf8')
        const text = messageText(userMessage)
        const summary =
          userMessage.source.kind === 'agy-swarm/board-wake' ? userMessage.source.summary : ''
        process.stdout.write(
          `[T02 ${c.label}] rawPostBytes=${String(Buffer.byteLength(`@coordinator ${c.body}`, 'utf8'))}B noticeBytes=${String(Buffer.byteLength(text, 'utf8'))}B serializedUserMessage=${String(serializedBytes)}B\n`,
        )
        expect(serializedBytes).toBeLessThanOrEqual(1300)
        expect(hasLoneSurrogate(text)).toBe(false)
        expect(hasLoneSurrogate(summary)).toBe(false)
        expect(text).toContain(`seqs=[${String(posted.seq)}]`)
        expect(swarm.board.isOmittedNotice(posted.seq, 'coordinator')).toBe(true)

        const targeted = swarm.board.read('coordinator', {
          seqs: [posted.seq],
          acknowledgeMentions: 'tool',
        })
        expect(targeted.messages[0]?.text).toBe(`@coordinator ${c.body}`)
        expect(swarm.board.isOmittedNotice(posted.seq, 'coordinator')).toBe(false)
      } finally {
        adapter.dispose()
        swarm.close()
      }
    }
  })

  it('protects mention #6 omitted by aggregate budget on reply #7 while keeping short notices intact', async () => {
    const root = makeTempDir()
    const board = new Board({ dir: join(root, 'board'), swarmId: 't02-aggregate' })
    const wakes: Array<{ text: string; omittedSeqs?: readonly number[] }> = []
    const engine = new WakeEngine({
      board,
      onWake: (_member, delivery) => {
        wakes.push(delivery)
      },
    })
    try {
      board.addMember({ name: 'coordinator', role: 'coordinator', model: 'm' })
      board.addMember({ name: 'alpha', role: 'worker', model: 'm' })
      board.addMember({ name: 'beta', role: 'worker', model: 'm' })
      await board.append({ agent: 'coordinator', to: [], text: 'seed' })
      board.markRead('alpha', 1)
      board.transitionMember('alpha', { type: 'park', since: 1, mentionsOnly: true })
      for (let i = 2; i <= 5; i += 1) {
        await board.append({ agent: 'beta', to: [], text: 'x'.repeat(880) })
      }
      await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha urgent check #6' })
      await vi.waitFor(() => expect(wakes).toHaveLength(1))
      expect(wakes[0]?.omittedSeqs).toContain(6)
      expect(wakes[0]?.text).toContain('#6')

      await board.append({ agent: 'alpha', to: [], text: 'replied #7 before reading' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(board.member('alpha')?.last_read_seq).toBe(1)
      expect(board.isOmittedNotice(6, 'alpha')).toBe(true)
      expect(
        board.deliveryDetail(6).recipients.find((r) => r.recipient === 'alpha')?.read_status,
      ).toBe('unread')

      const blocked = engine.checkStop('alpha')
      expect(blocked.allow).toBe(false)
      if (!blocked.allow) expect(blocked.unread.map((m) => m.seq)).toEqual([6])

      const targeted = board.read('alpha', { seqs: [6], acknowledgeMentions: 'tool' })
      expect(targeted.messages.map((m) => m.seq)).toEqual([6])
      expect(board.member('alpha')?.last_read_seq).toBe(1)
      expect(engine.checkStop('alpha').allow).toBe(true)

      board.markRead('alpha', 7)
      board.transitionMember('alpha', { type: 'park', since: 7, mentionsOnly: true })
      await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha short ping' })
      await vi.waitFor(() => expect(wakes).toHaveLength(2))
      expect(wakes[1]?.omittedSeqs).toBeUndefined()
      expect(wakes[1]?.text).toContain('@alpha short ping')
      await board.append({ agent: 'alpha', to: [], text: 'reply after short notice' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(board.member('alpha')?.last_read_seq).toBe(9)
    } finally {
      engine.close()
      board.close()
    }
  })

  it('deduplicates queued #31 across checkStop, settlement, and turn_end while keeping unqueued #32 visible and recovering lost handoffs', async () => {
    const root = makeTempDir()
    const board = new Board({ dir: join(root, 'board'), swarmId: 't02-handoff' })
    const wakes: Array<{ deliveryId?: string; seqs: readonly number[]; text: string }> = []
    let turn = 1
    let failNext = false
    const engine = new WakeEngine({
      board,
      tracksHandoffAdmission: true,
      getCurrentTurn: () => turn,
      onWake: (_member, delivery) => {
        if (failNext) {
          failNext = false
          throw new Error('simulated enqueue failure')
        }
        wakes.push(delivery)
      },
    })
    try {
      board.addMember({ name: 'coordinator', role: 'coordinator', model: 'm' })
      board.addMember({ name: 'alpha', role: 'worker', model: 'm' })
      for (let i = 1; i <= 30; i += 1) {
        await board.append({ agent: 'coordinator', to: [], text: `msg ${String(i)}` })
      }
      board.markRead('alpha', 30)
      const park = engine.park('alpha', { since: 30, mentionsOnly: true })
      expect(park.parked).toBe(true)

      await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha task #31' })
      await vi.waitFor(() => expect(wakes).toHaveLength(1))
      const firstWake = wakes[0]!
      expect(firstWake.seqs).toEqual([31])
      expect(board.deliveryDetail(31).recipients[0]?.status).toBe('queued')

      expect(engine.checkStop('alpha').allow).toBe(true)
      const settled = await engine.settleAfterTurn('alpha')
      expect(settled.action).toBe('parked')
      expect(wakes).toHaveLength(1)

      await board.append({ agent: 'coordinator', to: [], text: 'ordinary #32 without mention' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      board.transitionMember('alpha', { type: 'resume_working' })
      const settledWith32 = await engine.settleAfterTurn('alpha')
      expect(settledWith32.action).toBe('parked')
      expect(wakes).toHaveLength(1)

      engine.handleHandoff('alpha', 'turn_end', undefined, 1)
      turn = 2
      engine.handleHandoff('alpha', 'discarded', firstWake.deliveryId!, true)
      await vi.waitFor(() => expect(wakes).toHaveLength(2))
      expect(wakes[1]?.seqs).toEqual([31, 32])

      engine.handleHandoff('alpha', 'claimed', wakes[1]!.deliveryId!, 2)
      engine.handleHandoff('alpha', 'turn_end', undefined, 2)
      await vi.waitFor(() => expect(wakes).toHaveLength(3))
      expect(wakes[2]?.seqs).toEqual([31, 32])
      expect(board.deliveryDetail(31).recipients[0]?.status).toBe('queued')

      engine.confirmHandoffAdmitted('alpha', wakes[2]?.deliveryId, [31, 32])
      expect(board.deliveryDetail(31).recipients[0]?.status).toBe('admitted')

      board.markRead('alpha', 32)
      board.transitionMember('alpha', { type: 'park', since: 32, mentionsOnly: true })
      failNext = true
      await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha post #33' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(board.deliveryDetail(33).recipients[0]?.status).toBe('failed')
    } finally {
      engine.close()
      board.close()
    }
  })

  it('preserves mentionsOnly=false across lost-handoff recovery for anything listeners', async () => {
    const root = makeTempDir()
    const board = new Board({ dir: join(root, 'board'), swarmId: 't02-narrator' })
    const wakes: Array<{ deliveryId?: string; seqs: readonly number[] }> = []
    const engine = new WakeEngine({
      board,
      tracksHandoffAdmission: true,
      getCurrentTurn: () => 1,
      onWake: (_member, delivery) => {
        wakes.push(delivery)
      },
    })
    try {
      board.addMember({ name: 'coordinator', role: 'coordinator', model: 'm' })
      board.addMember({ name: 'scribe', role: 'narrator', model: 'm' })
      engine.park('scribe', { since: 0, mentionsOnly: false })
      await board.append({ agent: 'coordinator', to: [], text: 'ordinary update without mention' })
      await vi.waitFor(() => expect(wakes).toHaveLength(1))
      engine.handleHandoff('scribe', 'discarded', wakes[0]!.deliveryId!, true)
      await vi.waitFor(() => expect(wakes).toHaveLength(2))
      expect(wakes[1]?.seqs).toEqual([1])
      expect(board.member('scribe')?.wake_mode).not.toBe('mentions')
    } finally {
      engine.close()
      board.close()
    }
  })

  it('clears omitted wake notice for anything-mode narrator when read_board returns a non-mention post so swarm_wait parks', async () => {
    const root = makeTempDir()
    const board = new Board({ dir: join(root, 'board'), swarmId: 't02-narrator-omitted' })
    const wakes: Array<{ seqs: readonly number[]; omittedSeqs?: readonly number[] }> = []
    const engine = new WakeEngine({
      board,
      onWake: (member, delivery) => {
        if (member.name === 'scribe') wakes.push(delivery)
      },
    })
    try {
      board.addMember({ name: 'coordinator', role: 'coordinator', model: 'm' })
      board.addMember({ name: 'worker-a', role: 'worker', model: 'm' })
      board.addMember({ name: 'scribe', role: 'narrator', model: 'm' })
      engine.park('scribe', { since: 0, mentionsOnly: false })

      const longPost = await board.append({
        agent: 'worker-a',
        to: ['@coordinator'],
        text: `@coordinator ${'详情内容'.repeat(400)}`,
      })
      await vi.waitFor(() => expect(wakes).toHaveLength(1))
      expect(wakes[0]?.omittedSeqs).toContain(longPost.seq)
      expect(board.isOmittedNotice(longPost.seq, 'scribe')).toBe(true)

      const page = board.read('scribe', {
        since: 0,
        limit: 200,
        acknowledgeMentions: 'tool',
      })
      expect(page.messages.map((m) => m.seq)).toEqual([longPost.seq])
      expect(board.isOmittedNotice(longPost.seq, 'scribe')).toBe(false)

      const parkAfterPage = engine.park('scribe', { since: longPost.seq, mentionsOnly: false })
      expect(parkAfterPage).toMatchObject({
        parked: true,
        since: longPost.seq,
        mentionsOnly: false,
      })

      const secondLong = await board.append({
        agent: 'coordinator',
        to: ['@worker-a'],
        text: `@worker-a ${'更新内容'.repeat(400)}`,
      })
      await vi.waitFor(() => expect(wakes).toHaveLength(2))
      expect(board.isOmittedNotice(secondLong.seq, 'scribe')).toBe(true)

      const targeted = board.read('scribe', {
        seqs: [secondLong.seq],
        acknowledgeMentions: 'tool',
      })
      expect(targeted.messages.map((m) => m.seq)).toEqual([secondLong.seq])
      expect(board.isOmittedNotice(secondLong.seq, 'scribe')).toBe(false)

      const parkAfterSeqs = engine.park('scribe', { since: secondLong.seq, mentionsOnly: false })
      expect(parkAfterSeqs).toMatchObject({
        parked: true,
        since: secondLong.seq,
        mentionsOnly: false,
      })
    } finally {
      engine.close()
      board.close()
    }
  })

  it('returns read_seq and non-empty delivery buckets on post_message and updates on request_id replay', async () => {
    const root = makeTempDir()
    const dir = join(root, 'board')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 't02-post',
      workspaceRoot: root,
      maxLiveWorkers: 6,
      adapter,
    })
    try {
      swarm.ensureCoordinator({ model: 'mock-fast' })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'a',
        workspace: 'inherit',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'paused',
        brief: 'p',
        workspace: 'inherit',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.transitionMember('paused', {
        type: 'hold',
        pause: {
          id: 'mp-1',
          session: 's-1',
          turn: 1,
          state: 'paused',
          brief: 'hold',
        },
      })
      swarm.board.transitionMember('alpha', { type: 'resume_working' })

      const posted = await swarm.executeTool('coordinator', 'post_message', {
        to: ['@alpha', '@paused'],
        text: '@alpha @paused hello',
        request_id: 'post-key-1',
      })
      expect(posted.read_seq).toBeTypeOf('number')
      expect(posted.queued).toEqual(['alpha'])
      expect(posted.suppressed).toEqual(['paused'])
      expect(posted.unresolved).toBeUndefined()

      swarm.board.recordDeliveryOutcome({
        seq: posted.seq,
        recipient: 'alpha',
        status: 'admitted',
        path: 'in_turn',
      })
      const replay = await swarm.executeTool('coordinator', 'post_message', {
        to: ['@alpha', '@paused'],
        text: '@alpha @paused hello',
        request_id: 'post-key-1',
      })
      expect(replay.duplicate).toBe(true)
      expect(replay.seq).toBe(posted.seq)
      expect(replay.queued).toBeUndefined()
      expect(replay.suppressed).toEqual(['paused'])
      expect(replay.unresolved).toBeUndefined()

      const plain = await swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: 'plain note',
      })
      expect(plain.queued).toBeUndefined()
      expect(plain.suppressed).toBeUndefined()
      expect(plain.unresolved).toBeUndefined()
    } finally {
      swarm.close()
    }
  })
})
