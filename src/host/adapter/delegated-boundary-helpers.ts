import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import { SwarmAddCodedError } from '@host/swarm'

export interface AgentPresetsServiceLike {
  readonly composedPreset?: (ctx: Context) => string | undefined
  readonly composeFrom?: (childCtx: Context, parentCtx: Context) => string | undefined
  readonly presetForSession?: (session: Session) => string | null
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
  const composeFrom = agentPresets.composeFrom
  if (typeof composeFrom !== 'function') {
    failBoundary(`cannot compose agent preset ${JSON.stringify(agentPreset)} onto seeded child`)
  }
  const composedResult = tryBoundary(
    `failed to compose agent preset ${JSON.stringify(agentPreset)} onto seeded child`,
    () => composeFrom(childCtx, delegatingParent.ctx),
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
