import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NATIVE_MEMBER_KEYS } from '@shared'
import { validateRuntimeFileShape } from '@host/persistence'
import {
  Board,
  BoardStorageError,
  inspectPersistedSwarmMemberBySession,
  readPersistedSwarmStatus,
} from '@host/board'

const tempDirs: string[] = []

function makeTempDir(prefix = 'swarmbeat-t01-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function seedFixtureBoard(dir: string) {
  const board = new Board({ dir, swarmId: 'probe', workspaceRoot: dir })
  board.addMember({
    name: 'coordinator',
    role: 'coordinator',
    conversation_id: 'c0',
    dsh_session_id: 'c0',
    status: 'waiting',
  })
  board.addMember({
    name: 'alpha',
    role: 'worker',
    conversation_id: 'c1',
    dsh_session_id: 'c1',
    status: 'waiting',
  })
  return board
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 01 metadata corruption protection', () => {
  it('rejects non-boolean finished metadata in an otherwise valid runtime', () => {
    const runtime = { swarm_id: 'probe', members: {}, finished: false }
    expect(validateRuntimeFileShape(runtime)).toEqual(runtime)
    expect(validateRuntimeFileShape({ ...runtime, finished: 'no' })).toBeNull()
  })

  it('rejects a non-boolean finished flag on mount without rewriting either metadata file', () => {
    const dir = makeTempDir()
    const board = seedFixtureBoard(dir)
    board.close()
    const members = readFileSync(board.membersFile)
    const runtime = JSON.parse(readFileSync(board.runtimeFile, 'utf8')) as Record<string, unknown>
    const corrupt = Buffer.from(JSON.stringify({ ...runtime, finished: 'no' }))
    writeFileSync(board.runtimeFile, corrupt)

    for (const readOnly of [true, false]) {
      expect(() =>
        new Board({ dir, swarmId: 'probe', workspaceRoot: dir, readOnly }).close(),
      ).toThrow(new BoardStorageError('invalid_schema', 'runtime'))
      expect(readFileSync(board.runtimeFile)).toEqual(corrupt)
      expect(readFileSync(board.membersFile)).toEqual(members)
    }
  })

  it('preserves truncated members.json byte-for-byte and refuses to revive killed alpha', async () => {
    const dir = makeTempDir()
    const board = seedFixtureBoard(dir)
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha draft' })
    board.transitionMember('alpha', { type: 'kill' })
    expect(board.member('alpha')?.killed).toBe(true)
    board.close()

    const membersPath = join(dir, 'members.json')
    const fragment = readFileSync(membersPath, 'utf8').slice(0, 17)
    writeFileSync(membersPath, fragment, 'utf8')

    expect(readPersistedSwarmStatus(dir)).toBe('corrupt')
    expect(() => inspectPersistedSwarmMemberBySession(dir, 'c1')).toThrow()
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir, readOnly: true })).toThrow()
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow()
    expect(readFileSync(membersPath, 'utf8')).toBe(fragment)
  })

  it('preserves truncated runtime.json byte-for-byte and refuses to reopen finished board', async () => {
    const dir = makeTempDir()
    const board = seedFixtureBoard(dir)
    await board.append({ agent: 'coordinator', to: [], text: '[done] checked' })
    board.setFinished(true)
    board.close()

    const runtimePath = join(dir, 'runtime.json')
    const fragment = readFileSync(runtimePath, 'utf8').slice(0, 17)
    writeFileSync(runtimePath, fragment, 'utf8')

    expect(readPersistedSwarmStatus(dir)).toBe('corrupt')
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir, readOnly: true })).toThrow()
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow()
    expect(readFileSync(runtimePath, 'utf8')).toBe(fragment)
  })

  it('emits typed diagnostic without leaking absolute paths or raw contents', () => {
    const dir = makeTempDir('secret-path-check-')
    writeFileSync(join(dir, 'members.json'), '{"title":"SECRET_TEXT"', 'utf8')
    writeFileSync(
      join(dir, 'runtime.json'),
      JSON.stringify({
        swarm_id: 'probe',
        created_at: new Date().toISOString(),
        finished: false,
        members: {},
      }),
      'utf8',
    )

    let caught: unknown
    try {
      new Board({ dir, swarmId: 'probe', workspaceRoot: dir })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    const msg = (caught as Error).message
    expect(msg).not.toContain(dir)
    expect(msg).not.toContain('SECRET_TEXT')
    expect(caught).toMatchObject({
      diagnostic: {
        code: 'corrupt_json',
        file: 'members',
      },
    })
  })

  it('treats missing members.json on an existing board as missing_required_file while brand-new dir succeeds', async () => {
    const freshDir = makeTempDir()
    const fresh = new Board({ dir: freshDir, swarmId: 'fresh', workspaceRoot: freshDir })
    fresh.close()

    const brokenDir = makeTempDir()
    const board = seedFixtureBoard(brokenDir)
    await board.append({ agent: 'coordinator', to: [], text: 'hello' })
    board.close()
    rmSync(join(brokenDir, 'members.json'))

    expect(readPersistedSwarmStatus(brokenDir)).toBe('corrupt')
    expect(() => new Board({ dir: brokenDir, swarmId: 'probe', workspaceRoot: brokenDir })).toThrow(
      /missing|members/i,
    )
  })

  it('rejects invalid schema shapes in members.json and runtime.json without overwriting', () => {
    const dir = makeTempDir()
    const badMembers = JSON.stringify({ title: 123, members: [] })
    writeFileSync(join(dir, 'members.json'), badMembers, 'utf8')
    writeFileSync(
      join(dir, 'runtime.json'),
      JSON.stringify({
        swarm_id: 'probe',
        created_at: new Date().toISOString(),
        finished: 'no',
        members: {},
      }),
      'utf8',
    )
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow()
    expect(readFileSync(join(dir, 'members.json'), 'utf8')).toBe(badMembers)
  })

  it('loads legacy boards with omitted optional fields and legacy verifier role cleanly and recovers valid backup copies', async () => {
    const dir = makeTempDir()
    const legacyMembers = {
      title: 'Legacy',
      members: {
        coordinator: {
          conversation_id: 'c0',
          model: 'm1',
          role: 'coordinator',
          wake_mode: 'mentions',
          wait_since: 0,
          last_read_seq: 0,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: false,
          added_by: null,
          channels: [],
          desired_state: '',
          desired_model: '',
          applied_model: 'm1',
          phase: 'waiting',
        },
        reviewer: {
          conversation_id: 'c2',
          model: 'm1',
          role: 'verifier',
          wake_mode: 'mentions',
          wait_since: 0,
          last_read_seq: 0,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: false,
          added_by: 'coordinator',
          channels: [],
          desired_state: '',
          desired_model: '',
          applied_model: 'm1',
          phase: 'waiting',
        },
      },
    }
    const membersRaw = JSON.stringify(legacyMembers)
    writeFileSync(join(dir, 'members.json'), membersRaw, 'utf8')

    const readOnly = new Board({ dir, swarmId: 'legacy', workspaceRoot: dir, readOnly: true })
    expect(readOnly.member('reviewer')?.role).toBe('worker')
    expect(readFileSync(join(dir, 'members.json'), 'utf8')).toBe(membersRaw)
    readOnly.close()

    const writable = new Board({ dir, swarmId: 'legacy', workspaceRoot: dir })
    expect(writable.member('coordinator')?.role).toBe('coordinator')
    writable.setTitle('Recovered')
    writable.close()

    const rewritten = JSON.parse(readFileSync(join(dir, 'members.json'), 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    expect(Object.keys(rewritten.members['reviewer']!).sort()).toEqual(
      [...NATIVE_MEMBER_KEYS].sort(),
    )
    expect(rewritten.members['reviewer']!['role']).toBe('worker')
  })

  it('rejects corrupt tasks.json preserving bytes, missing runtime.json on existing boards, and stripped v2 public_role', async () => {
    const dir = makeTempDir('swarmbeat-a05-a07-')
    const board = seedFixtureBoard(dir)
    board.addMember({
      name: 'api-reviewer',
      role: 'worker',
      duty: 'verifier',
      public_role: 'verifier',
      conversation_id: 'c2',
      status: 'waiting',
    })
    board.tasks.createThread('coordinator', { id: 'th', title: 'Main' })
    board.tasks.createTask('coordinator', { id: 't1', thread_id: 'th', title: 'Check' })
    await board.append({ agent: 'coordinator', to: [], text: '[done] closed' })
    board.setFinished(true)
    board.close()

    const tasksPath = join(dir, 'tasks.json')
    const validTasks = readFileSync(tasksPath, 'utf8')
    writeFileSync(tasksPath, '{"tasks":', 'utf8')
    expect(readPersistedSwarmStatus(dir)).toBe('corrupt')
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow(/tasks/i)
    expect(readFileSync(tasksPath, 'utf8')).toBe('{"tasks":')
    writeFileSync(tasksPath, validTasks, 'utf8')

    const runtimePath = join(dir, 'runtime.json')
    const validRuntime = readFileSync(runtimePath, 'utf8')
    const stripped = JSON.parse(validRuntime) as {
      members: Record<string, { duty?: string; public_role?: string }>
    }
    delete stripped.members['api-reviewer']?.duty
    delete stripped.members['api-reviewer']?.public_role
    writeFileSync(runtimePath, JSON.stringify(stripped), 'utf8')
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow(/public_role/i)

    rmSync(runtimePath)
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow(/runtime/i)
  })

  it('rejects missing tasks.json with committed events, foreign swarmId snapshots, and rolled-back snapshots (B02/B09/B16)', async () => {
    const dir = makeTempDir('swarmbeat-r2-tasks-rec-')
    const board = seedFixtureBoard(dir)
    board.addMember({
      name: 'author',
      role: 'worker',
      conversation_id: 'c1',
      status: 'waiting',
    })
    board.addMember({
      name: 'rev',
      role: 'worker',
      duty: 'verifier',
      conversation_id: 'c2',
      status: 'waiting',
    })
    board.tasks.createThread('coordinator', { id: 'th', title: 'Main' })
    board.tasks.createTask('coordinator', {
      id: 't1',
      thread_id: 'th',
      title: 'Initial',
      owner: 'author',
      reviewer_id: 'rev',
      review_policy: 'independent',
    })
    const post = await board.append({ agent: 'coordinator', to: [], text: 'evidence post' })
    const sub = board.tasks.recordSubmission('author', {
      task_id: 't1',
      seq: post.seq,
      evidence: [{ seq: post.seq }],
    })
    const tasksPath = join(dir, 'tasks.json')
    const beforeVerdict = readFileSync(tasksPath, 'utf8')
    const valid = board.tasks.recordVerdict('rev', {
      task_id: 't1',
      submission_id: sub.submission.id,
      expected_revision: sub.task.revision,
      assignment_version: sub.task.assignment_version,
      decision: 'accepted',
      reason: 'verified',
      evidence: [{ seq: post.seq }],
    })
    expect(valid.task.state).toBe('done')
    const afterVerdict = readFileSync(tasksPath, 'utf8')
    board.close()

    rmSync(tasksPath)
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow(
      /tasks\.json missing with committed/i,
    )

    const foreign = JSON.parse(afterVerdict) as { swarmId: string }
    foreign.swarmId = 'other-board'
    writeFileSync(tasksPath, JSON.stringify(foreign), 'utf8')
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow(/other-board/i)

    writeFileSync(tasksPath, beforeVerdict, 'utf8')
    expect(() => new Board({ dir, swarmId: 'probe', workspaceRoot: dir })).toThrow(
      /eventHead \d+ < committed task event|missing committed/i,
    )

    writeFileSync(tasksPath, afterVerdict, 'utf8')
    const clean = new Board({ dir, swarmId: 'probe', workspaceRoot: dir })
    try {
      expect(clean.tasks.getTask('t1')?.state).toBe('done')
    } finally {
      clean.close()
    }
  })
})
