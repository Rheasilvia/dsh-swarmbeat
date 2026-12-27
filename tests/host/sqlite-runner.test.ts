import { Context } from '@deepseek-ai/cordis'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  createHostIo,
  EXECUTOR_SQLITE_SCHEMA,
  inspectSqliteComponentVersion,
  SQLITE_MIGRATION_DIR,
  SQLITE_MIGRATION_LATEST_BACKUP_REL,
  TURN_INDEX_SQLITE_SCHEMA,
  type SqliteComponentSchema,
  type SqliteSchemaStep,
} from '@host/persistence'

const revision = (db: DatabaseSync) =>
  db.prepare("SELECT rev FROM executor_root_preferences WHERE id='root'").get()?.['rev']

const version = (db: DatabaseSync) => inspectSqliteComponentVersion(db, 'executor')

function upgradeFromAnotherProcess(dir: string, mode: 'continue' | 'crash' = 'continue') {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'tests/fixtures/sqlite-upgrade.ts', join(dir, 'swarmbeat.sqlite'), mode],
    { encoding: 'utf8', timeout: 15000 },
  )
  expect(result.status, result.stderr).toBe(mode === 'crash' ? 73 : 0)
  return result.stdout.trim()
}

function schema(targetVersion: number, ...steps: SqliteSchemaStep[]): SqliteComponentSchema {
  return { ...EXECUTOR_SQLITE_SCHEMA, targetVersion, steps }
}

async function seedExecutor() {
  const home = mkdtempSync(join(tmpdir(), 'swarmbeat-sql-runner-'))
  const dir = join(home, 'profiles', 'desktop')
  mkdirSync(dir, { recursive: true })
  const ctx = new Context()
  ctx.provide('profileContext', { home, dir })
  const io = createHostIo(ctx)
  onTestFinished(async () => {
    await io.dispose()
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  await io.ensureSqliteComponent(EXECUTOR_SQLITE_SCHEMA, 'write')
  await io.ensureSqliteComponent(TURN_INDEX_SQLITE_SCHEMA, 'write')
  await io.runSqliteWrite((db) =>
    db.exec(
      "INSERT INTO executor_root_preferences VALUES('root',7,''); INSERT INTO turn_index VALUES('root',1,1,1,0,1)",
    ),
  )
  return { ctx, io, dir: join(home, 'swarmbeat') }
}

describe('SQLite versioned migration runner', () => {
  it('queues a second HostIo writer for the same path until the upgrade is committed', async () => {
    const { io, ctx } = await seedExecutor()
    const other = createHostIo(ctx)
    let queued: Promise<number | null> | undefined
    try {
      const next = schema(2, {
        fromVersion: 1,
        toVersion: 2,
        migrate: (db) => db.exec('UPDATE executor_root_preferences SET rev=8'),
      })
      await io.ensureSqliteComponent(next, 'check', {
        faultHooks: {
          onAfterBackup: () => {
            queued ??= other.runSqliteWrite((db) => {
              db.exec('UPDATE executor_root_preferences SET rev=rev+1')
              return version(db)
            })
          },
        },
      })
      await expect(queued).resolves.toBe(2)
      expect(io.readSqliteSync(revision)).toBe(9)
    } finally {
      await other.dispose()
    }
  })

  it('excludes a second process through backup rotation and retains the newest committed predecessor', async () => {
    const { io, dir } = await seedExecutor()
    const other = () => upgradeFromAnotherProcess(dir)
    const next = schema(2, {
      fromVersion: 1,
      toVersion: 2,
      migrate: (db) => db.exec('UPDATE executor_root_preferences SET rev=8'),
    })
    let during: string | undefined
    await io.ensureSqliteComponent(next, 'check', {
      faultHooks: {
        onBeforeBackupRotation: () => {
          during = other()
        },
      },
    })
    const after = other()
    const pointer = JSON.parse(
      readFileSync(join(dir, SQLITE_MIGRATION_LATEST_BACKUP_REL), 'utf8'),
    ) as { backupPath: string }
    const copy = new DatabaseSync(
      join(dir, SQLITE_MIGRATION_DIR, pointer.backupPath, 'swarmbeat.sqlite'),
      { readOnly: true },
    )
    try {
      expect([version(copy), inspectSqliteComponentVersion(copy, 'turn_index')]).toEqual([2, 1])
      expect(revision(copy)).toBe(8)
      expect([during, after]).toEqual(['busy', 'migrated'])
      expect(io.readSqliteSync((db) => inspectSqliteComponentVersion(db, 'turn_index'))).toBe(2)
    } finally {
      copy.close()
    }
  }, 35000)

  it('rolls back and releases the migration lock on process exit, preserving unfinished runs', async () => {
    const { io, dir } = await seedExecutor()
    const migrationDir = join(dir, SQLITE_MIGRATION_DIR)
    expect(existsSync(migrationDir)).toBe(false)
    upgradeFromAnotherProcess(dir, 'crash')
    const status = () =>
      io.readSqliteSync((db) => [
        inspectSqliteComponentVersion(db, 'turn_index'),
        db.prepare('SELECT finished FROM turn_index').get()?.['finished'],
      ])
    expect(status()).toEqual([1, 0])
    const interrupted = readdirSync(join(migrationDir, 'runs'))
    expect(interrupted).toHaveLength(1)
    expect(existsSync(join(dir, SQLITE_MIGRATION_LATEST_BACKUP_REL))).toBe(false)
    expect(upgradeFromAnotherProcess(dir)).toBe('migrated')
    expect(status()).toEqual([2, 1])
    expect(readdirSync(join(migrationDir, 'runs'))).toEqual(interrupted)
    expect(existsSync(join(migrationDir, 'runs', interrupted[0]!, 'swarmbeat.sqlite'))).toBe(true)
  }, 35000)

  it('runs ordered upgrades on a dedicated connection, hiding uncommitted changes from readers', async () => {
    const { io } = await seedExecutor()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const calls: unknown[] = []
    const main = io.readSqliteSync((db) => db)
    let connection: DatabaseSync | undefined
    const next = schema(
      3,
      {
        fromVersion: 2,
        toVersion: 3,
        migrate: (db) => {
          calls.push([version(db), revision(db), db.isTransaction, db === connection])
          db.exec('UPDATE executor_root_preferences SET rev=rev+1')
        },
      },
      {
        fromVersion: 1,
        toVersion: 2,
        migrate: async (db) => {
          connection = db
          calls.push([version(db), revision(db), db.isTransaction, db === main])
          db.exec('UPDATE executor_root_preferences SET rev=rev+1')
          started.resolve()
          await release.promise
          calls.push(['released', db.isTransaction])
        },
      },
    )
    const pending = io.ensureSqliteComponent(next, 'check')
    await Promise.race([started.promise, pending])
    const visible = [io.readSqliteSync(version), await io.readSqlite(revision)]
    const queued = io.runSqliteWrite((db) => [version(db), revision(db)])
    release.resolve()
    await expect(pending).resolves.toMatchObject({ status: 'migrated', fromVersion: 1, version: 3 })
    await expect(queued).resolves.toEqual([3, 9])
    expect(visible).toEqual([1, 7])
    expect(connection?.isOpen).toBe(false)
    await expect(io.ensureSqliteComponent(next, 'write')).resolves.toEqual({
      status: 'ready',
      version: 3,
    })
    expect(calls).toEqual([
      [1, 7, true, false],
      ['released', true],
      [2, 8, true, true],
    ])
    expect(
      io.readSqliteSync((db) =>
        db.prepare('SELECT * FROM swarmbeat_schema ORDER BY component').all(),
      ),
    ).toEqual([
      { component: 'executor', version: 3 },
      { component: 'turn_index', version: 1 },
    ])
    expect(
      io.readSqliteSync((db) =>
        db
          .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
          .all()
          .map((row) => row['name']),
      ),
    ).toEqual([
      'executor_home_defaults',
      'executor_root_preferences',
      'swarmbeat_schema',
      'turn_index',
    ])
  })

  it('rolls back earlier step versions, DDL and data when the final promise rejects', async () => {
    const { io, dir } = await seedExecutor()
    let observed: unknown
    const next = schema(
      3,
      {
        fromVersion: 1,
        toVersion: 2,
        migrate: (db) =>
          db.exec(
            'CREATE TABLE audit(id INTEGER PRIMARY KEY) STRICT; UPDATE executor_root_preferences SET rev=8',
          ),
      },
      {
        fromVersion: 2,
        toVersion: 3,
        migrate: (db) => {
          observed = [version(db), revision(db)]
          const rejected = Promise.reject(new Error('later step failed'))
          void rejected.catch(() => undefined)
          return rejected
        },
      },
    )
    await expect(io.ensureSqliteComponent(next, 'write')).rejects.toMatchObject({
      diagnostic: { code: 'migration_failed' },
    })
    expect(observed).toEqual([2, 8])
    expect(io.readSqliteSync(version)).toBe(1)
    expect(io.readSqliteSync(revision)).toBe(7)
    expect(
      io.readSqliteSync((db) =>
        db.prepare("SELECT name FROM sqlite_schema WHERE name='audit'").get(),
      ),
    ).toBeUndefined()
    expect(existsSync(join(dir, SQLITE_MIGRATION_LATEST_BACKUP_REL))).toBe(false)
    const runs = join(dir, SQLITE_MIGRATION_DIR, 'runs')
    const failed = readdirSync(runs)
    expect(failed).toHaveLength(1)
    expect(readdirSync(join(runs, failed[0]!))).toEqual(
      expect.arrayContaining(['swarmbeat.sqlite', 'manifest.json', 'error.json']),
    )
  })

  it('refuses a step that independently changes the version record and an accidental downgrade', async () => {
    const { io } = await seedExecutor()
    await expect(
      io.ensureSqliteComponent(
        schema(2, {
          fromVersion: 1,
          toVersion: 2,
          migrate: (db) =>
            db.exec("UPDATE swarmbeat_schema SET version=99 WHERE component='executor'"),
        }),
        'write',
      ),
    ).rejects.toMatchObject({ diagnostic: { code: 'migration_failed' } })
    expect(io.readSqliteSync(version)).toBe(1)
    await io.runSqliteWrite((db) =>
      db.exec("UPDATE swarmbeat_schema SET version=99 WHERE component='executor'"),
    )
    await expect(
      io.ensureSqliteComponent(
        schema(1, {
          fromVersion: 99,
          toVersion: 1,
          migrate: (db) => db.exec('DELETE FROM executor_root_preferences'),
        }),
        'write',
      ),
    ).rejects.toMatchObject({ diagnostic: { code: 'unsupported_schema_version' } })
    expect(io.readSqliteSync(version)).toBe(99)
    expect(io.readSqliteSync(revision)).toBe(7)
  })

  it.each(['loading Umzug', 'taking the snapshot'])(
    'recognizes an upgrade completed by another connection while %s',
    async (phase) => {
      const { io, dir } = await seedExecutor()
      const external = new DatabaseSync(join(dir, 'swarmbeat.sqlite'))
      try {
        const finishUpgrade = () =>
          external.exec(
            "BEGIN IMMEDIATE; UPDATE executor_root_preferences SET rev=8; UPDATE swarmbeat_schema SET version=2 WHERE component='executor'; COMMIT",
          )
        const next = schema(2, {
          fromVersion: 1,
          toVersion: 2,
          migrate: (db) => db.exec('UPDATE executor_root_preferences SET rev=12'),
        })
        const loading = phase === 'loading Umzug'
        const result = io.ensureSqliteComponent(
          next,
          'check',
          loading ? {} : { faultHooks: { onBeforeBackup: finishUpgrade } },
        )
        if (loading) finishUpgrade()
        await expect(result).resolves.toEqual({ status: 'ready', version: 2 })
        expect(io.readSqliteSync(revision)).toBe(8)
        expect(existsSync(join(dir, SQLITE_MIGRATION_LATEST_BACKUP_REL))).toBe(false)
      } finally {
        external.close()
      }
    },
  )

  it('retries a busy migration step after rollback without replaying a committed update', async () => {
    const { io } = await seedExecutor()
    let tries = 0
    const next = schema(2, {
      fromVersion: 1,
      toVersion: 2,
      migrate: (db) => {
        db.exec('UPDATE executor_root_preferences SET rev=rev+1')
        if (++tries === 1) throw Object.assign(new Error('database is busy'), { errcode: 5 })
      },
    })
    await expect(io.ensureSqliteComponent(next, 'write')).resolves.toMatchObject({
      status: 'migrated',
    })
    expect(tries).toBe(2)
    expect(io.readSqliteSync(revision)).toBe(8)
  })
})
