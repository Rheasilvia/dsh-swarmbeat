import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import { Board } from '@host/board'
import { resolveWakeReason, WakeEngine, type WakeDelivery } from '@host/wake'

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
  const board = new Board({ dir, swarmId: 'wake', workspaceRoot: dir })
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
  it('wakes parked worker on @name and delivers every visible post since last_read_seq', async () => {
    const { board, engine, woke } = await setupWake()
    const parked = engine.park('alpha', { since: 0, mentionsOnly: true })
    expect(parked.parked).toBe(true)
    await board.append({ agent: 'coordinator', to: [], text: 'general note' })
    await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha take the parser slice',
    })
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
    await board.append({ agent: 'coordinator', to: [], text: 'general note' })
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

    await board.append({
      agent: 'alpha',
      to: ['@#parser'],
      text: '@#parser schema ready',
      channel: 'parser',
    })
    await tick()
    expect(woke.map((entry) => entry.name).sort()).toEqual(['coordinator', 'monitor', 'narrator'])

    await board.append({ agent: 'coordinator', to: ['@#parser'], text: '@#parser ack' })
    await tick()
    expect(woke.some((entry) => entry.name === 'alpha')).toBe(true)
    expect(woke.some((entry) => entry.name === 'beta')).toBe(false)
    engine.close()
    board.close()
  })

  it('blocks stale since on park when unread mentions exist in (last_read_seq, since]', async () => {
    const { board, engine } = await setupWake()
    board.transitionMember('alpha', { type: 'resume_working' })
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha unread mention' })
    const blocked = engine.park('alpha', { since: 1, mentionsOnly: true })
    expect(blocked.parked).toBe(false)
    if (!blocked.parked && blocked.blocked) {
      expect(blocked.blocked).toBe(true)
      expect(blocked.messages.map((m) => m.seq)).toEqual([1])
      expect(blocked.note).toMatch(/Unread #1/)
    }
    expect(board.member('alpha')).toMatchObject({
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
      last_park_blocked_seq: 1,
    })
    engine.close()
    board.close()
  })

  it('formats (#a–#b) en-dash, preserves unaddressed posts, and suppresses self-wakes', async () => {
    const { board, engine, woke } = await setupWake()
    await board.append({ agent: 'coordinator', to: [], text: 'first read post' })
    board.read('alpha', { since: 0 })
    await board.append({ agent: 'coordinator', to: [], text: 'unaddressed while working' })
    const parked = engine.park('alpha', { since: 2, mentionsOnly: true })
    expect(parked.parked).toBe(true)
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha please check' })
    await tick()
    expect(woke).toHaveLength(1)
    expect(woke[0]?.delivery.messages.map((m) => m.seq)).toEqual([2, 3])
    expect(woke[0]?.delivery.text).toMatch(/\(#2\u2013#3\)/)
    expect(board.member('alpha')?.last_nudged_seq).toBe(3)

    engine.park('alpha', { since: 3, mentionsOnly: false })
    await board.append({ agent: 'alpha', to: [], text: '@alpha note to self' })
    await tick()
    expect(woke).toHaveLength(1)
    expect(board.member('alpha')?.last_read_seq).toBe(4)
    engine.close()
    board.close()
  })

  it('logs missed-doorbell diagnostic and enforces checkStop park guard', async () => {
    const { board, engine, woke, warnings } = await setupWake()
    board.transitionMember('alpha', { type: 'park', since: 5, mentionsOnly: true })
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha missed signal' })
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

  it('only wakes quota-paused workers on directed posts and keeps Narrator channel activity', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'beta', 'narrator'])
    board.transitionMember('narrator', { type: 'resume_working' })
    await board.createChannel({ name: 'design', topic: 'design', by: 'coordinator' })
    await board.createChannel({ name: 'ops', topic: 'ops', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'design', by: 'coordinator' })
    await board.subscribe({ name: 'beta', channel: 'ops', by: 'coordinator' })

    const pauseAlpha = () => {
      board.transitionMember('alpha', { type: 'pause_quota', waitSince: board.head })
    }
    pauseAlpha()
    expect(board.member('alpha')?.phase).toBe('paused')

    await board.createChannel({ name: 'extra', topic: 'extra', by: 'coordinator' })
    await board.append({ agent: 'alpha', to: [], text: 'self post while paused', channel: 'main' })
    await board.append({
      agent: 'beta',
      to: [],
      text: '@beta unaddressed ops chatter',
      channel: 'ops',
    })
    await tick()
    expect(woke).toHaveLength(0)

    await board.append({
      agent: 'beta',
      to: ['@alpha'],
      text: '@alpha cross-channel ping',
      channel: 'ops',
    })
    await tick()
    expect(woke).toHaveLength(1)
    expect(woke[0]?.name).toBe('alpha')
    expect(woke[0]?.delivery.reason).toBe('board_moved')

    pauseAlpha()
    await board.append({
      agent: 'beta',
      to: ['@all'],
      text: '@all broadcast from ops',
      channel: 'ops',
    })
    await tick()
    expect(woke.filter((entry) => entry.name === 'alpha')).toHaveLength(2)

    pauseAlpha()
    await board.append({
      agent: 'beta',
      to: ['@#design'],
      text: '@#design update from ops',
      channel: 'ops',
    })
    await tick()
    expect(woke.filter((entry) => entry.name === 'alpha')).toHaveLength(3)

    pauseAlpha()
    await board.append({ agent: 'beta', to: [], text: 'unaddressed #main update', channel: 'main' })
    await tick()
    expect(woke.filter((entry) => entry.name === 'alpha')).toHaveLength(3)

    pauseAlpha()
    await board.append({
      agent: 'beta',
      to: [],
      text: 'unaddressed #design update',
      channel: 'design',
    })
    await tick()
    expect(woke.filter((entry) => entry.name === 'alpha')).toHaveLength(3)
    expect(board.member('alpha')?.paused).toBe(true)

    board.transitionMember('narrator', { type: 'pause_quota', waitSince: board.head })
    await board.append({
      agent: 'beta',
      to: [],
      text: 'ops update for seesAllChannels',
      channel: 'ops',
    })
    await tick()
    expect(woke.filter((entry) => entry.name === 'narrator')).toHaveLength(1)
    expect(woke.find((entry) => entry.name === 'narrator')?.delivery.reason).toBe('board_moved')

    engine.close()
    board.close()
  })

  it('delivers non-board quota_pause wake to coordinator and skips when board finished or coordinator paused', async () => {
    const { board, engine, woke } = await setupWake(['alpha'])
    const paused = board.transitionMember('alpha', {
      type: 'pause_quota',
      waitSince: board.head,
    })

    const delivery = await engine.wakeQuotaPause(paused)
    expect(delivery).not.toBeNull()
    expect(delivery?.reason).toBe('quota_pause')
    expect(delivery?.seqs).toEqual([])
    expect(delivery?.text).toContain('@alpha paused on quota')
    expect(woke).toHaveLength(1)
    expect(woke[0]?.name).toBe('coordinator')
    expect(woke[0]?.delivery.reason).toBe('quota_pause')
    expect(board.posts()).toHaveLength(0)

    board.transitionMember('coordinator', { type: 'pause_quota', waitSince: board.head })
    expect(await engine.wakeQuotaPause(paused)).toBeNull()

    board.transitionMember('coordinator', { type: 'wake' })
    board.setFinished(true)
    expect(await engine.wakeQuotaPause(paused)).toBeNull()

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

  it('wakes a parked worker subscribed to * on any @#channel mention and unaddressed channel posts when mentions_only:false', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'beta'])
    await board.createChannel({ name: 'parser', topic: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: '*', by: 'coordinator' })
    engine.park('alpha', { since: 0, mentionsOnly: true })
    engine.park('beta', { since: 0, mentionsOnly: true })

    await board.append({
      agent: 'coordinator',
      to: [],
      text: 'unaddressed parser',
      channel: 'parser',
    })
    await tick()
    expect(woke).toHaveLength(0)

    await board.append({
      agent: 'coordinator',
      to: ['@#parser'],
      text: '@#parser ping',
      channel: 'parser',
    })
    await tick()
    expect(woke.map((entry) => entry.name)).toEqual(['alpha'])

    board.read('alpha', { since: 0 })
    const repark = engine.park('alpha', { since: board.head, mentionsOnly: false })
    expect(repark.parked).toBe(true)
    await board.append({
      agent: 'coordinator',
      to: [],
      text: 'second parser update',
      channel: 'parser',
    })
    await tick()
    expect(woke.filter((entry) => entry.name === 'alpha')).toHaveLength(2)

    engine.close()
    board.close()
  })

  it('coalesces rapid coordinator wakes while keeping worker wakes immediate and cancelling safely on close/finish', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { board, engine, woke } = await setupWake(['art', 'ai', 'core'], {
      coordinatorCoalesceMs: 45,
    })
    board.transitionMember('coordinator', { type: 'park', since: 0, mentionsOnly: true })

    await board.append({ agent: 'art', to: ['@coordinator'], text: '@coordinator first update' })
    await vi.advanceTimersByTimeAsync(20)
    await board.append({ agent: 'ai', to: ['@coordinator'], text: '@coordinator second update' })
    await vi.advanceTimersByTimeAsync(20)
    await board.append({ agent: 'core', to: ['@coordinator'], text: '@coordinator third update' })
    expect(woke).toHaveLength(0)

    await board.append({ agent: 'art', to: ['@ai'], text: '@ai quick peer ping' })
    await vi.advanceTimersByTimeAsync(0)
    expect(woke.filter((entry) => entry.name === 'ai')).toHaveLength(1)
    expect(woke.filter((entry) => entry.name === 'coordinator')).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(4)
    expect(woke.filter((entry) => entry.name === 'coordinator')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    const coordWakes = woke.filter((entry) => entry.name === 'coordinator')
    expect(coordWakes).toHaveLength(1)
    expect(coordWakes[0]?.delivery.seqs).toEqual([1, 2, 3, 4])
    expect(coordWakes[0]?.delivery.triggerSeq).toBe(3)

    board.transitionMember('coordinator', { type: 'park', since: 4, mentionsOnly: true })
    await board.append({ agent: 'art', to: ['@coordinator'], text: '@coordinator before close' })
    engine.close()
    await vi.advanceTimersByTimeAsync(60)
    expect(woke.filter((entry) => entry.name === 'coordinator')).toHaveLength(1)
    board.close()

    const finishedCase = await setupWake(['worker'], { coordinatorCoalesceMs: 35 })
    finishedCase.board.transitionMember('coordinator', {
      type: 'park',
      since: 0,
      mentionsOnly: true,
    })
    await finishedCase.board.append({
      agent: 'worker',
      to: ['@coordinator'],
      text: '@coordinator right before finish',
    })
    finishedCase.board.setFinished(true)
    await vi.advanceTimersByTimeAsync(55)
    expect(finishedCase.woke).toHaveLength(0)
    finishedCase.engine.close()
    finishedCase.board.close()
  })

  it('keeps member phase synchronized on park/wake/settle and wakes name-detected narrator after finish', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'narrator'])
    expect(board.member('alpha')?.phase).toBe('starting')

    engine.park('alpha', { since: 0, mentionsOnly: true })
    expect(board.member('alpha')?.phase).toBe('waiting')

    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha start work' })
    await tick()
    expect(board.member('alpha')?.phase).toBe('running')

    board.read('alpha', { since: 0 })
    const settled = await engine.settleAfterTurn('alpha')
    expect(settled.action).toBe('parked')
    expect(board.member('alpha')?.phase).toBe('waiting')

    board.transitionMember('narrator', { type: 'park', since: 0, mentionsOnly: false })
    board.setFinished(true)
    await board.postSystem('[done] summary')
    await tick()
    expect(woke.some((entry) => entry.name === 'narrator')).toBe(true)

    engine.close()
    board.close()
  })

  it('preserves explicit mentions_only:false park on settleAfterTurn and wakes on unaddressed posts', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'narrator'])
    board.transitionMember('narrator', { type: 'resume_working' })
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha start' })
    board.read('narrator', { since: 0 })

    const parked = engine.park('narrator', { since: board.head, mentionsOnly: false })
    expect(parked.parked).toBe(true)
    expect(board.member('narrator')?.wake_mode).toBe('anything')

    const settled = await engine.settleAfterTurn('narrator')
    expect(settled.action).toBe('parked')
    expect(board.member('narrator')?.wake_mode).toBe('anything')
    expect(board.member('narrator')?.wait_since).toBe(1)

    await board.append({ agent: 'alpha', to: [], text: 'unaddressed progress post' })
    await tick()
    expect(woke.some((entry) => entry.name === 'narrator')).toBe(true)

    engine.close()
    board.close()
  })

  it('preserves explicit mentions_only:true park on settleAfterTurn without spurious turn_end wakes', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'beta'])
    board.transitionMember('alpha', { type: 'resume_working' })
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha start' })
    board.read('alpha', { since: 0 })
    await board.append({ agent: 'beta', to: [], text: 'unaddressed peer chatter' })

    const parked = engine.park('alpha', { since: 1, mentionsOnly: true })
    expect(parked.parked).toBe(true)

    const settled = await engine.settleAfterTurn('alpha')
    expect(settled.action).toBe('parked')
    expect(board.member('alpha')?.wake_mode).toBe('mentions')
    expect(board.member('alpha')?.wait_since).toBe(1)
    await tick()
    expect(woke.some((entry) => entry.name === 'alpha')).toBe(false)

    await board.append({ agent: 'beta', to: ['@alpha'], text: '@alpha your turn now' })
    await tick()
    const alphaWakes = woke.filter((entry) => entry.name === 'alpha')
    expect(alphaWakes).toHaveLength(1)
    expect(alphaWakes[0]?.delivery.messages.map((m) => m.seq)).toEqual([2, 3])

    engine.close()
    board.close()
  })

  it('does not overwrite paused or failed members during checkStop or settleAfterTurn', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'beta'])
    board.transitionMember('alpha', { type: 'resume_working' })
    board.transitionMember('beta', { type: 'resume_working' })
    await board.append({
      agent: 'coordinator',
      to: ['@alpha', '@beta'],
      text: '@alpha @beta unread mention',
    })
    board.transitionMember('alpha', { type: 'pause_quota', waitSince: 0 })
    board.transitionMember('beta', { type: 'fail_turn', waitSince: 0 })

    expect(engine.checkStop('alpha').allow).toBe(true)
    expect(engine.checkStop('beta').allow).toBe(true)

    const settledAlpha = await engine.settleAfterTurn('alpha')
    const settledBeta = await engine.settleAfterTurn('beta')
    expect(settledAlpha.action).toBe('none')
    expect(settledBeta.action).toBe('none')
    expect(board.member('alpha')?.phase).toBe('paused')
    expect(board.member('alpha')?.paused).toBe(true)
    expect(board.member('beta')?.phase).toBe('failed')
    expect(woke).toHaveLength(0)

    engine.close()
    board.close()
  })

  it('wakes an explicitly parked member cleanly when a matching mention arrives after wait_since before settleAfterTurn', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'beta'])
    board.transitionMember('alpha', { type: 'resume_working' })
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha initial brief' })
    board.read('alpha', { since: 0 })

    const parked = engine.park('alpha', { since: 1, mentionsOnly: true })
    expect(parked.parked).toBe(true)

    vi.useFakeTimers({ toFake: ['queueMicrotask'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    await board.append({ agent: 'beta', to: ['@alpha'], text: '@alpha arrived right after park' })
    expect(engine.hasPendingWakes()).toBe(true)
    expect(woke).toHaveLength(0)
    expect(engine.checkStop('alpha').allow).toBe(true)
    expect(board.member('alpha')?.last_park_blocked_seq).toBe(0)

    const settled = await engine.settleAfterTurn('alpha')
    expect(settled.action).toBe('woke')
    if (settled.action === 'woke') {
      expect(settled.blocked).toBeUndefined()
      expect(settled.messages.map((m) => m.seq)).toEqual([2])
    }
    expect(woke).toHaveLength(1)
    expect(woke[0]?.delivery.reason).toBe('mention')
    vi.runAllTicks()
    expect(woke).toHaveLength(1)

    engine.close()
    board.close()
  })

  it('bounds park and checkStop unread queries by maxSeq without dropping post-wait mentions', async () => {
    const { board, engine } = await setupWake()
    board.transitionMember('alpha', { type: 'resume_working' })
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha first mention' })
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha second mention' })

    const blocked = engine.park('alpha', { since: 1, mentionsOnly: true })
    expect(blocked.parked).toBe(false)
    if (!blocked.parked && blocked.blocked) {
      expect(blocked.messages.map((m) => m.seq)).toEqual([1])
    }
    expect(engine.unreadMentions(board.member('alpha')!).map((m) => m.seq)).toEqual([1, 2])

    board.transitionMember('alpha', { type: 'park', since: 1, mentionsOnly: true })
    const guard = engine.checkStop('alpha')
    expect(guard.allow).toBe(false)
    if (!guard.allow) {
      expect(guard.unread.map((m) => m.seq)).toEqual([1])
    }

    board.markRead('alpha', 1)
    expect(engine.checkStop('alpha').allow).toBe(true)
    expect(engine.unreadMentions(board.member('alpha')!).map((m) => m.seq)).toEqual([2])

    engine.close()
    board.close()
  })

  it('derives revive reason for stopped members via shared wake-reason helper and narrows WakeEngine seam', async () => {
    const { board, engine, woke } = await setupWake()
    board.transitionMember('alpha', { type: 'stop', waitSince: 0 })
    const stoppedAlpha = board.member('alpha')!
    expect(resolveWakeReason(stoppedAlpha, 'mention')).toBe('revive')

    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha wake after stop' })
    await tick()
    expect(woke).toHaveLength(1)
    expect(woke[0]?.delivery.reason).toBe('revive')

    const workingAlpha = board.member('alpha')!
    expect(resolveWakeReason(workingAlpha, 'anything')).toBe('anything')
    expect(resolveWakeReason(workingAlpha)).toBe('mention')

    type WakeMethodKeys = {
      [K in keyof WakeEngine]: WakeEngine[K] extends (...args: never[]) => unknown ? K : never
    }[keyof WakeEngine]
    expectTypeOf<WakeMethodKeys>().toEqualTypeOf<
      | 'park'
      | 'checkStop'
      | 'settleAfterTurn'
      | 'unreadMentions'
      | 'wakeQuotaPause'
      | 'nudge'
      | 'hasPendingWakes'
      | 'close'
      | 'clearHandoffs'
      | 'handedOffSeqs'
      | 'confirmHandoffAdmitted'
      | 'handleHandoff'
    >()

    engine.close()
    board.close()
  })

  it('clamps swarm_wait since up to last_read_seq before checking unread or storing wait_since', async () => {
    const { board, engine } = await setupWake()
    board.transitionMember('alpha', { type: 'resume_working' })
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha first task' })
    await board.append({ agent: 'coordinator', to: [], text: 'unaddressed status note' })
    board.read('alpha', { since: 0 })
    expect(board.member('alpha')?.last_read_seq).toBe(2)

    const clampedPark = engine.park('alpha', { since: 0, mentionsOnly: false })
    expect(clampedPark).toEqual({ parked: true, since: 2, mentionsOnly: false })
    expect(board.member('alpha')?.wait_since).toBe(2)

    board.transitionMember('alpha', { type: 'resume_working' })
    await board.append({ agent: 'coordinator', to: [], text: 'second unaddressed note' })
    board.read('alpha', { since: 2 })
    expect(board.member('alpha')?.last_read_seq).toBe(3)
    await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha post after read cursor',
    })

    const clampedUnread = engine.park('alpha', { since: 1, mentionsOnly: true })
    expect(clampedUnread.parked).toBe(false)
    if (!clampedUnread.parked) {
      expect(clampedUnread.blocked).toBe(false)
      expect(clampedUnread.reason).toBe('unread')
      expect(clampedUnread.messages.map((m) => m.seq)).toEqual([4])
    }
    expect(board.member('alpha')?.wait_since).toBe(0)

    expect(() => engine.park('alpha', { since: -1 })).toThrow(/swarm_wait requires since/)
    engine.close()
    board.close()
  })

  it('updates last_nudged_seq and working mode via nudge while ignoring missing or killed members', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'ghost'], {
      coordinatorCoalesceMs: 50,
    })
    board.transitionMember('ghost', { type: 'kill' })
    expect(engine.nudge('missing', 3)).toBeNull()
    expect(engine.nudge('ghost', 3)).toBeNull()

    await board.append({ agent: 'coordinator', to: [], text: 'msg 1' })
    await board.append({ agent: 'coordinator', to: [], text: 'msg 2' })
    const nudgedWorking = engine.nudge('alpha', 7, true)
    expect(nudgedWorking).toEqual({ name: 'alpha', seq: 7, working: true })
    expect(board.member('alpha')?.last_nudged_seq).toBe(7)
    expect(board.member('alpha')?.wake_mode).toBe('working')

    board.transitionMember('alpha', { type: 'park', since: 2, mentionsOnly: true })
    board.transitionMember('coordinator', { type: 'park', since: 2, mentionsOnly: true })
    await board.append({ agent: 'alpha', to: ['@coordinator'], text: '@coordinator pending wake' })
    const nudgedHead = engine.nudge('alpha')
    expect(nudgedHead).toEqual({ name: 'alpha', seq: 3, working: false })
    expect(board.member('alpha')?.last_nudged_seq).toBe(7)
    expect(board.member('alpha')?.wake_mode).toBe('mentions')
    const nudgedCoord = engine.nudge('coordinator')
    expect(nudgedCoord).toEqual({ name: 'coordinator', seq: 3, working: false })
    expect(board.member('coordinator')?.last_nudged_seq).toBe(3)
    expect(board.member('coordinator')?.wake_mode).toBe('mentions')
    await tick(70)
    expect(woke).toHaveLength(0)

    engine.close()
    board.close()
  })

  it('bypasses wait_check and park guard when requested and settles deferred parks cleanly', async () => {
    const { board, engine, woke } = await setupWake(['alpha', 'beta'])
    board.transitionMember('alpha', { type: 'resume_working' })
    board.transitionMember('beta', { type: 'resume_working' })
    await board.append({
      agent: 'coordinator',
      to: ['@alpha', '@beta'],
      text: '@alpha @beta unread mention',
    })
    await board.append({
      agent: 'coordinator',
      to: ['@alpha', '@beta'],
      text: '@alpha @beta second unread mention',
    })

    const bypassedPark = engine.park('alpha', {
      since: 1,
      mentionsOnly: true,
      bypassWaitCheck: true,
    })
    expect(bypassedPark).toEqual({ parked: true, since: 1, mentionsOnly: true })
    expect(board.member('alpha')?.last_park_blocked_seq).toBe(0)
    expect(board.member('alpha')?.status).toBe('waiting')

    board.transitionMember('alpha', { type: 'resume_working' })
    const bypassedSettle = await engine.settleAfterTurn('alpha', { bypassParkGuard: true })
    expect(bypassedSettle).toEqual({ action: 'parked', bypassed: true })
    expect(board.member('alpha')?.last_park_blocked_seq).toBe(0)
    expect(board.member('alpha')?.status).toBe('waiting')
    expect(woke).toHaveLength(0)

    const deferredBlocked = await engine.settleAfterTurn('beta', {
      deferredPark: true,
      deferredMentionsOnly: true,
    })
    expect(deferredBlocked.action).toBe('woke')
    expect(woke.filter((entry) => entry.name === 'beta')).toHaveLength(1)

    board.read('beta', { since: 0 })
    await board.append({ agent: 'coordinator', to: [], text: 'unaddressed chatter after read' })
    const deferredParked = await engine.settleAfterTurn('beta', {
      deferredPark: true,
      deferredMentionsOnly: true,
    })
    expect(deferredParked).toEqual({ action: 'parked' })
    expect(board.member('beta')?.status).toBe('waiting')
    expect(board.member('beta')?.wake_mode).toBe('mentions')
    expect(woke.filter((entry) => entry.name === 'beta')).toHaveLength(1)

    engine.close()
    board.close()
  })
})

it('keeps an unaccepted wake unread and retries it on the next mention', async () => {
  const { board, engine } = await setupWake()
  engine.close()
  const attempts: (readonly number[])[] = []
  const wake = new WakeEngine({
    board,
    logger: { warn: () => {}, error: () => {} },
    onWake: (_member, delivery) => {
      attempts.push(delivery.seqs)
      if (attempts.length === 1) throw new Error('host unavailable')
    },
  })
  await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha correct the threshold' })
  await tick()
  expect(board.member('alpha')).toMatchObject({
    wake_mode: 'mentions',
    status: 'waiting',
    last_read_seq: 0,
    last_nudged_seq: 0,
  })
  await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha confirm' })
  await tick()
  expect(attempts).toEqual([[1], [1, 2]])
  expect(board.member('alpha')?.last_nudged_seq).toBe(2)
  wake.close()
})

it('wakes a Turn-1 boardToolsLocked member with turn_end rather than park_guard', async () => {
  const { board, engine, woke } = await setupWake(['alpha'])
  board.transitionMember('coordinator', { type: 'start_turn' })
  board.transitionMember('alpha', { type: 'start_turn' })
  await board.append({
    agent: 'alpha',
    to: ['@coordinator'],
    text: '@coordinator completed first slice',
  })
  expect(board.member('coordinator')?.boardToolsUnlocked).toBe(false)

  const settled = await engine.settleAfterTurn('coordinator', { boardToolsLocked: true })
  expect(settled.action).toBe('woke')
  expect(board.member('coordinator')?.last_park_blocked_seq).toBe(0)
  expect(woke.filter((entry) => entry.name === 'coordinator')).toMatchObject([
    {
      name: 'coordinator',
      delivery: {
        reason: 'turn_end',
        seqs: [1],
      },
    },
  ])

  engine.close()
  board.close()
})
