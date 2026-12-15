import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import { SwarmAddCodedError } from '@host/swarm'

export interface AgentPresetsServiceLike {
  readonly composedPreset?: (ctx: Context) => string | undefined
  readonly composeFrom?: (childCtx: Context, parentCtx: Context) => string | undefined
  readonly presetForSession?: (session: Session) => string | null
  readonly mount?: (ctx: Context, id?: string) => Promise<unknown>
}

export function failBoundary(message: string, cause?: unknown): never {
  throw cause === undefined
    ? new SwarmAddCodedError('fork_boundary_unsupported', message)
    : new SwarmAddCodedError('fork_boundary_unsupported', message, { cause })
}

export function tryBoundary<T>(prefix: string, run: () => T): T {
  try {
    return run()
  } catch (error) {
    failBoundary(`${prefix}: ${error instanceof Error ? error.message : String(error)}`, error)
  }
}

function readServiceFrom(ctx: Context, name: string): unknown {
  const record = ctx as unknown as {
    readonly get?: (key: string) => unknown
    readonly reflect?: { readonly get?: (key: string) => unknown }
  }
  return typeof record.get === 'function' ? record.get.call(ctx, name) : record.reflect?.get?.(name)
}

export function lookupOptionalService<T>(
  primaryCtx: Context,
  fallbackCtx: Context,
  name: string,
): T | undefined {
  return (readServiceFrom(primaryCtx, name) ?? readServiceFrom(fallbackCtx, name)) as T | undefined
}

export function captureAgentPreset(
  agentPresets: AgentPresetsServiceLike | undefined,
  delegatingParent: Agent,
): string | undefined {
  if (agentPresets === undefined) return undefined
  const composedPreset = tryBoundary('cannot inspect parent agent preset', () =>
    agentPresets.composedPreset?.(delegatingParent.ctx),
  )
  const headerPreset =
    delegatingParent.session.header.agentPreset ??
    agentPresets.presetForSession?.(delegatingParent.session) ??
    undefined
  if (composedPreset === undefined && headerPreset !== undefined) {
    failBoundary(
      `parent agent preset ${JSON.stringify(headerPreset)} is not actively composed for delegation`,
    )
  }
  if (composedPreset !== undefined && typeof agentPresets.composeFrom !== 'function') {
    failBoundary(
      `agentPresets service cannot compose parent preset ${JSON.stringify(composedPreset)} onto seeded child`,
    )
  }
  return composedPreset
}

export function applyAgentPreset(
  childCtx: Context,
  delegatingParent: Agent,
  agentPreset: string | undefined,
  agentPresets: AgentPresetsServiceLike | undefined,
): void {
  if (agentPreset === undefined || agentPresets === undefined) return
  if (typeof agentPresets.composeFrom !== 'function') {
    failBoundary(`cannot compose agent preset ${JSON.stringify(agentPreset)} onto seeded child`)
  }
  const composedResult = tryBoundary(
    `failed to compose agent preset ${JSON.stringify(agentPreset)} onto seeded child`,
    () => agentPresets.composeFrom!(childCtx, delegatingParent.ctx),
  )
  if (composedResult !== undefined && composedResult !== agentPreset) {
    failBoundary(
      `child agent preset ${JSON.stringify(composedResult)} did not match parent preset ${JSON.stringify(agentPreset)}`,
    )
  }
  if (typeof agentPresets.composedPreset === 'function') {
    const verifiedPreset = agentPresets.composedPreset(childCtx)
    if (verifiedPreset !== agentPreset) {
      failBoundary(
        `child agent preset verification failed: expected ${JSON.stringify(agentPreset)}, got ${JSON.stringify(verifiedPreset)}`,
      )
    }
  }
}

function lookupAgentPresets(
  childCtx: Context,
  referenceParentCtx: Context,
  hostCtx: Context,
): AgentPresetsServiceLike | undefined {
  return (
    lookupOptionalService<AgentPresetsServiceLike>(childCtx, hostCtx, 'agentPresets') ??
    lookupOptionalService<AgentPresetsServiceLike>(referenceParentCtx, hostCtx, 'agentPresets')
  )
}

function verifyResumedPresetBound(
  agentPresets: AgentPresetsServiceLike,
  childCtx: Context,
  expected?: string,
): void {
  if (typeof agentPresets.composedPreset !== 'function') {
    throw new Error('agentPresets service cannot verify composed preset on resumed member')
  }
  const actual = agentPresets.composedPreset(childCtx)
  if (actual === undefined || (expected !== undefined && actual !== expected)) {
    throw new Error(
      `resumed member agent preset verification failed: expected ${JSON.stringify(expected ?? 'default')}, got ${JSON.stringify(actual)}`,
    )
  }
}

async function mountDefaultPreset(
  agentPresets: AgentPresetsServiceLike,
  childCtx: Context,
): Promise<void> {
  if (typeof agentPresets.mount !== 'function') {
    throw new Error('agentPresets service cannot mount fallback default preset on resumed member')
  }
  await agentPresets.mount(childCtx, undefined)
  verifyResumedPresetBound(agentPresets, childCtx)
}

async function mountResumedPresetWithFallback(
  agentPresets: AgentPresetsServiceLike,
  childCtx: Context,
  recordedPreset: string | undefined,
): Promise<void> {
  if (recordedPreset === undefined) {
    await mountDefaultPreset(agentPresets, childCtx)
    return
  }
  let recordedFailure: unknown
  try {
    await agentPresets.mount!(childCtx, recordedPreset)
    verifyResumedPresetBound(agentPresets, childCtx, recordedPreset)
    return
  } catch (error) {
    recordedFailure = error
  }
  try {
    await mountDefaultPreset(agentPresets, childCtx)
  } catch (fallbackError) {
    const recordedMsg =
      recordedFailure instanceof Error ? recordedFailure.message : String(recordedFailure)
    const fallbackMsg =
      fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
    throw new Error(
      `cannot bind recorded agent preset ${JSON.stringify(recordedPreset)} (${recordedMsg}) or fallback default preset (${fallbackMsg})`,
      { cause: fallbackError },
    )
  }
}

export async function composeResumedAgentPreset(input: {
  readonly childCtx: Context
  readonly childAgent: Agent
  readonly referenceParent: Agent
  readonly hostCtx: Context
}): Promise<void> {
  const agentPresets = lookupAgentPresets(input.childCtx, input.referenceParent.ctx, input.hostCtx)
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
    await mountResumedPresetWithFallback(agentPresets, input.childCtx, recordedPreset)
    return
  }

  if (recordedPreset !== undefined || parentComposed !== undefined) {
    throw new Error(
      `agentPresets service cannot bind preset ${JSON.stringify(recordedPreset ?? parentComposed)} on resumed member`,
    )
  }
}
