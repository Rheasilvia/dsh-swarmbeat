import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { formatTurnIndexKey, type SwarmTurnIndexEntry } from '@shared'
import { SqliteStorageError } from '../core/diagnostics.ts'
import type { HostIo } from './io.ts'
import type { SqliteComponentSchema } from './migrate.ts'

export interface TurnIndexKey {
  readonly rootSessionId: string
  readonly sessionCreatedAt: number
  readonly turnNumber: number
  readonly openingSeq: number
}

export interface TurnIndexItemQuery {
  readonly turnNumber: number
  readonly openingSeq: number
}

export interface TurnIndexRepository {
  upsert(key: TurnIndexKey, value: SwarmTurnIndexEntry, signal?: AbortSignal): Promise<void>
  readBatch(
    rootSessionId: string,
    sessionCreatedAt: number,
    items: readonly TurnIndexItemQuery[],
    signal?: AbortSignal,
  ): Promise<Readonly<Record<string, SwarmTurnIndexEntry>>>
  deleteRootSession(rootSessionId: string, signal?: AbortSignal): Promise<void>
}

interface TurnStatements {
  readonly upsert: StatementSync
  readonly selectSession: StatementSync
  readonly deleteSession: StatementSync
}

export const TURN_INDEX_SQLITE_SCHEMA: SqliteComponentSchema = {
  component: 'turn_index',
  targetVersion: 1,
  verifyTables: ['turn_index'],
  init: (db) => {
    db.exec(
      'CREATE TABLE turn_index(root_session_id TEXT NOT NULL,session_created_at INTEGER NOT NULL,turn_number INTEGER NOT NULL,opening_seq INTEGER NOT NULL,finished INTEGER NOT NULL CHECK(finished IN (0,1)),has_workers INTEGER NOT NULL CHECK(has_workers IN (0,1)),PRIMARY KEY(root_session_id,session_created_at,turn_number,opening_seq)) STRICT',
    )
  },
}

function isFlag(value: unknown): value is 0 | 1 {
  return value === 0 || value === 1
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

export function createSqliteTurnIndexRepository(
  io: HostIo,
  getSchema: () => SqliteComponentSchema = () => TURN_INDEX_SQLITE_SCHEMA,
): TurnIndexRepository {
  const cache = new WeakMap<DatabaseSync, TurnStatements>()

  const stmts = (db: DatabaseSync): TurnStatements => {
    let s = cache.get(db)
    if (s === undefined) {
      s = {
        upsert: db.prepare(
          'INSERT INTO turn_index(root_session_id,session_created_at,turn_number,opening_seq,finished,has_workers) VALUES(?,?,?,?,?,?) ON CONFLICT(root_session_id,session_created_at,turn_number,opening_seq) DO UPDATE SET finished=excluded.finished,has_workers=excluded.has_workers',
        ),
        selectSession: db.prepare(
          'SELECT turn_number,opening_seq,finished,has_workers FROM turn_index WHERE root_session_id=? AND session_created_at=?',
        ),
        deleteSession: db.prepare('DELETE FROM turn_index WHERE root_session_id=?'),
      }
      cache.set(db, s)
    }
    return s
  }

  return {
    upsert: async (key, value, signal) => {
      await io.ensureSqliteComponent(getSchema(), 'write', {
        ...(signal !== undefined ? { signal } : {}),
      })
      await io.runSqliteWrite(
        (db) => {
          stmts(db).upsert.run(
            key.rootSessionId,
            key.sessionCreatedAt,
            key.turnNumber,
            key.openingSeq,
            value.finished ? 1 : 0,
            value.hasWorkers ? 1 : 0,
          )
        },
        { ...(signal !== undefined ? { signal } : {}) },
      )
    },

    readBatch: async (rootSessionId, sessionCreatedAt, items, signal) => {
      if (items.length === 0 || !io.hasSqliteFile()) return {}
      const ensured = await io.ensureSqliteComponent(getSchema(), 'read', {
        ...(signal !== undefined ? { signal } : {}),
      })
      if (ensured.status === 'uninitialized') return {}
      const wanted = new Set(
        items.map((item) => formatTurnIndexKey(item.turnNumber, item.openingSeq)),
      )
      return io.readSqlite(
        (db) => {
          const rows = stmts(db).selectSession.all(
            rootSessionId,
            sessionCreatedAt,
          ) as ReadonlyArray<{
            readonly turn_number?: unknown
            readonly opening_seq?: unknown
            readonly finished?: unknown
            readonly has_workers?: unknown
          }>
          const result: Record<string, SwarmTurnIndexEntry> = {}
          for (const row of rows) {
            if (
              !isPositiveInt(row.turn_number) ||
              !isNonNegativeInt(row.opening_seq) ||
              !isFlag(row.finished) ||
              !isFlag(row.has_workers)
            ) {
              throw new SqliteStorageError(
                'corrupt_schema',
                'turn_index',
                'Turn index row is unreadable or damaged.',
              )
            }
            const fieldKey = formatTurnIndexKey(row.turn_number, row.opening_seq)
            if (!wanted.has(fieldKey)) continue
            result[fieldKey] = {
              finished: row.finished === 1,
              hasWorkers: row.has_workers === 1,
            }
          }
          return result
        },
        { ...(signal !== undefined ? { signal } : {}) },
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
          stmts(db).deleteSession.run(rootSessionId)
        },
        { ...(signal !== undefined ? { signal } : {}) },
      )
    },
  }
}
