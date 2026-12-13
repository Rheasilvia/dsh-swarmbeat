import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import {
  applyAgentPreset,
  captureAgentPreset,
  failBoundary,
  lookupOptionalService,
  tryBoundary,
  type AgentPresetsServiceLike,
} from './delegated-boundary-helpers.ts'

type SandboxModeValue = 'read-only' | 'workspace-write' | 'danger-full-access'

interface PermissionPresetsServiceLike {
  readonly current?: (session: Session) => string | undefined
}

interface SandboxPolicyServiceLike {
  readonly overrideOf?: (session: Session) => string | undefined
  readonly resolve?: (request?: {
    readonly session?: Session
  }) => { readonly mode?: string } | undefined
  readonly defaultMode?: string
}

interface SessionOverrideServiceLike {
  readonly overrideOf?: (session: Session) => string | undefined
}

interface SessionEventAppender {
  append(type: string, data: unknown): void
}

export interface CapturedDelegatedBoundary {
  readonly delegationDepth: number
  readonly callerPermissionPreset: string | undefined
  readonly explicitSandboxMode: SandboxModeValue | undefined
  readonly effectiveSandboxMode: SandboxModeValue | undefined
  readonly approvalPolicy: 'never' | undefined
  readonly agentPreset: string | undefined
  readonly services: {
    readonly permissionPresets: PermissionPresetsServiceLike | undefined
    readonly sandboxPolicy: SandboxPolicyServiceLike | undefined
    readonly approval: SessionOverrideServiceLike | undefined
    readonly agentPresets: AgentPresetsServiceLike | undefined
  }
}

function readLastSessionEvent(session: Session, eventType: string): SessionEvent | undefined {
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (ev !== undefined && (ev.type as string) === eventType) return ev
  }
  return undefined
}

function isSandboxMode(value: string): value is SandboxModeValue {
  return value === 'read-only' || value === 'workspace-write' || value === 'danger-full-access'
}

function isElevatedPermissionPreset(
  preset: string | undefined,
): preset is 'auto' | 'danger-full-access' {
  return preset === 'auto' || preset === 'danger-full-access'
}

function hasSeedEventType(seedEvents: readonly SessionEvent[], eventType: string): boolean {
  return seedEvents.some((ev) => (ev.type as string) === eventType)
}

function resolveExpectedSandboxMode(
  captured: CapturedDelegatedBoundary,
  seedEvents: readonly SessionEvent[],
): SandboxModeValue | undefined {
  if (captured.explicitSandboxMode !== undefined) {
    return captured.explicitSandboxMode
  }
  if (!hasSeedEventType(seedEvents, 'sandbox/mode')) {
    return undefined
  }
  if (captured.effectiveSandboxMode !== undefined) {
    return captured.effectiveSandboxMode
  }
  failBoundary(
    'cannot fork seeded session containing sandbox/mode without caller override or effective deployment mode',
  )
}

function captureSandboxBoundary(
  sandboxPolicy: SandboxPolicyServiceLike | undefined,
  parentSession: Session,
): {
  readonly explicitSandboxMode: SandboxModeValue | undefined
  readonly effectiveSandboxMode: SandboxModeValue | undefined
} {
  let explicitSandboxMode: SandboxModeValue | undefined
  if (sandboxPolicy !== undefined && typeof sandboxPolicy.overrideOf === 'function') {
    const rawMode = tryBoundary('cannot read parent sandbox mode override', () =>
      sandboxPolicy.overrideOf!(parentSession),
    )
    if (rawMode !== undefined) {
      if (!isSandboxMode(rawMode)) {
        failBoundary(`unsupported parent sandbox mode ${JSON.stringify(rawMode)}`)
      }
      explicitSandboxMode = rawMode
    }
  }
  let effectiveSandboxMode: SandboxModeValue | undefined = explicitSandboxMode
  if (effectiveSandboxMode === undefined && sandboxPolicy !== undefined) {
    const resolved =
      typeof sandboxPolicy.resolve === 'function'
        ? tryBoundary('cannot resolve parent sandbox mode', () =>
            sandboxPolicy.resolve!({ session: parentSession }),
          )
        : undefined
    const rawEffective = resolved?.mode ?? sandboxPolicy.defaultMode
    if (rawEffective !== undefined) {
      if (!isSandboxMode(rawEffective)) {
        failBoundary(`unsupported effective parent sandbox mode ${JSON.stringify(rawEffective)}`)
      }
      effectiveSandboxMode = rawEffective
    }
  }
  return { explicitSandboxMode, effectiveSandboxMode }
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

  const services = {
    permissionPresets: lookupOptionalService<PermissionPresetsServiceLike>(
      delegatingParent.ctx,
      hostCtx,
      'permissionPresets',
    ),
    sandboxPolicy: lookupOptionalService<SandboxPolicyServiceLike>(
      delegatingParent.ctx,
      hostCtx,
      'sandboxPolicy',
    ),
    approval: lookupOptionalService<SessionOverrideServiceLike>(
      delegatingParent.ctx,
      hostCtx,
      'approval',
    ),
    agentPresets: lookupOptionalService<AgentPresetsServiceLike>(
      delegatingParent.ctx,
      hostCtx,
      'agentPresets',
    ),
  }

  const callerPermissionPreset =
    typeof services.permissionPresets?.current === 'function'
      ? tryBoundary('cannot read parent permission preset', () =>
          services.permissionPresets!.current!(delegatingParent.session),
        )
      : undefined
  const { explicitSandboxMode, effectiveSandboxMode } = captureSandboxBoundary(
    services.sandboxPolicy,
    delegatingParent.session,
  )

  return {
    delegationDepth,
    callerPermissionPreset,
    explicitSandboxMode,
    effectiveSandboxMode,
    approvalPolicy: services.approval !== undefined ? ('never' as const) : undefined,
    agentPreset: captureAgentPreset(services.agentPresets, delegatingParent),
    services,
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
    const verified = tryBoundary(`cannot verify child ${eventType}`, () =>
      verifyService(childSession),
    )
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
  readonly seedEvents?: readonly SessionEvent[]
}): void {
  const { childCtx, childSession, delegatingParent, captured } = input
  const seedEvents = input.seedEvents ?? []
  const { agentPresets, sandboxPolicy, approval, permissionPresets } = captured.services

  applyAgentPreset(childCtx, delegatingParent, captured.agentPreset, agentPresets)

  const expectedSandboxMode = resolveExpectedSandboxMode(captured, seedEvents)
  if (expectedSandboxMode !== undefined) {
    const verifySandbox =
      typeof sandboxPolicy?.overrideOf === 'function'
        ? (session: Session) => sandboxPolicy.overrideOf!(session)
        : typeof sandboxPolicy?.resolve === 'function'
          ? (session: Session) => sandboxPolicy.resolve!({ session })?.mode
          : failBoundary('sandboxPolicy service cannot verify delegated sandbox mode')
    appendVerifiedDelegatedEvent(
      childSession,
      'sandbox/mode',
      'mode',
      expectedSandboxMode,
      true,
      verifySandbox,
    )
  }

  if (captured.approvalPolicy !== undefined) {
    const verifyApproval =
      typeof approval?.overrideOf === 'function'
        ? (session: Session) => approval.overrideOf!(session)
        : undefined
    appendVerifiedDelegatedEvent(
      childSession,
      'approval/policy',
      'policy',
      captured.approvalPolicy,
      true,
      verifyApproval,
    )
  } else if (hasSeedEventType(seedEvents, 'approval/policy')) {
    failBoundary('cannot fork seeded session containing approval/policy without approval service')
  }

  const callerPreset = captured.callerPermissionPreset
  if (isElevatedPermissionPreset(callerPreset)) {
    const verifyPreset =
      typeof permissionPresets?.current === 'function'
        ? (session: Session) => permissionPresets.current!(session)
        : undefined
    appendVerifiedDelegatedEvent(
      childSession,
      'permission/preset',
      'preset',
      callerPreset,
      false,
      verifyPreset,
    )
  } else if (hasSeedEventType(seedEvents, 'permission/preset')) {
    if (callerPreset === undefined) {
      failBoundary(
        'cannot fork seeded session containing permission/preset without permissionPresets service',
      )
    }
    if (callerPreset !== 'custom' && callerPreset !== 'default') {
      appendVerifiedDelegatedEvent(childSession, 'permission/preset', 'preset', callerPreset, false)
    }
  }
}

function verifyOverrideMatch(
  eventType: string,
  service: SessionOverrideServiceLike | undefined,
  childSession: Session,
  expected: string | undefined,
  allowedUnpinnedDefault?: string,
): void {
  if (typeof service?.overrideOf !== 'function') return
  const actual = tryBoundary(`cannot verify child ${eventType}`, () =>
    service.overrideOf!(childSession),
  )
  if (expected === undefined) {
    if (
      actual !== undefined &&
      (allowedUnpinnedDefault === undefined || actual !== allowedUnpinnedDefault)
    ) {
      failBoundary(`child session unexpectedly gained ${eventType} ${JSON.stringify(actual)}`)
    }
  } else if (actual !== expected) {
    failBoundary(
      `child ${eventType} verification failed: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    )
  }
}

export function verifyChildDelegatedPermissions(input: {
  readonly childAgent: Agent
  readonly captured: CapturedDelegatedBoundary
  readonly seedEvents?: readonly SessionEvent[]
}): void {
  const { childAgent, captured } = input
  const seedEvents = input.seedEvents ?? []
  const childSession = childAgent.session
  const { sandboxPolicy, approval, permissionPresets } = captured.services

  verifyOverrideMatch(
    'sandbox/mode',
    sandboxPolicy,
    childSession,
    resolveExpectedSandboxMode(captured, seedEvents),
    captured.effectiveSandboxMode,
  )
  verifyOverrideMatch('approval/policy', approval, childSession, captured.approvalPolicy)

  const callerPreset = captured.callerPermissionPreset
  if (typeof permissionPresets?.current === 'function') {
    const childPreset = tryBoundary('cannot verify child permission preset', () =>
      permissionPresets.current!(childSession),
    )
    if (isElevatedPermissionPreset(callerPreset)) {
      if (childPreset !== callerPreset) {
        failBoundary(
          `child permission/preset verification failed: expected ${JSON.stringify(callerPreset)}, got ${JSON.stringify(childPreset)}`,
        )
      }
    } else if (callerPreset !== undefined && isElevatedPermissionPreset(childPreset)) {
      failBoundary(
        `child session inherited elevated permission preset ${JSON.stringify(childPreset)} from seeded fork`,
      )
    }
  } else if (hasSeedEventType(seedEvents, 'permission/preset')) {
    failBoundary('cannot verify child permission preset without permissionPresets service')
  }
}
