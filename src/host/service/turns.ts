import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  isCoordinatorMember,
  isSafeSwarmId,
  type SwarmProjectionSnapshot,
  type SwarmTurnIndexEntry,
} from '@shared'
import { lookupOptionalService } from '@host/compat'
import { errorMessage } from '@host/platform'
import type {
  TurnIndexLookupItem,
  TurnIndexLookupResult,
  TurnIndexPort,
  TurnIndexRepositoryPort,
} from './ports.ts'

export interface TurnIndexService extends TurnIndexPort {
  recordConfirmedState(rootAgent: Agent, snapshot: SwarmProjectionSnapshot): void
  deleteRootSession(rootSessionId: string, signal?: AbortSignal): Promise<void>
  dispose(): void
}

interface VerifiedRootIdentity {
  readonly createdAt: number
  readonly minOwnSeq: number
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function findInheritedSeedCut(events: readonly unknown[]): number | null {
  let cut: number | null = null
  for (const raw of events) {
    if (!isPlainRecord(raw) || raw['type'] !== 'session/end-seed') continue
    const data = raw['data']
    const seq = raw['seq']
    if (isPlainRecord(data) && data['inherited'] === true && isNonNegativeInt(seq)) {
      cut = Math.max(cut ?? 0, seq + 1)
    }
  }
  return cut
}

function verifyRootHeader(
  rootSessionId: string,
  header: unknown,
): { readonly createdAt: number; readonly isSeeded: boolean } | null {
  if (!isPlainRecord(header)) return null
  if (header['id'] !== undefined && header['id'] !== rootSessionId) return null
  if (header['origin'] !== undefined || header['parentSession'] !== undefined) return null
  const createdAt = header['createdAt']
  if (!isNonNegativeInt(createdAt)) return null
  return { createdAt, isSeeded: header['isSeeded'] === true }
}

function resolveSessionMinOwnSeqSync(session: unknown, isSeeded: boolean): number | null {
  if (!isPlainRecord(session)) return isSeeded ? null : 0
  const rawCount = session['inheritedEventCount']
  const inheritedCount = isNonNegativeInt(rawCount) ? rawCount : null
  let markerCut: number | null = null
  const snapshotEvents = session['snapshotEvents']
  if (typeof snapshotEvents === 'function') {
    try {
      const events: unknown = (snapshotEvents as () => unknown).call(session)
      if (Array.isArray(events)) {
        markerCut = findInheritedSeedCut(events)
      }
    } catch {
      markerCut = null
    }
  }
  if (isSeeded) {
    const bound = Math.max(inheritedCount ?? 0, markerCut ?? 0)
    return bound > 0 ? bound : null
  }
  return Math.max(inheritedCount ?? 0, markerCut ?? 0)
}

async function resolveRootIdentity(
  ctx: Context,
  rootSessionId: string,
): Promise<VerifiedRootIdentity | null> {
  const agents = lookupOptionalService(ctx, 'agents')
  const liveAgent = agents?.get(rootSessionId as SessionId)
  if (liveAgent !== undefined) {
    const header = verifyRootHeader(rootSessionId, liveAgent.session.header)
    if (header === null) return null
    const minOwnSeq = resolveSessionMinOwnSeqSync(liveAgent.session, header.isSeeded)
    return minOwnSeq === null ? null : { createdAt: header.createdAt, minOwnSeq }
  }

  const sessions = lookupOptionalService(ctx, 'sessions')
  try {
    const stored = sessions?.get?.(rootSessionId as SessionId)
    if (stored !== undefined) {
      const header = verifyRootHeader(rootSessionId, stored.header)
      if (header === null) return null
      const minOwnSeq = resolveSessionMinOwnSeqSync(stored, header.isSeeded)
      return minOwnSeq === null ? null : { createdAt: header.createdAt, minOwnSeq }
    }
  } catch {
    return null
  }

  const persistence = lookupOptionalService(ctx, 'sessionPersistence')
  if (typeof persistence?.open !== 'function') return null
  let handle: Awaited<ReturnType<NonNullable<typeof persistence.open>>> | undefined
  try {
    handle = await persistence.open(rootSessionId, 'read')
    const header = verifyRootHeader(rootSessionId, handle?.header)
    if (header === null) return null
    const rawCount = isPlainRecord(handle) ? handle['inheritedEventCount'] : undefined
    const inheritedCount = isNonNegativeInt(rawCount) ? rawCount : null
    let markerCut: number | null = null
    if (typeof handle?.read === 'function' && (header.isSeeded || inheritedCount === null)) {
      const readRes = await handle.read()
      if (isPlainRecord(readRes) && Array.isArray(readRes['events'])) {
        markerCut = findInheritedSeedCut(readRes['events'])
      }
    }
    const minOwnSeq = header.isSeeded
      ? Math.max(inheritedCount ?? 0, markerCut ?? 0) || null
      : Math.max(inheritedCount ?? 0, markerCut ?? 0)
    return minOwnSeq === null ? null : { createdAt: header.createdAt, minOwnSeq }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export function createTurnIndexService(
  ctx: Context,
  repository: TurnIndexRepositoryPort,
): TurnIndexService {
  const pendingWrites = new Map<string, Promise<void>>()
  const lastWritten = new Map<string, string>()
  let lastWarning = ''
  let disposed = false

  const warnOnce = (detail: string): void => {
    if (detail === lastWarning) return
    lastWarning = detail
    if (typeof ctx.logger?.warn === 'function') {
      ctx.logger.warn(`SwarmBeat turn index unavailable: ${detail}`)
    }
  }

  const enqueueWrite = (rootSessionId: string, task: () => Promise<void>): void => {
    const prior = pendingWrites.get(rootSessionId) ?? Promise.resolve()
    const next = prior
      .catch(() => undefined)
      .then(async () => {
        if (disposed) return
        try {
          await task()
        } catch (error) {
          lastWritten.delete(rootSessionId)
          warnOnce(errorMessage(error))
        }
      })
    pendingWrites.set(rootSessionId, next)
    void next.finally(() => {
      if (pendingWrites.get(rootSessionId) === next) {
        pendingWrites.delete(rootSessionId)
      }
    })
  }

  return {
    recordConfirmedState(rootAgent, snapshot) {
      if (disposed || !isSafeSwarmId(rootAgent.id)) return
      const header = verifyRootHeader(rootAgent.id, rootAgent.session.header)
      if (header === null) return
      const agents = lookupOptionalService(ctx, 'agents')
      if (typeof agents?.turnBoundaryOf !== 'function') return
      let boundary: ReturnType<typeof agents.turnBoundaryOf>
      try {
        boundary = agents.turnBoundaryOf(rootAgent.session)
      } catch (error) {
        warnOnce(errorMessage(error))
        return
      }
      if (!isPlainRecord(boundary)) return
      const openingSeq = boundary['openTurnStartSeq']
      const turnNumber = boundary['lastTurn'] ?? boundary['turn']
      if (!isNonNegativeInt(openingSeq) || !isPositiveInt(turnNumber)) return
      const minOwnSeq = resolveSessionMinOwnSeqSync(rootAgent.session, header.isSeeded)
      if (minOwnSeq === null || openingSeq < minOwnSeq) return
      const value: SwarmTurnIndexEntry = {
        finished: snapshot.finished,
        hasWorkers: snapshot.members.some((member) => !isCoordinatorMember(member)),
      }
      const fingerprint = `${String(header.createdAt)}:${String(turnNumber)}:${String(openingSeq)}:${value.finished ? '1' : '0'}:${value.hasWorkers ? '1' : '0'}`
      if (lastWritten.get(rootAgent.id) === fingerprint) return
      lastWritten.set(rootAgent.id, fingerprint)
      const rootSessionId = rootAgent.id
      enqueueWrite(rootSessionId, () =>
        repository.upsert(
          {
            rootSessionId,
            sessionCreatedAt: header.createdAt,
            turnNumber,
            openingSeq,
          },
          value,
        ),
      )
    },

    async readBatch(
      rootSessionId: string,
      items: readonly TurnIndexLookupItem[],
      options = {},
    ): Promise<TurnIndexLookupResult> {
      if (disposed || !isSafeSwarmId(rootSessionId) || items.length === 0) {
        return { turns: {} }
      }
      const inflight = pendingWrites.get(rootSessionId)
      if (inflight !== undefined) {
        await inflight.catch(() => undefined)
      }
      if (disposed) return { turns: {} }
      const identity = await resolveRootIdentity(ctx, rootSessionId)
      if (identity === null) return { turns: {} }
      if (options.createdAt !== undefined && options.createdAt !== identity.createdAt) {
        return { turns: {} }
      }
      const eligible = items.filter(
        (item) =>
          isPositiveInt(item.turnNumber) &&
          isNonNegativeInt(item.openingSeq) &&
          item.openingSeq >= identity.minOwnSeq,
      )
      if (eligible.length === 0) return { turns: {} }
      try {
        const turns = await repository.readBatch(
          rootSessionId,
          identity.createdAt,
          eligible,
          options.signal,
        )
        return { turns }
      } catch (error) {
        warnOnce(errorMessage(error))
        return { turns: {} }
      }
    },

    async deleteRootSession(rootSessionId: string, signal?: AbortSignal): Promise<void> {
      if (disposed || !isSafeSwarmId(rootSessionId)) return
      const inflight = pendingWrites.get(rootSessionId)
      if (inflight !== undefined) await inflight.catch(() => undefined)
      lastWritten.delete(rootSessionId)
      if (disposed) return
      await repository.deleteRootSession(rootSessionId, signal)
    },

    dispose() {
      disposed = true
      pendingWrites.clear()
      lastWritten.clear()
    },
  }
}
