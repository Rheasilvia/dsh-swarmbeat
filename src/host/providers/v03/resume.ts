import type {
  DshProviderToolkit,
  DshResumedMemberSession,
  DshResumeMemberSessionInput,
} from '@host/adapter'
import { composeResumedAgentPreset } from '../shared/presets.ts'

export function resumeDsh03MemberSession(
  toolkit: DshProviderToolkit,
  input: DshResumeMemberSessionInput,
): Promise<DshResumedMemberSession> {
  const { ctx, referenceParent, sessionId } = input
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
