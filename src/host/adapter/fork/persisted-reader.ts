import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ForkBoundaryResult } from '@host/swarm'
import {
  findLatestRealTurnEndIndex,
  isRecord,
  isRecordedTurnEnd,
  stripTrailingSyntheticRepairs,
  validateContiguousSessionEvents,
} from './validation.ts'

export interface ForkPersistedSessionHandle {
  readonly header?: { readonly id?: unknown }
  read(
    offset?: number,
    length?: number,
  ): Promise<{ readonly events?: readonly unknown[] } | undefined>
  close(): Promise<void>
}

export interface ForkPersistenceService {
  open?(id: string, access: 'read' | 'write'): Promise<ForkPersistedSessionHandle>
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function readPersistedForkPrefix(
  persistence: ForkPersistenceService | undefined,
  sourceName: string,
  sessionId: string,
  requiredTurnEnd?: number,
): Promise<ForkBoundaryResult<readonly SessionEvent[]>> {
  if (persistence === undefined || typeof persistence.open !== 'function') {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(sourceName)}: session persistence is unavailable to read ${JSON.stringify(sessionId)}`,
    }
  }

  let handle: ForkPersistedSessionHandle
  try {
    handle = await persistence.open(sessionId, 'read')
  } catch (error: unknown) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(sourceName)}: failed to open persisted session ${JSON.stringify(sessionId)}: ${errorMessageOf(error)}`,
    }
  }

  if (
    !isRecord(handle) ||
    typeof handle.read !== 'function' ||
    typeof handle.close !== 'function'
  ) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(sourceName)}: invalid persistence read handle for ${JSON.stringify(sessionId)}`,
    }
  }

  try {
    if (handle.header?.id !== undefined && handle.header.id !== sessionId) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(sourceName)}: persisted session id mismatch for ${JSON.stringify(sessionId)}`,
      }
    }
    const readResult = await handle.read(0)
    if (!isRecord(readResult) || !Array.isArray(readResult['events'])) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(sourceName)}: persisted session ${JSON.stringify(sessionId)} returned unreadable event data`,
      }
    }
    const validated = validateContiguousSessionEvents(readResult['events'])
    if (!validated.ok) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(sourceName)}: persisted session ${JSON.stringify(sessionId)} log is corrupted or non-contiguous`,
      }
    }
    const cleaned = stripTrailingSyntheticRepairs(validated.events)
    if (requiredTurnEnd !== undefined) {
      const boundary = cleaned[requiredTurnEnd]
      if (boundary === undefined || !isRecordedTurnEnd(boundary)) {
        return {
          ok: false,
          code: 'source_unavailable',
          reason: `cannot fork ${JSON.stringify(sourceName)}: persisted session is missing the recorded turn end at seq ${String(requiredTurnEnd)}`,
        }
      }
    }
    const lastTurnEndIndex = findLatestRealTurnEndIndex(cleaned)
    if (lastTurnEndIndex < 0) {
      return {
        ok: false,
        code: 'no_ended_turn',
        reason: `cannot fork ${JSON.stringify(sourceName)}: no turn has ended yet; issue a fresh cold-start request with a complete brief`,
      }
    }
    return {
      ok: true,
      value: Object.freeze(cleaned.slice(0, lastTurnEndIndex + 1)),
    }
  } catch (error: unknown) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(sourceName)}: failed to read persisted session ${JSON.stringify(sessionId)}: ${errorMessageOf(error)}`,
    }
  } finally {
    await handle.close().catch(() => undefined)
  }
}
