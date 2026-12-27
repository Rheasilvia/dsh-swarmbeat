import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SwarmAddCodedError, type ForkSourceSpec } from '@host/swarm'
import type { DshMemberSeedInput } from '../provider.ts'
import { isVerifiedForkSnapshot } from './capture.ts'
import {
  isNonNegativeSafeInt,
  isRecord,
  isRecordedTurnEnd,
  isRepairableTurnEndKind,
  isSyntheticToolResult,
  validateContiguousSessionEvents,
} from './validation.ts'

export function hasStructuralRepairEvidence(
  events: readonly SessionEvent[],
  parentEndSeq: number,
): boolean {
  if (!isNonNegativeSafeInt(parentEndSeq) || parentEndSeq <= 0 || parentEndSeq >= events.length) {
    return false
  }
  const inserted = events[parentEndSeq]
  if (inserted === undefined) return false
  if (isSyntheticToolResult(inserted)) return true
  if (inserted.type !== 'step/end') return false
  const next = events[parentEndSeq + 1]
  const reason = next?.type === 'turn/end' && isRecord(next.data) ? next.data['reason'] : undefined
  return (
    isRecord(reason) &&
    typeof reason['kind'] === 'string' &&
    isRepairableTurnEndKind(reason['kind'])
  )
}

function failBoundary(sourceName: string, detail: string): never {
  throw new SwarmAddCodedError(
    'fork_boundary_unsupported',
    `cannot fork ${JSON.stringify(sourceName)}: ${detail}`,
  )
}

export function assertValidMemberSeed(
  seed: DshMemberSeedInput,
  fail: (message: string) => never = (message) => failBoundary(seed.sourceName, message),
): readonly SessionEvent[] {
  if (typeof seed.sourceSessionId !== 'string' || seed.sourceSessionId.length === 0) {
    fail('missing source session')
  }
  if (!Array.isArray(seed.events)) {
    fail('malformed fork snapshot')
  }
  const validated = validateContiguousSessionEvents(seed.events)
  if (!validated.ok || validated.events.length === 0) {
    fail(validated.ok ? 'invalid fork boundary' : validated.detail)
  }
  const { events } = validated
  const lastEvent = events[events.length - 1]
  if (lastEvent === undefined || !isRecordedTurnEnd(lastEvent)) {
    fail('invalid fork boundary')
  }
  if (
    !isNonNegativeSafeInt(seed.inheritedEventCount) ||
    seed.inheritedEventCount !== events.length ||
    !isNonNegativeSafeInt(seed.parentEndSeq) ||
    seed.parentEndSeq > seed.inheritedEventCount ||
    typeof seed.repaired !== 'boolean'
  ) {
    fail('inconsistent fork boundary')
  }
  if (seed.repaired) {
    if (!hasStructuralRepairEvidence(events, seed.parentEndSeq)) {
      fail('unverified repaired fork boundary')
    }
  } else if (seed.parentEndSeq !== seed.inheritedEventCount) {
    fail('inconsistent fork boundary')
  }
  return events
}

export function resolveValidatedForkSeed(forkFrom: ForkSourceSpec): DshMemberSeedInput {
  const snapshot = forkFrom.snapshot
  if (snapshot === undefined) {
    failBoundary(forkFrom.name, 'missing fork snapshot')
  }
  if (
    snapshot.sourceName !== forkFrom.name ||
    (forkFrom.dshSessionId !== undefined &&
      forkFrom.dshSessionId.length > 0 &&
      forkFrom.dshSessionId !== snapshot.sourceSessionId)
  ) {
    failBoundary(forkFrom.name, 'inconsistent fork source')
  }
  if (!Array.isArray(snapshot.payload)) {
    failBoundary(forkFrom.name, 'malformed fork snapshot')
  }
  if (snapshot.repaired === true && !isVerifiedForkSnapshot(snapshot)) {
    failBoundary(forkFrom.name, 'unverified repaired fork boundary')
  }
  const candidate = {
    sourceName: forkFrom.name,
    sourceSessionId: snapshot.sourceSessionId,
    events: snapshot.payload as readonly SessionEvent[],
    inheritedEventCount: snapshot.inheritedEventCount as number,
    parentEndSeq: snapshot.endSeq,
    repaired: snapshot.repaired as boolean,
  }
  const events = assertValidMemberSeed(candidate, (detail) => failBoundary(forkFrom.name, detail))
  return { ...candidate, events }
}
