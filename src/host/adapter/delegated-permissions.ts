import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { SwarmAddCodedError } from '@host/swarm'

interface PermissionPresetsServiceLike {
  readonly current?: (session: Session) => string | undefined
}

interface SessionOverrideServiceLike {
  readonly overrideOf?: (session: Session) => string | undefined
}

interface AgentPresetsServiceLike {
  readonly composedPreset?: (ctx: Context) => string | undefined
  readonly composeFrom?: (childCtx: Context, parentCtx: Context) => string | undefined
  readonly presetForSession?: (session: Session) => string | null
}

interface SessionEventAppender {
  append(type: string, data: unknown): void
}

export interface CapturedDelegatedBoundary {
  readonly delegationDepth: number
  readonly permissionPreset: 'auto' | 'danger-full-access' | undefined
  readonly sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access' | undefined
  readonly approvalPolicy: 'never' | undefined
  readonly agentPreset: string | undefined
  readonly services: {
    readonly permissionPresets: PermissionPresetsServiceLike | undefined
    readonly sandboxPolicy: SessionOverrideServiceLike | undefined
    readonly approval: SessionOverrideServiceLike | undefined
    readonly agentPresets: AgentPresetsServiceLike | undefined
  }
}

function failBoundary(message: string, cause?: unknown): never {
  throw cause === undefined
    ? new SwarmAddCodedError('fork_boundary_unsupported', message)
    : new SwarmAddCodedError('fork_boundary_unsupported', message, { cause })
}

function tryBoundary<T>(prefix: string, run: () => T): T {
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

function lookupOptionalService<T>(
  primaryCtx: Context,
  fallbackCtx: Context,
  name: string,
): T | undefined {
  return (readServiceFrom(primaryCtx, name) ?? readServiceFrom(fallbackCtx, name)) as T | undefined
}

function readLastSessionEvent(session: Session, eventType: string): SessionEvent | undefined {
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (ev !== undefined && (ev.type as string) === eventType) return ev
  }
  return undefined
}

function isSandboxMode(
  value: string,
): value is 'read-only' | 'workspace-write' | 'danger-full-access' {
  return value === 'read-only' || value === 'workspace-write' || value === 'danger-full-access'
}

export function captureDelegatedBoundary(
  hostCtx: Context,
  delegatingParent: Agent,
  memberName: string,
): CapturedDelegatedBoundary {
  const parentDepth = Math.max(
    delegatingParent.session.header.delegationDepth ?? 0,
    (delegatingParent.options as { readonly subagentDepth?: number }).subagentDepth ?? 0,
  )
  const delegationDepth = parentDepth + 1
  if (!Number.isSafeInteger(delegationDepth) || delegationDepth < 1) {
    failBoundary(
      `invalid delegation depth ${String(delegationDepth)} for ${JSON.stringify(memberName)}`,
    )
  }

  const permissionPresets = lookupOptionalService<PermissionPresetsServiceLike>(
    delegatingParent.ctx,
    hostCtx,
    'permissionPresets',
  )
  const sandboxPolicy = lookupOptionalService<SessionOverrideServiceLike>(
    delegatingParent.ctx,
    hostCtx,
    'sandboxPolicy',
  )
  const approval = lookupOptionalService<SessionOverrideServiceLike>(
    delegatingParent.ctx,
    hostCtx,
    'approval',
  )
  const agentPresets = lookupOptionalService<AgentPresetsServiceLike>(
    delegatingParent.ctx,
    hostCtx,
    'agentPresets',
  )

  let permissionPreset: 'auto' | 'danger-full-access' | undefined
  if (permissionPresets !== undefined && typeof permissionPresets.current === 'function') {
    const rawPreset = tryBoundary('cannot read parent permission preset', () =>
      permissionPresets.current!(delegatingParent.session),
    )
    permissionPreset =
      rawPreset === 'auto' || rawPreset === 'danger-full-access' ? rawPreset : undefined
  }

  let sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access' | undefined
  if (sandboxPolicy !== undefined && typeof sandboxPolicy.overrideOf === 'function') {
    const rawMode = tryBoundary('cannot read parent sandbox mode override', () =>
      sandboxPolicy.overrideOf!(delegatingParent.session),
    )
    if (rawMode !== undefined) {
      if (!isSandboxMode(rawMode)) {
        failBoundary(`unsupported parent sandbox mode ${JSON.stringify(rawMode)}`)
      }
      sandboxMode = rawMode
    }
  }

  const approvalPolicy = approval !== undefined ? ('never' as const) : undefined

  let agentPreset: string | undefined
  if (agentPresets !== undefined) {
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
    agentPreset = composedPreset
  }

  return {
    delegationDepth,
    permissionPreset,
    sandboxMode,
    approvalPolicy,
    agentPreset,
    services: { permissionPresets, sandboxPolicy, approval, agentPresets },
  }
}

function appendVerifiedDelegatedEvent(
  childSession: Session,
  eventType: string,
  valueKey: string,
  expectedValue: string,
  includeDelegationSource: boolean,
  verifyService?: (session: Session) => string | undefined,
): void {
  const payload = includeDelegationSource
    ? { [valueKey]: expectedValue, source: 'delegation' }
    : { [valueKey]: expectedValue }
  tryBoundary(`failed to apply delegated ${eventType} on child session`, () => {
    ;(childSession as unknown as SessionEventAppender).append(eventType, payload)
  })
  const logged = readLastSessionEvent(childSession, eventType)?.data as
    Readonly<Record<string, unknown>> | undefined
  if (
    logged?.[valueKey] !== expectedValue ||
    (includeDelegationSource && logged['source'] !== 'delegation')
  ) {
    failBoundary(
      `failed to record delegated ${eventType} ${JSON.stringify(expectedValue)} on child session`,
    )
  }
  if (verifyService !== undefined) {
    const verified = verifyService(childSession)
    if (verified !== expectedValue) {
      failBoundary(
        `child ${eventType} verification failed: expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(verified)}`,
      )
    }
  }
}

export function applyAndVerifyDelegatedBoundary(input: {
  readonly childCtx: Context
  readonly childSession: Session
  readonly delegatingParent: Agent
  readonly captured: CapturedDelegatedBoundary
}): void {
  const { childCtx, childSession, delegatingParent, captured } = input
  const { agentPresets, sandboxPolicy, approval, permissionPresets } = captured.services

  if (captured.agentPreset !== undefined && agentPresets !== undefined) {
    const composeFrom = agentPresets.composeFrom
    if (typeof composeFrom !== 'function') {
      failBoundary(
        `cannot compose agent preset ${JSON.stringify(captured.agentPreset)} onto seeded child`,
      )
    }
    const composedResult = tryBoundary(
      `failed to compose agent preset ${JSON.stringify(captured.agentPreset)} onto seeded child`,
      () => composeFrom(childCtx, delegatingParent.ctx),
    )
    if (composedResult !== undefined && composedResult !== captured.agentPreset) {
      failBoundary(
        `child agent preset ${JSON.stringify(composedResult)} did not match parent preset ${JSON.stringify(captured.agentPreset)}`,
      )
    }
    if (typeof agentPresets.composedPreset === 'function') {
      const verifiedPreset = agentPresets.composedPreset(childCtx)
      if (verifiedPreset !== captured.agentPreset) {
        failBoundary(
          `child agent preset verification failed: expected ${JSON.stringify(captured.agentPreset)}, got ${JSON.stringify(verifiedPreset)}`,
        )
      }
    }
  }

  if (captured.sandboxMode !== undefined) {
    appendVerifiedDelegatedEvent(
      childSession,
      'sandbox/mode',
      'mode',
      captured.sandboxMode,
      true,
      sandboxPolicy?.overrideOf,
    )
  }
  if (captured.approvalPolicy !== undefined) {
    appendVerifiedDelegatedEvent(
      childSession,
      'approval/policy',
      'policy',
      captured.approvalPolicy,
      true,
      approval?.overrideOf,
    )
  }
  if (captured.permissionPreset !== undefined) {
    appendVerifiedDelegatedEvent(
      childSession,
      'permission/preset',
      'preset',
      captured.permissionPreset,
      false,
      permissionPresets?.current,
    )
  }
}

function isInheritedSeedMarkerEvent(event: SessionEvent | undefined): boolean {
  return (
    event?.type === 'session/end-seed' &&
    (event.data as { readonly inherited?: unknown } | undefined)?.inherited === true
  )
}

export function validateSeedPrefixForFork(
  sourceName: string,
  seed: readonly SessionEvent[],
  inheritedEventCount: number,
): void {
  if (seed.length === 0 || inheritedEventCount <= 0 || inheritedEventCount > seed.length) {
    failBoundary(
      `cannot fork ${JSON.stringify(sourceName)}: invalid inherited boundary (${String(inheritedEventCount)}/${String(seed.length)})`,
    )
  }
  for (let i = 0; i < seed.length; i += 1) {
    const event = seed[i]
    if (event === undefined || Number(event.seq) !== i) {
      failBoundary(
        `cannot fork ${JSON.stringify(sourceName)}: seed events are not contiguous from seq 0`,
      )
    }
  }
  if (seed.length !== inheritedEventCount) {
    if (!isInheritedSeedMarkerEvent(seed[inheritedEventCount])) {
      failBoundary(
        `cannot fork ${JSON.stringify(sourceName)}: seed length exceeds inherited prefix without session/end-seed marker`,
      )
    }
    if (seed.slice(inheritedEventCount + 1).some(isInheritedSeedMarkerEvent)) {
      failBoundary(
        `cannot fork ${JSON.stringify(sourceName)}: duplicate inherited seed marker after cut`,
      )
    }
  }
}

export function isForkBoundaryRejection(error: unknown): boolean {
  if (error instanceof SwarmAddCodedError) return error.code === 'fork_boundary_unsupported'
  if (typeof error === 'object' && error !== null) {
    const record = error as { readonly code?: unknown; readonly name?: unknown }
    if (
      record.code === 'SESSION_FORK_PREFIX_NOT_PERSISTED' ||
      record.code === 'INVALID_BOUNDARY' ||
      record.code === 'UNSUPPORTED_CAPABILITY' ||
      record.name === 'SessionForkError'
    ) {
      return true
    }
  }
  return /seeded session|inherited event count|parentSource|fork parent|fork boundary/i.test(
    error instanceof Error ? error.message : String(error),
  )
}
