import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { MemberManualPause, SwarmMemberRecord } from '@shared'
import { flushLiveSession, flushSessionPersistence, lookupOptionalService } from '@host/compat'
import type { ForkCompat } from '../fork/capture.ts'
import { findLatestRealTurnEndIndex } from '../fork/validation.ts'
import type { DshAdapterRuntime } from '../runtime.ts'
import type { DshSessionRegistry } from '../sessions.ts'

interface Boundary {
  readonly type: 'turn/start' | 'turn/end'
  readonly data: { readonly turn: number }
}

const boundaries = new WeakMap<Agent, Boundary>()
const pendingBoundaries = new WeakMap<Agent, Promise<void>>()

export function recordTurnBoundary(agent: Agent, event: Boundary): void {
  boundaries.set(agent, event)
}

export function restoreTurnBoundary(agent: Agent, signal?: AbortSignal): Promise<void> {
  if (boundaries.has(agent) || signal?.aborted) return Promise.resolve()
  let pending = pendingBoundaries.get(agent)
  if (pending === undefined) {
    pending = (async () => {
      try {
        const events = await agent.session.readEvents(agent.session.inheritedEventCount)
        if (boundaries.has(agent)) return
        const boundary = events.findLast((e) => e.type === 'turn/start' || e.type === 'turn/end')
        if (boundary) recordTurnBoundary(agent, boundary)
      } catch {
        return
      } finally {
        pendingBoundaries.delete(agent)
      }
    })()
    pendingBoundaries.set(agent, pending)
  }
  if (signal === undefined) return pending
  return new Promise<void>((resolve) => {
    const done = (): void => {
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
    void pending.then(done)
  })
}

function jobsStopped(
  primaryCtx: Context,
  sessionId: SessionId,
  fallbackCtx?: Context,
): boolean | undefined {
  try {
    const jobs = lookupOptionalService(primaryCtx, 'jobs', fallbackCtx)
    if (typeof jobs?.list !== 'function') return undefined
    return jobs
      .list(sessionId)
      .every(
        (job) =>
          (job.owner !== undefined && job.owner !== sessionId) ||
          ['completed', 'failed', 'killed'].includes(job.status),
      )
  } catch {
    return false
  }
}

export function confirmReleasedSession(ctx: Context, session: string | null): boolean {
  if (!session) return false
  try {
    const agents = lookupOptionalService(ctx, 'agents')
    if (!agents || agents.get(session as SessionId) !== undefined) return false
    return jobsStopped(ctx, session as SessionId) === true
  } catch {
    return false
  }
}

export function currentMemberTurn(
  ctx: Context,
  registry: DshSessionRegistry,
  member: SwarmMemberRecord,
): number | null {
  const session = registry.sessionIdOf(member.name)
  if (!session || session !== (member.dsh_session_id ?? member.conversation_id)) return null
  const agent = registry.resolveAgentByName(ctx, member.name)
  if (!agent) return member.status === 'waiting' ? (registry.endedTurns.get(session) ?? null) : null
  const event = boundaries.get(agent)
  if (agent.status === 'running') return event?.type === 'turn/start' ? event.data.turn : null
  return agent.status === 'idle' && event?.type === 'turn/end' ? event.data.turn : null
}

export async function confirmMemberStopped(
  ctx: Context,
  agent: Agent | null,
  pause?: MemberManualPause,
  sessionId?: string | null,
): Promise<boolean> {
  if (!agent) {
    if (pause)
      return (
        pause.state === 'paused' ||
        (pause.state === 'unconfirmed' && confirmReleasedSession(ctx, pause.session))
      )
    return !sessionId || jobsStopped(ctx, sessionId as SessionId) !== false
  }
  if (!boundaries.has(agent)) await restoreTurnBoundary(agent)
  if (agent.status !== 'idle' || (pause !== undefined && agent.id !== pause.session)) return false
  const event = boundaries.get(agent)
  if (pause !== undefined) {
    if (event?.type !== 'turn/end' || event.data.turn !== pause.turn) return false
  } else if (event !== undefined && event.type !== 'turn/end') {
    return false
  }
  return jobsStopped(agent.ctx, agent.id, ctx) === true
}

export async function interruptMemberTurn(
  ctx: Context,
  registry: DshSessionRegistry,
  member: SwarmMemberRecord,
  pause: MemberManualPause,
  timeoutMs = 5000,
): Promise<boolean> {
  const resolve = () => registry.resolveAgentByName(ctx, member.name)
  const agent = resolve()
  if (agent !== null && !boundaries.has(agent)) await restoreTurnBoundary(agent)
  const matches = () =>
    currentMemberTurn(ctx, registry, member) === pause.turn &&
    registry.sessionIdOf(member.name) === pause.session
  if (!matches()) return false
  if (!agent) return confirmReleasedSession(ctx, pause.session)
  if (resolve() !== agent || agent.id !== pause.session) return false
  if (agent.status === 'running') agent.cancel({ kind: 'user' })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const settled = await Promise.race([
      agent.whenIdle().then(() => true),
      new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), timeoutMs)
      }),
    ])
    if (!settled || !matches()) return false
    const live = resolve()
    return live
      ? live === agent && confirmMemberStopped(ctx, agent, pause)
      : confirmReleasedSession(ctx, pause.session)
  } finally {
    clearTimeout(timer)
  }
}

export async function stopDshMemberSession(deps: {
  readonly ctx: Context
  readonly registry: DshSessionRegistry
  readonly forkCompat: ForkCompat
  readonly getRuntime: () => DshAdapterRuntime | null
  readonly member: SwarmMemberRecord
}): Promise<void> {
  const sessionId =
    deps.registry.sessionIdOf(deps.member.name) ??
    deps.member.dsh_session_id ??
    deps.member.conversation_id
  const liveAgent: Agent | undefined =
    deps.registry.resolveAgentByName(deps.ctx, deps.member.name) ??
    (sessionId !== null && sessionId.length > 0
      ? deps.forkCompat.findLiveAgent(sessionId)
      : undefined)
  let recorded = deps.member.dsh_last_turn_end ?? -1
  const recordBoundary = (): boolean => {
    if (liveAgent === undefined) return false
    const lastEnd = findLatestRealTurnEndIndex(liveAgent.session.snapshotEvents())
    if (lastEnd <= recorded) return false
    deps.getRuntime()?.recordLastTurnEnd(deps.member.name, lastEnd)
    recorded = lastEnd
    return true
  }
  recordBoundary()
  if (liveAgent !== undefined) await flushLiveSession(deps.ctx, liveAgent)
  const pause = deps.member.manual_pause
  if (
    pause?.state === 'stopping' &&
    (sessionId !== pause.session ||
      currentMemberTurn(deps.ctx, deps.registry, deps.member) !== pause.turn ||
      deps.registry.resolveAgentByName(deps.ctx, deps.member.name) !== (liveAgent ?? null) ||
      (liveAgent ? liveAgent.status !== 'idle' : !confirmReleasedSession(deps.ctx, pause.session)))
  )
    throw new Error('The member changed before release.')
  await deps.registry.unbindAndStopMember(deps.ctx, deps.member.name, async (agent) => {
    await agent.whenIdle()
    if (recordBoundary()) await flushLiveSession(deps.ctx, agent)
  })
  await flushSessionPersistence(deps.ctx)
  recordBoundary()
}
