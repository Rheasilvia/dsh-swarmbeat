import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { SwarmExecutorModelConfig } from '@shared'
import { runSqliteTx, type HostIo } from './io.ts'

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
}

interface Statements {
  readonly row: StatementSync
  readonly recent: StatementSync
  readonly init: StatementSync
  readonly save: StatementSync
  readonly remember: StatementSync
}

export const EMPTY_EXECUTOR_CONFIG: SwarmExecutorModelConfig = {
  provider: '',
  model: '',
  effort: '',
}

const isText = (v: unknown): v is string => typeof v === 'string' && (v === '' || v.trim() !== '')
const isVer = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function parseConfig(raw: string): SwarmExecutorModelConfig {
  if (raw === '') return { ...EMPTY_EXECUTOR_CONFIG }
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
  const { provider, model, effort } = parsed as Record<string, unknown>
  if (
    !isText(provider) ||
    !isText(model) ||
    !isText(effort) ||
    Boolean(provider) !== Boolean(model)
  ) {
    throw new Error()
  }
  return { provider, model, effort }
}

function ensureSchema(db: DatabaseSync): void {
  const readVer = () =>
    (
      db.prepare("SELECT version FROM swarmbeat_schema WHERE component='executor'").get() as
        { readonly version?: unknown } | undefined
    )?.version
  const has = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='swarmbeat_schema'")
    .get()
  const present = has ? readVer() : undefined
  if (present !== undefined) {
    if (present !== 1) throw new Error()
    return
  }
  runSqliteTx(db, () => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT',
    )
    const ver = readVer()
    if (ver === undefined) {
      db.exec(
        "CREATE TABLE executor_root_preferences(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,value TEXT NOT NULL) STRICT;CREATE TABLE executor_home_defaults(scope TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;INSERT INTO swarmbeat_schema VALUES('executor',1)",
      )
    } else if (ver !== 1) {
      throw new Error()
    }
  })
}

export function createSessionExecutorRepository(io: HostIo): SessionExecutorRepository {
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
      }
      cache.set(db, s)
    }
    return s
  }

  const readRow = (db: DatabaseSync, key: string): PersistedSessionExecutorRecord => {
    const r = stmts(db).row.get(key) as
      { readonly rev?: unknown; readonly value?: unknown } | undefined
    if (r && (!isVer(r.rev) || typeof r.value !== 'string')) throw new Error()
    return {
      rev: (r?.rev as number | undefined) ?? 0,
      ...parseConfig((r?.value as string | undefined) ?? ''),
    }
  }

  const readDefault = (db: DatabaseSync): string => {
    const r = stmts(db).recent.get() as { readonly value?: unknown } | undefined
    return typeof r?.value === 'string' ? r.value : ''
  }

  return {
    readHomeDefaultSync: () => io.readSqliteSync(readDefault, ensureSchema),
    readHomeDefault: (signal) =>
      io.readSqlite(readDefault, {
        initSchema: ensureSchema,
        ...(signal !== undefined ? { signal } : {}),
      }),
    readRootSync: (key) => io.readSqliteSync((db) => readRow(db, key), ensureSchema),
    readRoot: (key, signal) =>
      io.readSqlite((db) => readRow(db, key), {
        initSchema: ensureSchema,
        ...(signal !== undefined ? { signal } : {}),
      }),
    initRoot: async (key, rawValue, signal) => {
      await io.runSqliteWrite((db) => stmts(db).init.run(key, rawValue), {
        initSchema: ensureSchema,
        ...(signal !== undefined ? { signal } : {}),
      })
    },
    saveRootCas: (input) =>
      io.runSqliteWrite(
        (db) => {
          if (input.signal?.aborted || input.canCommit?.() === false) return false
          const s = stmts(db)
          if (!s.row.get(input.key)) s.init.run(input.key, '')
          if (!Number(s.save.run(input.rawValue, input.key, input.rev).changes)) return false
          s.remember.run(input.rawValue)
          return true
        },
        {
          initSchema: ensureSchema,
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        },
      ),
  }
}
