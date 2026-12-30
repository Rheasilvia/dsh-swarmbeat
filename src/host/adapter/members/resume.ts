import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import { getRoleCapabilities, isCoordinatorMember, type SwarmMemberRecord } from '@shared'
import { lookupOptionalService } from '@host/compat'
import type { DshAgentComposer } from '../composer.ts'
import type { DshRuntimeProvider } from '../provider.ts'
import { restoreTurnBoundary } from './control.ts'
import type { DshAdapterRuntime } from '../runtime.ts'
import type { DshSessionRegistry } from '../sessions.ts'

export interface MemberAttachBaseDeps {
  readonly registry: DshSessionRegistry
  readonly composer: DshAgentComposer
  readonly isDisposed: () => boolean
  readonly getRuntime: () => DshAdapterRuntime | null
  readonly requireRuntime: () => DshAdapterRuntime
  readonly onChildRegistered?: (sessionId: string) => void
}

export interface AttachLiveMemberDeps extends MemberAttachBaseDeps {
  readonly member: SwarmMemberRecord
  readonly agent: Agent
  readonly cleanup?: () => Promise<void> | void
  readonly signal?: AbortSignal | undefined
}

async function runCleanupSafe(cleanup: (() => Promise<void> | void) | undefined): Promise<void> {
  if (cleanup === undefined) return
  await Promise.resolve(cleanup()).catch(() => undefined)
}

export function buildBlockedSwarmMemberResumeError(
  memberName: string,
  reason: 'killed' | 'retired' | 'finished',
): string {
  if (reason === 'retired') {
    return `SwarmBeat member @${memberName} was retired and cannot be resumed outside SwarmBeat. Add a fresh worker instead.`
  }
  return reason === 'killed'
    ? `SwarmBeat member @${memberName} was permanently killed and cannot be resumed outside SwarmBeat. Reopen the swarm with /swarmit and add a new worker, or spawn a fresh independent subagent instead.`
    : `SwarmBeat member @${memberName} belongs to a finished SwarmBeat board and cannot be resumed via built-in subagent tools. Ask the user to reopen the swarm with /swarmit, or spawn a fresh independent subagent instead.`
}

export function createBlockedSwarmMemberResumeError(
  memberName: string,
  reason: 'killed' | 'retired' | 'finished',
): SubagentError {
  return new SubagentError(buildBlockedSwarmMemberResumeError(memberName, reason), 'NOT_RESUMABLE')
}

export async function attachLiveDshMember(deps: AttachLiveMemberDeps): Promise<Agent | null> {
  const isBlocked = (): boolean => {
    const latest = deps.getRuntime()?.resolveMember(deps.member.name) ?? null
    const target = latest ?? deps.member
    const blockedWhenFinished =
      deps.getRuntime()?.isFinished?.() === true && !getRoleCapabilities(target).wakeableAfterFinish
    return (
      deps.isDisposed() ||
      deps.signal?.aborted === true ||
      latest?.killed === true ||
      latest?.retired === true ||
      blockedWhenFinished
    )
  }
  const targetMember = deps.getRuntime()?.resolveMember(deps.member.name) ?? deps.member
  if (isBlocked()) {
    await runCleanupSafe(deps.cleanup)
    return null
  }
  const abortAttach = async (): Promise<null> => {
    deps.registry.unmarkComposed(deps.agent)
    deps.registry.disposeMemberDisposers(targetMember.name)
    await runCleanupSafe(deps.cleanup)
    return null
  }
  if (!deps.registry.hasComposed(deps.agent)) {
    try {
      deps.registry.disposeMemberDisposers(targetMember.name)
      const runtime = deps.requireRuntime()
      const assembled = runtime.assembleMemberPrompt({
        name: targetMember.name,
        role: targetMember.role,
        ...(targetMember.duty !== undefined ? { duty: targetMember.duty } : {}),
        ...(targetMember.public_role !== undefined ? { publicRole: targetMember.public_role } : {}),
        ...(targetMember.confinement !== undefined
          ? { confinement: targetMember.confinement }
          : {}),
        workspace: targetMember.workspace,
        ...(targetMember.workspaces !== undefined ? { workspaces: targetMember.workspaces } : {}),
        channels: targetMember.channels,
      })
      await deps.composer.composeMember(deps.agent, {
        memberName: targetMember.name,
        role: targetMember.role,
        ...(targetMember.duty !== undefined ? { duty: targetMember.duty } : {}),
        ...(targetMember.public_role !== undefined ? { publicRole: targetMember.public_role } : {}),
        baseSystemPrompt: assembled.fullText,
        promptSections: assembled.sections,
        ...(assembled.overviewFile !== undefined ? { overviewFile: assembled.overviewFile } : {}),
        workspace: targetMember.workspace,
        ...(targetMember.workspaces !== undefined ? { workspaces: targetMember.workspaces } : {}),
        onConfinementResolved: (state) => {
          runtime.onConfinementResolved?.(targetMember.name, state)
        },
      })
    } catch (error) {
      deps.registry.disposeMemberDisposers(targetMember.name)
      await runCleanupSafe(deps.cleanup)
      throw error
    }
    if (isBlocked()) return abortAttach()
  }
  if (!isCoordinatorMember(targetMember)) {
    await restoreTurnBoundary(deps.agent, deps.signal)
    if (isBlocked()) return abortAttach()
  }
  if (isBlocked()) return abortAttach()
  deps.onChildRegistered?.(deps.agent.id)
  deps.registry.bindMemberSession(targetMember.name, deps.agent.id)
  if (deps.cleanup !== undefined)
    deps.registry.registerChildCleanup(targetMember.name, deps.cleanup)
  return deps.agent
}

export function snapshotDshLiveMemberStates(ctx: Context): ReadonlyMap<string, 'idle' | 'running'> {
  const out = new Map<string, 'idle' | 'running'>()
  const agents = lookupOptionalService(ctx, 'agents')
  if (agents === undefined || typeof agents.list !== 'function') {
    return out
  }
  for (const agent of agents.list()) {
    out.set(agent.id, agent.status === 'running' ? 'running' : 'idle')
  }
  return out
}

export async function reattachLiveDshMembers(deps: {
  readonly ctx: Context
  readonly isDisposed: () => boolean
  readonly registry: DshSessionRegistry
  readonly members: readonly SwarmMemberRecord[]
  readonly attach: (member: SwarmMemberRecord, live: Agent) => Promise<Agent | null>
  readonly signal?: AbortSignal | undefined
}): Promise<void> {
  if (deps.isDisposed() || deps.signal?.aborted) return
  const agents = lookupOptionalService(deps.ctx, 'agents')
  if (agents === undefined) return
  for (const member of deps.members) {
    if (deps.isDisposed() || deps.signal?.aborted) return
    if (member.killed || member.retired === true || isCoordinatorMember(member)) {
      continue
    }
    const knownId =
      (member.dsh_session_id as SessionId | undefined) ??
      (member.conversation_id as SessionId | null) ??
      deps.registry.sessionIdOf(member.name)
    if (knownId === undefined || knownId === null) continue
    const live = agents.get(knownId as SessionId)
    if (live === undefined) continue
    await deps.attach(member, live)
  }
}

export async function handleDshMemberCreated(
  deps: MemberAttachBaseDeps & {
    readonly rootAgentId: string
    readonly pendingMemberAttaches: ReadonlyMap<string, Promise<Agent | null>>
    readonly attach: (member: SwarmMemberRecord, live: Agent) => Promise<Agent | null>
    readonly agent: Agent
  },
): Promise<void> {
  const pending = deps.registry.consumePendingSetup(deps.agent.id)
  if (pending !== undefined) {
    deps.registry.bindMemberSession(pending.spec.name, deps.agent.id)
    const runtime = deps.getRuntime()
    await deps.composer.composeMember(deps.agent, {
      memberName: pending.spec.name,
      forked: pending.spec.forkFrom !== null,
      ...(pending.initialTurnViaSubagent ? { initialTurnViaSubagent: true } : {}),
      role: pending.spec.role,
      ...(pending.spec.duty !== undefined ? { duty: pending.spec.duty } : {}),
      ...(pending.spec.publicRole !== undefined ? { publicRole: pending.spec.publicRole } : {}),
      baseSystemPrompt: pending.spec.systemPrompt,
      ...(pending.spec.promptSections !== undefined
        ? { promptSections: pending.spec.promptSections }
        : {}),
      ...(pending.spec.overviewFile !== undefined
        ? { overviewFile: pending.spec.overviewFile }
        : {}),
      workspace: pending.spec.workspace,
      ...(pending.spec.workspaces !== undefined ? { workspaces: pending.spec.workspaces } : {}),
      onConfinementResolved: (state) => {
        runtime?.onConfinementResolved?.(pending.spec.name, state)
      },
    })
    if (deps.isDisposed()) {
      deps.registry.unmarkComposed(deps.agent)
      deps.registry.disposeMemberDisposers(pending.spec.name)
    }
    return
  }
  if (deps.isDisposed() || deps.agent.id === deps.rootAgentId) return
  const member = deps.getRuntime()?.resolveMemberBySessionId?.(deps.agent.id) ?? null
  if (member === null) return
  if (member.killed) {
    throw createBlockedSwarmMemberResumeError(member.name, 'killed')
  }
  if (member.retired === true) {
    throw createBlockedSwarmMemberResumeError(member.name, 'retired')
  }
  if (deps.getRuntime()?.isFinished?.() === true) {
    if (
      getRoleCapabilities(member).wakeableAfterFinish &&
      deps.pendingMemberAttaches.has(member.name.toLowerCase())
    ) {
      return
    }
    throw createBlockedSwarmMemberResumeError(member.name, 'finished')
  }
  if (
    deps.registry.hasComposed(deps.agent) ||
    deps.pendingMemberAttaches.has(member.name.toLowerCase())
  ) {
    return
  }
  await deps.attach(member, deps.agent)
}

export async function resumeDshMember(
  deps: MemberAttachBaseDeps & {
    readonly ctx: Context
    readonly rootAgent: Agent
    readonly provider: DshRuntimeProvider
    readonly member: SwarmMemberRecord
    readonly knownId: SessionId
    readonly signal?: AbortSignal
  },
): Promise<Agent | null> {
  const { ctx, rootAgent, provider, knownId, signal, ...attachDeps } = deps
  const referenceParent =
    attachDeps.registry.resolveAgentByName(ctx, attachDeps.member.added_by) ?? rootAgent
  const resumed = await provider.resumeMemberSession({
    ctx,
    workspaceAuthority: attachDeps.requireRuntime().workspaceAuthority,
    rootAgent,
    referenceParent,
    member: attachDeps.member,
    sessionId: knownId,
    ...(signal !== undefined ? { signal } : {}),
  })
  return attachLiveDshMember({
    ...attachDeps,
    agent: resumed.agent,
    ...(signal !== undefined ? { signal } : {}),
    cleanup: async () => {
      await resumed.dispose().catch(() => undefined)
    },
  })
}
