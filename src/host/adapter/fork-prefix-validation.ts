import * as sessionExports from '@deepseek-ai/dsh-session'
import {
  deriveEventMessage,
  KNOWN_SESSION_EVENT_TYPES,
  SESSION_FORMAT_VERSION,
  type SessionLogOffset,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionMessageProjection,
  type SessionSeq,
} from '@deepseek-ai/dsh-session'
import type { Message } from '@deepseek-ai/dsh-llm'
import type * as sessionStore from '@deepseek-ai/dsh-session-store'
import { SwarmAddCodedError } from '@host/swarm'

type SessionStoreValidationExports = Pick<typeof sessionStore, 'foldSurface' | 'validateSessionLog'>

type BuildSessionHeaderFn = (id: SessionId, meta?: { readonly isSeeded?: boolean }) => SessionHeader

type CheckSessionLogFn = (
  id: SessionId,
  header: SessionHeader | undefined,
  seed: readonly SessionEvent[] | undefined,
  inheritedEventCount: SessionLogOffset | undefined,
  mode: 'snapshot',
) => {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly events: readonly SessionEvent[]
}

function hasStoreValidation(exports: object): exports is SessionStoreValidationExports {
  return (
    'validateSessionLog' in exports &&
    typeof exports.validateSessionLog === 'function' &&
    'foldSurface' in exports &&
    typeof exports.foldSurface === 'function'
  )
}

function readOptionalExport<T>(exports: object, key: string): T | undefined {
  if (!(key in exports)) return undefined
  const value = (exports as Readonly<Record<string, unknown>>)[key]
  return typeof value === 'function' ? (value as T) : undefined
}

async function loadOptionalSessionStore(): Promise<object | undefined> {
  try {
    return (await import('@deepseek-ai/dsh-session-store')) as object
  } catch {
    return undefined
  }
}

const optionalSessionStore = await loadOptionalSessionStore()

const storeValidation: SessionStoreValidationExports | undefined = hasStoreValidation(
  sessionExports,
)
  ? sessionExports
  : optionalSessionStore !== undefined && hasStoreValidation(optionalSessionStore)
    ? optionalSessionStore
    : undefined

const surfaceFolder =
  storeValidation?.foldSurface ??
  readOptionalExport<typeof sessionStore.foldSurface>(sessionExports, 'foldSurface')

const runtimeBuildSessionHeader =
  readOptionalExport<BuildSessionHeaderFn>(sessionExports, 'buildSessionHeader') ??
  (optionalSessionStore !== undefined
    ? readOptionalExport<BuildSessionHeaderFn>(optionalSessionStore, 'buildSessionHeader')
    : undefined)

const runtimeCheckSessionLog =
  readOptionalExport<CheckSessionLogFn>(sessionExports, 'checkSessionLog') ??
  (optionalSessionStore !== undefined
    ? readOptionalExport<CheckSessionLogFn>(optionalSessionStore, 'checkSessionLog')
    : undefined)

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isNonNegativeSafeInt(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  )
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
  const data: unknown = event.data
  if (
    !isRecord(data) ||
    !isNonNegativeSafeInt(data['turn']) ||
    !isNonNegativeSafeInt(data['step']) ||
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

function fallbackSurfaceNodes(events: readonly SessionEvent[]): {
  readonly nodes: readonly SessionSeq[]
  readonly projectedMessages: ReadonlyMap<SessionSeq, Message>
} {
  const nodes: SessionSeq[] = []
  for (const event of events) {
    if (event.surfaceOp === 'append') {
      nodes.push(event.seq)
    } else if (event.surfaceOp !== undefined) {
      const startIdx = nodes.indexOf(event.surfaceOp.startSeq)
      const endIdx = nodes.indexOf(event.surfaceOp.endSeq)
      if (startIdx < 0 || endIdx < startIdx) {
        throw new Error(`invalid surface replace range at seq ${String(event.seq)}`)
      }
      nodes.splice(startIdx, endIdx - startIdx + 1, event.seq)
    }
  }
  return { nodes, projectedMessages: new Map() }
}

export function buildSessionHeaderFallback(
  id: SessionId,
  meta?: { readonly isSeeded?: boolean },
): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: Date.now(),
    isSeeded: meta?.isSeeded ?? false,
  } as SessionHeader
}

export function checkSessionLogFallback(
  id: SessionId,
  header: SessionHeader | undefined,
  seed: readonly SessionEvent[] | undefined,
  inheritedEventCount: SessionLogOffset | undefined,
): {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly events: readonly SessionEvent[]
} {
  if (header === undefined || header.id !== id) {
    throw new Error(`session header identity mismatch for ${JSON.stringify(id)}`)
  }
  const events = seed ?? []
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event === undefined) {
      throw new Error(`missing session event at seq ${String(i)}`)
    }
    if (typeof event.type !== 'string' || event.type.length === 0) {
      throw new Error(`session event at seq ${String(i)} has invalid type`)
    }
    const seq = Number(event.seq)
    if (!isNonNegativeSafeInt(seq) || seq !== i) {
      throw new Error(`session event seq ${String(event.seq)} is not contiguous at ${String(i)}`)
    }
    if (!isNonNegativeSafeInt(event.time) || event.data === undefined) {
      throw new Error(`session event at seq ${String(i)} has invalid timestamp or data`)
    }
    const serialized: string | undefined = JSON.stringify(event.data)
    if (typeof serialized !== 'string') {
      throw new Error(`session event at seq ${String(i)} data is not JSON-serializable`)
    }
  }
  const inheritedNum = inheritedEventCount === undefined ? 0 : Number(inheritedEventCount)
  if (!isNonNegativeSafeInt(inheritedNum) || inheritedNum > events.length) {
    throw new Error(
      `invalid inheritedEventCount ${String(inheritedNum)} for ${String(events.length)} events`,
    )
  }
  if (events.length > 0 && inheritedNum < events.length) {
    if (!isInheritedSeedMarkerEvent(events[inheritedNum])) {
      throw new Error('seed extends past inheritedEventCount without session/end-seed marker')
    }
    if (events.slice(inheritedNum + 1).some(isInheritedSeedMarkerEvent)) {
      throw new Error('duplicate session/end-seed marker after inherited cut')
    }
  }
  return {
    header,
    inheritedEventCount: inheritedNum as SessionLogOffset,
    events: [...events],
  }
}

export function assertSurfaceToolCallPairing(
  events: readonly SessionEvent[],
  projections: readonly SessionMessageProjection[],
): void {
  const folded = surfaceFolder?.(events, projections) ?? fallbackSurfaceNodes(events)
  const pendingSurfaceCalls = new Set<string>()
  for (const seq of folded.nodes) {
    const event = events[Number(seq)]
    if (event === undefined) {
      throw new Error(`surface node seq ${String(seq)} out of bounds`)
    }
    const msg = deriveEventMessage(event, folded.projectedMessages)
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
): readonly SessionEvent[] {
  const checked =
    runtimeCheckSessionLog !== undefined
      ? runtimeCheckSessionLog(sessionId, header, events, inheritedEventCount, 'snapshot')
      : checkSessionLogFallback(sessionId, header, events, inheritedEventCount)
  assertKnownEventTypes(checked.events)
  storeValidation?.validateSessionLog(
    checked.header,
    checked.events,
    checked.inheritedEventCount,
    undefined,
    projections,
  )
  return Object.freeze(checked.events)
}

export function makeForkValidationHeader(sessionId: SessionId, isSeeded: boolean): SessionHeader {
  return runtimeBuildSessionHeader !== undefined
    ? runtimeBuildSessionHeader(sessionId, { isSeeded })
    : buildSessionHeaderFallback(sessionId, { isSeeded })
}

function isInheritedSeedMarkerEvent(event: SessionEvent | undefined): boolean {
  return (
    event?.type === 'session/end-seed' &&
    (event.data as { readonly inherited?: unknown } | undefined)?.inherited === true
  )
}

export function validateSeedPrefixForFork(
  sourceName: string,
  seed: readonly SessionEvent[],
  inheritedEventCount: number,
): void {
  if (seed.length === 0 || inheritedEventCount <= 0 || inheritedEventCount > seed.length) {
    throw new SwarmAddCodedError(
      'fork_boundary_unsupported',
      `cannot fork ${JSON.stringify(sourceName)}: invalid inherited boundary (${String(inheritedEventCount)}/${String(seed.length)})`,
    )
  }
  for (let i = 0; i < seed.length; i += 1) {
    const event = seed[i]
    if (event === undefined || Number(event.seq) !== i) {
      throw new SwarmAddCodedError(
        'fork_boundary_unsupported',
        `cannot fork ${JSON.stringify(sourceName)}: seed events are not contiguous from seq 0`,
      )
    }
  }
  if (seed.length !== inheritedEventCount) {
    if (!isInheritedSeedMarkerEvent(seed[inheritedEventCount])) {
      throw new SwarmAddCodedError(
        'fork_boundary_unsupported',
        `cannot fork ${JSON.stringify(sourceName)}: seed length exceeds inherited prefix without session/end-seed marker`,
      )
    }
    if (seed.slice(inheritedEventCount + 1).some(isInheritedSeedMarkerEvent)) {
      throw new SwarmAddCodedError(
        'fork_boundary_unsupported',
        `cannot fork ${JSON.stringify(sourceName)}: duplicate inherited seed marker after cut`,
      )
    }
  }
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
