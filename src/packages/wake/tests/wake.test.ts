import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBoard, type Board } from '#board'
import { describeWakeEngine, WakeEngine, type WakeDelivery } from '#wake'

const createdDirs: string[] = []

function tick(ms = 25): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function setupWake(
  names: readonly string[] = ['alpha'],
  options?: { readonly coordinatorCoalesceMs?: number },
): Promise<{
  readonly board: Board
  readonly engine: WakeEngine
  readonly woke: Array<{ readonly name: string; readonly delivery: WakeDelivery }>
  readonly warnings: string[]
}> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-wake-'))
  createdDirs.push(dir)
  const board = await createBoard({ dir, swarmId: 'wake', workspaceRoot: dir })
  board.addMember({
    name: 'coordinator',
    role: 'coordinator',
    conversation_id: 'c0',
    status: 'waiting',
    wake_mode: 'mentions',
  })
  for (const name of names) {
    board.addMember({
      name,
      role: name.startsWith('narrator')
        ? 'narrator'
        : name.startsWith('monitor')
          ? 'monitor'
          : 'worker',
      conversation_id: `c-${name}`,
      status: 'waiting',
      wake_mode: 'mentions',
      wait_since: 0,
      last_read_seq: 0,
      channels: [],
    })
  }
  const woke: Array<{ readonly name: string; readonly delivery: WakeDelivery }> = []
  const warnings: string[] = []
  const engine = new WakeEngine({
    board,
    swarmId: 'wake',
    ...(options?.coordinatorCoalesceMs !== undefined
      ? { coordinatorCoalesceMs: options.coordinatorCoalesceMs }
      : {}),
    logger: {
      warn: (message: string) => warnings.push(message),
      error: () => {},
    },
    onWake: async (member, delivery) => {
      woke.push({ name: member.name, delivery })
    },
  })
  return { board, engine, woke, warnings }
}

afterEach(() => {
  for (const dir of createdDirs.splice(0, createdDirs.length)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('wake package', () => {
  it('describes park guard and wakeup signals', () => {
    expect(describeWakeEngine()).toEqual({
      signals: ['@name', '@group', '@all', '@#channel'],
      parkGuardEnabled: true,
      selfWakeSuppressed: true,
    })
  })

  it('wakes parked worker on @name and delivers every visible post since last_read_seq', async () => {
    const { board, engine, woke } = await setupWake()
    const parked = engine.park('alpha', { since: 0, mentionsOnly: true })
    expect(parked.parked).toBe(true)
    await board.append({ agent: 'coordinator', text: 'general note' })
    await board.append({ agent: 'coordinator', text: '@alpha take the parser slice' })
    await tick()
    expect(woke).toHaveLength(1)
    expect(woke[0]?.name).toBe('alpha')
    expect(woke[0]?.delivery.messages.map((m) => m.seq)).toEqual([1, 2])
    expect(woke[0]?.delivery.text).toMatch(/2 messages from coordinator/)
    engine.close()
    board.close()
  })

  it('ignores unaddressed posts when mentions_only:true and wakes when mentions_only:false', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'beta'])
    engine.park('alpha', { since: 0, mentionsOnly: true })
    engine.park('beta', { since: 0, mentionsOnly: false })
    await board.append({ agent: 'coordinator', text: 'general note' })
    await tick()
    expect(woke.map((entry) => entry.name)).toEqual(['beta'])
    expect(woke[0]?.delivery.reason).toBe('anything')
    engine.close()
    board.close()
  })

  it('supports @#channel waking subscribers and seesAllChannels roles under mentions_only:true', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'beta', 'narrator', 'monitor'])
    await board.createChannel({ name: 'parser', topic: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })
    engine.park('coordinator', { since: 0, mentionsOnly: true })
    engine.park('alpha', { since: 0, mentionsOnly: true })
    engine.park('beta', { since: 0, mentionsOnly: true })
    engine.park('narrator', { since: 0, mentionsOnly: true })
    engine.park('monitor', { since: 0, mentionsOnly: true })

    await board.append({ agent: 'alpha', text: '@#parser schema ready', channel: 'parser' })
    await tick()
    expect(woke.map((entry) => entry.name).sort()).toEqual(['coordinator', 'monitor', 'narrator'])

    await board.append({ agent: 'coordinator', text: '@#parser ack' })
    await tick()
    expect(woke.some((entry) => entry.name === 'alpha')).toBe(true)
    expect(woke.some((entry) => entry.name === 'beta')).toBe(false)
    engine.close()
    board.close()
  })

  it('blocks stale since on park when unread mentions exist in (last_read_seq, since]', async () => {
    const { board, engine } = await setupWake()
    board.transitionMember('alpha', { type: 'resume_working' })
    await board.append({ agent: 'coordinator', text: '@alpha unread mention' })
    const blocked = engine.park('alpha', { since: 1, mentionsOnly: true })
    expect(blocked.parked).toBe(false)
    if (!blocked.parked && blocked.blocked) {
      expect(blocked.blocked).toBe(true)
      expect(blocked.messages.map((m) => m.seq)).toEqual([1])
      expect(blocked.note).toMatch(/Unread #1/)
    }
    engine.close()
    board.close()
  })

  it('formats (#a–#b) en-dash, preserves unaddressed posts, and suppresses self-wakes', async () => {
    const { board, engine, woke } = await setupWake()
    await board.append({ agent: 'coordinator', text: 'first read post' })
    board.read('alpha', { since: 0 })
    await board.append({ agent: 'coordinator', text: 'unaddressed while working' })
    const parked = engine.park('alpha', { since: 2, mentionsOnly: true })
    expect(parked.parked).toBe(true)
    await board.append({ agent: 'coordinator', text: '@alpha please check' })
    await tick()
    expect(woke).toHaveLength(1)
    expect(woke[0]?.delivery.messages.map((m) => m.seq)).toEqual([2, 3])
    expect(woke[0]?.delivery.text).toMatch(/\(#2\u2013#3\)/)
    expect(board.member('alpha')?.last_nudged_seq).toBe(3)

    engine.park('alpha', { since: 3, mentionsOnly: false })
    await board.append({ agent: 'alpha', text: '@alpha note to self' })
    await tick()
    expect(woke).toHaveLength(1)
    expect(board.member('alpha')?.last_read_seq).toBe(4)
    engine.close()
    board.close()
  })

  it('logs missed-doorbell diagnostic and enforces checkStop park guard', async () => {
    const { board, engine, woke, warnings } = await setupWake()
    board.transitionMember('alpha', { type: 'park', since: 5, mentionsOnly: true })
    await board.append({ agent: 'coordinator', text: '@alpha missed signal' })
    await tick()
    expect(woke).toHaveLength(0)
    expect(warnings.some((line) => line.includes('rings no doorbell'))).toBe(true)

    board.transitionMember('alpha', { type: 'resume_working' })
    const guard = engine.checkStop('alpha')
    expect(guard.allow).toBe(false)
    expect(board.member('alpha')?.last_park_blocked_seq).toBe(1)

    const settled = await engine.settleAfterTurn('alpha')
    expect(settled.action).toBe('woke')
    if (settled.action === 'woke') {
      expect(settled.blocked).toBe(true)
    }
    expect(woke).toHaveLength(1)
    engine.close()
    board.close()
  })

  it('ignores [quota] notices for paused members and resumes when board moves', async () => {
    const { board, engine, woke } = await setupWake()
    board.transitionMember('coordinator', { type: 'resume_working' })
    board.transitionMember('alpha', { type: 'pause_quota', waitSince: 0 })
    expect(board.member('alpha')?.phase).toBe('paused')
    await board.postSystem('@coordinator [quota] alpha exhausted quota')
    await tick()
    expect(woke).toHaveLength(0)

    await board.postSystem('Model switched: @alpha -> backup')
    await tick()
    expect(woke).toHaveLength(1)
    expect(woke[0]?.name).toBe('alpha')
    expect(woke[0]?.delivery.reason).toBe('board_moved')
    engine.close()
    board.close()
  })

  it('never wakes on channel control records', async () => {
    const { board, engine, woke } = await setupWake()
    engine.park('alpha', { since: 0, mentionsOnly: false })
    await board.createChannel({ name: 'parser', topic: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })
    await tick()
    expect(woke).toHaveLength(0)
    engine.close()
    board.close()
  })

  it('coalesces rapid coordinator wakes while keeping worker wakes immediate and cancelling safely on close/finish', async () => {
    const { board, engine, woke } = await setupWake(['art', 'ai', 'core'], {
      coordinatorCoalesceMs: 45,
    })
    board.transitionMember('coordinator', { type: 'park', since: 0, mentionsOnly: true })

    await board.append({ agent: 'art', text: '@coordinator first update' })
    await board.append({ agent: 'ai', text: '@coordinator second update' })
    await board.append({ agent: 'core', text: '@coordinator third update' })
    expect(woke).toHaveLength(0)

    await board.append({ agent: 'art', text: '@ai quick peer ping' })
    await tick(10)
    expect(woke.filter((entry) => entry.name === 'ai')).toHaveLength(1)
    expect(woke.filter((entry) => entry.name === 'coordinator')).toHaveLength(0)

    await tick(60)
    const coordWakes = woke.filter((entry) => entry.name === 'coordinator')
    expect(coordWakes).toHaveLength(1)
    expect(coordWakes[0]?.delivery.seqs).toEqual([1, 2, 3, 4])
    expect(coordWakes[0]?.delivery.triggerSeq).toBe(3)

    board.transitionMember('coordinator', { type: 'park', since: 4, mentionsOnly: true })
    await board.append({ agent: 'art', text: '@coordinator before close' })
    engine.close()
    await tick(60)
    expect(woke.filter((entry) => entry.name === 'coordinator')).toHaveLength(1)
    board.close()

    const finishedCase = await setupWake(['worker'], { coordinatorCoalesceMs: 35 })
    finishedCase.board.transitionMember('coordinator', {
      type: 'park',
      since: 0,
      mentionsOnly: true,
    })
    await finishedCase.board.append({ agent: 'worker', text: '@coordinator right before finish' })
    finishedCase.board.setFinished(true)
    await tick(55)
    expect(finishedCase.woke).toHaveLength(0)
    finishedCase.engine.close()
    finishedCase.board.close()
  })

  it('keeps member phase synchronized on park/wake/settle and wakes name-detected narrator after finish', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'narrator'])
    expect(board.member('alpha')?.phase).toBe('starting')

    engine.park('alpha', { since: 0, mentionsOnly: true })
    expect(board.member('alpha')?.phase).toBe('waiting')

    await board.append({ agent: 'coordinator', text: '@alpha start work' })
    await tick()
    expect(board.member('alpha')?.phase).toBe('running')

    board.read('alpha', { since: 0 })
    const settled = await engine.settleAfterTurn('alpha')
    expect(settled.action).toBe('parked')
    expect(board.member('alpha')?.phase).toBe('waiting')

    board.transitionMember('narrator', { type: 'park', since: 0, mentionsOnly: false })
    board.setFinished(true)
    await board.append({ agent: 'coordinator', text: '[done] summary' })
    await tick()
    expect(woke.some((entry) => entry.name === 'narrator')).toBe(true)

    engine.close()
    board.close()
  })
})
