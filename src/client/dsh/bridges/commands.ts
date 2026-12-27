import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  ConversationNodeContext,
  ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { useCallback, useSyncExternalStore } from 'react'
import { SwarmStateEventRecordSchema, type SwarmProjectionSnapshot } from '@shared'
import { isNonRootSessionSummary, isRecord, readSwarmProjection } from './projection.ts'
import type { SessionsHolder } from './usage.ts'

export const SWARM_HISTORICAL_COMMAND_NODE_KIND = 'agy-swarm-historical-command' as const

const HISTORICAL_BEAT_COMMAND = 'beat' as const
const EXPLICIT_ACTIVATED_PATTERN = /^Swarm session "([^"]+)" activated\.$/u
const SAFE_BOARD_ID_PATTERN = /^[a-zA-Z0-9._-]+$/
const WINDOWS_RESERVED_BOARD_ID_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i
const BARE_BEAT_SUCCESS_TEXTS = new Set<string>([
  'SwarmBeat activated. /beat is deprecated; send /swarmit [goal] to start work.',
  'SwarmBeat activated. Send /beat [goal] to start work.',
])
const NOOP_UNSUB = (): void => undefined

export type HistoricalBeatResultEvidence =
  { readonly kind: 'explicit'; readonly swarmId: string } | { readonly kind: 'bare' }

export interface SwarmHistoricalCommandData {
  readonly commandId: string
  readonly name: typeof HISTORICAL_BEAT_COMMAND
  readonly runSeq: number
  readonly doneSeq: number
  readonly time: number
  readonly evidence: HistoricalBeatResultEvidence
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'agy-swarm-historical-command': SwarmHistoricalCommandData
  }
}

interface HistoricalCommandState {
  readonly commandId: string
  readonly name: typeof HISTORICAL_BEAT_COMMAND
  readonly args: string | null
  readonly runSeq: number
  readonly time: number
  readonly done: {
    readonly seq: number
    readonly kind: unknown
    readonly text: string | undefined
  } | null
  readonly invalid: boolean
}

export interface HistoricalLegacyStateRecord {
  readonly seq: number
  readonly snapshot: SwarmProjectionSnapshot
}

export interface VerifyHistoricalBeatInput {
  readonly sessionId: string
  readonly runSeq: number
  readonly doneSeq: number
  readonly evidence: HistoricalBeatResultEvidence
  readonly minOwnSeq: number
  readonly isNonRootSession: boolean
  readonly windowLegacyRecords: readonly HistoricalLegacyStateRecord[]
  readonly malformedWindowLegacySeqs: readonly number[]
  readonly projectionLegacyRecord: SwarmProjectionSnapshot | null
}

interface WindowHistoricalEvidence {
  readonly minOwnSeq: number
  readonly legacyRecords: readonly HistoricalLegacyStateRecord[]
  readonly malformedLegacySeqs: readonly number[]
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isValidBoardId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed !== value) return false
  if (trimmed === '.' || trimmed === '..' || trimmed.endsWith('.')) return false
  if (!SAFE_BOARD_ID_PATTERN.test(trimmed)) return false
  return !WINDOWS_RESERVED_BOARD_ID_PATTERN.test(trimmed)
}

export function parseHistoricalBeatResultEvidence(
  args: string | null,
  doneText: string | undefined,
): HistoricalBeatResultEvidence | null {
  if (typeof doneText !== 'string' || doneText.length === 0) return null
  const explicit = EXPLICIT_ACTIVATED_PATTERN.exec(doneText)
  if (explicit !== null) {
    const swarmId = explicit[1]
    return isValidBoardId(swarmId) ? { kind: 'explicit', swarmId } : null
  }
  if ((args ?? '').trim().length === 0 && BARE_BEAT_SUCCESS_TEXTS.has(doneText)) {
    return { kind: 'bare' }
  }
  return null
}

export function resolveLegacyRecordIdentity(snapshot: SwarmProjectionSnapshot): string | null {
  if (!isValidBoardId(snapshot.swarmId)) return null
  const coordinators = snapshot.members.filter((member) => member.role === 'coordinator')
  if (coordinators.length !== 1) return null
  const coordinator = coordinators[0]
  if (coordinator === undefined) return null
  const dshId =
    typeof coordinator.dsh_session_id === 'string' && coordinator.dsh_session_id.length > 0
      ? coordinator.dsh_session_id
      : null
  const convId =
    typeof coordinator.conversation_id === 'string' && coordinator.conversation_id.length > 0
      ? coordinator.conversation_id
      : null
  if (dshId === null && convId === null) return null
  if (dshId !== null && dshId !== snapshot.swarmId) return null
  if (convId !== null && convId !== snapshot.swarmId) return null
  return snapshot.swarmId
}

export function resolveVerifiedHistoricalBeatBoardId(
  input: VerifyHistoricalBeatInput,
): string | null {
  if (input.doneSeq <= input.runSeq) return null
  const isOwn = input.runSeq >= input.minOwnSeq
  if (!isOwn && input.doneSeq >= input.minOwnSeq) return null
  if (isOwn && input.isNonRootSession) return null

  const inSegment = (seq: number): boolean =>
    isOwn ? seq >= input.minOwnSeq : seq < input.minOwnSeq
  if (input.malformedWindowLegacySeqs.some(inSegment)) return null

  const segmentRecords = input.windowLegacyRecords.filter((rec) => inSegment(rec.seq))
  const bracketedRecords = segmentRecords.filter(
    (rec) => rec.seq > input.runSeq && rec.seq < input.doneSeq,
  )

  const segmentIds = new Set<string>()
  for (const record of segmentRecords) {
    const identity = resolveLegacyRecordIdentity(record.snapshot)
    if (identity === null) return null
    segmentIds.add(identity)
  }
  if (segmentIds.size > 1) return null

  if (segmentIds.size === 1) {
    const verifiedId = segmentIds.values().next().value
    if (verifiedId === undefined) return null
    if (input.evidence.kind === 'explicit' && input.evidence.swarmId !== verifiedId) {
      return null
    }
    if (isOwn && input.projectionLegacyRecord !== null) {
      if (resolveLegacyRecordIdentity(input.projectionLegacyRecord) !== verifiedId) return null
    }
    if (!isOwn) return verifiedId
    if (input.sessionId === verifiedId) return verifiedId
    if (input.minOwnSeq > 0) return null
    return input.evidence.kind === 'explicit' || bracketedRecords.length > 0 ? verifiedId : null
  }

  if (input.projectionLegacyRecord === null) {
    return null
  }
  const projId = resolveLegacyRecordIdentity(input.projectionLegacyRecord)
  if (projId === null) return null
  if (input.evidence.kind === 'explicit' && input.evidence.swarmId !== projId) {
    return null
  }

  if (input.minOwnSeq > 0) {
    if (isOwn) return input.sessionId === projId ? projId : null
    return input.evidence.kind === 'explicit' && projId !== input.sessionId ? projId : null
  }

  if (input.evidence.kind === 'explicit') return projId
  return input.sessionId === projId ? projId : null
}

export const swarmHistoricalCommandDefinition: ConversationNodeDefinition<HistoricalCommandState> =
  {
    kind: SWARM_HISTORICAL_COMMAND_NODE_KIND,
    target: 'chat',
    match(event) {
      if (event.type === 'command/run') {
        if (
          isRecord(event.data) &&
          event.data['name'] === HISTORICAL_BEAT_COMMAND &&
          typeof event.data['commandId'] === 'string' &&
          event.data['commandId'].length > 0
        ) {
          return { id: event.data['commandId'], role: 'start' }
        }
        return null
      }
      if (event.type === 'command/done') {
        if (
          isRecord(event.data) &&
          typeof event.data['commandId'] === 'string' &&
          event.data['commandId'].length > 0
        ) {
          return { id: event.data['commandId'], role: 'update' }
        }
        return null
      }
      return null
    },
    start(_context, match) {
      if (match.event.type !== 'command/run' || !isRecord(match.event.data)) {
        throw new Error('agy-swarm-historical-command start requires command/run')
      }
      const commandId = match.event.data['commandId']
      const rawArgs = match.event.data['args']
      const invalid =
        typeof commandId !== 'string' ||
        commandId.length === 0 ||
        (rawArgs !== undefined && typeof rawArgs !== 'string') ||
        !isNonNegativeSafeInt(match.event.seq)
      return {
        commandId: typeof commandId === 'string' ? commandId : '',
        name: HISTORICAL_BEAT_COMMAND,
        args: typeof rawArgs === 'string' ? rawArgs : null,
        runSeq: match.event.seq,
        time: match.event.time,
        done: null,
        invalid,
      }
    },
    update(context, match) {
      if (match.event.type === 'command/run') {
        return { ...context.state, invalid: true }
      }
      if (match.event.type !== 'command/done' || !isRecord(match.event.data)) {
        return context.state
      }
      if (context.state.done !== null || !isNonNegativeSafeInt(match.event.seq)) {
        return { ...context.state, invalid: true }
      }
      const rawText = match.event.data['text']
      return {
        ...context.state,
        done: {
          seq: match.event.seq,
          kind: match.event.data['kind'],
          text: typeof rawText === 'string' ? rawText : undefined,
        },
      }
    },
    buildViewNode(
      context: ConversationNodeContext<HistoricalCommandState>,
    ): ChatConversationViewNode | null {
      const state = context.state
      if (
        context.start === undefined ||
        state === undefined ||
        state.invalid ||
        state.done === null ||
        state.done.kind !== 'success' ||
        state.done.seq <= state.runSeq
      ) {
        return null
      }
      const evidence = parseHistoricalBeatResultEvidence(state.args, state.done.text)
      if (evidence === null) return null
      return {
        key: context.key,
        kind: SWARM_HISTORICAL_COMMAND_NODE_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq: state.runSeq + 0.1,
        location: context.start.location,
        visibility: 'visible',
        data: {
          commandId: state.commandId,
          name: state.name,
          runSeq: state.runSeq,
          doneSeq: state.done.seq,
          time: state.time,
          evidence,
        },
      }
    },
  }

function readWindowHistoricalEvidence(
  sessionsHolder: SessionsHolder,
  sessionId: string,
): WindowHistoricalEvidence {
  const handle = sessionsHolder.get()
  let minOwnSeq = handle?.readInheritedEventCount?.(sessionId) ?? 0
  const eventSource = handle?.getEventSource?.(sessionId) ?? null
  if (eventSource === null) {
    return { minOwnSeq, legacyRecords: [], malformedLegacySeqs: [] }
  }
  const snapshot = eventSource.getSnapshot()
  if (!isRecord(snapshot) || !Array.isArray(snapshot['entries'])) {
    return { minOwnSeq, legacyRecords: [], malformedLegacySeqs: [] }
  }
  const legacyRecords: HistoricalLegacyStateRecord[] = []
  const malformedLegacySeqs: number[] = []
  for (const item of snapshot['entries']) {
    if (!isRecord(item) || item['type'] !== 'event') continue
    const ev = item['event']
    if (!isRecord(ev) || !isNonNegativeSafeInt(ev['seq'])) continue
    if (ev['type'] === 'session/end-seed') {
      const data = ev['data']
      if (isRecord(data) && data['inherited'] === true && ev['seq'] + 1 > minOwnSeq) {
        minOwnSeq = ev['seq'] + 1
      }
      continue
    }
    if (ev['type'] === 'plugin:agy-swarm/state') {
      if (Object.hasOwn(ev, 'ignorable') && ev['ignorable'] !== true) {
        malformedLegacySeqs.push(ev['seq'])
        continue
      }
      const parsed = SwarmStateEventRecordSchema.safeParse(ev)
      if (parsed.success) {
        legacyRecords.push({ seq: ev['seq'], snapshot: parsed.data.data })
      } else {
        malformedLegacySeqs.push(ev['seq'])
      }
    }
  }
  return { minOwnSeq, legacyRecords, malformedLegacySeqs }
}

export function useHistoricalBeatBoardId(
  sessionsHolder: SessionsHolder,
  sessionId: string,
  data: SwarmHistoricalCommandData,
  useSessions: <R>(selector: (state: SessionListState) => R) => R,
): string | null {
  const legacyProjection = useSessions((state) =>
    readSwarmProjection(state.projectionsBySession, sessionId),
  )
  const isNonRoot = useSessions((state) => isNonRootSessionSummary(state, sessionId))

  const subscribe = useCallback(
    (listener: () => void) => {
      if (sessionId.length === 0) return NOOP_UNSUB
      let unsubEvents: (() => void) | null = null
      const bindEvents = (): void => {
        unsubEvents?.()
        unsubEvents = null
        const source = sessionsHolder.get()?.getEventSource?.(sessionId) ?? null
        if (source !== null) {
          unsubEvents = source.subscribe(listener)
        }
      }
      bindEvents()
      const unsubHolder = sessionsHolder.subscribe(() => {
        bindEvents()
        listener()
      })
      return () => {
        unsubHolder()
        unsubEvents?.()
        unsubEvents = null
      }
    },
    [sessionId, sessionsHolder],
  )

  const getSnapshot = useCallback((): string | null => {
    if (sessionId.length === 0) return null
    const windowEvidence = readWindowHistoricalEvidence(sessionsHolder, sessionId)
    return resolveVerifiedHistoricalBeatBoardId({
      sessionId,
      runSeq: data.runSeq,
      doneSeq: data.doneSeq,
      evidence: data.evidence,
      minOwnSeq: windowEvidence.minOwnSeq,
      isNonRootSession: isNonRoot,
      windowLegacyRecords: windowEvidence.legacyRecords,
      malformedWindowLegacySeqs: windowEvidence.malformedLegacySeqs,
      projectionLegacyRecord: legacyProjection,
    })
  }, [
    data.doneSeq,
    data.evidence,
    data.runSeq,
    isNonRoot,
    legacyProjection,
    sessionId,
    sessionsHolder,
  ])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
