import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_MEMBER_KEYS, type BoardRecord } from '@shared'
import {
  Board,
  inspectPersistedSwarmMemberBySession,
  inspectPersistedSwarmStatus,
  isBoardStorageError,
} from '@host/board'
import {
  BOARD_MIGRATION_DIR,
  BOARD_MIGRATION_JOURNAL_REL,
  BOARD_MIGRATION_LATEST_BACKUP_REL,
  BoardWriterLease,
  createHostIo,
  createStorageMigration,
  DEFAULT_BOARD_FORMAT_READERS,
  hasPersistedBoardData,
  inspectInterruptedBoardMigration,
  loadValidatedBoardMetadata,
  migrateBoardUnderLease,
  resolveBoardConversionChain,
  type BoardFormatConverter,
  type BoardFormatPolicy,
  type BoardMigrationFaultHooks,
  DEFAULT_BOARD_FORMAT_POLICY,
} from '@host/persistence'
import { saveV1Fixture } from './storage-migration-fixture.ts'

const tempDirs: string[] = []

function makeTempDir(prefix = 'swarmbeat-mig-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function snapshotDirBytes(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(full, rel)
      else if (entry.isFile()) out[rel] = readFileSync(full).toString('base64')
    }
  }
  if (existsSync(dir)) walk(dir, '')
  return out
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

it('includes deep/raw.dat bytes in board migration snapshots', () => {
  const dir = makeTempDir()
  mkdirSync(join(dir, 'deep'))
  writeFileSync(join(dir, 'deep', 'raw.dat'), Buffer.from([0x00, 0xff, 0x01]))
  expect(snapshotDirBytes(dir)).toEqual({ 'deep/raw.dat': 'AP8B' })
})

describe('Board format detection and storage migration', () => {
  const manifest = 'manifests/50ba71ae-6cff-4773-84dc-fc3575279664.json'

  function seedLegacy(version: 1 | 2, finished = true) {
    const dir = makeTempDir()
    const swarmId = 'legacy'
    const time = '2026-12-25T00:00:00Z'
    writeFileSync(
      join(dir, 'members.json'),
      JSON.stringify({
        title: 'Legacy',
        members: {
          coordinator: { role: 'coordinator', conversation_id: swarmId },
          reviewer: { role: version === 1 ? 'verifier' : 'worker', conversation_id: 'old' },
        },
      }),
    )
    writeFileSync(
      join(dir, 'runtime.json'),
      JSON.stringify({
        format_version: version,
        swarm_id: swarmId,
        created_at: time,
        finished,
        members: {
          coordinator: { status: 'waiting' },
          reviewer: {
            status: 'stopped',
            ...(version === 2 ? { public_role: 'verifier', duty: 'verifier' } : {}),
          },
        },
      }),
    )
    writeFileSync(
      join(dir, 'board.jsonl'),
      [
        JSON.stringify({ seq: 1, agent: 'coordinator', text: '@all old post', time }),
        JSON.stringify({
          seq: 3,
          agent: 'coordinator',
          control: { op: 'create', channel: 'legacy', topic: 'notes' },
          time,
        }),
        '',
      ].join('\n'),
    )
    writeFileSync(
      join(dir, 'receipts.jsonl'),
      JSON.stringify({
        seq: 1,
        type: 'targets',
        agent: 'coordinator',
        resolved: ['reviewer'],
        unresolved: [],
        warnings: [],
        round_start_seq: 0,
        time,
      }) + '\n',
    )
    writeFileSync(
      join(dir, 'seq-floor.json'),
      JSON.stringify({ floor: 6, committed: 3, skipped: [2] }),
    )
    mkdirSync(join(dir, 'manifests'))
    writeFileSync(join(dir, manifest), '{"version":1}\n')
    return { dir, swarmId }
  }

  function runtimeOf(dir: string) {
    return JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as Record<string, unknown>
  }

  it('initializes a new writable Board directly at format 3 without a migration run', () => {
    const dir = makeTempDir()
    const options = { dir, swarmId: 'new' }
    new Board({ ...options, readOnly: true }).close()
    expect(snapshotDirBytes(dir)).toEqual({})
    const board = new Board(options)
    expect(runtimeOf(dir)).toMatchObject({ format_version: 3, legacy_through_seq: 0 })
    board.addMember({ name: 'coordinator', role: 'coordinator' })
    board.close()
    expect(runtimeOf(dir)).toMatchObject({ format_version: 3, legacy_through_seq: 0 })
    expect(existsSync(join(dir, BOARD_MIGRATION_DIR))).toBe(false)
  })

  it.each([1, 2] as const)(
    'upgrades v%i to format 3 under lease with a stable log boundary and verified metadata backup',
    (version) => {
      const options = seedLegacy(version)
      const { dir } = options
      const before = snapshotDirBytes(dir)
      expect(inspectPersistedSwarmStatus(dir)).toEqual({ status: 'finished' })
      const ro = new Board({ ...options, readOnly: true })
      expect(ro.posts()).toHaveLength(1)
      ro.close()
      expect(snapshotDirBytes(dir)).toEqual(before)
      const lease = BoardWriterLease.acquire(dir)
      try {
        expect(() => new Board(options)).toThrow(/locked/i)
      } finally {
        lease.release()
      }
      expect(snapshotDirBytes(dir)).toEqual(before)
      const board = new Board(options)
      expect(runtimeOf(dir)).toMatchObject({ format_version: 3, legacy_through_seq: 3 })
      expect(board.member('reviewer')?.role).toBe('worker')
      expect(board.member('reviewer')?.duty).toBe(version === 2 ? 'verifier' : undefined)
      if (version === 1) expect(board.member('reviewer')?.legacy_role_origin).toBe('verifier')
      board.setFinished(false)
      board.close()
      const pointer = JSON.parse(
        readFileSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL), 'utf8'),
      ) as { backupPath: string }
      expect(pointer).toMatchObject({ fromVersion: version, toVersion: 3 })
      const backup = snapshotDirBytes(join(dir, BOARD_MIGRATION_DIR, pointer.backupPath))
      expect(backup).toMatchObject(before)
      const after = snapshotDirBytes(dir)
      for (const file of ['board.jsonl', 'receipts.jsonl', 'seq-floor.json', manifest])
        expect(after[file]).toBe(before[file])
      new Board(options).close()
      expect(runtimeOf(dir)).toMatchObject({
        format_version: 3,
        legacy_through_seq: 3,
        finished: false,
      })
      expect(snapshotDirBytes(dir)[BOARD_MIGRATION_LATEST_BACKUP_REL]).toBe(
        after[BOARD_MIGRATION_LATEST_BACKUP_REL],
      )
    },
  )

  it('reopens mixed format 3 history without moving the boundary or rewriting either generation', () => {
    const options = seedLegacy(2)
    const { dir } = options
    const first = new Board(options)
    first.setFinished(false)
    first.close()
    const path = join(dir, 'board.jsonl')
    const legacy = readFileSync(path, 'utf8')
    const direct = {
      seq: 7,
      agent: 'reviewer',
      text: 'Checked @all',
      time: '2026-12-28T00:00:00Z',
      route: {
        selectors: ['@coordinator'],
        targets: [{ member: 'coordinator', authority: 'notify' }],
      },
    }
    const note = {
      seq: 8,
      agent: 'coordinator',
      text: '@reviewer as context',
      time: '2026-12-28T00:01:00Z',
      route: { selectors: [], targets: [] },
    }
    const log = legacy + JSON.stringify(direct) + '\n' + JSON.stringify(note) + '\n'
    writeFileSync(path, log)
    writeFileSync(
      join(dir, 'seq-floor.json'),
      JSON.stringify({ floor: 8, committed: 8, skipped: [2, 4, 5, 6] }),
    )
    const before = snapshotDirBytes(dir)
    const oldPolicy = buildPolicy({ readable: [1, 2], compatible: [1, 2] })
    expect(() => new Board({ ...options, formatPolicy: oldPolicy })).toThrow(/format_version 3/i)
    expect(inspectPersistedSwarmStatus(dir)).toEqual({ status: 'unfinished' })
    expect(inspectPersistedSwarmMemberBySession(dir, 'old')?.name).toBe('reviewer')
    const ro = new Board({ ...options, readOnly: true })
    expect(ro.posts()).toMatchObject([{ seq: 1, text: '@all old post' }, direct, note])
    expect(ro.posts()[0]).not.toHaveProperty('route')
    ro.close()
    expect(snapshotDirBytes(dir)).toEqual(before)
    const reopened = new Board(options)
    reopened.setMonitorConfig('passive')
    reopened.close()
    expect(runtimeOf(dir)).toMatchObject({ format_version: 3, legacy_through_seq: 3 })
    expect(readFileSync(path, 'utf8')).toBe(log)
  })

  it.each([undefined, null, false])(
    'blocks format 3 posts with route %s after legacy controls on status, resume and both mount paths',
    (route) => {
      const options = seedLegacy(2)
      const { dir } = options
      writeFileSync(
        join(dir, 'runtime.json'),
        JSON.stringify({ ...runtimeOf(dir), format_version: 3, legacy_through_seq: 1 }),
      )
      expect(inspectPersistedSwarmStatus(dir)).toEqual({ status: 'finished' })
      const path = join(dir, 'board.jsonl')
      const post = JSON.stringify({
        seq: 5,
        agent: 'coordinator',
        text: '@all',
        time: 'now',
        route,
      })
      expect(() =>
        loadValidatedBoardMetadata({
          ...options,
          membersFile: join(dir, 'members.json'),
          runtimeFile: join(dir, 'runtime.json'),
          defaultCreatedAt: 'now',
          records: [JSON.parse(post) as BoardRecord],
        }),
      ).toThrow(/route/i)
      writeFileSync(path, readFileSync(path, 'utf8') + post + '\n')
      const before = snapshotDirBytes(dir)
      expect(inspectPersistedSwarmStatus(dir)).toMatchObject({
        status: 'corrupt',
        diagnostic: { code: 'invalid_schema', file: 'board' },
      })
      expect(() => inspectPersistedSwarmMemberBySession(dir, 'old')).toThrow(/route/i)
      for (const readOnly of [true, false])
        expect(() => new Board({ ...options, readOnly })).toThrow(/route/i)
      expect(snapshotDirBytes(dir)).toEqual(before)
    },
  )

  it.each([undefined, -1, 1.5, '3', 7])(
    'rejects an invalid format 3 legacy boundary %s without writing',
    (legacy_through_seq) => {
      const options = seedLegacy(2)
      const { dir } = options
      writeFileSync(
        join(dir, 'runtime.json'),
        JSON.stringify({ ...runtimeOf(dir), format_version: 3, legacy_through_seq }),
      )
      const before = snapshotDirBytes(dir)
      expect(inspectPersistedSwarmStatus(dir)).toMatchObject({
        status: 'corrupt',
        diagnostic: { code: 'invalid_schema', file: 'runtime' },
      })
      expect(() => new Board(options)).toThrow()
      expect(snapshotDirBytes(dir)).toEqual(before)
    },
  )

  function migrationFailure(input: Parameters<typeof migrateBoardUnderLease>[0]) {
    try {
      migrateBoardUnderLease(input)
    } catch (error) {
      if (isBoardStorageError(error)) return error
      throw error
    }
    throw new Error('Expected the board migration to fail')
  }

  function interruptMigration(finished = true) {
    const options = seedLegacy(2, finished)
    const lease = BoardWriterLease.acquire(options.dir)
    try {
      expect(() =>
        migrateBoardUnderLease({
          ...options,
          lease,
          faultHooks: {
            onAfterWriteJournal: () => {
              throw new Error('pause migration')
            },
          },
        }),
      ).toThrow('pause migration')
    } finally {
      lease.release()
    }
    return options
  }

  it.each(['unfinished', 'finished', 'damaged'])(
    'checks automatic recovery eligibility for an interrupted %s board without writing',
    async (state) => {
      const { dir } = interruptMigration(state === 'finished')
      if (state === 'damaged') writeFileSync(join(dir, BOARD_MIGRATION_JOURNAL_REL), '{}')
      const before = snapshotDirBytes(dir)
      const ctx = new Context()
      const io = createHostIo(ctx)
      const migration = createStorageMigration(ctx, io)
      try {
        expect(migration.canAutoRecoverInterruptedBoard(dir)).toBe(state === 'unfinished')
        expect(snapshotDirBytes(dir)).toEqual(before)
      } finally {
        migration.dispose()
        await io.dispose()
        await ctx.fiber.dispose()
      }
    },
  )

  it.each(['live', 'backup', 'journal'])(
    'preserves interrupted format 3 migration material on manifest mismatch in %s',
    (change) => {
      const options = interruptMigration()
      const { dir } = options
      const journalFile = join(dir, BOARD_MIGRATION_JOURNAL_REL)
      const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as {
        backupDir: string
        workspaceManifests?: unknown
      }
      if (change === 'live') writeFileSync(join(dir, manifest), 'changed')
      if (change === 'backup')
        writeFileSync(join(dir, BOARD_MIGRATION_DIR, journal.backupDir, manifest), 'changed')
      if (change === 'journal') {
        delete journal.workspaceManifests
        writeFileSync(journalFile, JSON.stringify(journal))
      }
      const before = snapshotDirBytes(dir)
      expect(inspectInterruptedBoardMigration(dir)).toEqual({
        present: true,
        journal: change === 'journal' ? null : journal,
      })
      const lease = BoardWriterLease.acquire(dir)
      try {
        expect(migrationFailure({ ...options, lease }).diagnostic).toMatchObject({
          code: 'migration_incomplete',
          file: 'migration',
        })
      } finally {
        lease.release()
      }
      expect(snapshotDirBytes(dir)).toEqual(before)
      expect(() => new Board(options)).toThrow(/migration/i)
      expect(snapshotDirBytes(dir)).toEqual(before)
    },
  )

  it('keeps unexpected log edits during format 3 replacement for manual recovery', () => {
    const options = seedLegacy(1)
    const { dir } = options
    const path = join(dir, 'board.jsonl')
    const changed =
      readFileSync(path, 'utf8') +
      JSON.stringify({ seq: 4, agent: 'coordinator', time: 'later', text: 'unexpected edit' }) +
      '\n'
    const lease = BoardWriterLease.acquire(dir)
    try {
      expect(() =>
        migrateBoardUnderLease({
          ...options,
          lease,
          faultHooks: {
            onBeforeReplaceFile: (name) => {
              if (name === 'board.jsonl') writeFileSync(path, changed)
            },
          },
        }),
      ).toThrow(/migration/i)
    } finally {
      lease.release()
    }
    expect(readFileSync(path, 'utf8')).toBe(changed)
    expect(existsSync(join(dir, BOARD_MIGRATION_JOURNAL_REL))).toBe(true)
    expect(() => new Board(options)).toThrow(/migration/i)
    expect(readFileSync(path, 'utf8')).toBe(changed)
  })

  it('refuses format 3 conversion when a workspace reference does not match its immutable manifest', () => {
    const options = seedLegacy(2)
    const { dir } = options
    const runtime = runtimeOf(dir)
    const members = runtime['members'] as Record<string, Record<string, unknown>>
    members['reviewer']!['workspaces'] = [
      { id: '50ba71ae-6cff-4773-84dc-fc3575279664', baseline_id: '1'.repeat(64) },
    ]
    writeFileSync(join(dir, 'runtime.json'), JSON.stringify(runtime))
    const before = snapshotDirBytes(dir)
    expect(() => new Board(options)).toThrow(/manifest/i)
    expect(snapshotDirBytes(dir)).toMatchObject(before)
    expect(existsSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL))).toBe(false)
  })

  it('detects unknown future board format v99 before normal validation across all read/write paths without mutating bytes', () => {
    const dirWithMembers = makeTempDir('swarmbeat-v99-full-')
    const runtimeV99 = JSON.stringify(
      {
        format_version: 99,
        swarm_id: 'future-board',
        created_at: '2026-12-27T00:00:00.000Z',
        finished: false,
        future_only_section: { topology: 'mesh-v99', secret: 'SECRET_V99_DATA' },
        members: {
          coordinator: { status: 'waiting', future_field: true },
          alpha: { status: 'waiting', dsh_session_id: 'sess-alpha-v99' },
        },
      },
      null,
      2,
    )
    const membersV99 = JSON.stringify(
      {
        title: 'Future Board',
        members: {
          coordinator: {
            conversation_id: 'sess-coord-v99',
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
          alpha: {
            conversation_id: 'sess-alpha-v99',
            model: 'm1',
            role: 'worker',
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
      },
      null,
      2,
    )
    writeFileSync(join(dirWithMembers, 'runtime.json'), runtimeV99, 'utf8')
    writeFileSync(join(dirWithMembers, 'members.json'), membersV99, 'utf8')
    const beforeFull = snapshotDirBytes(dirWithMembers)

    expect(hasPersistedBoardData(dirWithMembers)).toBe(true)
    const statusFull = inspectPersistedSwarmStatus(dirWithMembers)
    expect(statusFull.status).toBe('corrupt')
    expect(statusFull.diagnostic?.code).toBe('unsupported_format')

    let resumeErr: unknown
    try {
      inspectPersistedSwarmMemberBySession(dirWithMembers, 'sess-alpha-v99')
    } catch (error) {
      resumeErr = error
    }
    expect(isBoardStorageError(resumeErr)).toBe(true)
    expect(isBoardStorageError(resumeErr) && resumeErr.diagnostic.code).toBe('unsupported_format')
    expect((resumeErr as Error).message).not.toContain(dirWithMembers)
    expect((resumeErr as Error).message).not.toContain('SECRET_V99_DATA')

    let readOnlyErr: unknown
    try {
      new Board({ dir: dirWithMembers, swarmId: 'future-board', readOnly: true })
    } catch (error) {
      readOnlyErr = error
    }
    expect(isBoardStorageError(readOnlyErr) && readOnlyErr.diagnostic.code).toBe(
      'unsupported_format',
    )

    let writableErr: unknown
    try {
      new Board({ dir: dirWithMembers, swarmId: 'future-board', workspaceRoot: dirWithMembers })
    } catch (error) {
      writableErr = error
    }
    expect(isBoardStorageError(writableErr) && writableErr.diagnostic.code).toBe(
      'unsupported_format',
    )
    expect(snapshotDirBytes(dirWithMembers)).toEqual(beforeFull)

    const dirRuntimeOnly = makeTempDir('swarmbeat-v99-runtime-only-')
    const runtimeOnlyV99 = JSON.stringify({
      format_version: 99,
      swarm_id: 'future-runtime-only',
      next_gen_roster: ['coordinator'],
    })
    writeFileSync(join(dirRuntimeOnly, 'runtime.json'), runtimeOnlyV99, 'utf8')
    const beforeRuntimeOnly = snapshotDirBytes(dirRuntimeOnly)

    expect(hasPersistedBoardData(dirRuntimeOnly)).toBe(true)
    const statusRuntimeOnly = inspectPersistedSwarmStatus(dirRuntimeOnly)
    expect(statusRuntimeOnly.status).toBe('corrupt')
    expect(statusRuntimeOnly.diagnostic?.code).toBe('unsupported_format')
    expect(snapshotDirBytes(dirRuntimeOnly)).toEqual(beforeRuntimeOnly)
  })

  it('preserves 15-field members.json and reads omitted-version, v1, and v2 runtime.json without conversion', () => {
    const dirOmitted = makeTempDir('swarmbeat-v1-omitted-')
    const ws = makeTempDir('swarmbeat-ws-')
    mkdirSync(ws, { recursive: true })
    const b1 = new Board({ dir: dirOmitted, swarmId: 'v1-omitted', workspaceRoot: ws })
    b1.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c0',
      status: 'waiting',
    })
    b1.addMember({ name: 'alpha', role: 'worker', conversation_id: 'c1', status: 'waiting' })
    saveV1Fixture(b1)

    const rt1 = JSON.parse(readFileSync(join(dirOmitted, 'runtime.json'), 'utf8')) as Record<
      string,
      unknown
    >
    expect(rt1['format_version']).toBeUndefined()
    const omittedBefore = snapshotDirBytes(dirOmitted)
    const omitted = new Board({ dir: dirOmitted, swarmId: 'v1-omitted', readOnly: true })
    expect(omitted.member('alpha')?.role).toBe('worker')
    omitted.close()
    expect(snapshotDirBytes(dirOmitted)).toEqual(omittedBefore)
    const mem1 = JSON.parse(readFileSync(join(dirOmitted, 'members.json'), 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    expect(Object.keys(mem1.members['alpha']!).sort()).toEqual([...NATIVE_MEMBER_KEYS].sort())

    writeFileSync(
      join(dirOmitted, 'runtime.json'),
      JSON.stringify({ format_version: 1, ...rt1 }, null, 2),
      'utf8',
    )
    expect(inspectPersistedSwarmStatus(dirOmitted)).toEqual({ status: 'unfinished' })
    const roV1 = new Board({ dir: dirOmitted, swarmId: 'v1-omitted', readOnly: true })
    expect(roV1.member('alpha')?.role).toBe('worker')
    roV1.close()

    const dirV2 = makeTempDir('swarmbeat-v2-')
    const b2 = new Board({ dir: dirV2, swarmId: 'v2-board', workspaceRoot: ws })
    b2.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c0',
      status: 'waiting',
    })
    b2.addMember({
      name: 'reviewer',
      role: 'worker',
      duty: 'verifier',
      public_role: 'verifier',
      conversation_id: 'c2',
      status: 'waiting',
    })
    b2.close()
    const rt2 = JSON.parse(readFileSync(join(dirV2, 'runtime.json'), 'utf8')) as Record<
      string,
      unknown
    >
    delete rt2['legacy_through_seq']
    writeFileSync(join(dirV2, 'runtime.json'), JSON.stringify({ ...rt2, format_version: 2 }))
    const beforeV2 = snapshotDirBytes(dirV2)
    const roV2 = new Board({ dir: dirV2, swarmId: 'v2-board', readOnly: true })
    expect(roV2.member('reviewer')?.duty).toBe('verifier')
    roV2.close()
    expect(snapshotDirBytes(dirV2)).toEqual(beforeV2)
    expect(inspectPersistedSwarmStatus(dirV2)).toEqual({ status: 'unfinished' })
  })

  function seedRichV1Board(dir: string, ws: string, swarmId = 'rich-v1') {
    mkdirSync(ws, { recursive: true })
    writeFileSync(join(ws, 'artifact.html'), '<h1>hello stage artifact</h1>\n', 'utf8')
    const board = new Board({ dir, swarmId, workspaceRoot: ws })
    board.setTitle('Rich V1 Swarm')
    board.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'root-sess',
      dsh_session_id: 'root-sess',
      status: 'waiting',
    })
    board.addMember({
      name: 'alpha',
      role: 'worker',
      conversation_id: 'alpha-sess',
      dsh_session_id: 'alpha-sess',
      status: 'waiting',
    })
    board.tasks.createThread('coordinator', { id: 'th-1', title: 'Core' })
    board.tasks.createTask('coordinator', {
      id: 't-1',
      thread_id: 'th-1',
      title: 'Deliver artifact',
      owner: 'alpha',
    })
    return board
  }

  function makeV1ToV2Converter(
    options: {
      readonly addExtraFile?: boolean
      readonly corruptTarget?:
        'identity' | 'board_seq' | 'event_seq' | 'tasks' | 'receipts' | 'lifecycle' | 'stage_ref'
    } = {},
  ): BoardFormatConverter {
    const affectedFiles = options.addExtraFile
      ? (['members.json', 'runtime.json', 'swarm_view/view.json'] as const)
      : (['members.json', 'runtime.json'] as const)
    return {
      fromVersion: 1,
      toVersion: 2,
      affectedFiles:
        options.corruptTarget === 'board_seq'
          ? ['runtime.json', 'board.jsonl']
          : options.corruptTarget === 'event_seq'
            ? ['runtime.json', 'events.jsonl']
            : options.corruptTarget === 'tasks'
              ? ['runtime.json', 'tasks.json']
              : options.corruptTarget === 'receipts'
                ? ['runtime.json', 'receipts.jsonl']
                : options.corruptTarget === 'stage_ref'
                  ? ['runtime.json', 'stage.json']
                  : affectedFiles,
      convert: ({ files }) => {
        const members = JSON.parse(files['members.json']!.toString('utf8')) as {
          title: string
          members: Record<string, Record<string, unknown>>
        }
        const runtime = JSON.parse(files['runtime.json']!.toString('utf8')) as {
          format_version?: number
          finished: boolean
          lifecycle?: Record<string, unknown>
          members: Record<string, Record<string, unknown>>
        }
        const nextRuntimeMembers: Record<string, Record<string, unknown>> = {}
        for (const [name, nat] of Object.entries(members.members)) {
          const prevRt = runtime.members[name] ?? {}
          nextRuntimeMembers[name] = {
            ...prevRt,
            public_role: nat['role'] === 'coordinator' ? 'coordinator' : String(nat['role']),
          }
        }
        if (options.corruptTarget === 'identity') {
          delete nextRuntimeMembers['alpha']?.['public_role']
        }
        const nextRuntime = {
          ...runtime,
          format_version: 2,
          ...(options.corruptTarget === 'lifecycle'
            ? { finished: true, lifecycle: { event_seq: 999, board_seq: 999, done_seq: 999 } }
            : {}),
          members: nextRuntimeMembers,
        }
        const out: Record<string, Buffer | null> = {
          'members.json': Buffer.from(`${JSON.stringify(members, null, 2)}\n`, 'utf8'),
          'runtime.json': Buffer.from(`${JSON.stringify(nextRuntime, null, 2)}\n`, 'utf8'),
        }
        if (options.addExtraFile) {
          out['swarm_view/view.json'] = Buffer.from(
            `${JSON.stringify(
              {
                summary: 'Migrated overview',
                workstreams: [],
                milestones: [],
              },
              null,
              2,
            )}\n`,
            'utf8',
          )
        }
        if (options.corruptTarget === 'board_seq') {
          out['board.jsonl'] = Buffer.from(
            '{"seq":5,"agent":"coordinator","text":"gap","time":"2026-12-27T00:00:00.000Z"}\n{"seq":2,"agent":"coordinator","text":"out-of-order","time":"2026-12-27T00:00:00.000Z"}\n',
            'utf8',
          )
        }
        if (options.corruptTarget === 'event_seq') {
          out['events.jsonl'] = Buffer.from(
            '{"event_seq":5,"board_seq":1,"cut_phase":"between_posts","time":"2026-12-27T00:00:00.000Z","actor":"coordinator","type":"bad","data":{}}\n{"event_seq":2,"board_seq":1,"cut_phase":"between_posts","time":"2026-12-27T00:00:00.000Z","actor":"coordinator","type":"bad2","data":{}}\n',
            'utf8',
          )
        }
        if (options.corruptTarget === 'tasks') {
          const tasks = JSON.parse(files['tasks.json']!.toString('utf8')) as {
            swarmId: string
          }
          out['tasks.json'] = Buffer.from(
            JSON.stringify({ ...tasks, swarmId: 'wrong-swarm' }),
            'utf8',
          )
        }
        if (options.corruptTarget === 'receipts') {
          out['receipts.jsonl'] = Buffer.from('{not valid json\n', 'utf8')
        }
        if (options.corruptTarget === 'stage_ref') {
          out['stage.json'] = Buffer.from(
            JSON.stringify({ version: 1, stageVersion: 1, artifacts: [] }),
            'utf8',
          )
        }
        return out
      },
    }
  }

  function buildPolicy(options: {
    readonly readable?: readonly number[]
    readonly compatible?: readonly number[]
    readonly converters?: readonly BoardFormatConverter[]
  }): BoardFormatPolicy {
    const readers = new Map(DEFAULT_BOARD_FORMAT_READERS.map((r) => [r.version, r]))
    return {
      readableVersions: new Set(options.readable ?? [1, 2]),
      compatibleVersions: new Set(options.compatible ?? [2]),
      readers,
      converters: options.converters ?? [],
    }
  }

  describe('board conversion chains', () => {
    const first = { ...makeV1ToV2Converter(), affectedFiles: ['runtime.json'] as const }
    const second = { ...first, fromVersion: 2, toVersion: 3 }
    const cycle = { ...first, fromVersion: 2, toVersion: 1 }
    const mixed = ['runtime.json', 'alien.txt'] as BoardFormatConverter['affectedFiles']

    it.each([
      ['a managed step', 2, [first], [first]],
      ['an already compatible source', 1, [first], []],
      ['an empty file list', 2, [{ ...first, affectedFiles: [] }], null],
      ['an unmanaged file among managed files', 2, [{ ...first, affectedFiles: mixed }], null],
      ['a reachable multi-step target', 3, [second, first], [first, second]],
      ['an unreachable target with a cycle', 3, [first, cycle], null],
    ] as const)('resolves %s', (_scenario, target, converters, expected) => {
      const policy = buildPolicy({ readable: [1, 2, 3], compatible: [target], converters })
      expect(resolveBoardConversionChain(1, policy)).toEqual(expected)
    })
  })

  it('interprets supported older v1 format strictly in memory on read-only paths and converts only on first writable mount under the lease', async () => {
    const dir = makeTempDir('swarmbeat-ro-vs-rw-')
    const ws = makeTempDir('swarmbeat-ro-ws-')
    const board = seedRichV1Board(dir, ws)
    const brief = await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha deliver artifact',
    })
    board.recordDeliveryOutcome({ seq: brief.seq, recipient: 'alpha', status: 'admitted' })
    saveV1Fixture(board)

    const policy = buildPolicy({
      readable: [1, 2],
      compatible: [2],
      converters: [makeV1ToV2Converter({ addExtraFile: true })],
    })
    const before = snapshotDirBytes(dir)

    expect(inspectPersistedSwarmStatus(dir, policy)).toEqual({ status: 'unfinished' })
    expect(inspectPersistedSwarmMemberBySession(dir, 'alpha-sess', policy)?.name).toBe('alpha')
    const ro = new Board({ dir, swarmId: 'rich-v1', readOnly: true, formatPolicy: policy })
    expect(ro.member('alpha')?.role).toBe('worker')
    expect(ro.posts()).toHaveLength(1)
    ro.close()

    expect(snapshotDirBytes(dir)).toEqual(before)
    expect(existsSync(join(dir, BOARD_MIGRATION_DIR))).toBe(false)

    const externalLease = BoardWriterLease.acquire(dir)
    try {
      expect(
        () => new Board({ dir, swarmId: 'rich-v1', workspaceRoot: ws, formatPolicy: policy }),
      ).toThrow(/locked/i)
      expect(existsSync(join(dir, BOARD_MIGRATION_DIR))).toBe(false)
    } finally {
      externalLease.release()
    }

    const invalidated: string[] = []
    const rw = new Board({
      dir,
      swarmId: 'rich-v1',
      workspaceRoot: ws,
      formatPolicy: policy,
      onMigrationInvalidated: (d) => invalidated.push(d),
    })
    expect(rw.member('alpha')?.public_role).toBe('worker')
    expect(rw.posts()).toHaveLength(1)
    expect(rw.tasks.getTask('t-1')?.title).toBe('Deliver artifact')
    rw.close()

    expect(invalidated).toEqual([dir])
    expect(existsSync(join(dir, BOARD_MIGRATION_JOURNAL_REL))).toBe(false)
    expect(existsSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL))).toBe(true)
    const rtAfter = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as {
      format_version: number
    }
    expect(rtAfter.format_version).toBe(2)

    const latestBeforeNoop = readFileSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL), 'utf8')
    const noop = new Board({ dir, swarmId: 'rich-v1', workspaceRoot: ws, formatPolicy: policy })
    noop.close()
    expect(readFileSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL), 'utf8')).toBe(
      latestBeforeNoop,
    )
  })

  it.each([
    ['backup', 'migration', /backup failed/i],
    ['identity', 'extensions', /public_role/i],
    ['board_seq', 'board', /board\.jsonl/i],
    ['event_seq', 'events', /events\.jsonl/i],
    ['tasks', 'tasks', /swarmId/i],
    ['receipts', 'migration', /receipts\.jsonl/i],
    ['lifecycle', 'runtime', /lifecycle/i],
    ['stage_ref', 'migration', /stage\.json/i],
  ] as const)(
    'aborts before replacement on %s failure and retains the failed run',
    async (mode, file, message) => {
      const dir = makeTempDir(`swarmbeat-fail-${mode}-`)
      const ws = makeTempDir(`swarmbeat-fail-ws-${mode}-`)
      const board = seedRichV1Board(dir, ws, `swarm-${mode}`)
      const post = await board.append({
        agent: 'coordinator',
        to: ['@alpha'],
        text: '@alpha produce file',
      })
      board.recordDeliveryOutcome({ seq: post.seq, recipient: 'alpha', status: 'queued' })
      const staged = board.upsertStageArtifact({
        member: 'alpha',
        workspaceMode: 'inherit',
        dedupeKey: 'artifact.html',
        target: 'artifact.html',
        kind: 'html',
        seq: post.seq,
        title: 'Artifact',
        source: 'publish',
      })
      board.tasks.recordSubmission('alpha', {
        task_id: 't-1',
        seq: post.seq,
        evidence: [{ artifact_id: staged.artifact.id, seq: post.seq }],
      })
      saveV1Fixture(board)

      const liveFilesBefore = Object.fromEntries(
        Object.entries(snapshotDirBytes(dir)).filter(([k]) => !k.startsWith('.migration/')),
      )
      const policy = buildPolicy({
        readable: [1, 2],
        compatible: [2],
        converters: [makeV1ToV2Converter(mode === 'backup' ? {} : { corruptTarget: mode })],
      })
      const onBeforeReplaceFile = vi.fn()
      const faultHooks: BoardMigrationFaultHooks = {
        onBeforeReplaceFile,
        onBeforeBackupFile: (name) => {
          if (mode === 'backup' && name === 'runtime.json')
            throw new Error('simulated disk full on backup')
        },
      }

      const lease = BoardWriterLease.acquire(dir)
      try {
        const error = migrationFailure({ dir, swarmId: `swarm-${mode}`, lease, policy, faultHooks })
        expect(error.diagnostic).toMatchObject({ code: 'migration_failed', file })
        expect(error.message).toMatch(message)
        expect(onBeforeReplaceFile).not.toHaveBeenCalled()
      } finally {
        lease.release()
      }

      const liveFilesAfter = Object.fromEntries(
        Object.entries(snapshotDirBytes(dir)).filter(([k]) => !k.startsWith('.migration/')),
      )
      expect(liveFilesAfter, mode).toEqual(liveFilesBefore)
      expect(existsSync(join(dir, BOARD_MIGRATION_JOURNAL_REL)), mode).toBe(false)
      expect(existsSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL)), mode).toBe(false)
      const runs = join(dir, BOARD_MIGRATION_DIR, 'runs')
      const failed = readdirSync(runs)
      expect(failed).toHaveLength(1)
      expect(existsSync(join(runs, failed[0]!, 'error.json'))).toBe(true)
    },
  )

  it.each(['after_journal', 'replace_0', 'replace_1', 'before_commit'])(
    'blocks mixed-generation reads and recovers idempotently after a crash at %s',
    async (crashPoint) => {
      const dir = makeTempDir(`swarmbeat-crash-${crashPoint}-`)
      const ws = makeTempDir(`swarmbeat-crash-ws-${crashPoint}-`)
      const board = seedRichV1Board(dir, ws, `crash-${crashPoint}`)
      const brief = await board.append({
        agent: 'coordinator',
        to: ['@alpha'],
        text: '@alpha brief',
      })
      board.recordDeliveryOutcome({ seq: brief.seq, recipient: 'alpha', status: 'admitted' })
      saveV1Fixture(board)

      const policy = buildPolicy({
        readable: [1, 2],
        compatible: [2],
        converters: [makeV1ToV2Converter({ addExtraFile: true })],
      })

      const faultHooks: BoardMigrationFaultHooks = {
        onAfterWriteJournal: () => {
          if (crashPoint === 'after_journal') throw new Error('simulated crash after journal')
        },
        onAfterReplaceFile: (_file, index) => {
          if (crashPoint === 'replace_0' && index === 0) throw new Error('crash after file 0')
          if (crashPoint === 'replace_1' && index === 1) throw new Error('crash after file 1')
        },
        onBeforeCommit: () => {
          if (crashPoint === 'before_commit') throw new Error('crash before commit')
        },
      }

      const firstLease = BoardWriterLease.acquire(dir)
      try {
        expect(() =>
          migrateBoardUnderLease({
            dir,
            swarmId: `crash-${crashPoint}`,
            lease: firstLease,
            policy,
            faultHooks,
          }),
        ).toThrow(/crash/i)
      } finally {
        firstLease.release()
      }

      expect(existsSync(join(dir, BOARD_MIGRATION_JOURNAL_REL)), crashPoint).toBe(true)
      const snapWhileInterrupted = snapshotDirBytes(dir)
      const statusInterrupted = inspectPersistedSwarmStatus(dir, policy)
      expect(statusInterrupted.status, crashPoint).toBe('corrupt')
      expect(statusInterrupted.diagnostic?.code, crashPoint).toBe('migration_incomplete')
      expect(() => inspectPersistedSwarmMemberBySession(dir, 'alpha-sess', policy)).toThrow()
      expect(
        () =>
          new Board({ dir, swarmId: `crash-${crashPoint}`, readOnly: true, formatPolicy: policy }),
      ).toThrow()
      expect(snapshotDirBytes(dir), crashPoint).toEqual(snapWhileInterrupted)

      const secondLease = BoardWriterLease.acquire(dir)
      try {
        expect(() =>
          migrateBoardUnderLease({
            dir,
            swarmId: `crash-${crashPoint}`,
            lease: secondLease,
            policy,
            faultHooks: {
              onAfterReplaceFile: (_file, index) => {
                if (index === 0) throw new Error('simulated crash during recovery')
              },
            },
          }),
        ).toThrow(/crash during recovery/i)
      } finally {
        secondLease.release()
      }
      expect(existsSync(join(dir, BOARD_MIGRATION_JOURNAL_REL)), crashPoint).toBe(true)

      const recovered = new Board({
        dir,
        swarmId: `crash-${crashPoint}`,
        workspaceRoot: ws,
        formatPolicy: policy,
      })
      expect(recovered.posts()).toHaveLength(1)
      expect(recovered.deliveryDetail(brief.seq).recipients[0]?.status).toBe('admitted')
      expect(recovered.tasks.snapshot().tasks).toHaveLength(1)
      expect(recovered.events.all().filter((e) => e.type === 'task_created')).toHaveLength(1)
      recovered.close()
      expect(existsSync(join(dir, BOARD_MIGRATION_JOURNAL_REL)), crashPoint).toBe(false)
    },
  )

  it('restores original bytes and removes a newly created view when staging is corrupt', async () => {
    const restoreDir = makeTempDir('swarmbeat-restore-path-')
    const restoreWs = makeTempDir('swarmbeat-restore-ws-')
    const restoreBoard = seedRichV1Board(restoreDir, restoreWs, 'restore-board')
    await restoreBoard.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha keep original',
    })
    saveV1Fixture(restoreBoard)
    const origLive = Object.fromEntries(
      Object.entries(snapshotDirBytes(restoreDir)).filter(([k]) => !k.startsWith('.migration/')),
    )
    expect(existsSync(join(restoreDir, 'swarm_view', 'view.json'))).toBe(false)

    const policyV2 = buildPolicy({
      readable: [1, 2],
      compatible: [2],
      converters: [makeV1ToV2Converter({ addExtraFile: true })],
    })
    const l1 = BoardWriterLease.acquire(restoreDir)
    try {
      expect(() =>
        migrateBoardUnderLease({
          dir: restoreDir,
          swarmId: 'restore-board',
          lease: l1,
          policy: policyV2,
          faultHooks: {
            onAfterReplaceFile: (_file, idx) => {
              if (idx === 2) throw new Error('crash after creating view.json')
            },
          },
        }),
      ).toThrow()
    } finally {
      l1.release()
    }
    expect(existsSync(join(restoreDir, 'swarm_view', 'view.json'))).toBe(true)

    const journal = JSON.parse(
      readFileSync(join(restoreDir, BOARD_MIGRATION_JOURNAL_REL), 'utf8'),
    ) as { stagedDir: string; migrationId: string }
    writeFileSync(
      join(restoreDir, BOARD_MIGRATION_DIR, journal.stagedDir, 'runtime.json'),
      '{corrupt-staged',
      'utf8',
    )

    const compatibleV1Policy = buildPolicy({ readable: [1, 2], compatible: [1, 2] })
    const restoredBoard = new Board({
      dir: restoreDir,
      swarmId: 'restore-board',
      workspaceRoot: restoreWs,
      recoverOnMount: false,
      formatPolicy: compatibleV1Policy,
    })
    restoredBoard.close()

    const restoredLive = Object.fromEntries(
      Object.entries(snapshotDirBytes(restoreDir)).filter(([k]) => !k.startsWith('.migration/')),
    )
    expect(restoredLive).toEqual(origLive)
    expect(existsSync(join(restoreDir, 'swarm_view', 'view.json'))).toBe(false)
    expect(existsSync(join(restoreDir, BOARD_MIGRATION_JOURNAL_REL))).toBe(false)
    expect(existsSync(join(restoreDir, BOARD_MIGRATION_DIR, 'runs', journal.migrationId))).toBe(
      true,
    )
  })

  it.each([
    'board identity',
    'migration identity',
    'file list',
    'later runtime',
    'later roster',
  ] as const)('preserves the entire interrupted migration on a mismatched %s', (change) => {
    const dir = makeTempDir()
    const swarmId = 'interrupted'
    saveV1Fixture(seedRichV1Board(dir, makeTempDir(), swarmId))
    const policy = buildPolicy({ converters: [makeV1ToV2Converter()] })
    const lease = BoardWriterLease.acquire(dir)
    try {
      const run = { dir, swarmId, lease, policy }
      expect(() =>
        migrateBoardUnderLease({
          ...run,
          faultHooks: {
            onAfterWriteJournal: () => {
              throw new Error('halt after journal')
            },
          },
        }),
      ).toThrow('halt after journal')
      const edit = (file: string, fields: Record<string, unknown>) => {
        const path = join(dir, file)
        const original = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
        writeFileSync(path, JSON.stringify({ ...original, ...fields }))
      }
      if (change === 'board identity') edit(BOARD_MIGRATION_JOURNAL_REL, { swarmId: 'other' })
      if (change === 'file list')
        edit(BOARD_MIGRATION_JOURNAL_REL, { affectedFiles: ['runtime.json'] })
      if (change === 'migration identity') {
        edit(BOARD_MIGRATION_JOURNAL_REL, { migrationId: '1800000000000-12345678' })
      }
      if (change === 'later runtime') edit('runtime.json', { format_version: 99 })
      if (change === 'later roster') edit('members.json', { title: 'Recovered separately' })
      const before = snapshotDirBytes(dir)
      expect(() => migrateBoardUnderLease(run)).toThrow(/migration|journal/i)
      expect(snapshotDirBytes(dir)).toEqual(before)
    } finally {
      lease.release()
    }
  })

  it.each(['lease', 'mount'])(
    'leaves unresolved board recovery material alone when a stale backup pointer names it during %s',
    (entry) => {
      const dir = makeTempDir()
      const workspaceRoot = makeTempDir()
      const swarmId = 'preserve-runs'
      saveV1Fixture(seedRichV1Board(dir, workspaceRoot, swarmId))
      const migrationId = '1800000000000-12345678'
      const backupPath = `runs/${migrationId}`
      const folder = join(dir, BOARD_MIGRATION_DIR, backupPath)
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'failed.json'), '{}')
      writeFileSync(
        join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL),
        JSON.stringify({
          schemaVersion: 1,
          migrationId,
          backupPath,
          fromVersion: 1,
          toVersion: 2,
          completedAt: new Date().toISOString(),
        }),
      )
      const formatPolicy = buildPolicy({ converters: [makeV1ToV2Converter()] })
      if (entry === 'mount') {
        new Board({ dir, swarmId, workspaceRoot, formatPolicy }).close()
      } else {
        const lease = BoardWriterLease.acquire(dir)
        try {
          expect(
            migrateBoardUnderLease({ dir, swarmId, lease, policy: formatPolicy }),
          ).toMatchObject({
            status: 'migrated',
            fromVersion: 1,
            toVersion: 2,
          })
        } finally {
          lease.release()
        }
      }
      expect(existsSync(join(folder, 'failed.json'))).toBe(true)
      expect(readFileSync(join(folder, 'failed.json'), 'utf8')).toBe('{}')
    },
  )

  it('rotates last verified backup only after next migration succeeds and preserves all failed recovery material', async () => {
    const dir = makeTempDir('swarmbeat-backup-rotate-')
    const ws = makeTempDir('swarmbeat-backup-rotate-ws-')
    const board = seedRichV1Board(dir, ws, 'rotate-board')
    await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha step 1' })
    saveV1Fixture(board)

    const policyV2 = buildPolicy({
      readable: [1, 2],
      compatible: [2],
      converters: [makeV1ToV2Converter()],
    })
    const b2 = new Board({
      dir,
      swarmId: 'rotate-board',
      workspaceRoot: ws,
      formatPolicy: policyV2,
    })
    b2.close()

    const latest1 = JSON.parse(
      readFileSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL), 'utf8'),
    ) as { migrationId: string; backupPath: string }
    expect(existsSync(join(dir, BOARD_MIGRATION_DIR, latest1.backupPath))).toBe(true)

    const noop = new Board({
      dir,
      swarmId: 'rotate-board',
      workspaceRoot: ws,
      formatPolicy: policyV2,
    })
    noop.close()
    expect(JSON.parse(readFileSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL), 'utf8'))).toEqual(
      latest1,
    )

    const policyV3 = DEFAULT_BOARD_FORMAT_POLICY

    const failLease = BoardWriterLease.acquire(dir)
    try {
      expect(() =>
        migrateBoardUnderLease({
          dir,
          swarmId: 'rotate-board',
          lease: failLease,
          policy: policyV3,
          faultHooks: {
            onBeforeBackupFile: () => {
              throw new Error('forced v2->v3 backup failure')
            },
          },
        }),
      ).toThrow()
    } finally {
      failLease.release()
    }

    expect(JSON.parse(readFileSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL), 'utf8'))).toEqual(
      latest1,
    )
    expect(existsSync(join(dir, BOARD_MIGRATION_DIR, latest1.backupPath))).toBe(true)
    const failedRuns = readdirSync(join(dir, BOARD_MIGRATION_DIR, 'runs'))
    expect(failedRuns).toHaveLength(1)

    const b3 = new Board({
      dir,
      swarmId: 'rotate-board',
      workspaceRoot: ws,
      formatPolicy: policyV3,
    })
    b3.close()
    const latest2 = JSON.parse(
      readFileSync(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL), 'utf8'),
    ) as { migrationId: string; backupPath: string }
    expect(latest2.migrationId).not.toBe(latest1.migrationId)
    expect(existsSync(join(dir, BOARD_MIGRATION_DIR, latest2.backupPath))).toBe(true)
    expect(existsSync(join(dir, BOARD_MIGRATION_DIR, latest1.backupPath))).toBe(false)
    expect(existsSync(join(dir, BOARD_MIGRATION_DIR, 'runs', failedRuns[0]!))).toBe(true)
  })

  it('cleanly restores an interrupted v1->v2 migration of a v1 board whose runtime.json was originally absent', () => {
    const dir = makeTempDir('swarmbeat-v1-no-runtime-')
    writeFileSync(
      join(dir, 'members.json'),
      JSON.stringify(
        {
          title: 'Members-Only V1 Board',
          members: {
            coordinator: {
              conversation_id: 'root-v1',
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
            alpha: {
              conversation_id: 'alpha-v1',
              model: 'm1',
              role: 'worker',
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
        },
        null,
        2,
      ),
      'utf8',
    )
    const origLive = snapshotDirBytes(dir)
    expect(existsSync(join(dir, 'runtime.json'))).toBe(false)

    const synthRuntimeConverter: BoardFormatConverter = {
      fromVersion: 1,
      toVersion: 2,
      affectedFiles: ['members.json', 'runtime.json'],
      convert: ({ swarmId, files }) => {
        const members = JSON.parse(files['members.json']!.toString('utf8')) as {
          title: string
          members: Record<string, Record<string, unknown>>
        }
        const runtimeMembers: Record<string, Record<string, unknown>> = {}
        for (const [name, nat] of Object.entries(members.members)) {
          runtimeMembers[name] = {
            public_role: nat['role'] === 'coordinator' ? 'coordinator' : String(nat['role']),
          }
        }
        return {
          'members.json': files['members.json']!,
          'runtime.json': Buffer.from(
            `${JSON.stringify(
              {
                format_version: 2,
                swarm_id: swarmId,
                created_at: '2026-12-27T00:00:00.000Z',
                finished: false,
                members: runtimeMembers,
              },
              null,
              2,
            )}\n`,
            'utf8',
          ),
        }
      },
    }

    const policyV2 = buildPolicy({
      readable: [1, 2],
      compatible: [2],
      converters: [synthRuntimeConverter],
    })
    const lease1 = BoardWriterLease.acquire(dir)
    try {
      expect(() =>
        migrateBoardUnderLease({
          dir,
          swarmId: 'v1-no-runtime',
          lease: lease1,
          policy: policyV2,
          faultHooks: {
            onAfterReplaceFile: (_file, idx) => {
              if (idx === 1) throw new Error('crash after creating runtime.json')
            },
          },
        }),
      ).toThrow(/crash after creating runtime\.json/i)
    } finally {
      lease1.release()
    }

    expect(existsSync(join(dir, 'runtime.json'))).toBe(true)
    expect(existsSync(join(dir, BOARD_MIGRATION_JOURNAL_REL))).toBe(true)

    const journal = JSON.parse(readFileSync(join(dir, BOARD_MIGRATION_JOURNAL_REL), 'utf8')) as {
      stagedDir: string
    }
    writeFileSync(
      join(dir, BOARD_MIGRATION_DIR, journal.stagedDir, 'runtime.json'),
      '{corrupt-staged',
      'utf8',
    )

    const restoreLease = BoardWriterLease.acquire(dir)
    try {
      const outcome = migrateBoardUnderLease({
        dir,
        swarmId: 'v1-no-runtime',
        lease: restoreLease,
        policy: buildPolicy({ readable: [1, 2], compatible: [1, 2] }),
      })
      expect(outcome.status).toBe('recovered_restored')
    } finally {
      restoreLease.release()
    }

    expect(existsSync(join(dir, 'runtime.json'))).toBe(false)
    expect(existsSync(join(dir, BOARD_MIGRATION_JOURNAL_REL))).toBe(false)
    const restoredLive = Object.fromEntries(
      Object.entries(snapshotDirBytes(dir)).filter(([k]) => !k.startsWith('.migration/')),
    )
    expect(restoredLive).toEqual(origLive)
  })
})
