import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { formatExecutorRootKey, type SwarmExecutorModelConfig } from '@shared'
import { validateDshExecutorChoice } from '@host/adapter'
import { lookupOptionalService } from '@host/compat'
import type {
  SaveSessionExecutorInput,
  SessionExecutorOutcome,
  SessionExecutorPort,
  SessionExecutorRuntimePorts,
  SessionExecutorSnapshot,
} from './ports.ts'

export interface SessionExecutorService extends SessionExecutorPort {
  readonly lookup: (agent: Agent) => SessionExecutorSnapshot
  readonly prepareRoot: (agent: Agent, signal?: AbortSignal) => Promise<void>
  readonly deleteRootSession: (rootSessionId: string, signal?: AbortSignal) => Promise<void>
  readonly dispose: () => void
}

const EMPTY: SwarmExecutorModelConfig = { provider: '', model: '', effort: '' }
const isText = (v: unknown): v is string => typeof v === 'string' && (v === '' || v.trim() !== '')
const keyOf = (a: Agent) => formatExecutorRootKey(a.id, a.session.header.createdAt)

export function createSessionExecutorService(
  ctx: Context,
  ports: SessionExecutorRuntimePorts | null,
  isRoot: (agent: Agent) => boolean,
): SessionExecutorService {
  if (ports === null) {
    return {
      available: false,
      storeState: () => 'unavailable_capability',
      lookup: (a) => ({ rev: 0, createdAt: a.session.header.createdAt, ...EMPTY }),
      prepareRoot: async () => undefined,
      deleteRootSession: async () => undefined,
      getForSession: async () => ({ ok: false, status: 503 }),
      saveForSession: async () => ({ ok: false, status: 503 }),
      dispose: () => undefined,
    }
  }

  const { repository, confirmSessionDurable } = ports
  const isAvailable = () => ports.isAvailable?.() ?? true
  const validateConfig =
    ports.validateConfig ?? ((live, config) => validateDshExecutorChoice(ctx, live, config))
  const pending = new WeakMap<Session, string | null>()
  const needsFlush = new WeakSet<Session>()
  const completing = new WeakMap<Session, Promise<void>>()
  const completingById = new Map<string, Promise<void>>()
  const serviceAbort = new AbortController()

  const combineSignal = (signal?: AbortSignal): AbortSignal =>
    signal === undefined ? serviceAbort.signal : AbortSignal.any([serviceAbort.signal, signal])

  const awaitWithSignal = (task: Promise<void>, signal?: AbortSignal): Promise<void> => {
    if (!signal) return task
    if (signal.aborted) return Promise.reject(new Error())
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(new Error())
      signal.addEventListener('abort', onAbort, { once: true })
      task.then(
        () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort)
          reject(err)
        },
      )
    })
  }

  const complete = (agent: Agent): Promise<void> => {
    const session = agent.session
    const existing = completing.get(session)
    if (existing !== undefined) return existing
    const task = (async () => {
      try {
        let initial = pending.get(session)
        if (initial === null) {
          initial = await repository.readHomeDefault()
          pending.set(session, initial)
        }
        if (initial) await repository.initRoot(keyOf(agent), initial)
        await confirmSessionDurable(agent)
        pending.delete(session)
        needsFlush.delete(session)
      } catch (error) {
        needsFlush.add(session)
        throw error
      }
    })().finally(() => {
      if (completing.get(session) === task) completing.delete(session)
      if (completingById.get(agent.id) === task) completingById.delete(agent.id)
    })
    completing.set(session, task)
    completingById.set(agent.id, task)
    return task
  }

  let offSession: (() => void) | null = null
  let offAgent: (() => void) | null = null
  let disposed = false

  const attachListeners = (): void => {
    if (disposed || offSession !== null || !isAvailable()) return
    offSession = ctx.on('session/created', (s: Session) => {
      if (!isAvailable()) return
      const h = s.header as { readonly origin?: unknown; readonly parentSession?: unknown }
      if (h.origin !== undefined || h.parentSession !== undefined) return
      try {
        pending.set(s, repository.readHomeDefaultSync())
      } catch {
        pending.set(s, null)
      }
    })
    offAgent = ctx.on('agent/created', ({ agent, source }) => {
      if (!isAvailable() || !isRoot(agent) || !pending.has(agent.session)) return
      if (source !== 'startup') {
        pending.delete(agent.session)
        return
      }
      return complete(agent).then(
        () => undefined,
        () => undefined,
      )
    })
  }

  attachListeners()
  const profileWatch =
    ports.isAvailable !== undefined && !isAvailable()
      ? ctx.inject(['profileContext'], () => {
          attachListeners()
        })
      : null

  const lookup = (agent: Agent): SessionExecutorSnapshot => {
    attachListeners()
    if (!isAvailable()) return { rev: 0, createdAt: agent.session.header.createdAt, ...EMPTY }
    if (pending.has(agent.session)) throw new Error()
    return { createdAt: agent.session.header.createdAt, ...repository.readRootSync(keyOf(agent)) }
  }

  const prepareRoot = async (agent: Agent, signal?: AbortSignal): Promise<void> => {
    attachListeners()
    if (!isAvailable() || signal?.aborted) return
    const inFlight = completing.get(agent.session)
    if (inFlight !== undefined || needsFlush.has(agent.session)) {
      await awaitWithSignal(inFlight ?? complete(agent), combineSignal(signal)).catch(
        () => undefined,
      )
    }
  }

  const resolveReadyRoot = async (sessionId: string, signal?: AbortSignal) => {
    const agents = lookupOptionalService(ctx, 'agents')
    const sid = sessionId as SessionId
    const agent = agents?.get(sid)
    if (!agent || !isRoot(agent)) return { ok: false as const, status: 404 as const }
    const inFlight = completing.get(agent.session)
    if (inFlight !== undefined || needsFlush.has(agent.session)) {
      await awaitWithSignal(inFlight ?? complete(agent), signal)
      if (agents?.get(sid) !== agent) return { ok: false as const, status: 409 as const }
    }
    if (pending.has(agent.session)) throw new Error()
    const stored = await repository.readRoot(keyOf(agent), signal)
    return {
      ok: true as const,
      agent,
      prior: { ...stored, createdAt: agent.session.header.createdAt },
      isStillActive: () => agents?.get(sid) === agent,
    }
  }

  const runAction = async (
    sessionId: string,
    callerSignal: AbortSignal | undefined,
    writeInput?: SaveSessionExecutorInput,
  ): Promise<SessionExecutorOutcome> => {
    attachListeners()
    if (disposed || !isAvailable()) return { ok: false, status: 503 }
    const signal = combineSignal(callerSignal)
    try {
      const resolved = await resolveReadyRoot(sessionId, signal)
      if (!resolved.ok) return resolved
      const { agent, prior, isStillActive } = resolved
      if (!writeInput) return { ok: true, snapshot: prior }
      if (prior.createdAt !== writeInput.createdAt || prior.rev !== writeInput.rev) {
        return { ok: false, status: 409 }
      }
      const { provider, model, effort } = writeInput
      if (
        !isText(provider) ||
        !isText(model) ||
        !isText(effort) ||
        Boolean(provider) !== Boolean(model)
      ) {
        return { ok: false, status: 422 }
      }
      if (provider || effort) {
        const failed = await validateConfig(agent.model.current(), { provider, model, effort })
        if (failed !== null) return { ok: false, status: failed }
      }
      await confirmSessionDurable(agent, signal)
      if (!isStillActive() || !isRoot(agent) || signal?.aborted) {
        return { ok: false, status: 409 }
      }
      const rawValue = provider || effort ? JSON.stringify({ provider, model, effort }) : ''
      const saved = await repository.saveRootCas({
        key: keyOf(agent),
        rev: writeInput.rev,
        rawValue,
        canCommit: isStillActive,
        ...(signal !== undefined ? { signal } : {}),
      })
      return saved
        ? {
            ok: true,
            snapshot: {
              provider,
              model,
              effort,
              createdAt: writeInput.createdAt,
              rev: writeInput.rev + 1,
            },
          }
        : { ok: false, status: 409 }
    } catch {
      return { ok: false, status: signal?.aborted ? 409 : 503 }
    }
  }

  return {
    get available() {
      attachListeners()
      return isAvailable()
    },
    storeState: () => {
      attachListeners()
      if (!isAvailable()) return 'unavailable_capability'
      return ports.getStoreState?.() ?? 'ready'
    },
    lookup,
    prepareRoot,
    deleteRootSession: async (rootSessionId, signal) => {
      if (disposed || !isAvailable()) return
      const inFlight = completingById.get(rootSessionId)
      if (inFlight !== undefined) await inFlight.catch(() => undefined)
      if (disposed || !isAvailable()) return
      await repository.deleteRootSession(rootSessionId, combineSignal(signal))
    },
    getForSession: (sessionId, signal) => runAction(sessionId, signal),
    saveForSession: (input, signal) => runAction(input.sessionId, signal, input),
    dispose: () => {
      disposed = true
      completingById.clear()
      serviceAbort.abort(new Error('SwarmBeat session executor scope disposed'))
      offSession?.()
      offAgent?.()
      offSession = null
      offAgent = null
      void profileWatch?.dispose()
    },
  }
}
