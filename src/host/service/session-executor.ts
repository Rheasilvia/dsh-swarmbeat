import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SwarmExecutorModelConfig } from '@shared'
import { validateDshExecutorChoice } from '@host/adapter'
import { lookupOptionalService } from '@host/dsh-compat'
import type {
  SaveSessionExecutorInput,
  SessionExecutorOutcome,
  SessionExecutorPort,
  SessionExecutorRuntimePorts,
  SessionExecutorSnapshot,
} from './ports.ts'

export interface SessionExecutorService extends SessionExecutorPort {
  readonly lookup: (agent: Agent) => SessionExecutorSnapshot
  readonly dispose: () => void
}

const EMPTY: SwarmExecutorModelConfig = { provider: '', model: '', effort: '' }
const isText = (v: unknown): v is string => typeof v === 'string' && (v === '' || v.trim() !== '')
const keyOf = (a: Agent) => JSON.stringify([a.id, a.session.header.createdAt])

export function createSessionExecutorService(
  ctx: Context,
  ports: SessionExecutorRuntimePorts | null,
  isRoot: (agent: Agent) => boolean,
): SessionExecutorService {
  if (ports === null) {
    return {
      available: false,
      lookup: (a) => ({ rev: 0, createdAt: a.session.header.createdAt, ...EMPTY }),
      getForSession: async () => ({ ok: false, status: 503 }),
      saveForSession: async () => ({ ok: false, status: 503 }),
      dispose: () => undefined,
    }
  }

  const { repository, confirmSessionDurable } = ports
  const validateConfig =
    ports.validateConfig ?? ((live, config) => validateDshExecutorChoice(ctx, live, config))
  const pending = new WeakMap<Session, string | null>()
  const needsFlush = new WeakSet<Session>()
  const completing = new WeakMap<Session, Promise<void>>()

  const complete = (agent: Agent): Promise<void> => {
    const session = agent.session
    const existing = completing.get(session)
    if (existing !== undefined) return existing
    const task = (async () => {
      const initial = pending.get(session)
      if (initial === null) throw new Error()
      try {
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
    })
    completing.set(session, task)
    return task
  }

  const offSession = ctx.on('session/created', (s: Session) => {
    const h = s.header as { readonly origin?: unknown; readonly parentSession?: unknown }
    if (h.origin !== undefined || h.parentSession !== undefined) return
    try {
      pending.set(s, repository.readHomeDefaultSync())
    } catch {
      pending.set(s, null)
    }
  })

  const offAgent = ctx.on('agent/created', async ({ agent, source }) => {
    try {
      if (!isRoot(agent) || !pending.has(agent.session)) return
      if (source === 'startup') await complete(agent)
      else pending.delete(agent.session)
    } catch {
      return
    }
  })

  const lookup = (agent: Agent): SessionExecutorSnapshot => {
    if (pending.has(agent.session)) throw new Error()
    return { createdAt: agent.session.header.createdAt, ...repository.readRootSync(keyOf(agent)) }
  }

  const resolveReadyRoot = async (sessionId: string, signal?: AbortSignal) => {
    const agents = lookupOptionalService(ctx, 'agents')
    const sid = sessionId as SessionId
    const agent = agents?.get(sid)
    if (!agent || !isRoot(agent)) return { ok: false as const, status: 404 as const }
    if (needsFlush.has(agent.session)) {
      await complete(agent)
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
    signal: AbortSignal | undefined,
    writeInput?: SaveSessionExecutorInput,
  ): Promise<SessionExecutorOutcome> => {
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
    available: true,
    lookup,
    getForSession: (sessionId, signal) => runAction(sessionId, signal),
    saveForSession: (input, signal) => runAction(input.sessionId, signal, input),
    dispose: () => {
      offSession()
      offAgent()
    },
  }
}
