import type {
  DshProviderToolkit,
  DshResumedMemberSession,
  DshResumeMemberSessionInput,
} from '@host/adapter'
import { pinAssignedWorkspaces, resolveIsolatedMemberWorkspaces } from '../shared/boundary.ts'
import { composeResumedAgentPreset } from '../shared/presets.ts'

export function resumeDsh03MemberSession(
  toolkit: DshProviderToolkit,
  input: DshResumeMemberSessionInput,
): Promise<DshResumedMemberSession> {
  const { ctx, referenceParent, sessionId, member } = input
  const isolated = resolveIsolatedMemberWorkspaces(toolkit, {
    workspace: member.workspace,
    ...(member.workspaces !== undefined ? { workspaces: member.workspaces } : {}),
    verifier: toolkit.isVerifierMember(member),
    narrator: toolkit.isNarratorMember(member),
  })
  const pinned = pinAssignedWorkspaces(toolkit, isolated)
  if (!pinned.ok) return Promise.reject(new Error(pinned.reason))
  const agentRegistry = toolkit.requireDshAgents(ctx)
  return agentRegistry.resume({
    resumeSessionId: sessionId,
    setup: async (childCtx, childAgent) => {
      await composeResumedAgentPreset(toolkit, {
        childCtx,
        childAgent,
        referenceParent,
        hostCtx: ctx,
      })
    },
  })
}
