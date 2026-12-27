import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { removeTree } from '@host/platform'
import { isSqliteStorageError, SqliteStorageError } from '../core/diagnostics.ts'
import { resolveVersionStepChain } from '../core/files.ts'
import {
  captureVerifiedSqliteSnapshot,
  hasSqliteTable,
  inspectSqliteComponentVersion,
  promoteVerifiedSqliteBackup,
  recordFailedSqliteRun,
  SQLITE_MIGRATION_DIR,
  SQLITE_MIGRATION_LATEST_BACKUP_REL,
} from './backup.ts'
import { runSqliteTx } from './tx.ts'

export { inspectSqliteComponentVersion, SQLITE_MIGRATION_DIR, SQLITE_MIGRATION_LATEST_BACKUP_REL }

export interface SqliteSchemaStep {
  readonly fromVersion: number
  readonly toVersion: number
  readonly migrate: (db: DatabaseSync) => void
}

export interface SqliteComponentSchema {
  readonly component: string
  readonly targetVersion: number
  readonly init: (db: DatabaseSync) => void
  readonly verifyTables?: readonly string[]
  readonly validate?: (db: DatabaseSync) => void
  readonly steps?: readonly SqliteSchemaStep[]
}

export interface SqliteMigrationFaultHooks {
  readonly onBeforeBackup?: (component: string) => void
  readonly onAfterBackup?: (component: string, backupPath: string) => void
  readonly onBeforeStep?: (component: string, fromVersion: number, toVersion: number) => void
  readonly onAfterStep?: (component: string, fromVersion: number, toVersion: number) => void
  readonly onBeforeBackupRotation?: (component: string) => void
}

export type SqliteEnsureMode = 'read' | 'write' | 'check'

export type SqliteInspectResult =
  | { readonly status: 'ready'; readonly version: number }
  | { readonly status: 'uninitialized'; readonly version: null }
  | { readonly status: 'needs_migration'; readonly version: number }

export type SqliteEnsureResult =
  | { readonly status: 'ready'; readonly version: number }
  | { readonly status: 'uninitialized'; readonly version: null }
  | { readonly status: 'initialized'; readonly version: number }
  | {
      readonly status: 'migrated'
      readonly version: number
      readonly fromVersion: number
      readonly migrationId: string
    }

function resolveSqliteStepChain(
  fromVersion: number,
  targetVersion: number,
  steps: readonly SqliteSchemaStep[] = [],
): readonly SqliteSchemaStep[] | null {
  return resolveVersionStepChain(fromVersion, (v) => v === targetVersion, steps)
}

function verifyExpectedTables(db: DatabaseSync, schema: SqliteComponentSchema): void {
  for (const table of schema.verifyTables ?? []) {
    if (!hasSqliteTable(db, table)) {
      throw new SqliteStorageError(
        'corrupt_schema',
        schema.component,
        `SwarmBeat SQLite component "${schema.component}" is missing required table "${table}".`,
      )
    }
  }
}

export function inspectSqliteComponentOnConnection(
  db: DatabaseSync,
  schema: SqliteComponentSchema,
): SqliteInspectResult {
  const current = inspectSqliteComponentVersion(db, schema.component)

  if (current === schema.targetVersion) {
    verifyExpectedTables(db, schema)
    return { status: 'ready', version: schema.targetVersion }
  }

  if (current === null) {
    for (const table of schema.verifyTables ?? []) {
      if (hasSqliteTable(db, table)) {
        throw new SqliteStorageError(
          'corrupt_schema',
          schema.component,
          `SwarmBeat SQLite table "${table}" exists without a schema version record for "${schema.component}".`,
        )
      }
    }
    return { status: 'uninitialized', version: null }
  }

  const preChain = resolveSqliteStepChain(current, schema.targetVersion, schema.steps)
  if (preChain === null || preChain.length === 0) {
    throw new SqliteStorageError(
      'unsupported_schema_version',
      schema.component,
      `SwarmBeat SQLite component "${schema.component}" uses unsupported schema version ${String(current)}.`,
      current,
    )
  }

  return { status: 'needs_migration', version: current }
}

export function ensureSqliteComponentOnConnection(options: {
  readonly db: DatabaseSync
  readonly dbPath: string
  readonly schema: SqliteComponentSchema
  readonly mode: SqliteEnsureMode
  readonly faultHooks?: SqliteMigrationFaultHooks
}): SqliteEnsureResult {
  const { db, dbPath, schema, mode, faultHooks } = options
  const inspected = inspectSqliteComponentOnConnection(db, schema)

  if (inspected.status === 'ready') {
    return inspected
  }

  if (inspected.status === 'uninitialized') {
    if (mode !== 'write') {
      return inspected
    }
    const initOutcome = runSqliteTx(db, (txDb) => {
      const rechecked = inspectSqliteComponentVersion(txDb, schema.component)
      if (rechecked !== null) return rechecked
      txDb.exec(
        'CREATE TABLE IF NOT EXISTS swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT',
      )
      schema.init(txDb)
      txDb
        .prepare('INSERT INTO swarmbeat_schema(component, version) VALUES(?, ?)')
        .run(schema.component, schema.targetVersion)
      verifyExpectedTables(txDb, schema)
      schema.validate?.(txDb)
      return null
    })
    if (initOutcome === null) return { status: 'initialized', version: schema.targetVersion }
    if (initOutcome === schema.targetVersion) {
      verifyExpectedTables(db, schema)
      return { status: 'ready', version: schema.targetVersion }
    }
    return ensureSqliteComponentOnConnection(options)
  }

  const current = inspected.version

  const dbDir = dirname(dbPath)
  const migrationId = `${String(Date.now())}-${randomUUID().slice(0, 8)}`
  const runDir = join(dbDir, SQLITE_MIGRATION_DIR, 'runs', migrationId)
  const snapshot = captureVerifiedSqliteSnapshot({
    db,
    runDir,
    migrationId,
    component: schema.component,
    fromVersion: current,
    toVersion: schema.targetVersion,
    ...(faultHooks?.onBeforeBackup !== undefined
      ? { onBeforeBackup: faultHooks.onBeforeBackup }
      : {}),
    ...(faultHooks?.onAfterBackup !== undefined ? { onAfterBackup: faultHooks.onAfterBackup } : {}),
  })

  let migratedFrom: number | null = null
  try {
    migratedFrom = runSqliteTx(db, (txDb) => {
      const rechecked = inspectSqliteComponentVersion(txDb, schema.component)
      if (rechecked === schema.targetVersion) return null
      if (rechecked === null) {
        throw new SqliteStorageError(
          'corrupt_schema',
          schema.component,
          `SQLite component "${schema.component}" schema row disappeared during migration.`,
        )
      }
      const chain = resolveSqliteStepChain(rechecked, schema.targetVersion, schema.steps)
      if (chain === null || chain.length === 0) {
        throw new SqliteStorageError(
          'unsupported_schema_version',
          schema.component,
          `SwarmBeat SQLite component "${schema.component}" changed to unsupported schema version ${String(rechecked)}.`,
          rechecked,
        )
      }
      for (const step of chain) {
        faultHooks?.onBeforeStep?.(schema.component, step.fromVersion, step.toVersion)
        step.migrate(txDb)
        txDb
          .prepare(
            'INSERT INTO swarmbeat_schema(component, version) VALUES(?, ?) ON CONFLICT(component) DO UPDATE SET version=excluded.version',
          )
          .run(schema.component, step.toVersion)
        faultHooks?.onAfterStep?.(schema.component, step.fromVersion, step.toVersion)
      }
      verifyExpectedTables(txDb, schema)
      schema.validate?.(txDb)
      return rechecked
    })
  } catch (error) {
    recordFailedSqliteRun(runDir, migrationId, error)
    if (isSqliteStorageError(error)) throw error
    throw new SqliteStorageError(
      'migration_failed',
      schema.component,
      `SQLite migration failed and rolled back for component "${schema.component}".`,
    )
  }

  if (migratedFrom === null) {
    if (existsSync(runDir)) removeTree(runDir)
    verifyExpectedTables(db, schema)
    return { status: 'ready', version: schema.targetVersion }
  }

  const check = db.prepare('PRAGMA quick_check').get() as
    { readonly quick_check?: unknown } | undefined
  if (
    check?.quick_check !== 'ok' ||
    inspectSqliteComponentVersion(db, schema.component) !== schema.targetVersion
  ) {
    recordFailedSqliteRun(runDir, migrationId, new Error('Post-migration verification failed'))
    throw new SqliteStorageError(
      'migration_failed',
      schema.component,
      `Post-migration verification failed for SQLite component "${schema.component}".`,
    )
  }

  promoteVerifiedSqliteBackup({
    dbDir,
    runDir,
    snapshotPath: snapshot.snapshotPath,
    sha256: snapshot.sha256,
    size: snapshot.size,
    migrationId,
    component: schema.component,
    fromVersion: migratedFrom,
    toVersion: schema.targetVersion,
    ...(faultHooks?.onBeforeBackupRotation !== undefined
      ? { onBeforeBackupRotation: faultHooks.onBeforeBackupRotation }
      : {}),
  })

  return {
    status: 'migrated',
    version: schema.targetVersion,
    fromVersion: migratedFrom,
    migrationId,
  }
}
