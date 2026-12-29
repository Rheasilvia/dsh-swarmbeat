import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
})

async function market() {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'swarmbeat-market-'))
  const dir = join(workspaceRoot, 'board')
  cleanup.push(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const mount = () => {
    const adapter = new ScriptedSwarmAdapter({
      workspaceRoot,
      swarmDir: dir,
      models: ['mock-fast'],
    })
    const swarm = new SwarmOrchestrator({ dir, swarmId: 'market', workspaceRoot, adapter })
    cleanup.push(() => swarm.close())
    swarm.ensureCoordinator({ model: 'mock-fast' })
    const task = (op: string, payload: Record<string, unknown>, actor = 'coordinator') =>
      swarm.executeTool(actor, 'swarm', {
        action: 'task',
        task_op: op,
        payload: JSON.stringify(payload),
      })
    const post = (text: string, request_id?: string, to: string[] = []) =>
      swarm.executeTool('coordinator', 'post_message', {
        to,
        text,
        ...(request_id ? { request_id } : {}),
      })
    const finish = () => post('[done] Report delivered', 'close-market')
    const get = (id = 'qa') => swarm.board.tasks.getTask(id)!
    const submit = (evidence: object[], task_id = 'qa') =>
      task('submit', { task_id, evidence, expected_revision: get(task_id).revision }, 'builder')
    const decide = (decision: 'accepted' | 'returned' = 'accepted', task_id = 'qa') => {
      const current = get(task_id)
      return task(
        'verdict',
        {
          task_id,
          decision,
          reason: 'Checked the source data',
          submission_id: current.active_submission_id,
          expected_revision: current.revision,
          assignment_version: current.assignment_version,
        },
        'inspector',
      )
    }
    const publish = async (body: string) => {
      writeFileSync(join(workspaceRoot, 'report.html'), body)
      const staged = await swarm.executeTool('builder', 'stage_artifact', {
        path: 'report.html',
        title: 'Report',
      })
      return { artifact_id: staged.artifactId, revision: staged.revision }
    }
    return { adapter, swarm, task, post, finish, get, submit, decide, publish, board: swarm.board }
  }
  const m = mount()
  const { swarm, task, board } = m
  await task('create_thread', { id: 'report', title: 'Winter market' })
  await task('create', {
    id: 'qa',
    title: 'Check the report',
    thread_id: 'report',
    review_policy: 'independent',
  })
  for (const [name, role] of [
    ['builder', 'worker'],
    ['inspector', 'verifier'],
  ] as const) {
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name,
      role,
      workspace: 'inherit',
      brief: 'Review the data',
      task_id: 'qa',
      thread_id: 'report',
    })
  }
  swarm.onTurnStart('coordinator')
  board.updateMemberMetadata('inspector', { confinement: 'verified' })
  const reviewer = await task('assign_reviewer', { task_id: 'qa', reviewer_id: 'inspector' })
  const assign = () => task('assign', { task_id: 'qa', owner: 'builder' })
  return { ...m, reviewer, assign, mount, workspaceRoot }
}

it('guides reviewer-first setup without granting the verifier or coordinator submission rights', async () => {
  const { board, task, assign, reviewer, get } = await market()
  expect(reviewer).toHaveProperty('next_action', expect.stringMatching(/assign.*worker.*submit/i))
  const before = board.tasksSnapshot()
  for (const owner of ['coordinator', 'inspector']) {
    await expect(task('assign', { task_id: 'qa', owner })).rejects.toThrow(/cannot own.*worker/i)
    await expect(task('submit', { task_id: 'qa' }, owner)).rejects.toThrow(
      /only task owner.*assign.*worker/i,
    )
  }
  await expect(
    task('verdict', { task_id: 'qa', decision: 'accepted' }, 'inspector'),
  ).rejects.toThrow(/submission_id.*assign.*worker.*submit/i)
  expect(board.tasksSnapshot()).toEqual(before)
  await assign()
  expect(get()).toMatchObject({ owner: 'builder', reviewer_id: 'inspector' })
  await expect(
    task('verdict', { task_id: 'qa', decision: 'accepted' }, 'inspector'),
  ).rejects.toThrow(/submission_id.*builder.*submit/i)
})

it('rejects ignored owner and reviewer changes via update with no partial mutation', async () => {
  const { task, board } = await market()
  const before = board.tasksSnapshot()
  await expect(
    task('update', { task_id: 'qa', owner: 'builder', state: 'in_progress' }),
  ).rejects.toThrow(/assign/)
  await expect(task('update', { task_id: 'qa', reviewer_id: null })).rejects.toThrow(
    /assign_reviewer/,
  )
  expect(board.tasksSnapshot()).toEqual(before)
})

it('blocks closure of an orphaned independent task despite other done tasks and textual approval', async () => {
  const { task, board, swarm, adapter, finish, mount } = await market()
  await task('create', { id: 'page', thread_id: 'report', title: 'Build page', owner: 'builder' })
  await task('update', { task_id: 'page', state: 'done' }, 'builder')
  const stop = vi.spyOn(adapter, 'stopMember')
  await swarm.executeTool('inspector', 'post_message', {
    to: ['@coordinator'],
    text: '@coordinator ACCEPT',
  })
  const head = board.head
  await expect(finish()).rejects.toThrow(/qa.*assign.*worker/i)
  expect(board.head).toBe(head)
  expect(board.finished).toBe(false)
  expect(stop).not.toHaveBeenCalled()
  swarm.close()
  const reloaded = mount()
  await expect(reloaded.finish()).rejects.toThrow(/qa.*assign/i)
  expect(reloaded.board.posts().some((p) => p.text.startsWith('[done]'))).toBe(false)
})

it('preserves approval on unchanged title repeat and reports each lost approval on changed bytes', async () => {
  const { swarm, assign, task, submit, decide, finish, get, publish, workspaceRoot } =
    await market()
  await assign()
  await task('create', {
    id: 'page',
    thread_id: 'report',
    title: 'Page',
    review_policy: 'independent',
    owner: 'builder',
    reviewer_id: 'inspector',
  })
  const original = await publish('v1')
  for (const id of ['qa', 'page']) {
    await submit([original], id)
    await decide('accepted', id)
  }
  const titleOnly = await swarm.executeTool('coordinator', 'stage_artifact', {
    path: 'report.html',
    title: 'Final version',
  })
  expect(titleOnly).toMatchObject({
    artifactId: original.artifact_id,
    revision: original.revision,
    unchanged: true,
  })
  expect(titleOnly).not.toHaveProperty('invalidatedTaskIds')
  expect(get().accepted_submission_id).not.toBeNull()
  writeFileSync(join(workspaceRoot, 'report.html'), 'v2-changed')
  const updated = await swarm.executeTool('coordinator', 'stage_artifact', {
    path: 'report.html',
    title: 'Final version',
  })
  expect(updated).toMatchObject({
    artifactId: original.artifact_id,
    invalidatedTaskIds: ['qa', 'page'],
  })
  expect(updated.note).toMatch(/approval.*qa.*builder.*submit.*inspector.*page.*builder/i)
  expect(updated.revision).toBeGreaterThan(original.revision)
  await expect(finish()).rejects.toThrow(/qa.*page/i)
  expect(get().accepted_submission_id).toBeNull()
  const again = await swarm.executeTool('coordinator', 'stage_artifact', { path: 'report.html' })
  expect(again).not.toHaveProperty('invalidatedTaskIds')
})

it('guides an independent task owner through submission without allowing a shortcut', async () => {
  const { task, assign, get, publish, submit } = await market()
  await assign()
  for (const fields of [{ state: 'done' }, { review_policy: 'ordinary' }]) {
    const before = get()
    await expect(task('update', { task_id: 'qa', ...fields })).rejects.toThrow(
      /owner.*submit.*verifier/i,
    )
    expect(get()).toEqual(before)
  }
  await submit([await publish('v1')])
  await expect(task('update', { task_id: 'qa', state: 'done' })).rejects.toThrow(
    /assigned Verifier for a verdict on sub-/i,
  )
  expect(get().state).toBe('review')
})

it('requires current independent acceptance and rechecks disk content at the closing post', async () => {
  const { board, finish, get, task, assign, publish, submit, decide, workspaceRoot } =
    await market()
  await assign()
  await expect(finish()).rejects.toThrow(/qa.*builder.*submit/i)
  const original = await publish('v1')
  await submit([original])
  await expect(finish()).rejects.toThrow(/qa.*inspector.*verdict/i)
  await decide('returned')
  await expect(finish()).rejects.toThrow(/qa.*submit/i)
  await submit([original])
  await decide()
  const accepted = get()
  await task('assign_reviewer', { task_id: 'qa', reviewer_id: 'inspector' })
  expect(get()).toEqual(accepted)
  writeFileSync(join(workspaceRoot, 'report.html'), 'changed without republication')
  await expect(finish()).rejects.toThrow(/qa.*submit/i)
  expect(get()).toMatchObject({ state: 'in_progress', accepted_submission_id: null })
  const final = await publish('v2')
  await submit([final])
  await decide()
  await publish('v2')
  expect(get().state).toBe('done')
  await publish('v2-modified')
  await expect(finish()).rejects.toThrow(/qa.*submit/i)
  await submit([await publish('v3')])
  await decide()
  await expect(finish()).resolves.toMatchObject({ ok: true })
  expect(board.finished).toBe(true)
  expect(board.events.all().filter((e) => e.type === 'swarm_finished')).toHaveLength(1)
  expect(board.posts().filter((p) => p.text.startsWith('[done]'))).toHaveLength(1)
})

it('distinguishes dispatch recipients from contacts without rewriting a brief or changing board mentions', async () => {
  const { board, swarm, task, get, mount } = await market()
  const brief =
    '@builder check daily totals. ' + '项'.repeat(910) + ' If needed ask @inspector or @all.'
  await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    name: 'accountant',
    brief,
    task_id: 'qa',
    thread_id: 'report',
  })
  const seq = board.head
  expect(board.rawPostBySeq(seq)).toMatchObject({
    directed_brief: true,
    text: '@accountant ' + brief,
    task_id: 'qa',
    thread_id: 'report',
  })
  expect(board.deliveryDetail(seq).recipients.map((r) => r.recipient)).toEqual(['accountant'])
  expect(
    board.read('coordinator', { member: 'inspector', direction: 'addressed', since: seq - 1 })
      .messages,
  ).toHaveLength(0)
  expect(swarm.wake.unreadMentions(board.member('inspector')!).map((m) => m.seq)).not.toContain(seq)
  expect(get().owner).toBeNull()
  await task('assign', {
    task_id: 'qa',
    owner: 'builder',
    brief: 'Check and later tell @inspector.',
  })
  const assigned = board.head
  expect(board.deliveryDetail(assigned).recipients.map((r) => r.recipient)).toEqual(['builder'])
  const authored = await swarm.executeTool('coordinator', 'post_message', {
    kind: 'brief',
    to: ['@builder', '@inspector'],
    text: 'Question for @builder and also @inspector',
    task_id: 'qa',
  })
  expect(board.deliveryDetail(authored.seq).recipients.map((r) => r.recipient)).toEqual([
    'builder',
    'inspector',
  ])
  swarm.close()
  const again = mount()
  expect(
    again.board
      .read('coordinator', { member: 'inspector', direction: 'addressed', since: seq - 1 })
      .messages.map((m) => m.seq),
  ).toEqual([authored.seq])
  expect(
    again.swarm.wake.unreadMentions(again.board.member('inspector')!).map((m) => m.seq),
  ).toEqual([authored.seq])
})

it('does not let one approval sign another task or count addressed done as a close', async () => {
  const { task, post, assign, submit, decide, publish, finish, board } = await market()
  await assign()
  await task('create', {
    id: 'data',
    thread_id: 'report',
    title: 'Verify data',
    owner: 'builder',
    reviewer_id: 'inspector',
    review_policy: 'independent',
  })
  const proof = await publish('one')
  await submit([proof])
  await decide()
  await expect(
    post('[done] @inspector one item remains', undefined, ['@inspector']),
  ).resolves.toMatchObject({ ok: true })
  expect(board.finished).toBe(false)
  await expect(finish()).rejects.toThrow(/data:.*submit/i)
  await submit([proof], 'data')
  await expect(finish()).rejects.toThrow(/data:.*verdict/i)
  await decide('accepted', 'data')
  await finish()
  expect(board.finished).toBe(true)
})

it.each([false, true])(
  'scopes a stale file to touched tasks after reopen, retasked=%s',
  async (retasked) => {
    const { board, swarm, task, assign, submit, decide, publish, finish, post, workspaceRoot } =
      await market()
    await assign()
    await submit([await publish('v1')])
    await decide()
    await finish()
    await swarm.reopen()
    swarm.onTurnStart('coordinator')
    writeFileSync(join(workspaceRoot, 'report.html'), 'external change')
    if (retasked) await task('reopen', { task_id: 'qa' })
    board.transitionMember('builder', { type: 'resume_working' })
    const work = await post('@builder second round', undefined, ['@builder'])
    expect(board.member('builder')!.last_nudged_seq).toBeLessThan(work.seq)
    await swarm.executeTool('builder', 'read_board', { seqs: [work.seq] })
    expect(board.member('builder')!.last_read_seq).toBeLessThan(work.seq)
    if (retasked) {
      await expect(post('[done] second', 'close-two')).rejects.toThrow(/qa:.*submit/i)
      expect(board.finished).toBe(false)
    } else {
      await expect(post('[done] second', 'close-two')).resolves.toMatchObject({ ok: true })
      expect(board.finished).toBe(true)
    }
  },
)

it('checks evidence again before finalizing a durable done post and validates a duplicate retry', async () => {
  const { board, assign, submit, decide, publish, finish, workspaceRoot } = await market()
  await assign()
  await submit([await publish('v1')])
  await decide()
  const off = board.onPost((post) => {
    if (post.text.startsWith('[done]'))
      writeFileSync(join(workspaceRoot, 'report.html'), 'changed on append')
  })
  await expect(finish()).rejects.toThrow(/qa:.*submit/i)
  off()
  expect(board.finished).toBe(false)
  await expect(finish()).rejects.toThrow(/qa:.*submit/i)
  await submit([await publish('v2')])
  await decide()
  await expect(finish()).resolves.toMatchObject({ ok: true, duplicate: true })
  expect(board.finished).toBe(true)
  expect(board.posts().filter((p) => p.text.startsWith('[done]'))).toHaveLength(1)
  expect(board.events.all().filter((e) => e.type === 'swarm_finished')).toHaveLength(1)
})

it('guides reassignment after loss of a role without revoking a completed approval', async () => {
  const { board, assign, submit, publish, decide, task, finish } = await market()
  await assign()
  const proof = await publish('v1')
  await submit([proof])
  await decide()
  await task('create', {
    id: 'more',
    thread_id: 'report',
    title: 'More checks',
    owner: 'builder',
    reviewer_id: 'inspector',
    review_policy: 'independent',
  })
  board.transitionMember('inspector', { type: 'kill' })
  await expect(finish()).rejects.toThrow(/more:.*assign_reviewer/i)
  board.transitionMember('builder', { type: 'kill' })
  await expect(finish()).rejects.toThrow(/more:.*assign.*worker/i)
  expect(board.tasks.getTask('qa')?.state).toBe('done')
})

it.each(['payload', 'outer'] as const)(
  'accepts observed %s assignment fields while preserving role and revision checks',
  async (form) => {
    const { board, swarm, task, get } = await market()
    await task('create', {
      id: 'extra',
      thread_id: 'report',
      title: 'Verify',
      review_policy: 'independent',
    })
    const apply = (task_op: string, fields: Record<string, string>, actor = 'coordinator') =>
      swarm.executeTool(actor, 'swarm', {
        action: 'task',
        task_op,
        task_id: 'extra',
        ...(form === 'payload' ? { payload: JSON.stringify(fields) } : fields),
      })
    const owner = (name: string): Record<string, string> =>
      form === 'payload' ? { worker: name } : { owner: name }
    const reviewer = (name: string): Record<string, string> =>
      form === 'payload' ? { reviewer: name } : { reviewer_id: name }
    const before = board.tasksSnapshot()
    await expect(apply('assign', owner('inspector'))).rejects.toThrow(/cannot own/i)
    await expect(apply('assign_reviewer', reviewer('builder'))).rejects.toThrow(/verifier/i)
    await expect(apply('assign', owner('builder'), 'builder')).rejects.toThrow(/coordinator/i)
    expect(board.tasksSnapshot()).toEqual(before)
    await apply('assign', owner('builder'))
    await apply('assign_reviewer', reviewer('inspector'))
    const signed = get('extra')
    expect(signed).toMatchObject({ owner: 'builder', reviewer_id: 'inspector', revision: 3 })
    await expect(
      task('assign_reviewer', { task_id: 'extra', reviewer_id: 'inspector', expected_revision: 1 }),
    ).rejects.toThrow(/revision conflict/)
    expect(get('extra')).toEqual(signed)
  },
)

it.each(['assigned', 'submitted', 'approved'] as const)(
  'preserves the %s version when a bare owner assignment is repeated across input forms',
  async (phase) => {
    const { assign, board, decide, get, submit, swarm, task } = await market()
    await task('assign', { task_id: 'qa', worker: 'builder' })
    if (phase !== 'assigned') await submit([{ seq: 1 }])
    if (phase === 'approved') await decide()
    const before = board.tasksSnapshot()
    const head = board.head
    const repeat = () =>
      swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign',
        task_id: 'qa',
        owner: 'builder',
      })
    const results = await Promise.all([repeat(), assign()])
    expect(board.tasksSnapshot()).toEqual(before)
    expect(board.head).toBe(head)
    for (const result of results) expect(result).toMatchObject({ duplicate: true, task: get() })
    const owner = { task_id: 'qa', owner: 'builder' }
    await expect(
      task('assign', { ...owner, expected_revision: get().revision - 1 }),
    ).rejects.toThrow(/revision conflict/)
    if (phase === 'submitted') await decide()
    if (phase !== 'assigned') expect(get().accepted_submission_id).not.toBeNull()
    await task('assign', { ...owner, brief: 'Check the corrected inputs' })
    expect(board.head).toBe(head + 1)
    expect(get()).toMatchObject({ state: 'in_progress', accepted_submission_id: null })
  },
)

it('treats assigning the same owner in a new round as fresh work needing approval', async () => {
  const { assign, submit, decide, finish, swarm, board, post, get } = await market()
  await assign()
  await submit([{ seq: 1 }])
  await decide()
  await finish()
  await swarm.reopen()
  swarm.onTurnStart('coordinator')
  board.transitionMember('builder', { type: 'resume_working' })
  await assign()
  expect(get()).toMatchObject({ state: 'in_progress', accepted_submission_id: null })
  await expect(assign()).resolves.toMatchObject({ duplicate: true })
  const work = await post('@builder Check the revised data', undefined, ['@builder'])
  await swarm.executeTool('builder', 'read_board', { seqs: [work.seq] })
  await expect(post('[done] next round')).rejects.toThrow(/qa:.*submit/i)
})

it('activates a preselected owner on a new todo task', async () => {
  const { task, get } = await market()
  await task('create', { id: 'new', title: 'Page', thread_id: 'report', owner: 'builder' })
  expect(get('new').state).toBe('todo')
  await task('assign', { task_id: 'new', owner: 'builder' })
  expect(get('new').state).toBe('in_progress')
})

it('rejects conflicting names before assignment and preserves the original retry identity', async () => {
  const { swarm, board, task } = await market()
  const attempt = (
    top: Record<string, string>,
    fields: Record<string, unknown>,
    task_op = 'assign',
  ) =>
    swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op,
      task_id: 'qa',
      ...top,
      payload: JSON.stringify(fields),
    })
  const before = board.tasksSnapshot()
  await expect(attempt({ owner: 'builder' }, { worker: 'inspector' })).rejects.toThrow(
    /conflicting owner/,
  )
  await expect(attempt({}, { owner: 'builder', worker: 'inspector' })).rejects.toThrow(
    /conflicting owner/,
  )
  await expect(
    attempt({ reviewer_id: 'inspector' }, { reviewer_id: null }, 'assign_reviewer'),
  ).rejects.toThrow(/conflicting reviewer_id/)
  await expect(
    attempt({}, { reviewer_id: 'inspector', reviewer: 'builder' }, 'assign_reviewer'),
  ).rejects.toThrow(/conflicting reviewer_id/)
  await expect(attempt({ owner: 'builder' }, { state: 'in_progress' }, 'update')).rejects.toThrow(
    /assign/,
  )
  await expect(attempt({}, { reviewer: null }, 'assign_reviewer')).rejects.toThrow()
  expect(board.tasksSnapshot()).toEqual(before)
  const common = { task_id: 'qa', request_id: 'first-owner', brief: 'check totals' }
  await task('assign', { ...common, worker: 'builder' })
  const after = board.tasksSnapshot()
  const head = board.head
  await attempt({ owner: 'builder' }, common)
  expect(board.tasksSnapshot()).toEqual(after)
  expect(board.head).toBe(head)
})

it('tells both participants how to handle a request for a verifier to write files', async () => {
  const { swarm, board, adapter } = await market()
  const brief = 'Create qa/check.py and save the report to qa/.'
  const added = await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    name: 'numbers-check',
    role: 'verifier',
    brief,
  })
  expect(added).toHaveProperty('note', expect.stringMatching(/read.only.*permissions.*worker/i))
  const actual = adapter
    .getConversationsSnapshot()
    ['numbers-check']!.messages.find((m) => m.role === 'user')?.content
  expect(actual).toContain(brief)
  expect(actual).toMatch(/read.only.*permissions.*worker/i)
  expect(board.posts().at(-1)?.text).toBe('@numbers-check ' + brief)
})

it('expires a previous review grant when the same reviewer returns to an open task', async () => {
  const { board, assign, get } = await market()
  await assign()
  board.transitionMember('inspector', { type: 'stop', waitSince: board.head })
  const request = {
    agent: 'builder',
    to: ['@inspector'],
    text: 'Review',
    task_id: 'qa',
    deferBroadcast: true,
  }
  const initial = get().assignment_version
  const first = await board.append(request)
  const reviewer = board.member('inspector')
  expect(board.concerns(reviewer, first.message)).toBe(true)
  const reassign = (reviewer_id: string | null) =>
    board.tasks.updateTask('coordinator', { task_id: 'qa', reviewer_id }, 'task_reviewer_assigned')
  reassign(null)
  const current = reassign('inspector')
  expect(current.assignment_version).toBeGreaterThan(initial)
  expect(board.concerns(reviewer, first.message)).toBe(false)
  const replacement = await board.append(request)
  expect(board.rawPostBySeq(replacement.seq)?.route?.targets).toEqual([
    { member: 'inspector', authority: 'review', assignment_version: current.assignment_version },
  ])
  expect(board.concerns(reviewer, replacement.message)).toBe(true)
})

it('only delegates recovery to the current owner and reviewer on an open assignment', async () => {
  const { board, swarm, assign, get, decide, submit, publish } = await market()
  await assign()
  board.transitionMember('inspector', { type: 'stop', waitSince: board.head })
  const post = (taskId?: string) =>
    swarm.executeTool('builder', 'post_message', {
      text: 'Review requested',
      to: ['@inspector'],
      ...(taskId ? { task_id: taskId } : {}),
    })
  expect((await post()).suppressed).toEqual(['inspector'])
  const version = get().assignment_version
  const result = await post('qa')
  expect(result.suppressed).toBeUndefined()
  const message = board.posts().find((p) => p.seq === result.seq)
  expect(message?.route?.targets).toEqual([
    { member: 'inspector', authority: 'review', assignment_version: version },
  ])
  board.transitionMember('inspector', { type: 'start_turn' })
  await submit([await publish('ready')])
  await decide()
  expect(get().state).toBe('done')
  board.transitionMember('inspector', { type: 'stop', waitSince: board.head })
  expect(board.concerns(board.member('inspector'), message)).toBe(false)
  expect((await post('qa')).suppressed).toEqual(['inspector'])
})
