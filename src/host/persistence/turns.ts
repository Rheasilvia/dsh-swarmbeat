import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { formatTurnIndexKey, SwarmTurnIndexEntrySchema, type SwarmTurnIndexEntry } from '@shared'
import { ensureDir, isPlainObject } from './core/files.ts'
import type { HostIo } from './sqlite/io.ts'
import type { SqliteComponentSchema } from './sqlite/migrate.ts'
import {
  createSqliteTurnIndexRepository,
  TURN_INDEX_SQLITE_SCHEMA,
  type TurnIndexItemQuery,
  type TurnIndexKey,
  type TurnIndexRepository,
} from './sqlite/turns.ts'

export {
  createSqliteTurnIndexRepository,
  TURN_INDEX_SQLITE_SCHEMA,
  type TurnIndexItemQuery,
  type TurnIndexKey,
  type TurnIndexRepository,
}

const FALLBACK_FILENAME = 'turn-index.json'
const FALLBACK_VERSION = 1

interface FallbackTurnIndexFile {
  readonly version: 1
  readonly entries: Record<string, SwarmTurnIndexEntry>
}

function formatFallbackEntryKey(
  sessionCreatedAt: number,
  turnNumber: number,
  openingSeq: number,
): string {
  return `${String(sessionCreatedAt)}:${formatTurnIndexKey(turnNumber, openingSeq)}`
}

function readFallbackFile(filePath: string): FallbackTurnIndexFile | null {
  if (!existsSync(filePath)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || parsed['version'] !== FALLBACK_VERSION) return null
  const rawEntries = parsed['entries']
  if (!isPlainObject(rawEntries)) return null
  const entries: Record<string, SwarmTurnIndexEntry> = {}
  for (const [k, raw] of Object.entries(rawEntries)) {
    const validated = SwarmTurnIndexEntrySchema.safeParse(raw)
    if (!validated.success) return null
    entries[k] = validated.data
  }
  return { version: 1, entries }
}

export function createTurnIndexRepository(
  io: HostIo,
  options: {
    readonly resolveBoardDir: (rootSessionId: string) => string
    readonly getSchema?: () => SqliteComponentSchema
  },
): TurnIndexRepository {
  const sqliteRepo = createSqliteTurnIndexRepository(io, options.getSchema)

  const fallbackFilePath = (rootSessionId: string): string =>
    join(options.resolveBoardDir(rootSessionId), FALLBACK_FILENAME)

  return {
    upsert: async (key, value, signal) => {
      if (io.hasProfile()) {
        await sqliteRepo.upsert(key, value, signal)
        return
      }
      const boardDir = options.resolveBoardDir(key.rootSessionId)
      const filePath = join(boardDir, FALLBACK_FILENAME)
      await io.withLock(
        `turn-index-fallback:${filePath}`,
        async () => {
          ensureDir(boardDir)
          const existing = readFallbackFile(filePath)
          if (existing === null && existsSync(filePath)) {
            throw new Error('Existing fallback turn-index.json is corrupt or unsupported.')
          }
          const next: FallbackTurnIndexFile = {
            version: 1,
            entries: {
              ...(existing?.entries ?? {}),
              [formatFallbackEntryKey(key.sessionCreatedAt, key.turnNumber, key.openingSeq)]: {
                finished: value.finished,
                hasWorkers: value.hasWorkers,
              },
            },
          }
          await io.writeJsonFile(filePath, next, signal)
        },
        signal,
      )
    },

    readBatch: async (rootSessionId, sessionCreatedAt, items, signal) => {
      if (items.length === 0) return {}
      if (io.hasProfile()) {
        return sqliteRepo.readBatch(rootSessionId, sessionCreatedAt, items, signal)
      }
      const filePath = fallbackFilePath(rootSessionId)
      const parsed = readFallbackFile(filePath)
      if (parsed === null) return {}
      const result: Record<string, SwarmTurnIndexEntry> = {}
      for (const item of items) {
        const entryKey = formatFallbackEntryKey(sessionCreatedAt, item.turnNumber, item.openingSeq)
        const found = parsed.entries[entryKey]
        if (found !== undefined) {
          result[formatTurnIndexKey(item.turnNumber, item.openingSeq)] = found
        }
      }
      return result
    },

    deleteRootSession: async (rootSessionId, signal) => {
      if (io.hasProfile()) {
        await sqliteRepo.deleteRootSession(rootSessionId, signal)
        return
      }
      const filePath = fallbackFilePath(rootSessionId)
      if (!existsSync(filePath)) return
      await io.withLock(
        `turn-index-fallback:${filePath}`,
        () => {
          if (existsSync(filePath)) rmSync(filePath, { force: true })
        },
        signal,
      )
    },
  }
}
