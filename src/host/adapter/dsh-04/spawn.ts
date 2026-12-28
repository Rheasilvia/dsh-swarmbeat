import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionHeaderMeta, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import type {
  DshCreatedMemberSession,
  DshCreateMemberSessionInput,
  DshProviderToolkit,
} from '@host/adapter'
import type { CreateMemberSpec } from '@host/swarm'
import { captureDelegatedBoundary, readSandboxMode } from '../shared/permissions.ts'
import { createConfiguredSeededChild, isNarratorSpec, isVerifierSpec } from '../shared/setup.ts'
import {
  pinAssignedWorkspaces,
  resolveIsolatedMemberWorkspaces,
  verifyIsolatedBoundary,
  type Dsh04BoundaryRegistry,
  type PinnedWorkspace,
} from './boundary.ts'
import {
  assertCallerAllowsLocalExecHost,
  createBoundaryError,
  lockSessionLocalExecHost,
  verifyLocalExecHostBoundary,
} from './exec-host.ts'
import type {
  Dsh04WorkingDirectoryService,
  DshSessionDataService,
  DshSessionDataCreateOptions,
  Dsh04AgentHandle,
  Dsh04AgentRegistry,
  Dsh04AgentStartOptions,
  Dsh04CreateAgentMeta,
} from './sdk.ts'

function captureIsolatedPreStart(
  toolkit: DshProviderToolkit,
  ctx: Context,
  parentAgent: Agent,
  spec: CreateMemberSpec,
  verifier: boolean,
  forked: boolean,
): readonly PinnedWorkspace[] {
  const isolatedDescriptors = resolveIsolatedMemberWorkspaces(toolkit, {
    workspace: spec.workspace,
    ...(spec.workspaces !== undefined ? { workspaces: spec.workspaces } : {}),
    verifier,
    narrator: isNarratorSpec(toolkit, spec),
  })
  if (isolatedDescriptors.length === 0) return []
  const sandboxPolicy = toolkit.lookupOptionalService(parentAgent.ctx, 'sandboxPolicy', ctx)
  if (readSandboxMode(sandboxPolicy, parentAgent.session) === 'danger-full-access') {
    throw createBoundaryError(
      toolkit,
      forked,
      'isolated worker cannot run under danger-full-access sandbox mode',
    )
  }
  const pinned = pinAssignedWorkspaces(toolkit, isolatedDescriptors)
  if (!pinned.ok) {
    throw createBoundaryError(toolkit, forked, pinned.reason)
  }
  return pinned.pinned
}

function combineSignals(
  localSignal: AbortSignal,
  callerSignal: AbortSignal | undefined,
): AbortSignal {
  return callerSignal === undefined ? localSignal : AbortSignal.any([localSignal, callerSignal])
}

async function createSubagentActivationDsh04Session(
  toolkit: DshProviderToolkit,
  boundaries: Dsh04BoundaryRegistry,
  input: DshCreateMemberSessionInput,
): Promise<DshCreatedMemberSession> {
  const { ctx, parentAgent, childId, dshSubagentName, spec, signal } = input
  const verifier = isVerifierSpec(toolkit, spec)
  assertCallerAllowsLocalExecHost(toolkit, ctx, parentAgent, false)
  const pinnedIsolated = captureIsolatedPreStart(toolkit, ctx, parentAgent, spec, verifier, false)
  signal?.throwIfAborted()

  const subagentRuntime = toolkit.requireDshSubagents(ctx)
  const controller = new AbortController()
  const activationSignal = combineSignals(controller.signal, signal)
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
    signal: activationSignal,
  })
  activation.result.catch(() => undefined)

  const createdAgent = toolkit.lookupOptionalService(ctx, 'agents')?.get(activation.childId)
  if (createdAgent !== undefined) {
    const fail = (message: string, cause?: unknown) =>
      createBoundaryError(toolkit, false, message, cause)
    try {
      lockSessionLocalExecHost(toolkit, createdAgent.ctx, ctx, createdAgent.session, fail)
      const boundaryCheck =
        pinnedIsolated.length > 0
          ? verifyIsolatedBoundary(toolkit, ctx, createdAgent.session, pinnedIsolated)
          : boundaries.verify(toolkit, ctx, createdAgent.session)
      if (!boundaryCheck.ok) {
        throw fail(boundaryCheck.reason)
      }
    } catch (error) {
      controller.abort()
      await activation.dispose().catch(() => undefined)
      throw error
    }
  }

  return {
    sessionId: activation.childId,
    initialTurnDelivered: true,
    cleanup: async () => {
      controller.abort()
      await activation.dispose().catch(() => undefined)
    },
  }
}

async function createSeededOrEmptyDsh04Session(
  toolkit: DshProviderToolkit,
  input: DshCreateMemberSessionInput,
): Promise<DshCreatedMemberSession> {
  const { ctx, rootAgent, parentAgent, childId, spec, seed, signal } = input
  const forked = seed !== null
  const verifier = isVerifierSpec(toolkit, spec)
  const fail = (message: string, cause?: unknown) =>
    createBoundaryError(toolkit, forked, message, cause)

  assertCallerAllowsLocalExecHost(toolkit, ctx, parentAgent, forked)
  const pinnedIsolated = captureIsolatedPreStart(toolkit, ctx, parentAgent, spec, verifier, forked)
  const capturedBoundary = captureDelegatedBoundary(toolkit, ctx, parentAgent, spec.name, verifier)
  if (seed !== null) {
    toolkit.assertValidMemberSeed(seed)
  }
  signal?.throwIfAborted()

  const agentRegistry = toolkit.requireDshAgents(ctx) as Dsh04AgentRegistry
  const selection = toolkit.toDshSelection(spec.selection)
  const headerCwd = parentAgent.session.header.cwd ?? rootAgent.session.header.cwd
  const baseMeta: Dsh04CreateAgentMeta = {
    ...(headerCwd !== undefined ? { cwd: headerCwd } : {}),
    parentSession: parentAgent.id,
    origin: 'subagent',
    delegationDepth: capturedBoundary.delegationDepth,
    ...(capturedBoundary.agentPreset !== undefined
      ? { agentPreset: capturedBoundary.agentPreset }
      : {}),
  }

  const handle = await createConfiguredSeededChild<Dsh04AgentHandle>(toolkit, {
    boundary: capturedBoundary,
    seed,
    selection,
    afterSetup: async (childCtx, child) => {
      lockSessionLocalExecHost(
        toolkit,
        childCtx,
        ctx,
        child.session,
        fail,
        forked ? 'delegating-parent' : 'session',
      )
      const wd = toolkit.lookupOptionalService<Dsh04WorkingDirectoryService>(
        childCtx,
        'workingDirectory',
        ctx,
      )
      if (wd !== undefined && typeof wd.set === 'function') {
        await wd.set(child, spec.workspace.path, signal, null)
      } else if (forked || pinnedIsolated.length > 0) {
        throw fail('workingDirectory.set is unavailable on DSH 0.4 host')
      }
      if (
        wd !== undefined &&
        typeof wd.host === 'function' &&
        wd.host(child.session) !== undefined
      ) {
        throw fail(
          `child session ${JSON.stringify(spec.name)} retained a remote working directory host`,
        )
      }
      if (
        (forked || pinnedIsolated.length > 0) &&
        (typeof wd?.get !== 'function' ||
          !toolkit.isSamePath(wd.get(child.session), spec.workspace.path))
      ) {
        throw fail(`cannot confirm local working directory for ${JSON.stringify(spec.name)}`)
      }
    },
    createChild: async (setup) => {
      const startOptions: Dsh04AgentStartOptions = {
        agentOptions: {
          ...selection,
          subagentDepth: capturedBoundary.delegationDepth,
        },
        setup,
        ...(signal !== undefined ? { signal } : {}),
      }
      if (seed === null) {
        return agentRegistry.create({
          sessionId: childId,
          meta: baseMeta,
          ...startOptions,
        })
      }
      const sessionData = toolkit.lookupOptionalService<DshSessionDataService>(ctx, 'sessionData')
      if (sessionData === undefined || typeof sessionData.create !== 'function') {
        throw toolkit.createForkBoundaryError(
          'sessionData.create is unavailable for DSH 0.4 forked session creation',
        )
      }
      const seededMeta: SessionHeaderMeta = { ...baseMeta, isSeeded: true }
      const createOptions: DshSessionDataCreateOptions = {
        seed: seed.events,
        inheritedEventCount: seed.inheritedEventCount as SessionLogOffset,
        ...(!seed.repaired
          ? {
              parentSource: {
                sessionId: seed.sourceSessionId as SessionId,
                endSeq: seed.parentEndSeq as SessionLogOffset,
              },
            }
          : {}),
        ...(signal !== undefined ? { signal } : {}),
      }
      const data = await sessionData.create(childId, seededMeta, createOptions)
      let transferred = false
      try {
        signal?.throwIfAborted()
        if (typeof agentRegistry.createFromData !== 'function') {
          throw toolkit.createForkBoundaryError(
            'agents.createFromData is unavailable for DSH 0.4 forked session creation',
          )
        }
        transferred = true
        return await agentRegistry.createFromData(data, startOptions)
      } catch (error) {
        if (!transferred) {
          await data.close().catch(() => undefined)
        }
        throw error
      }
    },
  })

  try {
    const postCreateCheck =
      pinnedIsolated.length > 0
        ? verifyIsolatedBoundary(toolkit, ctx, handle.agent.session, pinnedIsolated)
        : verifyLocalExecHostBoundary(toolkit, ctx, handle.agent.session, {
            requireLockedLocalOnly: true,
          })
    if (!postCreateCheck.ok) {
      throw fail(postCreateCheck.reason)
    }
  } catch (error) {
    await handle.dispose().catch(() => undefined)
    throw error
  }

  return {
    sessionId: handle.agent.id,
    cleanup: async () => {
      await handle.dispose().catch(() => undefined)
    },
  }
}

export function createDsh04MemberSession(
  toolkit: DshProviderToolkit,
  boundaries: Dsh04BoundaryRegistry,
  input: DshCreateMemberSessionInput,
): Promise<DshCreatedMemberSession> {
  return input.initialTurnViaSubagent
    ? createSubagentActivationDsh04Session(toolkit, boundaries, input)
    : createSeededOrEmptyDsh04Session(toolkit, input)
}
