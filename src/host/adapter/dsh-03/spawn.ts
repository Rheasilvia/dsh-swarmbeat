import type { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import type {
  DshCreatedMemberSession,
  DshCreateMemberSessionInput,
  DshProviderToolkit,
} from '@host/adapter'
import type { Dsh03AgentRegistry } from './sdk.ts'
import { captureDelegatedBoundary } from '../shared/permissions.ts'
import { createConfiguredSeededChild, isVerifierSpec } from '../shared/setup.ts'

async function createSubagentActivationSession(
  toolkit: DshProviderToolkit,
  input: DshCreateMemberSessionInput,
): Promise<DshCreatedMemberSession> {
  const { ctx, parentAgent, childId, dshSubagentName, spec } = input
  const subagentRuntime = toolkit.requireDshSubagents(ctx)
  const controller = new AbortController()
  const selection = toolkit.toDshSelection(spec.selection)
  const initialPrompt = await spec.beforeActivate?.()
  const activation = await subagentRuntime.startActivation({
    provider: 'spawn',
    delivery: 'caller',
    label: spec.name,
    name: dshSubagentName,
    childId,
    cwd: spec.workspace.path,
    parent: parentAgent,
    prompt: [{ type: 'text', text: initialPrompt ?? `@${spec.name} ${spec.brief}` }],
    agentOptions: { ...selection, reasoningEffort: selection.reasoningEffort },
    signal: controller.signal,
  })
  activation.result.catch(() => undefined)
  return {
    sessionId: activation.childId,
    initialTurnDelivered: true,
    cleanup: async () => {
      controller.abort()
      await activation.dispose().catch(() => undefined)
    },
  }
}

async function createSeededDsh03Session(
  toolkit: DshProviderToolkit,
  input: DshCreateMemberSessionInput,
): Promise<DshCreatedMemberSession> {
  const { ctx, rootAgent, parentAgent, childId, spec, seed } = input
  const agentRegistry: Dsh03AgentRegistry = toolkit.requireDshAgents(ctx)
  const capturedBoundary = captureDelegatedBoundary(
    toolkit,
    ctx,
    parentAgent,
    spec.name,
    isVerifierSpec(toolkit, spec),
  )
  const selection = toolkit.toDshSelection(spec.selection)
  const headerCwd =
    parentAgent.session.header.cwd ?? rootAgent.session.header.cwd ?? spec.workspace.path
  const handle = await createConfiguredSeededChild(toolkit, {
    boundary: capturedBoundary,
    seed,
    selection,
    createChild: (setup) =>
      agentRegistry.create({
        sessionId: childId,
        agentOptions: {
          ...selection,
          subagentDepth: capturedBoundary.delegationDepth,
        },
        meta: {
          cwd: headerCwd,
          parentSession: parentAgent.id,
          isSeeded: seed !== null,
          origin: 'subagent',
          delegationDepth: capturedBoundary.delegationDepth,
          ...(capturedBoundary.agentPreset !== undefined
            ? { agentPreset: capturedBoundary.agentPreset }
            : {}),
        },
        ...(seed !== null
          ? {
              seed: seed.events,
              inheritedEventCount: seed.inheritedEventCount as SessionLogOffset,
              parentSource: {
                sessionId: seed.sourceSessionId as SessionId,
                endSeq: seed.parentEndSeq as SessionLogOffset,
              },
            }
          : {}),
        setup,
      }),
  })

  return {
    sessionId: handle.agent.id,
    cleanup: async () => {
      await handle.dispose().catch(() => undefined)
    },
  }
}

export function createDsh03MemberSession(
  toolkit: DshProviderToolkit,
  input: DshCreateMemberSessionInput,
): Promise<DshCreatedMemberSession> {
  return input.initialTurnViaSubagent
    ? createSubagentActivationSession(toolkit, input)
    : createSeededDsh03Session(toolkit, input)
}
