import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SwarmMemberRecord } from '@shared'
import { requireDshAgents } from '../dsh-compat.ts'
import type { DshAgentComposer } from './agent-composer.ts'
import { composeResumedAgentPreset } from './agent-presets.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import type { DshSessionRegistry } from './session-registry.ts'

export async function resumeDshMember(deps: {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly registry: DshSessionRegistry
  readonly composer: DshAgentComposer
  readonly isDisposed: () => boolean
  readonly getRuntime: () => DshAdapterRuntime | null
  readonly requireRuntime: () => DshAdapterRuntime
  readonly onChildRegistered?: (sessionId: string) => void
  readonly member: SwarmMemberRecord
  readonly knownId: SessionId
}): Promise<Agent | null> {
  const agentRegistry = requireDshAgents(deps.ctx)
  const referenceParent =
    deps.registry.resolveAgentByName(deps.ctx, deps.member.added_by) ?? deps.rootAgent
  const resumed = await agentRegistry.resume({
    resumeSessionId: deps.knownId,
    setup: async (childCtx, childAgent) => {
      await composeResumedAgentPreset({
        childCtx,
        childAgent,
        referenceParent,
        hostCtx: deps.ctx,
      })
    },
  })
  try {
    const latestMember = deps.getRuntime()?.resolveMember(deps.member.name) ?? null
    if (deps.isDisposed() || latestMember?.killed === true) {
      await resumed.dispose().catch(() => undefined)
      return null
    }
    const targetMember = latestMember ?? deps.member
    deps.registry.disposeMemberDisposers(targetMember.name)
    const runtime = deps.requireRuntime()
    const assembled = runtime.assembleMemberPrompt({
      name: targetMember.name,
      role: targetMember.role,
      workspace: targetMember.workspace,
      ...(targetMember.workspaces !== undefined ? { workspaces: targetMember.workspaces } : {}),
      channels: targetMember.channels,
    })
    await deps.composer.composeMember(resumed.agent, {
      memberName: targetMember.name,
      role: targetMember.role,
      baseSystemPrompt: assembled.fullText,
      promptSections: assembled.sections,
      ...(assembled.overviewFile !== undefined ? { overviewFile: assembled.overviewFile } : {}),
      workspace: targetMember.workspace,
      ...(targetMember.workspaces !== undefined ? { workspaces: targetMember.workspaces } : {}),
    })
    deps.onChildRegistered?.(resumed.agent.id)
    deps.registry.bindMemberSession(targetMember.name, resumed.agent.id)
    deps.registry.registerChildCleanup(targetMember.name, async () => {
      await resumed.dispose().catch(() => undefined)
    })
    return resumed.agent
  } catch (error) {
    deps.registry.disposeMemberDisposers(deps.member.name)
    await resumed.dispose().catch(() => undefined)
    throw error
  }
}
