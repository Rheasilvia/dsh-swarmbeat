import type { Context } from '@deepseek-ai/cordis'
import {
  KNOWN_SESSION_EVENT_TYPES,
  TOOL_NOT_STARTED,
  TOOL_OUTCOME_UNKNOWN,
  type SessionEvent,
} from '@deepseek-ai/dsh-session'
import type { ForkBoundaryResult } from '@host/swarm'

interface PersistedSessionHandleLike {
  readonly header?: { readonly id?: unknown }
  read(
    offset?: number,
    length?: number,
  ): Promise<{ readonly events?: readonly unknown[] } | undefined>
  close(): Promise<void>
}

interface SessionPersistenceServiceLike {
  open(id: string, access: 'read' | 'write'): Promise<PersistedSessionHandleLike>
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStoredSessionEvent(value: unknown, expectedSeq: number): value is SessionEvent {
  if (!isPlainRecord(value)) return false
  const type = value['type']
  const seq = value['seq']
  const time = value['time']
  const ignorable = value['ignorable']
  if (typeof type !== 'string' || type.length === 0) return false
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq !== expectedSeq) return false
  if (typeof time !== 'number' || !Number.isSafeInteger(time)) return false
  if (value['data'] === undefined) return false
  if (ignorable !== undefined && ignorable !== true) return false
  if (type === 'turn/end') {
    const data = value['data']
    if (!isPlainRecord(data)) return false
    const reason = data['reason']
    if (!isPlainRecord(reason) || typeof reason['kind'] !== 'string') return false
  }
  return true
}

function validateContiguousStoredEvents(
  rawEvents: readonly unknown[],
): readonly SessionEvent[] | null {
  const validated: SessionEvent[] = []
  for (let i = 0; i < rawEvents.length; i += 1) {
    const entry = rawEvents[i]
    if (!isStoredSessionEvent(entry, i)) {
      return null
    }
    validated.push(entry)
  }
  return validated
}

function readTurnNumber(data: unknown): number | null {
  if (!isPlainRecord(data)) return null
  const turn = data['turn']
  return typeof turn === 'number' && Number.isSafeInteger(turn) ? turn : null
}

function isSyntheticToolResult(event: SessionEvent): boolean {
  if (event.type !== 'tool/result') return false
  const data = event.data as unknown
  if (!isPlainRecord(data)) return false
  const message = data['message']
  if (isPlainRecord(message) && typeof message['id'] === 'string') {
    if (
      message['id'].startsWith('interrupted-tool-result-') ||
      message['id'].startsWith('forked-tool-result-')
    ) {
      return true
    }
  }
  const err = data['error']
  if (isPlainRecord(err)) {
    const code = err['code']
    if (code === TOOL_NOT_STARTED || code === TOOL_OUTCOME_UNKNOWN) {
      return true
    }
  }
  return false
}

function isSyntheticTurnEnd(event: SessionEvent): boolean {
  if (event.type !== 'turn/end') return false
  if (event.ignorable === true) return true
  const data = event.data as unknown
  if (!isPlainRecord(data)) return false
  const reason = data['reason']
  if (!isPlainRecord(reason)) return false
  return reason['kind'] === 'interrupted' || reason['kind'] === 'forked'
}

function isRepairMarker(event: SessionEvent): boolean {
  if (event.ignorable !== true) return false
  const type = event.type as string
  if (type.includes('repair')) return true
  if (event.type === 'step/end' || event.type === 'tool/result') return true
  if (isSyntheticTurnEnd(event) || isSyntheticToolResult(event)) return true
  const data = event.data as unknown
  if (isPlainRecord(data)) {
    if (data['repair'] === true || data['synthetic'] === true || data['kind'] === 'repair') {
      return true
    }
    const reason = data['reason']
    if (
      isPlainRecord(reason) &&
      (reason['kind'] === 'interrupted' || reason['kind'] === 'forked')
    ) {
      return true
    }
  }
  return !KNOWN_SESSION_EVENT_TYPES.has(event.type) && !type.startsWith('plugin:')
}

function stripTrailingSyntheticRepairs(events: readonly SessionEvent[]): readonly SessionEvent[] {
  let end = events.length
  let strippedTurnEndTurn: number | null = null
  while (end > 0) {
    const tail = events[end - 1]
    if (tail === undefined) break
    if (isSyntheticTurnEnd(tail)) {
      strippedTurnEndTurn = readTurnNumber(tail.data)
      end -= 1
      continue
    }
    if (isSyntheticToolResult(tail) || isRepairMarker(tail)) {
      end -= 1
      continue
    }
    if (
      strippedTurnEndTurn !== null &&
      tail.type === 'step/end' &&
      readTurnNumber(tail.data) === strippedTurnEndTurn
    ) {
      strippedTurnEndTurn = null
      end -= 1
      continue
    }
    break
  }
  return events.slice(0, end)
}

function isRecordedTurnEnd(event: SessionEvent): boolean {
  return event.type === 'turn/end' && !isSyntheticTurnEnd(event)
}

export function findLatestRealTurnEndIndex(events: readonly SessionEvent[]): number {
  return events.findLastIndex(isRecordedTurnEnd)
}

function readPersistenceService(ctx: Context): SessionPersistenceServiceLike | undefined {
  const fromReflect = (
    ctx as { readonly reflect?: { readonly get?: (name: string) => unknown } }
  ).reflect?.get?.('sessionPersistence')
  const candidate =
    fromReflect ?? (ctx as { readonly get?: (name: string) => unknown }).get?.('sessionPersistence')
  if (!isPlainRecord(candidate) || typeof candidate['open'] !== 'function') {
    return undefined
  }
  return candidate as unknown as SessionPersistenceServiceLike
}

export async function readPersistedForkPrefix(
  ctx: Context,
  sourceName: string,
  sessionId: string,
  requiredTurnEnd?: number,
): Promise<ForkBoundaryResult<readonly SessionEvent[]>> {
  const persistence = readPersistenceService(ctx)
  if (persistence === undefined) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(sourceName)}: session persistence is unavailable to read ${JSON.stringify(sessionId)}`,
    }
  }

  let handle: PersistedSessionHandleLike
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
    !isPlainRecord(handle) ||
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
    if (!isPlainRecord(readResult) || !Array.isArray(readResult['events'])) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(sourceName)}: persisted session ${JSON.stringify(sessionId)} returned unreadable event data`,
      }
    }
    const validated = validateContiguousStoredEvents(readResult['events'])
    if (validated === null) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(sourceName)}: persisted session ${JSON.stringify(sessionId)} log is corrupted or non-contiguous`,
      }
    }
    const cleaned = stripTrailingSyntheticRepairs(validated)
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
