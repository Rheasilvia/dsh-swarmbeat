import type {
  DshProviderToolkit,
  DshResumedMemberSession,
  DshResumeMemberSessionInput,
} from '@host/adapter'
import { composeResumedAgentPreset } from '../shared/presets.ts'
import {
  pinAssignedWorkspaces,
  resolveIsolatedMemberWorkspaces,
  verifyIsolatedBoundary,
  type Dsh04BoundaryRegistry,
  type PinnedWorkspace,
  type TrackedMemberBoundary,
} from './boundary.ts'
import { lockSessionLocalExecHost, verifyLocalExecHostBoundary } from './exec-host.ts'
import type { Dsh04AgentRegistry } from './sdk.ts'
import { registerOwnedExtraWritableRoots } from './workspace.ts'

export async function resumeDsh04MemberSession(
  toolkit: DshProviderToolkit,
  boundaries: Dsh04BoundaryRegistry,
  input: DshResumeMemberSessionInput,
): Promise<DshResumedMemberSession> {
  const { ctx, referenceParent, member, sessionId, signal } = input
  const verifier = toolkit.isVerifierMember(member)
  const narrator = member.role === 'narrator'
  const isolatedDescriptors = resolveIsolatedMemberWorkspaces(toolkit, {
    workspace: member.workspace,
    ...(member.workspaces !== undefined ? { workspaces: member.workspaces } : {}),
    verifier,
    narrator,
  })
  const isIsolated = isolatedDescriptors.length > 0
  const fail = (message: string, cause?: unknown) =>
    cause === undefined ? new Error(message) : new Error(message, { cause })

  let pinnedIsolated: readonly PinnedWorkspace[] = []
  if (isIsolated) {
    const pinned = pinAssignedWorkspaces(isolatedDescriptors)
    if (!pinned.ok) throw fail(pinned.reason)
    pinnedIsolated = pinned.pinned
  }

  const agentRegistry = toolkit.requireDshAgents(ctx) as unknown as Dsh04AgentRegistry
  const resumed = await agentRegistry.resume({
    resumeSessionId: sessionId,
    ...(signal !== undefined ? { signal } : {}),
    setup: async (childCtx, childAgent) => {
      await composeResumedAgentPreset(toolkit, {
        childCtx,
        childAgent,
        referenceParent,
        hostCtx: ctx,
      })
      lockSessionLocalExecHost(toolkit, childCtx, ctx, childAgent.session, fail)
    },
  })

  const extraDisposers: Array<() => void> = []
  try {
    const existingTracked = boundaries.get(resumed.agent.session)
    const grantedPhysicalDirs = existingTracked?.grantedPhysicalDirs ?? new Set<string>()
    if (!verifier) {
      const targetWorkspaces = toolkit.memberWorkspacesOf({
        workspace: member.workspace,
        ...(member.workspaces !== undefined ? { workspaces: member.workspaces } : {}),
      })
      extraDisposers.push(
        ...registerOwnedExtraWritableRoots(
          toolkit,
          ctx,
          resumed.agent,
          targetWorkspaces,
          grantedPhysicalDirs,
        ),
      )
    }

    const boundary: TrackedMemberBoundary = {
      memberName: member.name,
      isolated: isIsolated,
      assignedWorkspaces: pinnedIsolated,
      grantedPhysicalDirs,
    }
    extraDisposers.push(boundaries.bind(toolkit, ctx, resumed.agent, boundary))

    const check = isIsolated
      ? verifyIsolatedBoundary(toolkit, ctx, resumed.agent.session, pinnedIsolated)
      : verifyLocalExecHostBoundary(toolkit, ctx, resumed.agent.session, {
          requireLockedLocalOnly: true,
        })
    if (!check.ok) {
      throw fail(check.reason)
    }

    const trackedCheck = boundaries.verify(toolkit, ctx, resumed.agent.session)
    if (!trackedCheck.ok) {
      throw fail(trackedCheck.reason)
    }
  } catch (error) {
    for (const dispose of extraDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        continue
      }
    }
    await resumed.dispose().catch(() => undefined)
    throw error
  }

  return {
    agent: resumed.agent,
    dispose: async () => {
      for (const dispose of extraDisposers.splice(0)) {
        try {
          dispose()
        } catch {
          continue
        }
      }
      await resumed.dispose()
    },
  }
}
