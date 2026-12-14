import {
  SESSION_FORMAT_VERSION,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionLogOffset,
} from '@deepseek-ai/dsh-session'

export function isNonNegativeSafeInt(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  )
}

export function isInheritedSeedMarkerEvent(event: SessionEvent | undefined): boolean {
  return (
    event?.type === 'session/end-seed' &&
    (event.data as { readonly inherited?: unknown } | undefined)?.inherited === true
  )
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
  if (!isNonNegativeSafeInt(inheritedNum)) {
    throw new Error(
      `invalid inheritedEventCount ${String(inheritedNum)} for ${String(events.length)} events`,
    )
  }
  if (!header.isSeeded && inheritedNum !== 0) {
    throw new Error('unseeded session inheritedEventCount must be 0')
  }
  if (inheritedNum > events.length) {
    throw new Error(
      `invalid inheritedEventCount ${String(inheritedNum)} exceeds ${String(events.length)} events`,
    )
  }
  const markedSeed = isInheritedSeedMarkerEvent(events[inheritedNum])
  if (header.isSeeded && inheritedNum !== events.length && !markedSeed) {
    throw new Error('seed extends past inheritedEventCount without session/end-seed marker')
  }
  if (markedSeed && events.slice(inheritedNum + 1).some(isInheritedSeedMarkerEvent)) {
    throw new Error('duplicate session/end-seed marker after inherited cut')
  }
  return {
    header,
    inheritedEventCount: inheritedNum as SessionLogOffset,
    events: [...events],
  }
}
