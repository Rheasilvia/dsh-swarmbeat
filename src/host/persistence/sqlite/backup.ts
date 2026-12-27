import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { isSqliteBusyError, removeTree, writeBytesAtomic, writeJsonAtomic } from '@host/platform'
import { SqliteStorageError } from '../core/diagnostics.ts'
import { isMigrationBackup, nowIso, recordFailedMigrationRun, sha256Hex } from '../core/files.ts'

export const SQLITE_MIGRATION_DIR = '.migration'
export const SQLITE_MIGRATION_LATEST_BACKUP_REL = '.migration/latest-backup.json'
const SQLITE_BUSY_SNAPSHOT = 517

export function staleSqliteSnapshot(component: string): SqliteStorageError {
  return Object.assign(
    new SqliteStorageError(
      'backup_failed',
      component,
      'Another connection committed changes while the migration backup was being prepared.',
    ),
    { errcode: SQLITE_BUSY_SNAPSHOT },
  )
}

interface LatestSqliteBackupPointer {
  readonly schemaVersion: 1
  readonly migrationId: string
  readonly component: string
  readonly fromVersion: number
  readonly toVersion: number
  readonly completedAt: string
  readonly backupPath: string
  readonly sha256: string
  readonly size: number
}

export function recordFailedSqliteRun(runDir: string, migrationId: string, error: unknown): void {
  recordFailedMigrationRun(runDir, migrationId, error, 0o700)
}

export function hasSqliteTable(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name) !== undefined
  )
}

export function inspectSqliteComponentVersion(db: DatabaseSync, component: string): number | null {
  if (!hasSqliteTable(db, 'swarmbeat_schema')) return null
  const row = db
    .prepare('SELECT version FROM swarmbeat_schema WHERE component=?')
    .get(component) as { readonly version?: unknown } | undefined
  if (row === undefined) return null
  const ver = row.version
  if (typeof ver !== 'number' || !Number.isSafeInteger(ver) || ver < 1) {
    throw new SqliteStorageError(
      'corrupt_schema',
      component,
      `SwarmBeat SQLite component "${component}" has an invalid schema version record.`,
    )
  }
  return ver
}

const LatestSqliteBackupPointerSchema = z.object({
  schemaVersion: z.literal(1),
  migrationId: z.string().min(1),
  component: z.string().min(1),
  fromVersion: z.number().int().min(0),
  toVersion: z.number().int().min(1),
  completedAt: z.string().min(1),
  backupPath: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  size: z.number().int().min(0),
})

function readLatestSqliteBackupPointer(dbDir: string): LatestSqliteBackupPointer | null {
  const ptrPath = join(dbDir, SQLITE_MIGRATION_LATEST_BACKUP_REL)
  if (!existsSync(ptrPath)) return null
  try {
    const parsed = LatestSqliteBackupPointerSchema.safeParse(
      JSON.parse(readFileSync(ptrPath, 'utf8')),
    )
    return parsed.success && isMigrationBackup(parsed.data) ? parsed.data : null
  } catch {
    return null
  }
}

export function captureVerifiedSqliteSnapshot(options: {
  readonly db: DatabaseSync
  readonly runDir: string
  readonly migrationId: string
  readonly component: string
  readonly fromVersion: number
  readonly toVersion: number
  readonly onBeforeBackup?: (component: string) => void
  readonly onAfterBackup?: (component: string, backupPath: string) => void
}): { readonly snapshotPath: string; readonly sha256: string; readonly size: number } {
  const {
    db,
    runDir,
    migrationId,
    component,
    fromVersion,
    toVersion,
    onBeforeBackup,
    onAfterBackup,
  } = options
  const snapshotPath = join(runDir, 'swarmbeat.sqlite')
  try {
    onBeforeBackup?.(component)
    mkdirSync(runDir, { recursive: true, mode: 0o700 })
    db.prepare('VACUUM INTO ?').run(snapshotPath)
    const verify = new DatabaseSync(snapshotPath, { readOnly: true })
    try {
      const check = verify.prepare('PRAGMA integrity_check').get() as
        { readonly integrity_check?: unknown } | undefined
      if (check?.integrity_check !== 'ok') {
        throw new Error('SQLite backup snapshot failed integrity_check')
      }
      if (inspectSqliteComponentVersion(verify, component) !== fromVersion) {
        if (inspectSqliteComponentVersion(db, component) !== fromVersion) {
          throw staleSqliteSnapshot(component)
        }
        throw new Error('SQLite backup snapshot component version mismatch')
      }
    } finally {
      verify.close()
    }
    const bytes = readFileSync(snapshotPath)
    const sha256 = sha256Hex(bytes)
    const size = bytes.length
    writeJsonAtomic(join(runDir, 'manifest.json'), {
      schemaVersion: 1,
      migrationId,
      component,
      fromVersion,
      toVersion,
      createdAt: nowIso(),
      sha256,
      size,
    })
    onAfterBackup?.(component, snapshotPath)
    return { snapshotPath, sha256, size }
  } catch (error) {
    recordFailedSqliteRun(runDir, migrationId, error)
    if (isSqliteBusyError(error)) throw error
    throw new SqliteStorageError(
      'backup_failed',
      component,
      `Failed to capture verified SQLite backup snapshot before migrating "${component}".`,
    )
  }
}

export function promoteVerifiedSqliteBackup(options: {
  readonly dbDir: string
  readonly runDir: string
  readonly snapshotPath: string
  readonly sha256: string
  readonly size: number
  readonly migrationId: string
  readonly component: string
  readonly fromVersion: number
  readonly toVersion: number
  readonly onBeforeBackupRotation?: (component: string) => void
}): void {
  const {
    dbDir,
    runDir,
    snapshotPath,
    sha256,
    size,
    migrationId,
    component,
    fromVersion,
    toVersion,
    onBeforeBackupRotation,
  } = options
  onBeforeBackupRotation?.(component)
  const migRoot = join(dbDir, SQLITE_MIGRATION_DIR)
  const prevPtr = readLatestSqliteBackupPointer(dbDir)
  const targetRel = `backups/${migrationId}`
  const targetDir = join(migRoot, targetRel)
  const targetFile = join(targetDir, 'swarmbeat.sqlite')
  mkdirSync(targetDir, { recursive: true, mode: 0o700 })
  const bytes = readFileSync(snapshotPath)
  if (bytes.length !== size || sha256Hex(bytes) !== sha256) {
    throw new SqliteStorageError(
      'backup_failed',
      component,
      `Verified SQLite backup changed before promotion for "${component}".`,
    )
  }
  writeBytesAtomic(targetFile, bytes)
  const promoted = readFileSync(targetFile)
  if (statSync(targetFile).size !== size || sha256Hex(promoted) !== sha256) {
    throw new SqliteStorageError(
      'backup_failed',
      component,
      `Promoted SQLite backup failed verification for "${component}".`,
    )
  }
  writeJsonAtomic(join(targetDir, 'manifest.json'), {
    schemaVersion: 1,
    migrationId,
    component,
    fromVersion,
    toVersion,
    createdAt: nowIso(),
    sha256,
    size,
  })
  writeJsonAtomic(join(dbDir, SQLITE_MIGRATION_LATEST_BACKUP_REL), {
    schemaVersion: 1,
    migrationId,
    component,
    fromVersion,
    toVersion,
    completedAt: nowIso(),
    backupPath: targetRel,
    sha256,
    size,
  } satisfies LatestSqliteBackupPointer)

  if (prevPtr !== null && prevPtr.backupPath !== targetRel) {
    const oldDir = join(migRoot, prevPtr.backupPath)
    if (existsSync(oldDir)) removeTree(oldDir)
  }
  if (existsSync(runDir)) removeTree(runDir)
}
