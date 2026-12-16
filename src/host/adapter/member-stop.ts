import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SwarmMemberRecord } from '@shared'
import { flushLiveSession, flushSessionPersistence } from '../dsh-compat.ts'
import type { ForkCompat } from './fork/capture.ts'
import { findLatestRealTurnEndIndex } from './fork/validation.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import type { DshSessionRegistry } from './session-registry.ts'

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
  await deps.registry.unbindAndStopMember(deps.ctx, deps.member.name, async (agent) => {
    await agent.whenIdle()
    if (recordBoundary()) await flushLiveSession(deps.ctx, agent)
  })
  await flushSessionPersistence(deps.ctx)
  recordBoundary()
}
