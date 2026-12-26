import type { z } from 'zod'
import {
  SwarmSessionExecutorSchema,
  type SwarmExecutorModelConfig,
  type SwarmSessionExecutorSnapshot,
} from '@shared'
import {
  IDLE_SWARM_SESSION_EXECUTOR,
  type SwarmExecutorSaveResult,
  type SwarmSessionExecutorState,
} from '@client/features/session/settings/catalog'

const EXECUTOR_ENDPOINT = '/api/agy-swarm/executor'

export function createAbortSlot() {
  let seq = 0
  let ctrl: AbortController | null = null
  return {
    next: () => {
      const id = ++seq
      ctrl?.abort()
      ctrl = new AbortController()
      return {
        signal: ctrl.signal,
        ok: () => id === seq,
        done: () => {
          if (id === seq) ctrl = null
        },
      }
    },
    abort: () => {
      seq += 1
      ctrl?.abort()
      ctrl = null
    },
  }
}

export async function fetchJson<T>(
  url: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  const res = await globalThis.fetch(url, { method: 'GET', signal })
  if (!res.ok) throw Error()
  return schema.parse(await res.json())
}

const readExecutor = (id: string, signal: AbortSignal) =>
  fetchJson(
    `${EXECUTOR_ENDPOINT}?sessionId=${encodeURIComponent(id)}`,
    SwarmSessionExecutorSchema,
    signal,
  )

const isStaleRev = (
  current: SwarmSessionExecutorSnapshot | undefined,
  incoming: SwarmSessionExecutorSnapshot,
): boolean =>
  current !== undefined && current.createdAt === incoming.createdAt && incoming.rev < current.rev

export function createExecutorClient(deps: {
  readonly isActive: (sessionId: string) => boolean
  readonly getState: () => SwarmSessionExecutorState
  readonly setState: (next: SwarmSessionExecutorState) => void
}) {
  const getSlot = createAbortSlot()
  const saveSlot = createAbortSlot()
  const patch = (next: Partial<SwarmSessionExecutorState>) =>
    deps.setState({ ...deps.getState(), ...next })

  return {
    load(sessionId: string, reset = false): void {
      if (typeof globalThis.fetch !== 'function') return
      const req = getSlot.next()
      const keep = reset ? undefined : deps.getState().snapshot
      deps.setState({
        status: keep ? 'ready' : 'loading',
        snapshot: keep,
        saving: reset ? false : deps.getState().saving,
      })
      void readExecutor(sessionId, req.signal).then(
        (snapshot) => {
          if (!req.ok() || !deps.isActive(sessionId)) return
          req.done()
          if (isStaleRev(deps.getState().snapshot, snapshot)) return
          patch({ status: 'ready', snapshot })
        },
        () => {
          if (!req.ok() || !deps.isActive(sessionId)) return
          req.done()
          patch({ status: 'error' })
        },
      )
    },
    async save(
      sessionId: string,
      choice: SwarmExecutorModelConfig,
      expected: Pick<SwarmSessionExecutorSnapshot, 'createdAt' | 'rev'>,
    ): Promise<SwarmExecutorSaveResult> {
      if (typeof globalThis.fetch !== 'function') return 'failed'
      getSlot.abort()
      const req = saveSlot.next()
      const active = () => req.ok() && deps.isActive(sessionId)
      const settle = (snapshot?: SwarmSessionExecutorSnapshot) => {
        req.done()
        if (snapshot !== undefined) getSlot.abort()
        patch(snapshot ? { status: 'ready', snapshot, saving: false } : { saving: false })
      }
      patch({ saving: true })
      try {
        const res = await globalThis.fetch(EXECUTOR_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, ...choice, ...expected }),
          signal: req.signal,
        })
        if (!active()) return 'failed'
        if (res.status === 200) {
          const updated = SwarmSessionExecutorSchema.parse(await res.json())
          if (!active()) return 'failed'
          if (updated.createdAt !== expected.createdAt || updated.rev <= expected.rev) throw Error()
          settle(updated)
          return 'saved'
        }
        if (res.status === 409) {
          const latest = await readExecutor(sessionId, req.signal).catch(() => null)
          if (!active()) return 'failed'
          settle(latest && !isStaleRev(deps.getState().snapshot, latest) ? latest : undefined)
          return 'stale'
        }
        settle()
        return res.status === 422 ? 'invalid' : 'failed'
      } catch {
        if (!active() || req.signal.aborted) return 'failed'
        const latest = await readExecutor(sessionId, req.signal).catch(() => null)
        if (!active()) return 'failed'
        if (
          latest &&
          latest.createdAt === expected.createdAt &&
          latest.rev > expected.rev &&
          !isStaleRev(deps.getState().snapshot, latest)
        ) {
          settle(latest)
          return latest.provider === choice.provider &&
            latest.model === choice.model &&
            latest.effort === choice.effort
            ? 'saved'
            : 'stale'
        }
        settle()
        return 'failed'
      }
    },
    abort(): void {
      getSlot.abort()
      saveSlot.abort()
    },
  }
}

export { IDLE_SWARM_SESSION_EXECUTOR }
