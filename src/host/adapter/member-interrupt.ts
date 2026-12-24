import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { MemberManualPause, SwarmMemberRecord } from '@shared'
import { lookupOptionalService } from '../dsh-compat.ts'

type Resolve = (member: SwarmMemberRecord) => Agent | null

interface Boundary {
  readonly type: 'turn/start' | 'turn/end'
  readonly data: { readonly turn: number }
}

const boundaries = new WeakMap<Agent, Boundary>()
const pendingBoundaries = new WeakMap<Agent, Promise<void>>()

export function recordTurnBoundary(agent: Agent, event: Boundary): void {
  boundaries.set(agent, event)
}

export function restoreTurnBoundary(agent: Agent): Promise<void> {
  if (boundaries.has(agent)) return Promise.resolve()
  const existing = pendingBoundaries.get(agent)
  if (existing !== undefined) return existing
  const pending = (async () => {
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
  return pending
}

function jobsStopped(primaryCtx: Context, sessionId: SessionId, fallbackCtx?: Context): boolean {
  const jobs = lookupOptionalService(primaryCtx, 'jobs', fallbackCtx)
  if (jobs === undefined || typeof jobs.list !== 'function') return false
  return jobs
    .list(sessionId)
    .every(
      (job) =>
        (job.owner !== undefined && job.owner !== sessionId) ||
        ['completed', 'failed', 'killed'].includes(job.status),
    )
}

export function currentMemberTurn(agent: Agent | null): number | null {
  if (!agent) return null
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
  if (pause === undefined) {
    if (!agent) {
      if (!sessionId) return true
      const jobs = lookupOptionalService(ctx, 'jobs')
      if (jobs === undefined || typeof jobs.list !== 'function') return true
      try {
        return jobsStopped(ctx, sessionId as SessionId)
      } catch {
        return false
      }
    }
    if (!boundaries.has(agent)) await restoreTurnBoundary(agent)
    if (agent.status !== 'idle') return false
    const event = boundaries.get(agent)
    if (event !== undefined && event.type !== 'turn/end') return false
    try {
      return jobsStopped(agent.ctx, agent.id, ctx)
    } catch {
      return false
    }
  }
  if (!agent) {
    if (pause.state === 'paused') return true
    if (pause.state !== 'unconfirmed') return false
    const jobs = lookupOptionalService(ctx, 'jobs')
    if (jobs === undefined || typeof jobs.list !== 'function') return true
    try {
      return jobsStopped(ctx, pause.session as SessionId)
    } catch {
      return false
    }
  }
  if (!boundaries.has(agent)) await restoreTurnBoundary(agent)
  if (agent.id !== pause.session || agent.status !== 'idle') return false
  const event = boundaries.get(agent)
  if (event?.type !== 'turn/end' || event.data.turn !== pause.turn) return false
  try {
    return jobsStopped(agent.ctx, agent.id, ctx)
  } catch {
    return false
  }
}

export async function interruptMemberTurn(
  ctx: Context,
  resolve: Resolve,
  member: SwarmMemberRecord,
  pause: MemberManualPause,
  timeoutMs = 5000,
): Promise<boolean> {
  const agent = resolve(member)
  if (agent !== null && !boundaries.has(agent)) await restoreTurnBoundary(agent)
  if (!agent || agent.id !== pause.session || currentMemberTurn(agent) !== pause.turn) return false
  if (agent.status === 'running') agent.cancel({ kind: 'user' })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const settled = await Promise.race([
      agent.whenIdle().then(() => true),
      new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), timeoutMs)
      }),
    ])
    return settled && resolve(member) === agent && (await confirmMemberStopped(ctx, agent, pause))
  } finally {
    clearTimeout(timer)
  }
}
