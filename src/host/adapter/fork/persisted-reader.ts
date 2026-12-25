import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { errorMessage } from '@host/platform'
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

export async function readPersistedForkPrefix(
  persistence: ForkPersistenceService | undefined,
  sourceName: string,
  sessionId: string,
  requiredTurnEnd?: number,
): Promise<ForkBoundaryResult<readonly SessionEvent[]>> {
  const fail = (
    detail: string,
    code: 'source_unavailable' | 'no_ended_turn' = 'source_unavailable',
  ): ForkBoundaryResult<never> => ({
    ok: false,
    code,
    reason: `cannot fork ${JSON.stringify(sourceName)}: ${detail}`,
  })
  const sid = JSON.stringify(sessionId)
  if (persistence === undefined || typeof persistence.open !== 'function') {
    return fail(`session persistence is unavailable to read ${sid}`)
  }

  let handle: ForkPersistedSessionHandle
  try {
    handle = await persistence.open(sessionId, 'read')
  } catch (error: unknown) {
    return fail(`failed to open persisted session ${sid}: ${errorMessage(error)}`)
  }

  if (
    !isRecord(handle) ||
    typeof handle.read !== 'function' ||
    typeof handle.close !== 'function'
  ) {
    return fail(`invalid persistence read handle for ${sid}`)
  }

  try {
    if (handle.header?.id !== undefined && handle.header.id !== sessionId) {
      return fail(`persisted session id mismatch for ${sid}`)
    }
    const readResult = await handle.read(0)
    if (!isRecord(readResult) || !Array.isArray(readResult['events'])) {
      return fail(`persisted session ${sid} returned unreadable event data`)
    }
    const validated = validateContiguousSessionEvents(readResult['events'])
    if (!validated.ok) {
      return fail(`persisted session ${sid} log is corrupted or non-contiguous`)
    }
    const cleaned = stripTrailingSyntheticRepairs(validated.events)
    if (requiredTurnEnd !== undefined) {
      const boundary = cleaned[requiredTurnEnd]
      if (boundary === undefined || !isRecordedTurnEnd(boundary)) {
        return fail(
          `persisted session is missing the recorded turn end at seq ${String(requiredTurnEnd)}`,
        )
      }
    }
    const lastTurnEndIndex = findLatestRealTurnEndIndex(cleaned)
    if (lastTurnEndIndex < 0) {
      return fail(
        'no turn has ended yet; issue a fresh cold-start request with a complete brief',
        'no_ended_turn',
      )
    }
    return {
      ok: true,
      value: Object.freeze(cleaned.slice(0, lastTurnEndIndex + 1)),
    }
  } catch (error: unknown) {
    return fail(`failed to read persisted session ${sid}: ${errorMessage(error)}`)
  } finally {
    await handle.close().catch(() => undefined)
  }
}
