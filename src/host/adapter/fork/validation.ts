import type { Message } from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  checkSessionLog,
  deriveEventMessage,
  KNOWN_SESSION_EVENT_TYPES,
  TOOL_NOT_STARTED,
  TOOL_OUTCOME_UNKNOWN,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionLogOffset,
  type SessionMessageProjection,
} from '@deepseek-ai/dsh-session'
import { foldSurface, validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { errorMessage } from '@host/platform'
import { SwarmAddCodedError } from '@host/swarm'

export function isNonNegativeSafeInt(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  )
}

export function buildForkHeader(id: SessionId, isSeeded: boolean): SessionHeader {
  return buildSessionHeader(id, { isSeeded })
}

export type ContiguousEventsResult =
  | { readonly ok: true; readonly events: readonly SessionEvent[] }
  | { readonly ok: false; readonly index: number; readonly detail: string }

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSyntheticReason(data: unknown): boolean {
  const reason = isRecord(data) ? data['reason'] : undefined
  return isRecord(reason) && (reason['kind'] === 'interrupted' || reason['kind'] === 'forked')
}

function validateContiguousEventAt(
  entry: unknown,
  expectedSeq: number,
):
  | { readonly ok: true; readonly event: SessionEvent }
  | { readonly ok: false; readonly detail: string } {
  const bad = () => ({
    ok: false as const,
    detail: `event at index ${String(expectedSeq)} has invalid envelope`,
  })
  if (!isRecord(entry)) return bad()
  const { type, seq, time, ignorable, data } = entry
  if (typeof type !== 'string' || type.length === 0 || !isNonNegativeSafeInt(seq)) return bad()
  if (seq !== expectedSeq) {
    return {
      ok: false,
      detail: `event at index ${String(expectedSeq)} has seq ${String(seq)} (expected ${String(expectedSeq)})`,
    }
  }
  if (
    !isNonNegativeSafeInt(time) ||
    data === undefined ||
    (ignorable !== undefined && ignorable !== true)
  ) {
    return bad()
  }
  if (type === 'turn/end') {
    const reason = isRecord(data) ? data['reason'] : undefined
    if (!isRecord(reason) || typeof reason['kind'] !== 'string' || reason['kind'].length === 0) {
      return bad()
    }
  }
  return { ok: true, event: entry as unknown as SessionEvent }
}

export function validateContiguousSessionEvents(
  rawEvents: readonly unknown[],
  limit = rawEvents.length,
): ContiguousEventsResult {
  const bound = Math.min(rawEvents.length, Math.max(0, limit))
  const validated: SessionEvent[] = []
  for (let i = 0; i < bound; i += 1) {
    const checked = validateContiguousEventAt(rawEvents[i], i)
    if (!checked.ok) {
      return { ok: false, index: i, detail: checked.detail }
    }
    validated.push(checked.event)
  }
  return { ok: true, events: Object.freeze(validated) }
}

function readTurnNumber(data: unknown): number | null {
  if (!isRecord(data)) return null
  const turn = data['turn']
  return typeof turn === 'number' && Number.isSafeInteger(turn) ? turn : null
}

export function isSyntheticToolResult(event: SessionEvent): boolean {
  if (event.type !== 'tool/result') return false
  const data = event.data as unknown
  if (!isRecord(data)) return false
  const message = data['message']
  if (isRecord(message) && typeof message['id'] === 'string') {
    if (
      message['id'].startsWith('interrupted-tool-result-') ||
      message['id'].startsWith('forked-tool-result-')
    ) {
      return true
    }
  }
  const err = data['error']
  if (isRecord(err)) {
    const code = err['code']
    if (code === TOOL_NOT_STARTED || code === TOOL_OUTCOME_UNKNOWN) {
      return true
    }
  }
  return false
}

function isSyntheticTurnEnd(event: SessionEvent): boolean {
  return event.type === 'turn/end' && (event.ignorable === true || isSyntheticReason(event.data))
}

function isRepairMarker(event: SessionEvent): boolean {
  if (event.ignorable !== true) return false
  const type = event.type as string
  if (
    type.includes('repair') ||
    event.type === 'step/end' ||
    event.type === 'tool/result' ||
    event.type === 'turn/end'
  ) {
    return true
  }
  const data = event.data as unknown
  if (
    isRecord(data) &&
    (data['repair'] === true ||
      data['synthetic'] === true ||
      data['kind'] === 'repair' ||
      isSyntheticReason(data))
  ) {
    return true
  }
  return !KNOWN_SESSION_EVENT_TYPES.has(event.type) && !type.startsWith('plugin:')
}

export function stripTrailingSyntheticRepairs(
  events: readonly SessionEvent[],
): readonly SessionEvent[] {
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

export function isRecordedTurnEnd(event: SessionEvent): boolean {
  return event.type === 'turn/end' && !isSyntheticTurnEnd(event)
}

export function findLatestRealTurnEndIndex(events: readonly SessionEvent[]): number {
  return events.findLastIndex(isRecordedTurnEnd)
}

export function collectTurnEndKinds(events: readonly SessionEvent[]): ReadonlyMap<number, string> {
  const kinds = new Map<number, string>()
  let openTurnStartIndex: number | null = null
  let openTurn: number | null = null
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event === undefined) continue
    if (event.type === 'turn/start') {
      const data: unknown = event.data
      const turn = isRecord(data) ? data['turn'] : undefined
      if (!isNonNegativeSafeInt(turn)) {
        throw new Error(`turn/start at seq ${String(event.seq)} has invalid turn number`)
      }
      if (openTurnStartIndex !== null) {
        throw new Error(
          `turn/start at seq ${String(event.seq)} opened while turn ${String(openTurn)} is open`,
        )
      }
      openTurnStartIndex = i
      openTurn = turn
    } else if (event.type === 'turn/end') {
      const data: unknown = event.data
      const turn = isRecord(data) ? data['turn'] : undefined
      const reason = isRecord(data) ? data['reason'] : undefined
      const kind = isRecord(reason) ? reason['kind'] : undefined
      if (!isNonNegativeSafeInt(turn) || typeof kind !== 'string' || kind.length === 0) {
        throw new Error(`turn/end at seq ${String(event.seq)} has malformed data`)
      }
      if (openTurnStartIndex === null || openTurn !== turn) {
        throw new Error(
          `turn/end for turn ${String(turn)} at seq ${String(event.seq)} does not match open turn ${String(openTurn ?? 'none')}`,
        )
      }
      kinds.set(openTurnStartIndex, kind)
      openTurnStartIndex = null
      openTurn = null
    }
  }
  return kinds
}

export function assertStepBoundaryShape(event: SessionEvent): {
  readonly turn: number
  readonly step: number
} {
  const data: unknown = event.data
  if (
    !isRecord(data) ||
    !isNonNegativeSafeInt(data['turn']) ||
    !isNonNegativeSafeInt(data['step'])
  ) {
    throw new Error(`${event.type} at seq ${String(event.seq)} has malformed data`)
  }
  return { turn: data['turn'], step: data['step'] }
}

export function assertToolCallShape(event: SessionEvent): {
  readonly turn: number
  readonly step: number
  readonly callId: string
} {
  const { turn, step } = assertStepBoundaryShape(event)
  const data = event.data as unknown as Record<string, unknown>
  if (
    typeof data['callId'] !== 'string' ||
    data['callId'].length === 0 ||
    typeof data['name'] !== 'string' ||
    data['name'].length === 0 ||
    typeof data['arguments'] !== 'string'
  ) {
    throw new Error(`tool/call at seq ${String(event.seq)} has malformed data`)
  }
  return { turn, step, callId: data['callId'] }
}

export function assertKnownEventTypes(events: readonly SessionEvent[]): void {
  for (const event of events) {
    if (!KNOWN_SESSION_EVENT_TYPES.has(event.type) && event.ignorable !== true) {
      throw new Error(
        `event type ${JSON.stringify(event.type)} at seq ${String(event.seq)} is unknown and not marked ignorable`,
      )
    }
  }
}

export function assertSurfaceToolCallPairing(
  events: readonly SessionEvent[],
  projections: readonly SessionMessageProjection[],
): void {
  const folded = foldSurface(events, projections)
  const pendingSurfaceCalls = new Set<string>()
  for (const seq of folded.nodes) {
    const event = events[Number(seq)]
    if (event === undefined) {
      throw new Error(`surface node seq ${String(seq)} out of bounds`)
    }
    const msg: Message | null = deriveEventMessage(event, folded.projectedMessages)
    if (msg === null) continue
    if (msg.role === 'assistant' || msg.role === 'user') {
      if (pendingSurfaceCalls.size > 0) {
        throw new Error(`${msg.role} message followed unanswered tool-call blocks on surface`)
      }
      if (msg.role === 'assistant') {
        for (const block of msg.content) {
          if (block.type === 'tool-call') {
            if (pendingSurfaceCalls.has(block.id)) {
              throw new Error(`duplicate tool-call id ${JSON.stringify(block.id)} on surface`)
            }
            pendingSurfaceCalls.add(block.id)
          }
        }
      }
    } else if (msg.role === 'tool') {
      if (!pendingSurfaceCalls.has(msg.toolCallId)) {
        throw new Error(`orphan tool result ${JSON.stringify(msg.toolCallId)} on surface`)
      }
      pendingSurfaceCalls.delete(msg.toolCallId)
    }
  }
  if (pendingSurfaceCalls.size > 0) {
    throw new Error('unanswered tool-call blocks remain at end of surface')
  }
}

export function validateForkSessionPrefix(
  sessionId: SessionId,
  header: SessionHeader,
  events: readonly SessionEvent[],
  inheritedEventCount: SessionLogOffset,
  projections: readonly SessionMessageProjection[],
): readonly SessionEvent[] {
  const checked = checkSessionLog(sessionId, header, events, inheritedEventCount, 'snapshot')
  assertKnownEventTypes(checked.events)
  validateSessionLog(
    checked.header,
    checked.events,
    checked.inheritedEventCount,
    undefined as never,
    projections,
  )
  return Object.freeze(checked.events)
}

const REPAIRABLE_TURN_END_KINDS = new Set([
  'error',
  'aborted',
  'cancelled',
  'canceled',
  'failed',
  'failure',
  'interrupted',
])

export function isRepairableTurnEndKind(kind: string): boolean {
  return REPAIRABLE_TURN_END_KINDS.has(kind)
}

const FORK_BOUNDARY_CODES = new Set([
  'SESSION_FORK_PREFIX_NOT_PERSISTED',
  'SESSION_FORK_INHERITED_COUNT_MISMATCH',
  'EXEC_HOSTS_UNAVAILABLE',
  'EXEC_HOST_SELECTION_INVALID',
  'INVALID_BOUNDARY',
  'UNSUPPORTED_CAPABILITY',
])

const FORK_BOUNDARY_RE =
  /seeded session|inherited event count|fork inherits \d+ events but shares|parentSource|fork parent|fork boundary|cannot restore preset/i

export function isForkBoundaryRejection(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current != null; depth += 1) {
    if (current instanceof SwarmAddCodedError) return current.code === 'fork_boundary_unsupported'
    if (typeof current === 'object') {
      const rec = current as {
        readonly code?: unknown
        readonly name?: unknown
        readonly cause?: unknown
      }
      if (
        (typeof rec.code === 'string' && FORK_BOUNDARY_CODES.has(rec.code)) ||
        rec.name === 'SessionForkError' ||
        FORK_BOUNDARY_RE.test(errorMessage(current))
      ) {
        return true
      }
      current = rec.cause
      continue
    }
    return FORK_BOUNDARY_RE.test(errorMessage(current))
  }
  return false
}
