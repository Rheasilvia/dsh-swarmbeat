import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Board } from '@host/board'
import { WakeEngine, type WakeDelivery, type WakeEngineOptions } from '@host/wake'

function setup(onWake?: WakeEngineOptions['onWake']) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const dir = mkdtempSync(join(tmpdir(), 'wake-triggers-'))
  const board = new Board({ dir, swarmId: 'triggers' })
  const wakes: WakeDelivery[] = []
  const engine = new WakeEngine({
    board,
    coordinatorCoalesceMs: 1000,
    tracksHandoffAdmission: true,
    onWake:
      onWake ??
      ((_member, delivery) => {
        wakes.push(delivery)
      }),
  })
  onTestFinished(() => {
    engine.close()
    board.close()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })
  for (const name of ['coordinator', 'lead', 'script-entry']) {
    board.addMember({ name, role: name === 'coordinator' ? 'coordinator' : 'worker' })
    board.transitionMember(name, { type: 'start_turn' })
  }
  const post = (agent: string, text: string, to: string[] = []) => {
    const input = { agent, text, to }
    return board.append(input)
  }
  const read = (name: string, seq: number) => {
    const result = board.read(name, { seqs: [seq], acknowledgeMentions: 'tool' })
    expect(result.messages.map((msg) => msg.seq)).toEqual([seq])
    expect(board.isUnread(seq, name, board.member(name)!.last_read_seq)).toBe(false)
  }
  return { board, engine, wakes, post, read }
}

it('parks a working spectator after reading #21 while #20 and #22 address others', async () => {
  const { board, engine, wakes, post, read } = setup()
  for (let i = 1; i < 20; i++) await post('lead', 'previous work')
  board.markRead('script-entry', 19)
  await post('coordinator', '@lead status?', ['@lead'])
  await post('lead', '@script-entry verify', ['@script-entry'])
  await post('lead', '@coordinator sent', ['@coordinator'])
  read('script-entry', 21)
  expect(board.member('script-entry')?.last_read_seq).toBe(19)
  expect(engine.checkStop('script-entry')).toEqual({ allow: true })
  expect(await engine.settleAfterTurn('script-entry')).toEqual({ action: 'parked' })
  expect(wakes).toEqual([])
  expect(board.member('script-entry')).toMatchObject({ status: 'waiting', wake_mode: 'mentions' })
})

it('expires a coalesced trigger read before the timer even with unread context', async () => {
  const { board, engine, wakes, post, read } = setup()
  engine.park('coordinator', { since: 0 })
  await post('lead', '@coordinator update', ['@coordinator'])
  read('coordinator', 1)
  await post('lead', 'ordinary note')
  await vi.advanceTimersByTimeAsync(1000)
  expect(wakes).toEqual([])
  expect(engine.hasPendingWakes()).toBe(false)
  expect(board.member('coordinator')).toMatchObject({ status: 'waiting', last_nudged_seq: 0 })
})

it.each([1, 2])('keeps the other coalesced trigger after reading #%i', async (readSeq) => {
  const { board, engine, wakes, post, read } = setup()
  engine.park('coordinator', { since: 0 })
  await post('lead', '@coordinator first', ['@coordinator'])
  await post('lead', '@coordinator second', ['@coordinator'])
  await post('lead', 'context')
  read('coordinator', readSeq)
  await vi.advanceTimersByTimeAsync(1000)
  const pending = 3 - readSeq
  expect(wakes).toMatchObject([{ reason: 'mention', triggerSeq: pending, seqs: [pending, 3] }])
  expect(board.deliveryDetail(readSeq).recipients).toMatchObject([
    { recipient: 'coordinator', status: 'queued', read_status: 'read' },
  ])
  expect(board.deliveryDetail(pending).recipients).toMatchObject([
    { recipient: 'coordinator', status: 'queued', read_status: 'unread' },
  ])
  expect(board.deliveryDetail(3).recipients).toEqual([])
})

it('does not resend an admitted trigger and still requires a full read of an omitted notice', async () => {
  const { board, engine, wakes, post, read } = setup()
  engine.park('coordinator', { since: 0 })
  await post('lead', '@coordinator request', ['@coordinator'])
  board.recordDeliveryOutcome({
    seq: 1,
    recipient: 'coordinator',
    path: 'in_turn',
    status: 'admitted',
  })
  board.markOmittedNotice(1, 'coordinator')
  await vi.advanceTimersByTimeAsync(1000)
  expect(wakes).toEqual([])
  board.transitionMember('coordinator', { type: 'start_turn' })
  expect(engine.checkStop('coordinator')).toMatchObject({ allow: false, unread: [{ seq: 1 }] })
  await engine.settleAfterTurn('coordinator')
  expect(wakes).toEqual([])
  expect(engine.park('coordinator', { since: 1 })).toMatchObject({ blocked: true })
  read('coordinator', 1)
  expect(engine.checkStop('coordinator')).toEqual({ allow: true })
})

it('keeps each eligible trigger through a lost handoff and never promotes its unread context', async () => {
  const { board, engine, wakes, post, read } = setup()
  engine.park('coordinator', { since: 0 })
  await post('lead', 'context')
  await post('lead', '@coordinator first', ['@coordinator'])
  await post('lead', '@coordinator second', ['@coordinator'])
  await vi.advanceTimersByTimeAsync(1000)
  expect(wakes).toMatchObject([{ seqs: [1, 2, 3], triggerSeq: 3 }])
  engine.handleHandoff('coordinator', 'discarded', wakes[0]!.deliveryId!, true)
  read('coordinator', 3)
  await vi.advanceTimersByTimeAsync(1000)
  expect(wakes[1]).toMatchObject({ seqs: [1, 2], triggerSeq: 2 })
  engine.handleHandoff('coordinator', 'idle')
  read('coordinator', 2)
  await vi.advanceTimersByTimeAsync(1000)
  expect(wakes).toHaveLength(2)
  expect(board.member('coordinator')?.status).toBe('waiting')
})

it('matches the exact handoff recipient and ordered sequences before admitting any post', async () => {
  const { board, engine, wakes, post, read } = setup()
  engine.park('coordinator', { since: 0 })
  for (const text of ['First', 'Second', 'Third']) await post('lead', text, ['@coordinator'])
  read('coordinator', 2)
  await vi.advanceTimersByTimeAsync(1000)
  expect(wakes).toMatchObject([{ seqs: [1, 3] }])
  const id = wakes[0]!.deliveryId
  expect(id).toBeDefined()
  const outcomes = () => [1, 2, 3].map((seq) => board.deliveryDetail(seq).recipients[0]?.status)
  for (const [recipient, seqs] of [
    ['coordinator', [1, 2]],
    ['coordinator', [3, 1]],
    ['coordinator', [1]],
    ['lead', [1, 3]],
  ] as const) {
    expect(engine.confirmHandoffAdmitted(recipient, id, seqs)).toBe(false)
    expect(outcomes()).toEqual(['queued', 'queued', 'queued'])
  }
  expect(engine.confirmHandoffAdmitted('coordinator', id, [1, 3])).toBe(true)
  expect(outcomes()).toEqual(['admitted', 'queued', 'admitted'])
})

it('rejects admission for a handoff before a new round marker', async () => {
  const { board, engine, wakes, post } = setup()
  engine.park('coordinator', { since: 0 })
  await post('lead', 'Review', ['@coordinator'])
  await vi.advanceTimersByTimeAsync(1000)
  expect(wakes).toMatchObject([{ seqs: [1] }])
  await board.postSystem('[reopened] Next round')
  expect(engine.confirmHandoffAdmitted('coordinator', wakes[0]!.deliveryId, [1])).toBe(false)
  expect(board.deliveryDetail(1).recipients[0]?.status).toBe('queued')
})

it('does not turn old claims or late admissions into work in a reopened round', async () => {
  const { board, engine, wakes, post } = setup()
  engine.park('coordinator', { since: 0 })
  await post('lead', '@coordinator old round', ['@coordinator'])
  await vi.advanceTimersByTimeAsync(1000)
  const id = wakes[0]!.deliveryId!
  board.setFinished(true)
  board.setFinished(false)
  engine.park('coordinator', { since: 1 })
  await post('lead', 'new context')
  engine.handleHandoff('coordinator', 'claimed', id, 2)
  engine.handleHandoff('coordinator', 'turn_end', undefined, 2)
  expect(engine.confirmHandoffAdmitted('coordinator', id, [1])).toBe(false)
  await vi.advanceTimersByTimeAsync(1000)
  expect(wakes).toHaveLength(1)
  expect(board.deliveryDetail(1).recipients[0]?.status).toBe('queued')
})

it('does not start a quota-paused worker on context alone and still accepts an addressed wake', async () => {
  const { board, wakes, post } = setup()
  board.transitionMember('script-entry', { type: 'pause_quota', waitSince: 0 })
  await post('lead', 'context')
  await vi.advanceTimersByTimeAsync(0)
  expect(wakes).toEqual([])
  expect(board.member('script-entry')?.paused).toBe(true)
  await post('lead', '@script-entry check', ['@script-entry'])
  await vi.advanceTimersByTimeAsync(0)
  expect(wakes).toMatchObject([{ seqs: [1, 2], reason: 'board_moved', triggerSeq: 2 }])
})

it('preserves a working Narrator’s turn-end subscription to context', async () => {
  const { board, engine, wakes, post } = setup()
  board.addMember({ name: 'scribe', role: 'narrator' })
  board.transitionMember('scribe', { type: 'start_turn' })
  await post('lead', 'context')
  expect(await engine.settleAfterTurn('scribe')).toMatchObject({ action: 'woke' })
  expect(wakes).toMatchObject([{ reason: 'turn_end', seqs: [1] }])
})

it('requires full reads even if DSH admits the truncated notice before followup returns', async () => {
  const { board, post, engine } = setup((member, _planned, refresh) => {
    const actual = refresh()!
    engine.confirmHandoffAdmitted(member.name, actual.deliveryId, actual.seqs)
  })
  engine.park('script-entry', { since: 0 })
  await post('lead', '@script-entry ' + 'task'.repeat(400), ['@script-entry'])
  await vi.advanceTimersByTimeAsync(0)
  expect(board.deliveryDetail(1).recipients[0]?.status).toBe('admitted')
  expect(board.member('script-entry')?.last_nudged_seq).toBe(1)
  expect(board.isOmittedNotice(1, 'script-entry')).toBe(true)
  await post('script-entry', 'reply')
  expect(board.member('script-entry')?.last_read_seq).toBe(0)
  expect(engine.checkStop('script-entry')).toMatchObject({ allow: false, unread: [{ seq: 1 }] })
})

it('refreshes each pending trigger before dispatch and tracks only the refreshed handoff', async () => {
  const dispatched: WakeDelivery[] = []
  const { board, post, engine, read } = setup((_member, _planned, refresh) => {
    read('coordinator', 2)
    const actual = refresh()
    if (actual) dispatched.push(actual)
  })
  engine.park('coordinator', { since: 0 })
  await post('lead', '@coordinator one', ['@coordinator'])
  await post('lead', '@coordinator two', ['@coordinator'])
  await post('lead', 'context')
  await vi.advanceTimersByTimeAsync(1000)
  expect(dispatched).toMatchObject([{ triggerSeq: 1, seqs: [1, 3] }])
  expect(engine.handedOffSeqs(board.member('coordinator')!)).toEqual(new Set([1, 3]))
  const id = dispatched[0]!.deliveryId
  expect(engine.confirmHandoffAdmitted('coordinator', id, [1, 2, 3])).toBe(false)
  expect(engine.confirmHandoffAdmitted('coordinator', id, [1, 3])).toBe(true)
  expect(board.deliveryDetail(1).recipients[0]?.status).toBe('admitted')
  expect(board.deliveryDetail(2).recipients[0]?.status).toBe('queued')
})

it('reconsiders new addressed work received during an expired restoration', async () => {
  const dispatched: WakeDelivery[] = []
  const delayed = Promise.withResolvers<void>()
  const { board, engine, post, read } = setup(async (_member, _planned, refresh) => {
    await delayed.promise
    const actual = refresh()
    if (actual) dispatched.push(actual)
  })
  engine.park('coordinator', { since: 0 })
  await post('lead', '@coordinator old', ['@coordinator'])
  await vi.advanceTimersByTimeAsync(1000)
  expect(board.member('coordinator')?.status).toBe('working')
  read('coordinator', 1)
  await post('lead', 'context')
  await post('lead', '@coordinator new', ['@coordinator'])
  delayed.resolve()
  await vi.advanceTimersByTimeAsync(1000)
  expect(dispatched).toMatchObject([{ triggerSeq: 3, seqs: [2, 3] }])
})

it('ignores a stale handoff after a manual pause and explicit release', async () => {
  const { board, engine, post, wakes } = setup()
  engine.park('script-entry', { since: 0 })
  await post('lead', '@script-entry request', ['@script-entry'])
  await vi.advanceTimersByTimeAsync(0)
  expect(wakes).toHaveLength(1)
  board.transitionMember('script-entry', {
    type: 'hold',
    pause: { id: 'pause', session: 'member', turn: 1, state: 'paused', brief: '' },
  })
  board.transitionMember('script-entry', { type: 'release_hold' })
  engine.handleHandoff('script-entry', 'discarded', wakes[0]!.deliveryId, true)
  await vi.advanceTimersByTimeAsync(0)
  expect(wakes).toHaveLength(1)
  expect(board.member('script-entry')?.status).toBe('working')
})

it('cancels a coalesced wake when quota pause supersedes its original timer', async () => {
  const { board, engine, wakes, post } = setup()
  engine.park('coordinator', { since: 0 })
  await post('lead', '@coordinator before pause', ['@coordinator'])
  board.transitionMember('coordinator', { type: 'pause_quota', waitSince: board.head })
  expect(engine.hasPendingWakes()).toBe(false)
  await vi.advanceTimersByTimeAsync(500)
  await post('lead', '@coordinator after pause', ['@coordinator'])
  await vi.advanceTimersByTimeAsync(500)
  expect(wakes).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(500)
  expect(wakes).toMatchObject([{ triggerSeq: 2, reason: 'board_moved' }])
})

it('does not park over an in-flight followup when the origin turn settles during attachment', async () => {
  const dispatched: WakeDelivery[] = []
  const attach = Promise.withResolvers<void>()
  const { board, engine, post } = setup(async (_member, _planned, refresh) => {
    await attach.promise
    const actual = refresh()
    if (actual) dispatched.push(actual)
  })
  engine.park('script-entry', { since: 0 })
  await post('lead', '@script-entry boundary', ['@script-entry'])
  await vi.advanceTimersByTimeAsync(0)
  expect(engine.checkStop('script-entry')).toEqual({ allow: true })
  await engine.settleAfterTurn('script-entry')
  engine.handleHandoff('script-entry', 'turn_end', undefined, 1)
  attach.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(dispatched).toMatchObject([{ triggerSeq: 1, seqs: [1] }])
  expect(board.member('script-entry')?.status).toBe('working')
})

it('does not acknowledge a queued request when the origin turn posts before host admission', async () => {
  const { board, engine, wakes, post } = setup()
  engine.park('script-entry', { since: 0 })
  await post('lead', '@script-entry verify', ['@script-entry'])
  await vi.advanceTimersByTimeAsync(0)
  expect(wakes).toHaveLength(1)
  await post('script-entry', 'unrelated reply from the original turn')
  expect(board.isUnread(1, 'script-entry', board.member('script-entry')!.last_read_seq)).toBe(true)
  engine.handleHandoff('script-entry', 'discarded', wakes[0]!.deliveryId, true)
  await vi.advanceTimersByTimeAsync(0)
  expect(wakes[1]).toMatchObject({ triggerSeq: 1, seqs: [1] })
})

it.each(['timer', 'handoff', 'admitted'])(
  'retries a durable wake after restart only before handoff (%s)',
  async (at) => {
    const sent: WakeDelivery[] = []
    const { board, engine } = setup((_member, _delivery, refresh) => {
      const current = refresh()
      if (current) sent.push(current)
    })
    engine.park('coordinator', { since: 0 })
    const input = {
      agent: 'lead',
      text: 'Review once',
      to: ['@coordinator'],
      request_id: 'restart',
    }
    await board.append(input)
    if (at !== 'timer') {
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent).toHaveLength(1)
      if (at === 'admitted')
        expect(engine.confirmHandoffAdmitted('coordinator', sent[0]!.deliveryId, [1])).toBe(true)
    }
    const { dir, swarmId } = board
    engine.close()
    board.close()
    const next = new Board({ dir, swarmId })
    try {
      const retries: (readonly string[] | undefined)[] = []
      next.onWake((_post, names) => retries.push(names))
      for (let i = 0; i < 2; i++)
        expect(await next.append(input)).toMatchObject({ duplicate: true, seq: 1 })
      expect(retries).toEqual(at === 'timer' ? [['coordinator']] : [])
      const detail = next.deliveryDetail(1).recipients[0]
      if (at === 'handoff') {
        expect(detail).toMatchObject({ status: 'unknown', reason: 'admission_unconfirmed' })
        expect(next.concerns(next.member('coordinator'), next.posts()[0])).toBe(false)
        expect(next.read('coordinator', { seqs: [1] }).messages).toHaveLength(1)
      } else {
        expect(detail?.status).toBe(at === 'timer' ? 'queued' : 'admitted')
      }
    } finally {
      next.close()
    }
  },
)
