import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { saveV1Fixture } from '../storage-migration-fixture.ts'
import { Board } from '@host/board'
import { SwarmMemberViewSchema } from '@shared'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './scripted/adapter.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
})

function setup() {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'swarm-feedback-'))
  const dir = join(workspaceRoot, 'board')
  const adapter = new ScriptedSwarmAdapter({ workspaceRoot, swarmDir: dir })
  const swarm = new SwarmOrchestrator({ dir, workspaceRoot, adapter, swarmId: 'feedback' })
  adapter.attachOrchestrator(swarm)
  cleanup.push(
    () => rmSync(workspaceRoot, { recursive: true, force: true }),
    () => swarm.close(),
  )
  const board = swarm.board
  for (const name of ['coordinator', 'arm', 'head']) {
    board.addMember({
      name,
      role: name === 'coordinator' ? 'coordinator' : 'worker',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      boardToolsUnlocked: true,
      dsh_session_id: name + '-session',
      step_count: name === 'head' ? 12 : 0,
    })
    swarm.onTurnStart(name)
  }
  const step = (index: number, name = 'head') =>
    swarm.onPreStep(name, { step: index, messages: [] })?.mentions
  return { workspaceRoot, dir, adapter, swarm, board, step }
}

it('delivers only new directed updates in the next working step and retries until admitted', async () => {
  const { board, swarm, step, adapter } = setup()
  const deliver = vi.spyOn(adapter, 'deliverTurn')
  await board.append({ agent: 'arm', to: [], text: 'ordinary chatter' })
  await board.append({
    agent: 'arm',
    to: ['@head'],
    text: '@head measure again ' + '量'.repeat(4000),
  })
  await board.append({ agent: 'coordinator', to: ['@head'], text: '@head @head revise the mask' })
  expect(step(2, 'arm')).toBeUndefined()
  const batch = step(2)
  expect(batch?.seqs).toEqual([2, 3])
  expect(batch?.text).toMatch(/#2 @arm.*measure again[\s\S]+#3 @coordinator.*revise the mask/u)
  expect(batch?.text).toContain('read_board')
  expect(batch?.text.length).toBeLessThan(3000)
  expect(step(3)).toEqual(batch)
  swarm.recordAdmittedMentions('head', [2, 3])
  expect(step(4)).toBeUndefined()
  expect(board.member('head')).toMatchObject({ last_read_seq: 0, last_nudged_seq: 0 })
  expect(deliver).not.toHaveBeenCalled()
  await swarm.executeTool('head', 'read_board', { seqs: [3] })
  expect(board.member('head')?.last_read_seq).toBe(0)
  expect(board.read('head', { since: 0 }).messages.map((m) => m.seq)).toEqual([1, 2, 3])
  expect(board.member('head')?.last_read_seq).toBe(3)
})

it('matches groups and channel membership at posting time and excludes self and control records', async () => {
  const { board, swarm, step } = setup()
  for (const name of ['panel-1', 'panel-2']) {
    board.addMember({
      name,
      role: 'worker',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
    })
    swarm.onTurnStart(name)
  }
  const sub = { name: 'panel-1', channel: 'paint', by: 'coordinator' }
  await board.createChannel({ name: 'paint', topic: 'paint', by: 'coordinator' })
  await board.append({ agent: 'arm', to: ['@#paint'], text: '@#paint before joining' })
  await board.subscribe(sub)
  await board.append({ agent: 'panel-1', to: ['@all'], text: '@all my update' })
  const group = await board.append({
    agent: 'head',
    to: ['group:panel', '@panel-1'],
    text: '@panel @panel-1 group handoff',
  })
  expect(
    board
      .deliveryDetail(group.seq)
      .recipients.map((r) => r.recipient)
      .sort(),
  ).toEqual(['panel-1', 'panel-2'])
  const ch = await board.append({
    agent: 'coordinator',
    to: ['@#paint'],
    text: '@#paint colour changed',
  })
  await board.unsubscribe(sub)
  await board.append({ agent: 'arm', to: ['@#paint'], text: '@#paint after leaving' })
  expect(step(2, 'panel-1')?.seqs).toEqual([group.seq, ch.seq])
})

it('retains native fields and steps across old and current runtime records', () => {
  const { board, dir, workspaceRoot } = setup()
  const members = JSON.parse(readFileSync(board.membersFile, 'utf8')) as {
    members: Record<string, object>
  }
  expect(Object.keys(members.members['head'] ?? {})).toHaveLength(15)
  const runtime = JSON.parse(readFileSync(board.runtimeFile, 'utf8')) as {
    members: Record<string, { step_count?: number }>
  }
  delete runtime.members['arm']?.step_count
  writeFileSync(board.runtimeFile, JSON.stringify(runtime))
  board.close()
  const recovered = new Board({ dir, workspaceRoot })
  recovered.setTitle('reopened')
  recovered.close()
  const again = new Board({ dir, workspaceRoot, readOnly: true })
  expect(again.member('arm')?.step_count).toBe(0)
  expect(again.member('head')?.step_count).toBe(12)
  again.close()
})

it('keeps the last publisher and title across passive updates, reconnect and explicit transfer', () => {
  const { board, dir, workspaceRoot } = setup()
  const target = 'closeup.png'
  writeFileSync(join(workspaceRoot, target), 'data')
  const base = {
    kind: 'image',
    workspaceMode: 'inherit',
    target,
    dedupeKey: 'inherit:closeup.png',
  } as const
  board.upsertStageArtifact({ ...base, member: 'head', title: 'HEAD v6' })
  const refreshed = board.upsertStageArtifact({ ...base, member: 'coordinator', source: 'refresh' })
  expect(refreshed.artifact).toMatchObject({
    member: 'head',
    title: 'HEAD v6',
    revision: 2,
    source: 'refresh',
  })
  board.close()
  const again = new Board({ dir, workspaceRoot })
  expect(again.stageSnapshot().artifacts[0]).toMatchObject({
    member: 'head',
    revision: 2,
    source: 'refresh',
  })
  expect(
    again.upsertStageArtifact({ ...base, member: 'arm', title: 'HEAD v7' }).artifact,
  ).toMatchObject({ member: 'arm', revision: 3, title: 'HEAD v7', source: 'publish' })
  again.close()
})

it('parks at turn end for passive updates and admits an explicit subscription only once', async () => {
  const { board, swarm, adapter } = setup()
  const deliver = vi.spyOn(adapter, 'deliverTurn').mockImplementation(async () => {})
  await board.append({ agent: 'arm', to: ['@coordinator'], text: '@coordinator FYI' })
  expect(await swarm.settleAfterTurn('head')).toMatchObject({ action: 'parked' })
  expect(deliver).not.toHaveBeenCalled()
  expect(board.member('head')).toMatchObject({ last_read_seq: 0, wake_mode: 'mentions' })
  swarm.onTurnStart('head')
  expect(
    await swarm.executeTool('head', 'swarm_wait', { since: 1, mentions_only: false }),
  ).toMatchObject({ parked: true })
  expect(await swarm.settleAfterTurn('head')).toMatchObject({ action: 'parked' })
  expect(board.member('head')?.wake_mode).toBe('anything')
  await board.append({ agent: 'arm', to: [], text: 'ordinary news' })
  await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
  expect(deliver.mock.calls[0]?.[1]).toMatchObject({ reason: 'anything', seqs: [1, 2] })
  swarm.recordAdmittedMentions('head', [1, 2])
  expect(await swarm.settleAfterTurn('head')).toMatchObject({ action: 'parked' })
  expect(board.member('head')).toMatchObject({ last_read_seq: 0, wake_mode: 'mentions' })
  expect(deliver).toHaveBeenCalledTimes(1)
})

it.each([undefined, true, false])(
  'wakes a standby Verifier for other recipients only under an all-posts subscription (%s)',
  async (mentionsOnly) => {
    const { board, swarm, adapter } = setup()
    board.addMember({
      name: 'reviewer',
      role: 'worker',
      duty: 'verifier',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      conversation_id: 'reviewer',
      boardToolsUnlocked: true,
    })
    swarm.onTurnStart('reviewer')
    const delivered = vi.spyOn(adapter, 'deliverTurn').mockImplementation(async () => {})
    const notices = () => delivered.mock.calls.filter(([member]) => member.name === 'reviewer')
    expect(
      await swarm.executeTool('reviewer', 'swarm_wait', {
        since: 0,
        ...(mentionsOnly !== undefined ? { mentions_only: mentionsOnly } : {}),
      }),
    ).toMatchObject({ parked: true, mentionsOnly: mentionsOnly !== false })
    await swarm.settleAfterTurn('reviewer')
    await board.append({ agent: 'arm', to: ['@coordinator'], text: 'Standing by' })
    if (mentionsOnly === false) {
      await vi.waitFor(() => expect(notices()).toHaveLength(1))
      expect(notices()[0]?.[1]).toMatchObject({ reason: 'anything', triggerSeq: 1 })
      return
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(notices()).toHaveLength(0)
    await board.append({ agent: 'coordinator', to: ['@reviewer'], text: 'Review the update' })
    await vi.waitFor(() => expect(notices()).toHaveLength(1))
    expect(notices()[0]?.[1]).toMatchObject({ reason: 'mention', triggerSeq: 2 })
  },
)

it.each(['wait', 'backlog', 'legacy'] as const)(
  'limits Monitor wakeups to addressed posts with an all-activity %s',
  async (source) => {
    const { board, swarm, adapter } = setup()
    board.addMember({
      name: 'watch',
      role: 'monitor',
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'anything',
      conversation_id: 'watch',
    })
    const deliver = vi.spyOn(adapter, 'deliverTurn').mockImplementation(async () => {})
    const notices = () => deliver.mock.calls.filter(([member]) => member.name === 'watch')
    if (source !== 'legacy') {
      swarm.onTurnStart('watch')
      if (source === 'backlog')
        await board.append({ agent: 'arm', to: [], text: 'Visible progress' })
      expect(
        await swarm.executeTool('watch', 'swarm_wait', { since: 0, mentions_only: false }),
      ).toMatchObject({ parked: true, mentionsOnly: true })
      expect(board.member('watch')?.wake_mode).toBe('mentions')
    }
    for (const [agent, to] of [
      ['head', ['@coordinator']],
      ['coordinator', ['@head']],
      ['head', ['@coordinator', '@arm']],
    ] as const) {
      await board.append({ agent, to: [...to], text: 'Progress quoting @watch' })
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    expect(await swarm.settleAfterTurn('watch')).toMatchObject({ action: 'parked' })
    expect(notices()).toHaveLength(0)
    expect(board.member('watch')?.last_read_seq).toBe(0)
    await board.append({ agent: 'coordinator', to: ['@watch'], text: 'Inspect the handoff' })
    await vi.waitFor(() => expect(notices()).toHaveLength(1))
    const seqs = board.posts().map((message) => message.seq)
    expect(notices()[0]?.[1]).toMatchObject({ reason: 'mention', triggerSeq: board.head, seqs })
    swarm.recordAdmittedMentions('watch', seqs)
    await swarm.settleAfterTurn('watch')
    expect(notices()).toHaveLength(1)
  },
)

it('delivers overflow in order over multiple accepted steps and leaves unread protection intact', async () => {
  const { board, swarm, step } = setup()
  for (let i = 0; i < 9; i++)
    await board.append({ agent: 'coordinator', to: ['@head'], text: '@head ' + '字'.repeat(2100) })
  const first = step(2)
  expect(first?.text).toMatch(/through #9 omitted/u)
  const received: number[] = []
  for (let i = 2; i <= 10; i++) {
    const batch = step(i)
    if (!batch) break
    expect(batch.text.length).toBeLessThan(3800)
    received.push(...batch.seqs)
    swarm.recordAdmittedMentions('head', batch.seqs)
  }
  expect(received).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  expect(swarm.checkStop('head').allow).toBe(false)
  await swarm.executeTool('head', 'read_board', { since: 0, limit: 4 })
  expect(board.member('head')?.notified_seqs).toEqual([5, 6, 7, 8, 9])
  await swarm.executeTool('head', 'read_board', { since: 4 })
  expect(swarm.checkStop('head').allow).toBe(true)
})

function controlled() {
  const fixture = setup()
  const { swarm, adapter } = fixture
  const instruction = '停下头部渲染'
  const interrupt = { action: 'interrupt', name: 'head', instruction }
  const resume = { action: 'resume', name: 'head' }
  const control = (args: Record<string, string>, actor = 'coordinator') =>
    swarm.executeTool(actor, 'swarm', args)
  const host = Object.assign(adapter, {
    memberTurn: vi.fn(() => 4),
    interruptMember: vi.fn(async () => true),
    isMemberStopped: vi.fn(() => true),
  })
  const delivery = vi.spyOn(adapter, 'deliverTurn').mockImplementation(async () => {})
  return { ...fixture, host, instruction, control, interrupt, resume, delivery }
}

it('explains how to assign work to an unpaused owner without sending anything on resume', async () => {
  const { board, control, resume, delivery } = controlled()
  board.transitionMember('head', { type: 'park', since: board.head, mentionsOnly: true })
  const before = board.head
  await expect(control(resume)).rejects.toThrow(/no manual pause.*post_message.*\["@head"\]/i)
  expect(board.head).toBe(before)
  expect(delivery).not.toHaveBeenCalled()
  expect(board.member('head')?.status).toBe('waiting')
})

it('requires an admitted coordinator instruction tied to the same task and ignores board text', async () => {
  const { swarm, board, host, instruction, control, interrupt } = controlled()
  await board.append({ agent: 'arm', to: ['@head'], text: '@head ' + instruction })
  await expect(control(interrupt)).rejects.toThrow(/latest user/u)
  swarm.acceptUserInput('m1', instruction)
  await expect(control(interrupt, 'arm')).rejects.toThrow(/coordinator/u)
  await expect(control({ ...interrupt, instruction: 'wrong' })).rejects.toThrow(/latest user/u)
  host.memberTurn.mockReturnValue(5)
  await expect(control(interrupt)).rejects.toThrow(/later task/u)
  swarm.onTurnEnd('coordinator')
  await expect(control(interrupt)).rejects.toThrow(/latest user/u)
  expect(host.interruptMember).not.toHaveBeenCalled()
  expect(board.member('head')?.paused).toBe(false)
})

it('keeps a manual stop across restart and includes unread corrections only on explicit resume', async () => {
  const {
    board,
    swarm,
    control,
    interrupt,
    instruction,
    host,
    resume,
    delivery,
    workspaceRoot,
    dir,
  } = controlled()
  swarm.acceptUserInput('m2', instruction)
  await expect(control(interrupt)).resolves.toMatchObject({ state: 'paused' })
  await expect(control(interrupt)).resolves.toMatchObject({ state: 'paused' })
  expect(host.interruptMember).toHaveBeenCalledTimes(1)
  swarm.handleTurnAborted('head')
  swarm.onTurnEnd('head')
  await board.append({ agent: 'coordinator', to: ['@head'], text: '@head new image' })
  await board.append({ agent: 'arm', to: ['@all'], text: '@all new scale' })
  await expect(control({ action: 'model', name: 'head', model: 'mock-backup' })).rejects.toThrow(
    /explicitly/u,
  )
  expect(swarm.onTurnStart('head')).toBeNull()
  expect(board.member('head')).toMatchObject({
    paused: true,
    phase: 'paused',
    dsh_session_id: 'head-session',
  })
  expect(board.member('arm')?.status).toBe('working')
  expect(delivery).not.toHaveBeenCalled()
  swarm.close()
  const restored = new SwarmOrchestrator({ dir, workspaceRoot, adapter: host })
  cleanup.push(() => restored.close())
  expect(restored.board.member('head')).toMatchObject({
    paused: true,
    manual_pause: { state: 'paused' },
  })
  await restored.board.append({ agent: 'coordinator', to: ['@head'], text: '@head third change' })
  await Promise.resolve()
  expect(delivery).not.toHaveBeenCalled()
  for (const seq of [1, 2, 3]) {
    expect(restored.board.deliveryDetail(seq).recipients).toContainEqual(
      expect.objectContaining({ recipient: 'head', status: 'suppressed', reason: 'manual_pause' }),
    )
  }
  await expect(restored.executeTool('arm', 'swarm', resume)).rejects.toThrow(/coordinator/u)
  await expect(restored.executeTool('coordinator', 'swarm', resume)).resolves.toMatchObject({
    state: 'resumed',
  })
  expect(delivery).toHaveBeenCalledTimes(1)
  expect(delivery.mock.calls[0]?.[1]).toMatchObject({ seqs: [1, 2, 3], reason: 'manual_resume' })
  restored.onTurnStart('head')
  for (const seq of [1, 2, 3]) {
    restored.board.recordDeliveryOutcome({
      seq,
      recipient: 'head',
      status: 'admitted',
      path: 'wake',
    })
    expect(restored.board.deliveryDetail(seq).recipients).toContainEqual(
      expect.objectContaining({ recipient: 'head', status: 'admitted' }),
    )
  }
  await restored.executeTool('head', 'read_board', { since: 0 })
  expect(restored.checkStop('head')).toEqual({ allow: true })
  await expect(restored.executeTool('coordinator', 'swarm', resume)).rejects.toThrow(
    /no manual pause/u,
  )
  expect(restored.board.member('head')?.paused).toBe(false)
})

it('skips read corrections, prose and unrelated recipients on manual resume', async () => {
  const { swarm, board, control, interrupt, resume, instruction, delivery } = controlled()
  swarm.acceptUserInput('pause', instruction)
  await control(interrupt)
  await board.append({ agent: 'coordinator', to: ['@head'], text: 'Seen already' })
  await board.append({ agent: 'coordinator', to: [], text: '@head example' })
  await board.append({ agent: 'coordinator', to: ['@arm'], text: '@head quoted' })
  await board.append({ agent: 'coordinator', to: ['@head'], text: 'Retained correction' })
  board.read('head', { seqs: [1], acknowledgeMentions: 'tool' })
  expect(delivery).not.toHaveBeenCalled()
  await control(resume)
  expect(delivery.mock.calls[0]?.[1]).toMatchObject({ seqs: [4], reason: 'manual_resume' })
  expect(delivery.mock.calls[0]?.[1].text).toContain('Retained correction')
})

it('waits for stop confirmation and preserves replacement work without overlapping writers', async () => {
  const { swarm, board, control, interrupt, host, resume, delivery } = controlled()
  const instruction = '停下头部渲染，按新图重做'
  swarm.acceptUserInput('m3', instruction)
  const pending = Promise.withResolvers<boolean>()
  host.interruptMember.mockReturnValueOnce(pending.promise)
  host.isMemberStopped.mockReturnValue(false)
  const stopping = control({ ...interrupt, instruction, brief: 'use image B' })
  const view = () => board.status().members.find((member) => member.name === 'head')
  expect(view()).toMatchObject({ paused: false, pauseState: 'stopping' })
  expect(board.member('head')?.manual_pause?.state).toBe('stopping')
  await expect(control(resume)).rejects.toThrow(/pending/u)
  pending.resolve(false)
  await expect(stopping).resolves.toMatchObject({ state: 'unconfirmed' })
  expect(view()).toMatchObject({ paused: false, pauseState: 'unconfirmed' })
  await expect(control(resume)).resolves.toMatchObject({ state: 'unconfirmed' })
  expect(delivery).not.toHaveBeenCalled()
  host.isMemberStopped.mockReturnValue(true)
  await expect(control(resume)).resolves.toMatchObject({ state: 'resumed' })
  expect(delivery.mock.calls[0]?.[1].text).toContain('use image B')
  expect(delivery).toHaveBeenCalledTimes(1)
  await expect(control(interrupt)).rejects.toThrow()
})

it('stops the current writer and hands off the replacement assignment just once', async () => {
  const { swarm, control, interrupt, delivery, host } = controlled()
  const instruction = 'Stop and redo in blue.'
  swarm.acceptUserInput('redo', instruction)
  const ask = { ...interrupt, instruction, brief: 'redo in blue' }
  await expect(control(ask)).resolves.toMatchObject({ state: 'resumed' })
  expect(delivery.mock.calls[0]?.[1].text).toContain('redo in blue')
  await expect(control(ask)).rejects.toThrow(/later task/u)
  expect(host.interruptMember).toHaveBeenCalledTimes(1)
  expect(delivery).toHaveBeenCalledTimes(1)
})

it('resumes once for stop-and-redo and rolls back a rejected delivery', async () => {
  const { board, swarm, control, interrupt, delivery, resume } = controlled()
  const instruction = 'Stop and redo.'
  swarm.acceptUserInput('m4', instruction)
  delivery.mockRejectedValueOnce(new Error('offline'))
  await expect(control({ ...interrupt, instruction, brief: 'redo' })).rejects.toThrow('offline')
  expect(board.member('head')?.manual_pause?.brief).toBe('redo')
  await expect(control(resume)).resolves.toMatchObject({ state: 'resumed' })
  await expect(control({ ...interrupt, instruction })).rejects.toThrow(/later task/u)
  expect(delivery).toHaveBeenCalledTimes(2)
})

it('handles a hole left by individual reads and deduplicates @all and direct matches', async () => {
  const { swarm, board, step } = setup()
  await board.append({ agent: 'arm', to: ['@head', '@all'], text: '@head @all one' })
  await board.append({ agent: 'arm', to: ['@head'], text: '@head two' })
  await swarm.executeTool('head', 'read_board', { seqs: [2] })
  expect(step(2)?.seqs).toEqual([1])
  expect(board.member('head')?.last_read_seq).toBe(0)
  await expect(swarm.executeTool('head', 'swarm_wait', { since: 2 })).resolves.toMatchObject({
    blocked: true,
  })
})

it('surfaces manual pause states in swarm status and clears them when coordinator finishes', async () => {
  const { board, swarm, control, interrupt, instruction, host } = controlled()
  board.updateMemberMetadata('head', { conversation_id: 'head-session' })
  await board.append({ agent: 'coordinator', to: ['@head'], text: '@head render mask' })
  await swarm.executeTool('head', 'read_board', { since: 0 })
  swarm.acceptUserInput('m5', instruction)
  const pending = Promise.withResolvers<boolean>()
  host.interruptMember.mockReturnValueOnce(pending.promise)
  const stopping = control(interrupt)
  const stoppingStatus = await control({ action: 'status' })
  expect('text' in stoppingStatus && stoppingStatus.text).toContain(
    '@head** (waiting, manual stopping)',
  )
  pending.resolve(false)
  await stopping
  const unconfirmedStatus = await control({ action: 'status' })
  expect('text' in unconfirmedStatus && unconfirmedStatus.text).toContain(
    '@head** (waiting, manual unconfirmed)',
  )
  board.transitionMember('head', {
    type: 'hold',
    pause: { id: 'm5', session: 'head-session', turn: 4, state: 'paused', brief: '' },
  })
  const pausedStatus = await control({ action: 'status' })
  expect('text' in pausedStatus && pausedStatus.text).toContain('@head** (waiting, manual paused)')
  const readStatus = await swarm.executeTool('coordinator', 'read_board', { status: true })
  expect('text' in readStatus && readStatus.text).toContain('| @head | waiting, manual paused |')
  expect('text' in readStatus && readStatus.text).toContain('explicit resume required')
  await swarm.executeTool('coordinator', 'post_message', { to: [], text: '[done] wrapped up' })
  expect(board.member('head')?.manual_pause ?? null).toBeNull()
  expect(board.member('head')?.paused).toBe(false)
})

it('skips stepMentions while coordinator board tools remain locked on turn 1', async () => {
  const { board, step } = setup()
  board.transitionMember('coordinator', { type: 'mark_unlock_pending' })
  const locked = board.member('coordinator')!
  Object.assign(locked, { boardToolsUnlocked: false })
  await board.append({ agent: 'arm', to: ['@coordinator'], text: '@coordinator check this' })
  expect(step(2, 'coordinator')).toBeUndefined()
})

it('clears the stop guard for a full channel read without advancing over other posts', async () => {
  const { board, swarm, step, dir, workspaceRoot } = setup()
  await board.append({ agent: 'arm', to: [], text: 'background' })
  const addressed = await board.append({
    agent: 'coordinator',
    to: ['@arm', '@head'],
    text: '@arm ' + '验'.repeat(1000) + ' @head check these totals',
  })
  const batch = step(2)
  expect(batch?.seqs).toEqual([addressed.seq])
  expect(batch?.text).not.toContain('check these totals')
  swarm.recordAdmittedMentions('head', [addressed.seq])
  expect(swarm.checkStop('head').allow).toBe(false)
  await expect(
    swarm.executeTool('head', 'read_board', { since: 0, channel: 'main' }),
  ).resolves.toMatchObject({
    messages: [{ seq: 1 }, { seq: addressed.seq, text: addressed.message.text }],
  })
  expect(board.member('head')?.last_read_seq).toBe(0)
  expect(board.deliveryDetail(addressed.seq).recipients).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ recipient: 'head', read_status: 'read' }),
      expect.objectContaining({ recipient: 'arm', read_status: 'unread' }),
    ]),
  )
  for (let n = 0; n < 39; n++) expect(swarm.checkStop('head').allow).toBe(true)
  expect(swarm.wake.park('head', { since: addressed.seq })).toMatchObject({ parked: true })
  expect(board.status().members.find((member) => member.name === 'head')?.unread).toBe(1)
  swarm.close()
  const restored = new Board({ dir, workspaceRoot, readOnly: true })
  cleanup.push(() => restored.close())
  expect(restored.deliveryDetail(addressed.seq).recipients).toContainEqual(
    expect.objectContaining({ recipient: 'head', read_status: 'read' }),
  )
  expect(restored.read('head', { since: addressed.seq, advance: false }).missed_note).toBeNull()
})

it('only acknowledges addressed posts actually returned to the member and preserves their delivery path', async () => {
  const { board, swarm, step } = setup()
  const first = await board.append({ agent: 'arm', to: ['@head'], text: '@head original' })
  const next = await board.append({ agent: 'arm', to: ['@head'], text: '@head modified' })
  board.recordDeliveryOutcome({
    seq: next.seq,
    recipient: 'head',
    status: 'admitted',
    path: 'wake',
  })
  swarm.recordAdmittedMentions('head', [next.seq])
  board.read('head', { since: 0, advance: false })
  await swarm.executeTool('head', 'read_board', { query: 'modified', since: 0 })
  expect(swarm.checkStop('head')).toMatchObject({ allow: false, unread: [{ seq: first.seq }] })
  expect(step(3)?.seqs).toEqual([first.seq])
  expect(board.deliveryDetail(next.seq).recipients[0]).toMatchObject({
    path: 'wake',
    read_status: 'read',
  })
  expect(swarm.wake.park('head', { since: next.seq })).toMatchObject({ blocked: true })
  await swarm.executeTool('head', 'read_board', { seqs: [first.seq] })
  expect(swarm.checkStop('head').allow).toBe(true)
  expect(board.member('head')?.last_read_seq).toBe(0)
  const last = await board.append({
    agent: 'coordinator',
    to: ['@head'],
    text: '@head new request',
  })
  expect(swarm.checkStop('head')).toMatchObject({ allow: false, unread: [{ seq: last.seq }] })
  await swarm.executeTool('head', 'read_board', { since: 0 })
  expect(board.member('head')?.last_read_seq).toBe(last.seq)
})

it('keeps a failed coordinator visible across status and remount until the next turn starts', async () => {
  const { board, swarm, dir, workspaceRoot, adapter } = setup()
  const deliver = vi.spyOn(adapter, 'deliverTurn')
  await swarm.handleTurnError('coordinator', new Error('Meter interrupted'))
  swarm.onTurnEnd('coordinator')
  const failed = { name: 'coordinator', state: 'waiting', phase: 'failed' }
  expect(board.status().members).toContainEqual(expect.objectContaining(failed))
  expect(board.finished).toBe(false)
  expect(board.posts().at(-1)?.text).toMatch(/failed its turn.*Meter interrupted/)
  expect(deliver).not.toHaveBeenCalled()
  await expect(swarm.executeTool('arm', 'read_board', { status: true })).resolves.toHaveProperty(
    'text',
    expect.stringMatching(/coordinator.*failed/),
  )
  const restored = new Board({ dir, workspaceRoot, readOnly: true })
  cleanup.push(() => restored.close())
  expect(restored.status().members).toContainEqual(expect.objectContaining(failed))
  expect(
    SwarmMemberViewSchema.parse(restored.status().members.find((m) => m.name === 'coordinator')),
  ).toMatchObject(failed)
  swarm.onTurnStart('coordinator')
  expect(board.status().members).not.toContainEqual(expect.objectContaining(failed))
})

it('persists one wake admission and clears the block without skipping a sparse cursor gap', async () => {
  const { board, swarm, dir } = setup()
  const one = await board.append({ agent: 'arm', to: ['@head'], text: '@head read this' })
  board.recordDeliveryOutcome({ seq: one.seq, recipient: 'head', status: 'admitted', path: 'wake' })
  swarm.recordAdmittedMentions('head', [one.seq])
  swarm.recordAdmittedMentions('head', [one.seq])
  expect(swarm.checkStop('head').allow).toBe(false)
  expect(board.formatMonitorStatus(board.status())).toContain('park blocked')
  await swarm.executeTool('head', 'read_board', { seqs: [one.seq] })
  expect(board.member('head')?.last_read_seq).toBe(0)
  expect(board.formatMonitorStatus(board.status())).not.toContain('park blocked')
  const two = await board.append({ agent: 'arm', to: ['@head'], text: '@head next' })
  await swarm.executeTool('head', 'read_board', { since: one.seq })
  expect(swarm.checkStop('head').allow).toBe(true)
  expect(board.member('head')?.last_read_seq).toBe(0)
  await swarm.executeTool('head', 'read_board', { since: 0 })
  expect(board.member('head')?.last_read_seq).toBe(two.seq)
  const events = readFileSync(join(dir, 'receipts.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .filter((line) => line.includes('"admitted"'))
  expect(events).toHaveLength(1)
})

it('resumes a failed coordinator once on fresh input without reinterpreting error text as a wake', async () => {
  const { board, swarm, adapter } = setup()
  const deliver = vi.spyOn(adapter, 'deliverTurn').mockResolvedValue(undefined)
  await swarm.handleTurnError('coordinator', new Error('Meter interrupted @arm @all @coordinator'))
  swarm.onTurnEnd('coordinator')
  const errorSeq = board.head
  expect(board.deliveryDetail(errorSeq).recipients).toEqual([])
  expect(board.member('coordinator')?.phase).toBe('failed')
  expect(swarm.wake.unreadMentions(board.member('head')!)).toEqual([])
  expect(deliver).not.toHaveBeenCalled()
  const request = await swarm.executeTool('head', 'post_message', {
    to: ['@coordinator'],
    text: '@coordinator source is ready',
    request_id: 'after-err',
  })
  await swarm.executeTool('head', 'post_message', {
    to: ['@coordinator'],
    text: '@coordinator source is ready',
    request_id: 'after-err',
  })
  await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
  expect(deliver.mock.calls[0]?.[0].name).toBe('coordinator')
  expect(deliver.mock.calls[0]?.[1].seqs).toContain(request.seq)
  expect(board.deliveryDetail(request.seq).recipients).toContainEqual(
    expect.objectContaining({ recipient: 'coordinator', status: 'admitted' }),
  )
  swarm.onTurnStart('coordinator')
  expect(board.member('coordinator')?.phase).toBe('running')
  expect(board.finished).toBe(false)
})

it.each(['legacy', 'current'])(
  'remembers exact reads on %s boards with missing receipts without moving the cursor',
  async (format) => {
    const { board, swarm, dir, workspaceRoot } = setup()
    const post = await board.append({
      agent: 'arm',
      to: ['@head'],
      text: '@head pre-receipt instructions',
    })
    await board.append({
      agent: 'arm',
      to: ['@head'],
      text:
        format === 'legacy' ? '@head another instruction' : '@coordinator quoted, check the totals',
    })
    if (format === 'current')
      await board.append({ agent: 'arm', to: [], text: '@head example only' })
    swarm.close()
    if (format === 'legacy') saveV1Fixture(board)
    rmSync(join(dir, 'receipts.jsonl'))
    const adapter = new ScriptedSwarmAdapter({ workspaceRoot, swarmDir: dir })
    const again = new SwarmOrchestrator({ dir, workspaceRoot, adapter, swarmId: 'feedback' })
    cleanup.push(() => again.close())
    again.onTurnStart('head')
    const legacy = format === 'legacy'
    expect(again.board.deliveryDetail(post.seq)).toMatchObject({
      legacy,
      recipients: legacy ? [] : [{ recipient: 'head', status: 'unknown', read_status: 'unread' }],
    })
    await again.executeTool('head', 'read_board', { seqs: [post.seq] })
    expect(again.board.member('head')?.last_read_seq).toBe(0)
    if (legacy) {
      expect(again.checkStop('head')).toEqual({ allow: true })
    } else {
      expect(again.checkStop('head')).toMatchObject({
        allow: false,
        unread: [{ seq: post.seq + 1 }],
      })
      expect(again.board.deliveryDetail(post.seq + 2)).toMatchObject({
        legacy: false,
        recipients: [],
      })
    }
    again.close()
    const readonly = new Board({ dir, workspaceRoot, readOnly: true })
    cleanup.push(() => readonly.close())
    expect(readonly.deliveryDetail(post.seq)).toMatchObject({
      legacy,
      recipients: legacy ? [] : [{ recipient: 'head', status: 'unknown', read_status: 'read' }],
    })
    expect(readonly.isUnread(post.seq, 'head', 0)).toBe(false)
  },
)
