import {
  SessionLogOffset,
  SessionSeq,
  ToolCallRecovery,
  type SessionEvent,
  type SessionId,
  type SessionMessageProjection,
} from '@deepseek-ai/dsh-session'
import type { ForkBoundaryResult } from '@host/swarm'
import {
  assertStepBoundaryShape,
  assertSurfaceToolCallPairing,
  assertToolCallShape,
  collectTurnEndKinds,
  findLatestRealTurnEndIndex,
  isRecord,
  validateContiguousSessionEvents,
  validateForkSessionPrefix,
  type ForkValidationCompat,
} from './validation.ts'

export interface NormalizeForkPrefixInput {
  readonly sourceName: string
  readonly sourceSessionId: string
  readonly events: readonly SessionEvent[]
  readonly exclusiveOffset?: number
  readonly projections?: readonly SessionMessageProjection[]
}

export interface NormalizedForkPrefix {
  readonly events: readonly SessionEvent[]
  readonly inheritedEventCount: number
  readonly parentEndSeq: number
  readonly repaired: boolean
}

interface PendingToolEntry {
  readonly turn: number
  readonly step: number
  started: boolean
}

function failUnsupported(sourceName: string, detail: string): ForkBoundaryResult<never> {
  return {
    ok: false,
    code: 'fork_boundary_unsupported',
    reason: `cannot fork ${JSON.stringify(sourceName)}: ${detail}`,
  }
}

function noEndedTurn(sourceName: string): ForkBoundaryResult<never> {
  return {
    ok: false,
    code: 'no_ended_turn',
    reason: `cannot fork ${JSON.stringify(sourceName)}: no turn has ended yet; wait for a turn to end or issue a fresh cold-start request with a complete brief`,
  }
}

function isRepairableTurnEndKind(kind: string): boolean {
  return (
    kind === 'error' ||
    kind === 'aborted' ||
    kind === 'cancelled' ||
    kind === 'canceled' ||
    kind === 'failed' ||
    kind === 'failure' ||
    kind === 'interrupted'
  )
}

function remapSeq(seq: SessionSeq, seqMap: ReadonlyMap<number, number>): SessionSeq {
  const mapped = seqMap.get(Number(seq))
  return mapped !== undefined ? SessionSeq(mapped) : seq
}

function remapEventForSeq(
  event: SessionEvent,
  targetSeq: number,
  seqMap: ReadonlyMap<number, number>,
): SessionEvent {
  if (Number(event.seq) === targetSeq) {
    return event
  }
  const remappedSeq = SessionSeq(targetSeq)
  const record = event as unknown as Record<string, unknown>
  const next: Record<string, unknown> = { ...record, seq: remappedSeq }

  const sourceEventSeqs = record['sourceEventSeqs']
  if (Array.isArray(sourceEventSeqs)) {
    next['sourceEventSeqs'] = sourceEventSeqs.map((seq) => remapSeq(seq as SessionSeq, seqMap))
  }

  const surfaceOp = record['surfaceOp']
  if (isRecord(surfaceOp) && surfaceOp['op'] === 'replace') {
    next['surfaceOp'] = {
      op: 'replace',
      startSeq: remapSeq(surfaceOp['startSeq'] as SessionSeq, seqMap),
      endSeq: remapSeq(surfaceOp['endSeq'] as SessionSeq, seqMap),
    }
  }

  if (event.type === 'developer/message' && event.data.headerSeq !== undefined) {
    next['data'] = {
      ...event.data,
      headerSeq: remapSeq(event.data.headerSeq, seqMap),
    }
  }

  return next as unknown as SessionEvent
}

function repairClosedTurns(
  events: readonly SessionEvent[],
  compat: ForkValidationCompat,
): {
  readonly events: readonly SessionEvent[]
  readonly parentEndSeq: number
  readonly repaired: boolean
} {
  const turnEndKindsByStart = collectTurnEndKinds(events, compat)
  const recovery = new ToolCallRecovery({ kind: 'interrupted' })
  const pendingTools = new Map<string, PendingToolEntry>()
  const output: SessionEvent[] = []
  const seqMap = new Map<number, number>()
  let openTurn: number | null = null
  let openStep: number | null = null
  let currentTurnRepairable = false
  let verbatimEndSeq = events.length
  let repaired = false

  const markRepaired = (): void => {
    if (!repaired) {
      repaired = true
      verbatimEndSeq = output.length
    }
  }

  const closeOrFailPendingToolCalls = (contextLabel: string): void => {
    const missing = recovery.results()
    if (missing.length === 0 && pendingTools.size === 0) return
    if (!currentTurnRepairable) {
      throw new Error(`unanswered tool calls at ${contextLabel} in non-repairable turn`)
    }
    for (const syntheticResult of missing) {
      markRepaired()
      output.push(syntheticResult)
      recovery.observe(syntheticResult)
    }
    pendingTools.clear()
  }

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event === undefined) continue

    if (event.type === 'turn/start') {
      openTurn = event.data.turn
      openStep = null
      const kind = turnEndKindsByStart.get(i)
      currentTurnRepairable = kind !== undefined && isRepairableTurnEndKind(kind)
    } else if (event.type === 'step/start') {
      const { turn, step } = assertStepBoundaryShape(event, compat)
      if (openTurn === null || turn !== openTurn || openStep !== null) {
        throw new Error(
          `step/start at seq ${String(event.seq)} has invalid turn/step state (openTurn=${String(openTurn)}, openStep=${String(openStep)})`,
        )
      }
      closeOrFailPendingToolCalls(`step/start seq ${String(event.seq)}`)
      openStep = step
    } else if (event.type === 'step/end') {
      const { turn, step } = assertStepBoundaryShape(event, compat)
      if (openTurn === null || openStep === null || turn !== openTurn || step !== openStep) {
        throw new Error(
          `step/end at seq ${String(event.seq)} does not match open turn/step (${String(openTurn)}/${String(openStep)})`,
        )
      }
      closeOrFailPendingToolCalls(`step/end seq ${String(event.seq)}`)
      openStep = null
    } else if (event.type === 'turn/end') {
      closeOrFailPendingToolCalls(`turn/end seq ${String(event.seq)}`)
      if (openStep !== null) {
        if (!currentTurnRepairable || openTurn === null) {
          throw new Error(
            `turn/end at seq ${String(event.seq)} closed with unclosed step ${String(openStep)}`,
          )
        }
        markRepaired()
        const lastTime = output.at(-1)?.time ?? event.time
        const syntheticStepEnd: SessionEvent<'step/end'> = {
          type: 'step/end',
          seq: SessionSeq(output.length),
          time: lastTime,
          data: { turn: openTurn, step: openStep },
        }
        output.push(syntheticStepEnd)
        recovery.observe(syntheticStepEnd)
        openStep = null
      }
      openTurn = null
      currentTurnRepairable = false
    } else if (event.type === 'user/message') {
      closeOrFailPendingToolCalls(`user/message seq ${String(event.seq)}`)
    } else if (event.type === 'assistant/message') {
      if (openTurn !== null && event.data.turn !== openTurn) {
        throw new Error(`assistant/message turn ${String(event.data.turn)} mismatch`)
      }
      if (openStep !== null && event.data.step !== openStep) {
        throw new Error(`assistant/message step ${String(event.data.step)} mismatch`)
      }
      closeOrFailPendingToolCalls(`assistant/message seq ${String(event.seq)}`)
      for (const block of event.data.message.content) {
        if (block.type !== 'tool-call') continue
        if (
          typeof block.id !== 'string' ||
          block.id.length === 0 ||
          typeof block.name !== 'string' ||
          block.name.length === 0 ||
          typeof block.arguments !== 'string'
        ) {
          throw new Error(`assistant/message at seq ${String(event.seq)} has invalid tool-call`)
        }
        if (pendingTools.has(block.id)) {
          throw new Error(`duplicate pending tool-call ${JSON.stringify(block.id)}`)
        }
        pendingTools.set(block.id, {
          turn: event.data.turn,
          step: event.data.step,
          started: false,
        })
      }
    } else if (event.type === 'tool/call') {
      const { turn, step, callId } = assertToolCallShape(event, compat)
      const entry = pendingTools.get(callId)
      if (entry === undefined || entry.started || entry.turn !== turn || entry.step !== step) {
        throw new Error(`orphan or duplicate tool/call ${JSON.stringify(callId)}`)
      }
      entry.started = true
    } else if (event.type === 'tool/result') {
      if (
        !compat.isNonNegativeSafeInt(event.data.turn) ||
        !compat.isNonNegativeSafeInt(event.data.step)
      ) {
        throw new Error(`tool/result at seq ${String(event.seq)} has invalid turn/step`)
      }
      if (event.surfaceOp === 'append') {
        const callId = event.data.message.source.callId
        const entry = pendingTools.get(callId)
        if (
          entry === undefined ||
          entry.turn !== event.data.turn ||
          entry.step !== event.data.step
        ) {
          throw new Error(`orphan or duplicate tool/result ${JSON.stringify(callId)}`)
        }
        pendingTools.delete(callId)
      }
    }

    const targetSeq = output.length
    const remapped = remapEventForSeq(event, targetSeq, seqMap)
    seqMap.set(Number(event.seq), targetSeq)
    output.push(remapped)
    recovery.observe(remapped)
  }

  return {
    events: Object.freeze(output),
    parentEndSeq: verbatimEndSeq,
    repaired,
  }
}

function resolveValidationId(sourceSessionId: string): SessionId {
  return (sourceSessionId.length > 0 ? sourceSessionId : 'fork-prefix-validation') as SessionId
}

export function normalizeValidatedForkPrefix(
  input: {
    readonly sourceName: string
    readonly sourceSessionId: string
    readonly events: readonly SessionEvent[]
    readonly projections?: readonly SessionMessageProjection[]
  },
  compat: ForkValidationCompat,
): ForkBoundaryResult<NormalizedForkPrefix> {
  const validationId = resolveValidationId(input.sourceSessionId)
  const projections = input.projections ?? []
  const header = compat.buildSessionHeader(validationId, true)

  try {
    const initialChecked = validateForkSessionPrefix(
      validationId,
      header,
      input.events,
      SessionLogOffset(input.events.length),
      projections,
      compat,
    )
    const repairedPrefix = repairClosedTurns(initialChecked, compat)
    const validatedEvents = repairedPrefix.repaired
      ? validateForkSessionPrefix(
          validationId,
          header,
          repairedPrefix.events,
          SessionLogOffset(repairedPrefix.events.length),
          projections,
          compat,
        )
      : initialChecked
    assertSurfaceToolCallPairing(validatedEvents, projections, compat)

    return {
      ok: true,
      value: {
        events: validatedEvents,
        inheritedEventCount: validatedEvents.length,
        parentEndSeq: repairedPrefix.parentEndSeq,
        repaired: repairedPrefix.repaired,
      },
    }
  } catch (error) {
    return failUnsupported(input.sourceName, error instanceof Error ? error.message : String(error))
  }
}

export function normalizeCompletedTurnForkPrefix(
  input: NormalizeForkPrefixInput,
  compat: ForkValidationCompat,
): ForkBoundaryResult<NormalizedForkPrefix> {
  const limit =
    input.exclusiveOffset !== undefined
      ? Math.min(input.events.length, Math.max(0, input.exclusiveOffset))
      : input.events.length

  const checked = validateContiguousSessionEvents(input.events, limit)
  if (!checked.ok) {
    return failUnsupported(input.sourceName, checked.detail)
  }

  const lastTurnEndIndex = findLatestRealTurnEndIndex(checked.events)
  const projections = input.projections ?? []

  if (lastTurnEndIndex < 0) {
    const validationId = resolveValidationId(input.sourceSessionId)
    try {
      validateForkSessionPrefix(
        validationId,
        compat.buildSessionHeader(validationId, false),
        checked.events,
        SessionLogOffset(0),
        projections,
        compat,
      )
    } catch (error) {
      return failUnsupported(
        input.sourceName,
        error instanceof Error ? error.message : String(error),
      )
    }
    return noEndedTurn(input.sourceName)
  }

  return normalizeValidatedForkPrefix(
    {
      sourceName: input.sourceName,
      sourceSessionId: input.sourceSessionId,
      events: Object.freeze(checked.events.slice(0, lastTurnEndIndex + 1)),
      ...(input.projections !== undefined ? { projections: input.projections } : {}),
    },
    compat,
  )
}
