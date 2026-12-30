import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { SwarmExecutorModelConfig } from '@shared'
import { SqliteStorageError } from '../core/diagnostics.ts'
import type { HostIo } from './io.ts'
import type { SqliteComponentSchema } from './migrate.ts'

export interface PersistedSessionExecutorRecord extends SwarmExecutorModelConfig {
  readonly rev: number
}

export interface SaveSessionExecutorCasInput {
  readonly key: string
  readonly rev: number
  readonly rawValue: string
  readonly canCommit?: () => boolean
  readonly signal?: AbortSignal
}

export interface SessionExecutorRepository {
  readonly readHomeDefaultSync: () => string
  readonly readHomeDefault: (signal?: AbortSignal) => Promise<string>
  readonly readRootSync: (key: string) => PersistedSessionExecutorRecord
  readonly readRoot: (key: string, signal?: AbortSignal) => Promise<PersistedSessionExecutorRecord>
  readonly initRoot: (key: string, rawValue: string, signal?: AbortSignal) => Promise<void>
  readonly saveRootCas: (input: SaveSessionExecutorCasInput) => Promise<boolean>
  readonly deleteRootSession: (rootSessionId: string, signal?: AbortSignal) => Promise<void>
}

interface Statements {
  readonly row: StatementSync
  readonly recent: StatementSync
  readonly init: StatementSync
  readonly save: StatementSync
  readonly remember: StatementSync
  readonly allIds: StatementSync
  readonly del: StatementSync
}

export const EMPTY_EXECUTOR_CONFIG: SwarmExecutorModelConfig = {
  provider: '',
  model: '',
  effort: '',
}

export const EXECUTOR_SQLITE_SCHEMA: SqliteComponentSchema = {
  component: 'executor',
  targetVersion: 1,
  verifyTables: ['executor_root_preferences', 'executor_home_defaults'],
  init: (db) => {
    db.exec(
      'CREATE TABLE executor_root_preferences(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,value TEXT NOT NULL) STRICT;CREATE TABLE executor_home_defaults(scope TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT',
    )
  },
}

const isText = (v: unknown): v is string => typeof v === 'string' && (v === '' || v.trim() !== '')
const isVer = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function parseConfig(raw: string): SwarmExecutorModelConfig {
  if (raw === '') return { ...EMPTY_EXECUTOR_CONFIG }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new SqliteStorageError(
      'corrupt_schema',
      'executor',
      'Configured Executor settings contain corrupt JSON and cannot be read.',
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SqliteStorageError(
      'corrupt_schema',
      'executor',
      'Configured Executor settings have an invalid record format.',
    )
  }
  const { provider, model, effort } = parsed as Record<string, unknown>
  if (
    !isText(provider) ||
    !isText(model) ||
    !isText(effort) ||
    Boolean(provider) !== Boolean(model)
  ) {
    throw new SqliteStorageError(
      'corrupt_schema',
      'executor',
      'Configured Executor settings contain invalid provider, model, or effort values.',
    )
  }
  return { provider, model, effort }
}

export function createSessionExecutorRepository(
  io: HostIo,
  getSchema: () => SqliteComponentSchema = () => EXECUTOR_SQLITE_SCHEMA,
): SessionExecutorRepository {
  const cache = new WeakMap<DatabaseSync, Statements>()

  const stmts = (db: DatabaseSync): Statements => {
    let s = cache.get(db)
    if (s === undefined) {
      s = {
        row: db.prepare('SELECT rev,value FROM executor_root_preferences WHERE id=?'),
        recent: db.prepare("SELECT value FROM executor_home_defaults WHERE scope='default'"),
        init: db.prepare(
          'INSERT INTO executor_root_preferences VALUES(?,0,?) ON CONFLICT(id) DO NOTHING',
        ),
        save: db.prepare(
          'UPDATE executor_root_preferences SET value=?,rev=rev+1 WHERE id=? AND rev=?',
        ),
        remember: db.prepare(
          "INSERT INTO executor_home_defaults VALUES('default',?) ON CONFLICT(scope) DO UPDATE SET value=excluded.value",
        ),
        allIds: db.prepare('SELECT id FROM executor_root_preferences'),
        del: db.prepare('DELETE FROM executor_root_preferences WHERE id=?'),
      }
      cache.set(db, s)
    }
    return s
  }

  const readRow = (db: DatabaseSync, key: string): PersistedSessionExecutorRecord => {
    const r = stmts(db).row.get(key) as
      { readonly rev?: unknown; readonly value?: unknown } | undefined
    if (r && (!isVer(r.rev) || typeof r.value !== 'string')) {
      throw new SqliteStorageError(
        'corrupt_schema',
        'executor',
        'Configured Executor settings row is unreadable or damaged.',
      )
    }
    return {
      rev: (r?.rev as number | undefined) ?? 0,
      ...parseConfig((r?.value as string | undefined) ?? ''),
    }
  }

  const readDefault = (db: DatabaseSync): string => {
    const r = stmts(db).recent.get() as { readonly value?: unknown } | undefined
    return typeof r?.value === 'string' ? r.value : ''
  }

  const assertSyncReadable = (): boolean => {
    if (!io.hasSqliteFile()) return false
    const schema = getSchema()
    const inspected = io.inspectSqliteComponentSync(schema)
    if (inspected.status === 'uninitialized') return false
    if (inspected.status === 'needs_migration') {
      throw new SqliteStorageError(
        'migration_required',
        schema.component,
        `SwarmBeat SQLite component "${schema.component}" requires migration from version ${String(inspected.version)} before synchronous reads.`,
        inspected.version,
      )
    }
    return true
  }

  return {
    readHomeDefaultSync: () => {
      if (!assertSyncReadable()) return ''
      return io.readSqliteSync(readDefault)
    },
    readHomeDefault: async (signal) => {
      if (!io.hasSqliteFile()) return ''
      const ensured = await io.ensureSqliteComponent(getSchema(), 'read', {
        ...(signal !== undefined ? { signal } : {}),
      })
      if (ensured.status === 'uninitialized') return ''
      return io.readSqlite(readDefault, { ...(signal !== undefined ? { signal } : {}) })
    },
    readRootSync: (key) => {
      if (!assertSyncReadable()) return { rev: 0, ...EMPTY_EXECUTOR_CONFIG }
      return io.readSqliteSync((db) => readRow(db, key))
    },
    readRoot: async (key, signal) => {
      if (!io.hasSqliteFile()) return { rev: 0, ...EMPTY_EXECUTOR_CONFIG }
      const ensured = await io.ensureSqliteComponent(getSchema(), 'read', {
        ...(signal !== undefined ? { signal } : {}),
      })
      if (ensured.status === 'uninitialized') return { rev: 0, ...EMPTY_EXECUTOR_CONFIG }
      return io.readSqlite((db) => readRow(db, key), {
        ...(signal !== undefined ? { signal } : {}),
      })
    },
    initRoot: async (key, rawValue, signal) => {
      await io.ensureSqliteComponent(getSchema(), 'write', {
        ...(signal !== undefined ? { signal } : {}),
      })
      await io.runSqliteWrite((db) => stmts(db).init.run(key, rawValue), {
        ...(signal !== undefined ? { signal } : {}),
      })
    },
    saveRootCas: async (input) => {
      await io.ensureSqliteComponent(getSchema(), 'write', {
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      })
      return io.runSqliteWrite(
        (db) => {
          if (input.signal?.aborted || input.canCommit?.() === false) return false
          const s = stmts(db)
          if (!s.row.get(input.key)) s.init.run(input.key, '')
          if (!Number(s.save.run(input.rawValue, input.key, input.rev).changes)) return false
          s.remember.run(input.rawValue)
          return true
        },
        {
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        },
      )
    },
    deleteRootSession: async (rootSessionId, signal) => {
      if (!io.hasProfile() || !io.hasSqliteFile()) return
      const ensured = await io.ensureSqliteComponent(getSchema(), 'read', {
        ...(signal !== undefined ? { signal } : {}),
      })
      if (ensured.status === 'uninitialized') return
      await io.runSqliteWrite(
        (db) => {
          const s = stmts(db)
          const rows = s.allIds.all() as ReadonlyArray<{ readonly id?: unknown }>
          for (const row of rows) {
            if (typeof row.id !== 'string') continue
            let parsed: unknown
            try {
              parsed = JSON.parse(row.id)
            } catch {
              continue
            }
            if (Array.isArray(parsed) && parsed[0] === rootSessionId) s.del.run(row.id)
          }
        },
        { ...(signal !== undefined ? { signal } : {}) },
      )
    },
  }
}
