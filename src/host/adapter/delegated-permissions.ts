import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import {
  lookupOptionalService,
  type DshAgentPresetsService,
  type DshApprovalService,
  type DshPermissionPresetsService,
  type DshSandboxPolicyService,
} from '../dsh-compat.ts'
import { applyAgentPreset, captureAgentPreset, failBoundary, tryBoundary } from './agent-presets.ts'

type SandboxModeValue = 'read-only' | 'workspace-write' | 'danger-full-access'

interface SessionEventAppender {
  append(type: string, data: unknown): void
}

interface DelegatedServices {
  readonly permissionPresets: DshPermissionPresetsService | undefined
  readonly sandboxPolicy: DshSandboxPolicyService | undefined
  readonly approval: DshApprovalService | undefined
  readonly agentPresets: DshAgentPresetsService | undefined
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

function captureSandboxBoundary(
  sandboxPolicy: DshSandboxPolicyService | undefined,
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

function verifyOverrideMatch(
  eventType: string,
  service: DshApprovalService | DshSandboxPolicyService | undefined,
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

export class DelegatedBoundary {
  readonly delegationDepth: number
  readonly agentPreset: string | undefined

  private readonly delegatingParent: Agent
  private readonly callerPermissionPreset: string | undefined
  private readonly explicitSandboxMode: SandboxModeValue | undefined
  private readonly effectiveSandboxMode: SandboxModeValue | undefined
  private readonly approvalPolicy: 'never' | undefined
  private readonly services: DelegatedServices

  constructor(input: {
    readonly delegationDepth: number
    readonly agentPreset: string | undefined
    readonly delegatingParent: Agent
    readonly callerPermissionPreset: string | undefined
    readonly explicitSandboxMode: SandboxModeValue | undefined
    readonly effectiveSandboxMode: SandboxModeValue | undefined
    readonly approvalPolicy: 'never' | undefined
    readonly services: DelegatedServices
  }) {
    this.delegationDepth = input.delegationDepth
    this.agentPreset = input.agentPreset
    this.delegatingParent = input.delegatingParent
    this.callerPermissionPreset = input.callerPermissionPreset
    this.explicitSandboxMode = input.explicitSandboxMode
    this.effectiveSandboxMode = input.effectiveSandboxMode
    this.approvalPolicy = input.approvalPolicy
    this.services = input.services
  }

  async createAndVerifyChild<T extends { readonly agent: Agent; dispose(): Promise<void> }>(
    seedEvents: readonly SessionEvent[],
    createChild: (setup: (childCtx: Context, childAgent: Agent) => void) => Promise<T>,
  ): Promise<T> {
    let setupInvoked = false
    const handle = await createChild((childCtx, childAgent) => {
      setupInvoked = true
      this.applyAndVerify(childCtx, childAgent.session, seedEvents)
    })
    try {
      if (!setupInvoked) {
        this.applyAndVerify(handle.agent.ctx, handle.agent.session, seedEvents)
      }
      this.verifyChild(handle.agent, seedEvents)
      return handle
    } catch (error) {
      await handle.dispose().catch(() => undefined)
      throw error
    }
  }

  private resolveExpectedSandboxMode(
    seedEvents: readonly SessionEvent[],
  ): SandboxModeValue | undefined {
    if (this.explicitSandboxMode !== undefined) return this.explicitSandboxMode
    if (!hasSeedEventType(seedEvents, 'sandbox/mode')) return undefined
    if (this.effectiveSandboxMode !== undefined) return this.effectiveSandboxMode
    failBoundary(
      'cannot fork seeded session containing sandbox/mode without caller override or effective deployment mode',
    )
  }

  private applyAndVerify(
    childCtx: Context,
    childSession: Session,
    seedEvents: readonly SessionEvent[],
  ): void {
    const { agentPresets, sandboxPolicy, approval, permissionPresets } = this.services

    applyAgentPreset(childCtx, this.delegatingParent, this.agentPreset, agentPresets)

    const expectedSandboxMode = this.resolveExpectedSandboxMode(seedEvents)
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

    if (this.approvalPolicy !== undefined) {
      const verifyApproval =
        typeof approval?.overrideOf === 'function'
          ? (session: Session) => approval.overrideOf!(session)
          : undefined
      appendVerifiedDelegatedEvent(
        childSession,
        'approval/policy',
        'policy',
        this.approvalPolicy,
        true,
        verifyApproval,
      )
    } else if (hasSeedEventType(seedEvents, 'approval/policy')) {
      failBoundary('cannot fork seeded session containing approval/policy without approval service')
    }

    const callerPreset = this.callerPermissionPreset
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
        appendVerifiedDelegatedEvent(
          childSession,
          'permission/preset',
          'preset',
          callerPreset,
          false,
        )
      }
    }
  }

  private verifyChild(childAgent: Agent, seedEvents: readonly SessionEvent[]): void {
    const childSession = childAgent.session
    const { sandboxPolicy, approval, permissionPresets } = this.services

    verifyOverrideMatch(
      'sandbox/mode',
      sandboxPolicy,
      childSession,
      this.resolveExpectedSandboxMode(seedEvents),
      this.effectiveSandboxMode,
    )
    verifyOverrideMatch('approval/policy', approval, childSession, this.approvalPolicy)

    const callerPreset = this.callerPermissionPreset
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
}

export function captureDelegatedBoundary(
  hostCtx: Context,
  delegatingParent: Agent,
  memberName: string,
): DelegatedBoundary {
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

  const services: DelegatedServices = {
    permissionPresets: lookupOptionalService(delegatingParent.ctx, 'permissionPresets', hostCtx),
    sandboxPolicy: lookupOptionalService(delegatingParent.ctx, 'sandboxPolicy', hostCtx),
    approval: lookupOptionalService(delegatingParent.ctx, 'approval', hostCtx),
    agentPresets: lookupOptionalService(delegatingParent.ctx, 'agentPresets', hostCtx),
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

  return new DelegatedBoundary({
    delegationDepth,
    agentPreset: captureAgentPreset(services.agentPresets, delegatingParent),
    delegatingParent,
    callerPermissionPreset,
    explicitSandboxMode,
    effectiveSandboxMode,
    approvalPolicy: services.approval !== undefined ? ('never' as const) : undefined,
    services,
  })
}
