import { Context } from '@deepseek-ai/cordis'
import {
  copyFileSync,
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
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createHostIo,
  createSessionExecutorRepository,
  createStorageMigration,
  EXECUTOR_SQLITE_SCHEMA,
  inspectSqliteComponentVersion,
  isSqliteStorageError,
  SQLITE_MIGRATION_DIR,
  SQLITE_MIGRATION_LATEST_BACKUP_REL,
  type SqliteComponentSchema,
} from '@host/persistence'
import { isSqliteBusyError } from '@host/platform'

const dirs: string[] = []
const contexts: Context[] = []

function makeHome(prefix = 'swarmbeat-sqlmig-'): {
  readonly home: string
  readonly profileDir: string
} {
  const home = mkdtempSync(join(tmpdir(), prefix))
  const profileDir = join(home, 'profiles', 'default')
  mkdirSync(profileDir, { recursive: true })
  dirs.push(home)
  return { home, profileDir }
}

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()?.fiber.dispose()
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('SwarmBeat SQLite WAL-safe migration, rollback, and isolation', () => {
  it('never creates an unused swarmbeat.sqlite on idle read checks', async () => {
    const { home, profileDir } = makeHome('swarmbeat-sql-idle-')
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, dir: profileDir })
    const io = createHostIo(ctx)
    try {
      const repo = createSessionExecutorRepository(io)
      expect(io.hasSqliteFile()).toBe(false)
      expect(repo.readHomeDefaultSync()).toBe('')
      expect(await repo.readHomeDefault()).toBe('')
      expect(repo.readRootSync('["r1",1]')).toEqual({
        rev: 0,
        provider: '',
        model: '',
        effort: '',
      })
      expect(await repo.readRoot('["r1",1]')).toEqual({
        rev: 0,
        provider: '',
        model: '',
        effort: '',
      })
      expect(existsSync(join(home, 'swarmbeat'))).toBe(false)
      expect(existsSync(join(home, 'swarmbeat', 'swarmbeat.sqlite'))).toBe(false)
    } finally {
      await io.dispose()
    }
  })

  it('accepts only the first save at revision zero and reopens with its root settings and home default', async () => {
    const { home, profileDir } = makeHome()
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, dir: profileDir })
    const key = '["root",1000]'
    const winner = { provider: 'a', model: 'first', effort: 'high' }
    const rawValue = JSON.stringify(winner)
    const io = createHostIo(ctx)
    try {
      const repo = createSessionExecutorRepository(io)
      const first = await repo.readRoot(key)
      const second = await repo.readRoot(key)
      expect([first.rev, second.rev]).toEqual([0, 0])
      expect(await repo.saveRootCas({ key, rev: first.rev, rawValue })).toBe(true)
      const stale = JSON.stringify({ ...winner, model: 'second' })
      expect(await repo.saveRootCas({ key, rev: second.rev, rawValue: stale })).toBe(false)
    } finally {
      await io.dispose()
    }
    const reopened = createHostIo(ctx)
    try {
      const repo = createSessionExecutorRepository(reopened)
      expect(await repo.readRoot(key)).toEqual({ ...winner, rev: 1 })
      expect(await repo.readHomeDefault()).toBe(rawValue)
    } finally {
      await reopened.dispose()
    }
  })

  function seedWalExecutor() {
    const { home, profileDir } = makeHome('swarmbeat-sql-wal-')
    const swarmbeatDir = join(home, 'swarmbeat')
    mkdirSync(swarmbeatDir, { recursive: true })
    const dbPath = join(swarmbeatDir, 'swarmbeat.sqlite')

    const seed = new DatabaseSync(dbPath)
    seed.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;')
    seed.exec(
      'CREATE TABLE swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT',
    )
    seed.exec(
      "CREATE TABLE executor_root_preferences(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, value TEXT NOT NULL) STRICT; CREATE TABLE executor_home_defaults(scope TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT; INSERT INTO swarmbeat_schema VALUES('executor', 1);",
    )
    seed.exec(
      "CREATE TABLE unrelated_notes(id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT; INSERT INTO swarmbeat_schema VALUES('unrelated_notes', 1); INSERT INTO unrelated_notes VALUES('n1', 'keep-me');",
    )
    const rawVal = JSON.stringify({ provider: 'prov-a', model: 'model-a', effort: 'high' })
    seed
      .prepare('INSERT INTO executor_root_preferences VALUES(?, 2, ?)')
      .run('["root-wal",1]', rawVal)
    seed.prepare("INSERT INTO executor_home_defaults VALUES('default', ?)").run(rawVal)

    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, dir: profileDir })
    const io = createHostIo(ctx)
    let stepCalls = 0
    const executorV2: SqliteComponentSchema = {
      ...EXECUTOR_SQLITE_SCHEMA,
      targetVersion: 2,
      verifyTables: ['executor_root_preferences', 'executor_home_defaults', 'executor_audit'],
      steps: [
        {
          fromVersion: 1,
          toVersion: 2,
          migrate: (db) => {
            stepCalls += 1
            db.exec(
              'CREATE TABLE executor_audit(id TEXT PRIMARY KEY, migrated_at INTEGER NOT NULL) STRICT',
            )
            db.prepare('INSERT INTO executor_audit VALUES(?, ?)').run('v1-to-v2', 1)
          },
        },
      ],
    }

    const executorV3: SqliteComponentSchema = {
      ...executorV2,
      targetVersion: 3,
      steps: [
        ...(executorV2.steps ?? []),
        {
          fromVersion: 2,
          toVersion: 3,
          migrate: (db) => {
            db.prepare('INSERT INTO executor_audit VALUES(?, ?)').run('v2-to-v3', 2)
          },
        },
      ],
    }

    const ptrPath = join(swarmbeatDir, SQLITE_MIGRATION_LATEST_BACKUP_REL)
    const pointer = () =>
      JSON.parse(readFileSync(ptrPath, 'utf8')) as {
        migrationId: string
        backupPath: string
      }
    const backup = () =>
      join(swarmbeatDir, SQLITE_MIGRATION_DIR, pointer().backupPath, 'swarmbeat.sqlite')
    return {
      ctx,
      home,
      swarmbeatDir,
      dbPath,
      seed,
      io,
      rawVal,
      executorV2,
      executorV3,
      ptrPath,
      pointer,
      backup,
      stepCalls: () => stepCalls,
    }
  }

  it('captures a verified WAL-inclusive snapshot of the executor and unrelated components', async () => {
    const { home, dbPath, seed, io, rawVal, executorV2, backup } = seedWalExecutor()
    try {
      expect(existsSync(`${dbPath}-wal`)).toBe(true)
      const rawMainCopy = join(home, 'raw-main-copy.sqlite')
      copyFileSync(dbPath, rawMainCopy)
      const rawCheck = new DatabaseSync(rawMainCopy, { readOnly: true })
      const rawTables = rawCheck.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
      rawCheck.close()
      expect(rawTables).toHaveLength(0)

      await io.ensureSqliteComponent(executorV2, 'write')
      const backupFile = backup()
      const verifyBackup = new DatabaseSync(backupFile, { readOnly: true })
      try {
        expect(verifyBackup.prepare('PRAGMA integrity_check').get()).toEqual({
          integrity_check: 'ok',
        })
        expect(
          verifyBackup
            .prepare('SELECT value FROM executor_root_preferences WHERE id=?')
            .get('["root-wal",1]'),
        ).toEqual({ value: rawVal })
        expect(
          verifyBackup
            .prepare("SELECT version FROM swarmbeat_schema WHERE component='executor'")
            .get(),
        ).toEqual({ version: 1 })
        expect(
          verifyBackup.prepare("SELECT body FROM unrelated_notes WHERE id='n1'").get(),
        ).toEqual({
          body: 'keep-me',
        })
      } finally {
        verifyBackup.close()
      }

      const noteRow = await io.readSqlite((db) =>
        db.prepare("SELECT body FROM unrelated_notes WHERE id='n1'").get(),
      )
      expect(noteRow).toEqual({ body: 'keep-me' })
    } finally {
      seed.close()
      await io.dispose()
    }
  })

  it('serializes concurrent migrations and rotates backups only on the next success', async () => {
    const { seed, io, executorV2, executorV3, stepCalls, swarmbeatDir, ptrPath, pointer } =
      seedWalExecutor()
    try {
      const [r1, r2] = await Promise.all([
        io.ensureSqliteComponent(executorV2, 'write'),
        io.ensureSqliteComponent(executorV2, 'write'),
      ])
      expect(stepCalls()).toBe(1)
      expect([r1.status, r2.status].sort()).toEqual(['migrated', 'ready'])

      expect(existsSync(ptrPath)).toBe(true)
      const ptr1 = pointer()
      await io.ensureSqliteComponent(executorV2, 'read')
      expect(JSON.parse(readFileSync(ptrPath, 'utf8'))).toEqual(ptr1)

      const executorV3Fail: SqliteComponentSchema = {
        ...executorV2,
        targetVersion: 3,
        steps: [
          ...(executorV2.steps ?? []),
          {
            fromVersion: 2,
            toVersion: 3,
            migrate: (db) => {
              db.exec('CREATE TABLE should_rollback(id INTEGER PRIMARY KEY) STRICT')
              db.prepare('INSERT INTO should_rollback VALUES(1)').run()
              throw new Error('simulated mid-transaction migration failure')
            },
          },
        ],
      }
      await expect(io.ensureSqliteComponent(executorV3Fail, 'write')).rejects.toThrow(/migration/i)

      const afterRollback = await io.readSqlite((db) => ({
        ver: (
          db.prepare("SELECT version FROM swarmbeat_schema WHERE component='executor'").get() as {
            version: number
          }
        ).version,
        rolledBackTable: db
          .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='should_rollback'")
          .get(),
        note: db.prepare("SELECT body FROM unrelated_notes WHERE id='n1'").get(),
      }))
      expect(afterRollback).toEqual({
        ver: 2,
        rolledBackTable: undefined,
        note: { body: 'keep-me' },
      })
      expect(JSON.parse(readFileSync(ptrPath, 'utf8'))).toEqual(ptr1)
      const failedRuns = readdirSync(join(swarmbeatDir, SQLITE_MIGRATION_DIR, 'runs'))
      expect(failedRuns).toHaveLength(1)

      const res3 = await io.ensureSqliteComponent(executorV3, 'write')
      expect(res3.status).toBe('migrated')
      const ptr2 = pointer()
      expect(ptr2.migrationId).not.toBe(ptr1.migrationId)
      expect(existsSync(join(swarmbeatDir, SQLITE_MIGRATION_DIR, ptr2.backupPath))).toBe(true)
      expect(existsSync(join(swarmbeatDir, SQLITE_MIGRATION_DIR, ptr1.backupPath))).toBe(false)
      expect(existsSync(join(swarmbeatDir, SQLITE_MIGRATION_DIR, 'runs', failedRuns[0]!))).toBe(
        true,
      )
    } finally {
      seed.close()
      await io.dispose()
    }
  })

  it('preserves the old backup and the v2 recovery copy when rotation fails after the v3 commit', async () => {
    const { ctx, seed, io, executorV2, executorV3, swarmbeatDir, ptrPath, backup } =
      seedWalExecutor()
    const runs = join(swarmbeatDir, SQLITE_MIGRATION_DIR, 'runs')
    const state = (db: DatabaseSync) => ({
      version: inspectSqliteComponentVersion(db, 'executor'),
      rows: db.prepare('SELECT id FROM executor_audit ORDER BY migrated_at').all(),
    })
    try {
      await io.ensureSqliteComponent(executorV2, 'write')
      const pointerBefore = readFileSync(ptrPath)
      const previous = backup()
      const backupBefore = readFileSync(previous)
      const failure = new Error('rotation failed')
      await expect(
        io.ensureSqliteComponent(executorV3, 'write', {
          faultHooks: {
            onBeforeBackupRotation: () => {
              throw failure
            },
          },
        }),
      ).rejects.toBe(failure)
      expect(readFileSync(ptrPath)).toEqual(pointerBefore)
      expect(readFileSync(previous)).toEqual(backupBefore)
      const failed = readdirSync(runs)
      expect(failed).toHaveLength(1)
      const recovery = new DatabaseSync(join(runs, failed[0]!, 'swarmbeat.sqlite'), {
        readOnly: true,
      })
      try {
        expect(state(recovery)).toEqual({ version: 2, rows: [{ id: 'v1-to-v2' }] })
      } finally {
        recovery.close()
      }
    } finally {
      seed.close()
      await io.dispose()
    }

    const reopened = createHostIo(ctx)
    try {
      expect(reopened.inspectSqliteComponentSync(executorV3)).toEqual({
        status: 'ready',
        version: 3,
      })
      expect(await reopened.ensureSqliteComponent(executorV3, 'write')).toEqual({
        status: 'ready',
        version: 3,
      })
      expect(reopened.readSqliteSync(state)).toEqual({
        version: 3,
        rows: [{ id: 'v1-to-v2' }, { id: 'v2-to-v3' }],
      })
    } finally {
      await reopened.dispose()
    }
  })

  it('keeps unresolved SQLite recovery material when a stale backup pointer names it', async () => {
    const { home, profileDir } = makeHome()
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, dir: profileDir })
    const io = createHostIo(ctx)
    const dir = join(home, 'swarmbeat')
    const migrationId = '1800000000000-12345678'
    const backupPath = `runs/${migrationId}`
    const folder = join(dir, SQLITE_MIGRATION_DIR, backupPath)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'failed.json'), '{}')
    writeFileSync(
      join(dir, SQLITE_MIGRATION_LATEST_BACKUP_REL),
      JSON.stringify({
        schemaVersion: 1,
        migrationId,
        backupPath,
        component: 'notes',
        fromVersion: 1,
        toVersion: 2,
        completedAt: new Date().toISOString(),
        sha256: '0'.repeat(64),
        size: 0,
      }),
    )
    const schema: SqliteComponentSchema = {
      component: 'notes',
      targetVersion: 1,
      verifyTables: ['notes'],
      init: (db) => db.exec('CREATE TABLE notes(value TEXT) STRICT'),
    }
    try {
      await io.ensureSqliteComponent(schema, 'write')
      await io.ensureSqliteComponent(
        {
          ...schema,
          targetVersion: 2,
          steps: [
            {
              fromVersion: 1,
              toVersion: 2,
              migrate: (db) => db.exec('ALTER TABLE notes ADD COLUMN name TEXT'),
            },
          ],
        },
        'write',
      )
      expect(existsSync(join(folder, 'failed.json'))).toBe(true)
      expect(readFileSync(join(folder, 'failed.json'), 'utf8')).toBe('{}')
    } finally {
      await io.dispose()
    }
  })

  it('includes same-schema commits made between the snapshot and the migration transaction', async () => {
    const { home, profileDir } = makeHome()
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, dir: profileDir })
    const io = createHostIo(ctx)
    const schema: SqliteComponentSchema = {
      component: 'notes',
      targetVersion: 1,
      verifyTables: ['notes'],
      init: (db) => db.exec('CREATE TABLE notes(value TEXT) STRICT'),
    }
    try {
      await io.ensureSqliteComponent(schema, 'write')
      const other = new DatabaseSync(io.sqliteFilePath()!)
      let inserted = false
      let conversions = 0
      try {
        await io.ensureSqliteComponent(
          {
            ...schema,
            targetVersion: 2,
            steps: [
              {
                fromVersion: 1,
                toVersion: 2,
                migrate: (db) => {
                  conversions++
                  db.exec("UPDATE notes SET value='converted'")
                },
              },
            ],
          },
          'write',
          {
            faultHooks: {
              onAfterBackup: () => {
                if (inserted) return
                other.exec("INSERT INTO notes VALUES('committed')")
                inserted = true
              },
            },
          },
        )
        expect(conversions).toBe(1)
        expect(other.prepare('SELECT value FROM notes').get()).toEqual({ value: 'converted' })
      } finally {
        other.close()
      }
      const dir = join(home, 'swarmbeat')
      const pointer = JSON.parse(
        readFileSync(join(dir, SQLITE_MIGRATION_LATEST_BACKUP_REL), 'utf8'),
      ) as { backupPath: string }
      const snapshot = new DatabaseSync(
        join(dir, SQLITE_MIGRATION_DIR, pointer.backupPath, 'swarmbeat.sqlite'),
        { readOnly: true },
      )
      try {
        expect(snapshot.prepare('SELECT value FROM notes').get()).toEqual({ value: 'committed' })
      } finally {
        snapshot.close()
      }
    } finally {
      await io.dispose()
    }
  })

  it('aborts before write transaction on backup failure, rechecks version inside tx, and isolates unknown component versions byte-for-byte', async () => {
    const { home, profileDir } = makeHome('swarmbeat-sql-faults-')
    const swarmbeatDir = join(home, 'swarmbeat')
    mkdirSync(swarmbeatDir, { recursive: true })
    const dbPath = join(swarmbeatDir, 'swarmbeat.sqlite')

    const seed = new DatabaseSync(dbPath)
    seed.exec(
      "CREATE TABLE swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT; CREATE TABLE executor_root_preferences(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, value TEXT NOT NULL) STRICT; CREATE TABLE executor_home_defaults(scope TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT; CREATE TABLE sibling_comp(k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT; INSERT INTO swarmbeat_schema VALUES('executor', 99), ('sibling', 1); INSERT INTO sibling_comp VALUES('a', 'ok');",
    )
    seed.close()
    const bytesBefore = readFileSync(dbPath)

    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, dir: profileDir })
    const io = createHostIo(ctx)
    try {
      let caught: unknown
      try {
        await io.ensureSqliteComponent(EXECUTOR_SQLITE_SCHEMA, 'read')
      } catch (error) {
        caught = error
      }
      expect(isSqliteStorageError(caught)).toBe(true)
      expect(isSqliteStorageError(caught) && caught.diagnostic.code).toBe(
        'unsupported_schema_version',
      )
      expect(readFileSync(dbPath).equals(bytesBefore)).toBe(true)

      const siblingSchema: SqliteComponentSchema = {
        component: 'sibling',
        targetVersion: 1,
        verifyTables: ['sibling_comp'],
        init: (db) => {
          db.exec('CREATE TABLE sibling_comp(k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT')
        },
      }
      expect((await io.ensureSqliteComponent(siblingSchema, 'read')).status).toBe('ready')

      const siblingV2: SqliteComponentSchema = {
        ...siblingSchema,
        targetVersion: 2,
        steps: [
          {
            fromVersion: 1,
            toVersion: 2,
            migrate: (db) => {
              db.prepare("INSERT INTO sibling_comp VALUES('b', 'migrated')").run()
            },
          },
        ],
      }
      await expect(
        io.ensureSqliteComponent(siblingV2, 'write', {
          faultHooks: {
            onBeforeBackup: () => {
              throw new Error('simulated backup disk full')
            },
          },
        }),
      ).rejects.toThrow(/backup/i)

      const siblingRows = await io.readSqlite((db) =>
        db.prepare('SELECT * FROM sibling_comp').all(),
      )
      expect(siblingRows).toEqual([{ k: 'a', v: 'ok' }])

      const externalUpdater = new DatabaseSync(dbPath)
      try {
        await expect(
          io.ensureSqliteComponent(siblingV2, 'write', {
            faultHooks: {
              onAfterBackup: () => {
                externalUpdater.exec(
                  "UPDATE swarmbeat_schema SET version=99 WHERE component='sibling'",
                )
              },
            },
          }),
        ).rejects.toThrow(/unsupported/i)
      } finally {
        externalUpdater.close()
      }
    } finally {
      await io.dispose()
    }
  })

  it('never triggers disk migrations on synchronous status/read paths and handles SQLITE_BUSY cleanly without misclassifying healthy storage as damaged', async () => {
    const { home, profileDir } = makeHome('swarmbeat-sql-sync-ro-')
    const swarmbeatDir = join(home, 'swarmbeat')
    mkdirSync(swarmbeatDir, { recursive: true })
    const dbPath = join(swarmbeatDir, 'swarmbeat.sqlite')

    const rawVal = JSON.stringify({ provider: 'prov-s', model: 'model-s', effort: 'medium' })
    const seed = new DatabaseSync(dbPath)
    seed.exec(
      "CREATE TABLE swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT; CREATE TABLE executor_root_preferences(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, value TEXT NOT NULL) STRICT; CREATE TABLE executor_home_defaults(scope TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT; INSERT INTO swarmbeat_schema VALUES('executor', 1);",
    )
    seed
      .prepare('INSERT INTO executor_root_preferences VALUES(?, 1, ?)')
      .run('["r-sync",1]', rawVal)
    seed.prepare("INSERT INTO executor_home_defaults VALUES('default', ?)").run(rawVal)
    seed.close()
    const bytesBefore = readFileSync(dbPath)

    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, dir: profileDir })
    const io = createHostIo(ctx)
    let stepCalls = 0
    const executorV2: SqliteComponentSchema = {
      ...EXECUTOR_SQLITE_SCHEMA,
      targetVersion: 2,
      steps: [
        {
          fromVersion: 1,
          toVersion: 2,
          migrate: (db) => {
            stepCalls += 1
            db.exec('CREATE TABLE executor_v2_marker(id INTEGER PRIMARY KEY) STRICT')
          },
        },
      ],
    }
    const migration = createStorageMigration(ctx, io)
    migration.registerSqliteComponent(executorV2)
    const repo = createSessionExecutorRepository(io, () => executorV2)

    try {
      const statusBefore = migration.getSqliteComponentStatus('executor')
      expect(statusBefore).toEqual({
        component: 'executor',
        state: 'needs_migration',
        version: 1,
      })
      expect(stepCalls).toBe(0)
      expect(existsSync(join(swarmbeatDir, SQLITE_MIGRATION_DIR))).toBe(false)
      expect(readFileSync(dbPath).equals(bytesBefore)).toBe(true)

      let homeErr: unknown
      try {
        repo.readHomeDefaultSync()
      } catch (error) {
        homeErr = error
      }
      expect(isSqliteStorageError(homeErr)).toBe(true)
      expect(isSqliteStorageError(homeErr) && homeErr.diagnostic.code).toBe('migration_required')

      let rootErr: unknown
      try {
        repo.readRootSync('["r-sync",1]')
      } catch (error) {
        rootErr = error
      }
      expect(isSqliteStorageError(rootErr)).toBe(true)
      expect(isSqliteStorageError(rootErr) && rootErr.diagnostic.code).toBe('migration_required')

      expect(stepCalls).toBe(0)
      expect(existsSync(join(swarmbeatDir, SQLITE_MIGRATION_DIR))).toBe(false)
      expect(readFileSync(dbPath).equals(bytesBefore)).toBe(true)

      const migrated = await io.ensureSqliteComponent(executorV2, 'write')
      expect(migrated.status).toBe('migrated')
      expect(stepCalls).toBe(1)
      expect(migration.getSqliteComponentStatus('executor')).toEqual({
        component: 'executor',
        state: 'ready',
        version: 2,
      })
      expect(repo.readHomeDefaultSync()).toBe(rawVal)
      expect(repo.readRootSync('["r-sync",1]')).toEqual({
        rev: 1,
        provider: 'prov-s',
        model: 'model-s',
        effort: 'medium',
      })

      const locker = new DatabaseSync(dbPath)
      locker.exec('BEGIN EXCLUSIVE')
      try {
        const busyStatus = migration.getSqliteComponentStatus('executor')
        expect(busyStatus.state).toBe('busy')

        let syncBusyErr: unknown
        try {
          repo.readRootSync('["r-sync",1]')
        } catch (error) {
          syncBusyErr = error
        }
        expect(isSqliteBusyError(syncBusyErr)).toBe(true)

        const asyncReadPromise = repo.readRoot('["r-sync",1]')
        setTimeout(() => {
          locker.exec('ROLLBACK')
        }, 10)
        await expect(asyncReadPromise).resolves.toEqual({
          rev: 1,
          provider: 'prov-s',
          model: 'model-s',
          effort: 'medium',
        })
      } finally {
        if (locker.isTransaction) locker.exec('ROLLBACK')
        locker.close()
      }
    } finally {
      migration.dispose()
      await io.dispose()
    }
  })
})
