import type { Message } from '@deepseek-ai/dsh-llm'
import {
  deriveEventMessage,
  KNOWN_SESSION_EVENT_TYPES,
  TOOL_NOT_STARTED,
  TOOL_OUTCOME_UNKNOWN,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionLogOffset,
  type SessionMessageProjection,
  type SessionSeq,
  type SurfaceTransitionValidator,
} from '@deepseek-ai/dsh-session'
import { SwarmAddCodedError } from '@host/swarm'

export interface ForkValidationCompat {
  readonly buildSessionHeader: (id: SessionId, isSeeded: boolean) => SessionHeader
  readonly checkSessionLog: (
    id: SessionId,
    header: SessionHeader,
    events: readonly SessionEvent[],
    inheritedEventCount: SessionLogOffset,
  ) => {
    readonly header: SessionHeader
    readonly inheritedEventCount: SessionLogOffset
    readonly events: readonly SessionEvent[]
  }
  readonly validateSessionLog: (
    header: SessionHeader,
    events: readonly SessionEvent[],
    inheritedEventCount: SessionLogOffset,
    surfaceValidator: SurfaceTransitionValidator | undefined,
    projections: readonly SessionMessageProjection[],
  ) => void
  readonly foldSessionSurface: (
    events: readonly SessionEvent[],
    projections: readonly SessionMessageProjection[],
  ) => {
    readonly nodes: readonly SessionSeq[]
    readonly projectedMessages: ReadonlyMap<SessionSeq, Message>
  }
  readonly isNonNegativeSafeInt: (value: unknown) => value is number
}

export type ContiguousEventsResult =
  | { readonly ok: true; readonly events: readonly SessionEvent[] }
  | { readonly ok: false; readonly index: number; readonly detail: string }

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateContiguousEventAt(
  entry: unknown,
  expectedSeq: number,
):
  | { readonly ok: true; readonly event: SessionEvent }
  | { readonly ok: false; readonly detail: string } {
  if (!isRecord(entry)) {
    return { ok: false, detail: `event at index ${String(expectedSeq)} has invalid envelope` }
  }
  const type = entry['type']
  const seq = entry['seq']
  const time = entry['time']
  const ignorable = entry['ignorable']
  if (typeof type !== 'string' || type.length === 0) {
    return { ok: false, detail: `event at index ${String(expectedSeq)} has invalid envelope` }
  }
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
    return { ok: false, detail: `event at index ${String(expectedSeq)} has invalid envelope` }
  }
  if (seq !== expectedSeq) {
    return {
      ok: false,
      detail: `event at index ${String(expectedSeq)} has seq ${String(seq)} (expected ${String(expectedSeq)})`,
    }
  }
  if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0) {
    return { ok: false, detail: `event at index ${String(expectedSeq)} has invalid envelope` }
  }
  if (entry['data'] === undefined || (ignorable !== undefined && ignorable !== true)) {
    return { ok: false, detail: `event at index ${String(expectedSeq)} has invalid envelope` }
  }
  if (type === 'turn/end') {
    const data = entry['data']
    if (!isRecord(data)) {
      return { ok: false, detail: `event at index ${String(expectedSeq)} has invalid envelope` }
    }
    const reason = data['reason']
    if (!isRecord(reason) || typeof reason['kind'] !== 'string' || reason['kind'].length === 0) {
      return { ok: false, detail: `event at index ${String(expectedSeq)} has invalid envelope` }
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

function isSyntheticToolResult(event: SessionEvent): boolean {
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
  if (event.type !== 'turn/end') return false
  if (event.ignorable === true) return true
  const data = event.data as unknown
  if (!isRecord(data)) return false
  const reason = data['reason']
  if (!isRecord(reason)) return false
  return reason['kind'] === 'interrupted' || reason['kind'] === 'forked'
}

function isRepairMarker(event: SessionEvent): boolean {
  if (event.ignorable !== true) return false
  const type = event.type as string
  if (type.includes('repair')) return true
  if (event.type === 'step/end' || event.type === 'tool/result') return true
  if (isSyntheticTurnEnd(event) || isSyntheticToolResult(event)) return true
  const data = event.data as unknown
  if (isRecord(data)) {
    if (data['repair'] === true || data['synthetic'] === true || data['kind'] === 'repair') {
      return true
    }
    const reason = data['reason']
    if (isRecord(reason) && (reason['kind'] === 'interrupted' || reason['kind'] === 'forked')) {
      return true
    }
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

export function collectTurnEndKinds(
  events: readonly SessionEvent[],
  compat: ForkValidationCompat,
): ReadonlyMap<number, string> {
  const kinds = new Map<number, string>()
  let openTurnStartIndex: number | null = null
  let openTurn: number | null = null
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event === undefined) continue
    if (event.type === 'turn/start') {
      const data: unknown = event.data
      const turn = isRecord(data) ? data['turn'] : undefined
      if (!compat.isNonNegativeSafeInt(turn)) {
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
      if (!compat.isNonNegativeSafeInt(turn) || typeof kind !== 'string' || kind.length === 0) {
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

export function assertStepBoundaryShape(
  event: SessionEvent,
  compat: ForkValidationCompat,
): {
  readonly turn: number
  readonly step: number
} {
  const data: unknown = event.data
  if (
    !isRecord(data) ||
    !compat.isNonNegativeSafeInt(data['turn']) ||
    !compat.isNonNegativeSafeInt(data['step'])
  ) {
    throw new Error(`${event.type} at seq ${String(event.seq)} has malformed data`)
  }
  return { turn: data['turn'], step: data['step'] }
}

export function assertToolCallShape(
  event: SessionEvent,
  compat: ForkValidationCompat,
): {
  readonly turn: number
  readonly step: number
  readonly callId: string
} {
  const data: unknown = event.data
  if (
    !isRecord(data) ||
    !compat.isNonNegativeSafeInt(data['turn']) ||
    !compat.isNonNegativeSafeInt(data['step']) ||
    typeof data['callId'] !== 'string' ||
    data['callId'].length === 0 ||
    typeof data['name'] !== 'string' ||
    data['name'].length === 0 ||
    typeof data['arguments'] !== 'string'
  ) {
    throw new Error(`tool/call at seq ${String(event.seq)} has malformed data`)
  }
  return { turn: data['turn'], step: data['step'], callId: data['callId'] }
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
  compat: ForkValidationCompat,
): void {
  const folded = compat.foldSessionSurface(events, projections)
  const pendingSurfaceCalls = new Set<string>()
  for (const seq of folded.nodes) {
    const event = events[Number(seq)]
    if (event === undefined) {
      throw new Error(`surface node seq ${String(seq)} out of bounds`)
    }
    const msg: Message | null = deriveEventMessage(event, folded.projectedMessages)
    if (msg === null) continue
    if (msg.role === 'assistant') {
      if (pendingSurfaceCalls.size > 0) {
        throw new Error('assistant message followed unanswered tool-call blocks on surface')
      }
      for (const block of msg.content) {
        if (block.type === 'tool-call') {
          if (pendingSurfaceCalls.has(block.id)) {
            throw new Error(`duplicate tool-call id ${JSON.stringify(block.id)} on surface`)
          }
          pendingSurfaceCalls.add(block.id)
        }
      }
    } else if (msg.role === 'tool') {
      if (!pendingSurfaceCalls.has(msg.toolCallId)) {
        throw new Error(`orphan tool result ${JSON.stringify(msg.toolCallId)} on surface`)
      }
      pendingSurfaceCalls.delete(msg.toolCallId)
    } else if (msg.role === 'user') {
      if (pendingSurfaceCalls.size > 0) {
        throw new Error('user message followed unanswered tool-call blocks on surface')
      }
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
  compat: ForkValidationCompat,
): readonly SessionEvent[] {
  const checked = compat.checkSessionLog(sessionId, header, events, inheritedEventCount)
  assertKnownEventTypes(checked.events)
  compat.validateSessionLog(
    checked.header,
    checked.events,
    checked.inheritedEventCount,
    undefined,
    projections,
  )
  return Object.freeze(checked.events)
}

export function isForkBoundaryRejection(error: unknown): boolean {
  if (error instanceof SwarmAddCodedError) return error.code === 'fork_boundary_unsupported'
  if (typeof error === 'object' && error !== null) {
    const record = error as { readonly code?: unknown; readonly name?: unknown }
    if (
      record.code === 'SESSION_FORK_PREFIX_NOT_PERSISTED' ||
      record.code === 'INVALID_BOUNDARY' ||
      record.code === 'UNSUPPORTED_CAPABILITY' ||
      record.name === 'SessionForkError'
    ) {
      return true
    }
  }
  return /seeded session|inherited event count|parentSource|fork parent|fork boundary|cannot restore preset/i.test(
    error instanceof Error ? error.message : String(error),
  )
}
