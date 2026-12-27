import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { DshProviderToolkit } from '@host/adapter'
import type { DshAgentPresetsService } from '@host/compat'

export function failBoundary(toolkit: DshProviderToolkit, message: string, cause?: unknown): never {
  throw toolkit.createForkBoundaryError(message, cause)
}

export function tryBoundary<T>(toolkit: DshProviderToolkit, prefix: string, run: () => T): T {
  try {
    return run()
  } catch (error) {
    failBoundary(toolkit, `${prefix}: ${toolkit.errorMessage(error)}`, error)
  }
}

export function captureAgentPreset(
  toolkit: DshProviderToolkit,
  agentPresets: DshAgentPresetsService | undefined,
  delegatingParent: Agent,
): string | undefined {
  if (agentPresets === undefined) return undefined
  const composedPreset = tryBoundary(toolkit, 'cannot inspect parent agent preset', () =>
    agentPresets.composedPreset?.(delegatingParent.ctx),
  )
  const headerPreset =
    delegatingParent.session.header.agentPreset ??
    agentPresets.presetForSession?.(delegatingParent.session) ??
    undefined
  if (composedPreset === undefined && headerPreset !== undefined) {
    failBoundary(
      toolkit,
      `parent agent preset ${JSON.stringify(headerPreset)} is not actively composed for delegation`,
    )
  }
  if (composedPreset !== undefined && typeof agentPresets.composeFrom !== 'function') {
    failBoundary(
      toolkit,
      `agentPresets service cannot compose parent preset ${JSON.stringify(composedPreset)} onto seeded child`,
    )
  }
  return composedPreset
}

export function applyAgentPreset(
  toolkit: DshProviderToolkit,
  childCtx: Context,
  delegatingParent: Agent,
  agentPreset: string | undefined,
  agentPresets: DshAgentPresetsService | undefined,
): void {
  if (agentPreset === undefined || agentPresets === undefined) return
  if (typeof agentPresets.composeFrom !== 'function') {
    failBoundary(
      toolkit,
      `cannot compose agent preset ${JSON.stringify(agentPreset)} onto seeded child`,
    )
  }
  const composedResult = tryBoundary(
    toolkit,
    `failed to compose agent preset ${JSON.stringify(agentPreset)} onto seeded child`,
    () => agentPresets.composeFrom!(childCtx, delegatingParent.ctx),
  )
  if (composedResult !== undefined && composedResult !== agentPreset) {
    failBoundary(
      toolkit,
      `child agent preset ${JSON.stringify(composedResult)} did not match parent preset ${JSON.stringify(agentPreset)}`,
    )
  }
  if (typeof agentPresets.composedPreset === 'function') {
    const verifiedPreset = agentPresets.composedPreset(childCtx)
    if (verifiedPreset !== agentPreset) {
      failBoundary(
        toolkit,
        `child agent preset verification failed: expected ${JSON.stringify(agentPreset)}, got ${JSON.stringify(verifiedPreset)}`,
      )
    }
  }
}

function lookupAgentPresets(
  toolkit: DshProviderToolkit,
  childCtx: Context,
  referenceParentCtx: Context,
  hostCtx: Context,
): DshAgentPresetsService | undefined {
  return (
    toolkit.lookupOptionalService(childCtx, 'agentPresets', hostCtx) ??
    toolkit.lookupOptionalService(referenceParentCtx, 'agentPresets', hostCtx)
  )
}

function verifyResumedPresetBound(
  agentPresets: DshAgentPresetsService,
  childCtx: Context,
  expected?: string,
): void {
  if (typeof agentPresets.composedPreset !== 'function') {
    throw new Error('agentPresets cannot verify resumed preset')
  }
  const actual = agentPresets.composedPreset(childCtx)
  if (actual === undefined || (expected !== undefined && actual !== expected)) {
    throw new Error(
      `resumed preset mismatch: expected ${JSON.stringify(expected ?? 'default')}, got ${JSON.stringify(actual)}`,
    )
  }
}

async function mountDefaultPreset(
  agentPresets: DshAgentPresetsService,
  childCtx: Context,
): Promise<void> {
  if (typeof agentPresets.mount !== 'function') {
    throw new Error('agentPresets cannot mount default preset')
  }
  await agentPresets.mount(childCtx, undefined)
  verifyResumedPresetBound(agentPresets, childCtx)
}

async function mountResumedPresetWithFallback(
  toolkit: DshProviderToolkit,
  agentPresets: DshAgentPresetsService,
  childCtx: Context,
  recordedPreset: string | undefined,
): Promise<void> {
  if (recordedPreset === undefined) return mountDefaultPreset(agentPresets, childCtx)
  try {
    await agentPresets.mount!(childCtx, recordedPreset)
    verifyResumedPresetBound(agentPresets, childCtx, recordedPreset)
  } catch (recordedFailure) {
    try {
      await mountDefaultPreset(agentPresets, childCtx)
    } catch (fallbackError) {
      throw new Error(
        `cannot bind preset ${JSON.stringify(recordedPreset)} (${toolkit.errorMessage(recordedFailure)}) or default (${toolkit.errorMessage(fallbackError)})`,
        { cause: fallbackError },
      )
    }
  }
}

export async function composeResumedAgentPreset(
  toolkit: DshProviderToolkit,
  input: {
    readonly childCtx: Context
    readonly childAgent: Agent
    readonly referenceParent: Agent
    readonly hostCtx: Context
  },
): Promise<void> {
  const agentPresets = lookupAgentPresets(
    toolkit,
    input.childCtx,
    input.referenceParent.ctx,
    input.hostCtx,
  )
  if (agentPresets === undefined) return
  if (agentPresets.composedPreset?.(input.childCtx) !== undefined) return

  const recordedPreset =
    agentPresets.presetForSession?.(input.childAgent.session) ??
    input.childAgent.session.header.agentPreset ??
    undefined
  const parentComposed = agentPresets.composedPreset?.(input.referenceParent.ctx)

  if (
    parentComposed !== undefined &&
    (recordedPreset === undefined || recordedPreset === parentComposed) &&
    typeof agentPresets.composeFrom === 'function'
  ) {
    try {
      agentPresets.composeFrom(input.childCtx, input.referenceParent.ctx)
      verifyResumedPresetBound(agentPresets, input.childCtx, parentComposed)
      return
    } catch (error) {
      if (typeof agentPresets.mount !== 'function') {
        throw error
      }
    }
  }

  if (typeof agentPresets.mount === 'function') {
    await mountResumedPresetWithFallback(toolkit, agentPresets, input.childCtx, recordedPreset)
    return
  }

  if (recordedPreset !== undefined || parentComposed !== undefined) {
    throw new Error(
      `agentPresets service cannot bind preset ${JSON.stringify(recordedPreset ?? parentComposed)} on resumed member`,
    )
  }
}
