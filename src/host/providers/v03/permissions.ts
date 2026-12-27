import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { DshProviderToolkit } from '@host/adapter'
import type {
  DshAgentPresetsService,
  DshApprovalService,
  DshPermissionPresetsService,
  DshSandboxPolicyService,
} from '@host/compat'
import { applyAgentPreset, captureAgentPreset, failBoundary, tryBoundary } from './presets.ts'
import { readSandboxMode } from './workspace.ts'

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
  toolkit: DshProviderToolkit,
  sandboxPolicy: DshSandboxPolicyService | undefined,
  parentSession: Session,
): {
  readonly explicitSandboxMode: SandboxModeValue | undefined
  readonly effectiveSandboxMode: SandboxModeValue | undefined
} {
  const check = (raw: string | undefined, label: string): SandboxModeValue | undefined => {
    if (raw === undefined) return undefined
    if (!isSandboxMode(raw))
      failBoundary(toolkit, `unsupported ${label} sandbox mode ${JSON.stringify(raw)}`)
    return raw
  }
  const explicitSandboxMode =
    typeof sandboxPolicy?.overrideOf === 'function'
      ? check(
          tryBoundary(toolkit, 'cannot read parent sandbox mode override', () =>
            sandboxPolicy.overrideOf!(parentSession),
          ),
          'parent',
        )
      : undefined
  const effectiveSandboxMode =
    explicitSandboxMode ??
    (sandboxPolicy !== undefined
      ? check(
          tryBoundary(toolkit, 'cannot resolve parent sandbox mode', () =>
            readSandboxMode(sandboxPolicy, parentSession),
          ),
          'effective parent',
        )
      : undefined)
  return { explicitSandboxMode, effectiveSandboxMode }
}

function failMissingService(
  toolkit: DshProviderToolkit,
  eventType: string,
  serviceName: string,
): never {
  failBoundary(
    toolkit,
    `cannot fork seeded session containing ${eventType} without ${serviceName} service`,
  )
}

function failVerifyMismatch(
  toolkit: DshProviderToolkit,
  eventType: string,
  expected: unknown,
  actual: unknown,
): never {
  failBoundary(
    toolkit,
    `child ${eventType} verification failed: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  )
}

function appendVerifiedDelegatedEvent(
  toolkit: DshProviderToolkit,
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
  tryBoundary(toolkit, `failed to apply delegated ${eventType} on child session`, () => {
    ;(childSession as unknown as SessionEventAppender).append(eventType, payload)
  })
  const logged = readLastSessionEvent(childSession, eventType)?.data as
    Readonly<Record<string, unknown>> | undefined
  if (
    logged?.[valueKey] !== expectedValue ||
    (includeDelegationSource && logged['source'] !== 'delegation')
  ) {
    failBoundary(
      toolkit,
      `failed to record delegated ${eventType} ${JSON.stringify(expectedValue)} on child session`,
    )
  }
  if (verifyService !== undefined) {
    const verified = tryBoundary(toolkit, `cannot verify child ${eventType}`, () =>
      verifyService(childSession),
    )
    if (verified !== expectedValue) failVerifyMismatch(toolkit, eventType, expectedValue, verified)
  }
}

function verifyOverrideMatch(
  toolkit: DshProviderToolkit,
  eventType: string,
  service: DshApprovalService | DshSandboxPolicyService | undefined,
  childSession: Session,
  expected: string | undefined,
  allowedUnpinnedDefault?: string,
): void {
  if (typeof service?.overrideOf !== 'function') return
  const actual = tryBoundary(toolkit, `cannot verify child ${eventType}`, () =>
    service.overrideOf!(childSession),
  )
  if (expected === undefined) {
    if (
      actual !== undefined &&
      (allowedUnpinnedDefault === undefined || actual !== allowedUnpinnedDefault)
    ) {
      failBoundary(
        toolkit,
        `child session unexpectedly gained ${eventType} ${JSON.stringify(actual)}`,
      )
    }
  } else if (actual !== expected) {
    failVerifyMismatch(toolkit, eventType, expected, actual)
  }
}

interface DelegatedBoundaryInput {
  readonly toolkit: DshProviderToolkit
  readonly delegationDepth: number
  readonly agentPreset: string | undefined
  readonly delegatingParent: Agent
  readonly callerPermissionPreset: string | undefined
  readonly explicitSandboxMode: SandboxModeValue | undefined
  readonly effectiveSandboxMode: SandboxModeValue | undefined
  readonly forceReadOnlySandbox: boolean
  readonly approvalPolicy: 'never' | undefined
  readonly services: DelegatedServices
}

export class DelegatedBoundary {
  readonly delegationDepth: number
  readonly agentPreset: string | undefined
  readonly #state: DelegatedBoundaryInput

  constructor(input: DelegatedBoundaryInput) {
    this.delegationDepth = input.delegationDepth
    this.agentPreset = input.agentPreset
    this.#state = input
  }

  async createAndVerifyChild<T extends { readonly agent: Agent; dispose(): Promise<void> }>(
    seedEvents: readonly SessionEvent[],
    createChild: (setup: (childCtx: Context, childAgent: Agent) => void) => Promise<T>,
  ): Promise<T> {
    let setupInvoked = false
    const handle = await createChild((childCtx, childAgent) => {
      setupInvoked = true
      this.#applyAndVerify(childCtx, childAgent.session, seedEvents)
    })
    try {
      if (!setupInvoked) this.#applyAndVerify(handle.agent.ctx, handle.agent.session, seedEvents)
      this.#verifyChild(handle.agent, seedEvents)
      return handle
    } catch (error) {
      await handle.dispose().catch(() => undefined)
      throw error
    }
  }

  #expectedSandbox(seedEvents: readonly SessionEvent[]): SandboxModeValue | undefined {
    if (this.#state.forceReadOnlySandbox && this.#state.services.sandboxPolicy !== undefined) {
      return 'read-only'
    }
    if (this.#state.explicitSandboxMode !== undefined) return this.#state.explicitSandboxMode
    if (!hasSeedEventType(seedEvents, 'sandbox/mode')) return undefined
    if (this.#state.effectiveSandboxMode !== undefined) return this.#state.effectiveSandboxMode
    failBoundary(
      this.#state.toolkit,
      'cannot fork seeded session containing sandbox/mode without caller override or effective deployment mode',
    )
  }

  #applyAndVerify(
    childCtx: Context,
    childSession: Session,
    seedEvents: readonly SessionEvent[],
  ): void {
    const { toolkit, services, delegatingParent, approvalPolicy, callerPermissionPreset } =
      this.#state
    const { agentPresets, sandboxPolicy, approval, permissionPresets } = services

    applyAgentPreset(toolkit, childCtx, delegatingParent, this.agentPreset, agentPresets)

    const expectedSandboxMode = this.#expectedSandbox(seedEvents)
    if (expectedSandboxMode !== undefined) {
      if (
        typeof sandboxPolicy?.overrideOf !== 'function' &&
        typeof sandboxPolicy?.resolve !== 'function'
      ) {
        failBoundary(toolkit, 'sandboxPolicy service cannot verify delegated sandbox mode')
      }
      appendVerifiedDelegatedEvent(
        toolkit,
        childSession,
        'sandbox/mode',
        'mode',
        expectedSandboxMode,
        true,
        (session) => readSandboxMode(sandboxPolicy, session),
      )
    }

    if (approvalPolicy !== undefined) {
      const verifyApproval =
        typeof approval?.overrideOf === 'function'
          ? (session: Session) => approval.overrideOf!(session)
          : undefined
      appendVerifiedDelegatedEvent(
        toolkit,
        childSession,
        'approval/policy',
        'policy',
        approvalPolicy,
        true,
        verifyApproval,
      )
    } else if (hasSeedEventType(seedEvents, 'approval/policy')) {
      failMissingService(toolkit, 'approval/policy', 'approval')
    }

    if (isElevatedPermissionPreset(callerPermissionPreset)) {
      const verifyPreset =
        typeof permissionPresets?.current === 'function'
          ? (session: Session) => permissionPresets.current!(session)
          : undefined
      appendVerifiedDelegatedEvent(
        toolkit,
        childSession,
        'permission/preset',
        'preset',
        callerPermissionPreset,
        false,
        verifyPreset,
      )
    } else if (hasSeedEventType(seedEvents, 'permission/preset')) {
      if (callerPermissionPreset === undefined) {
        failMissingService(toolkit, 'permission/preset', 'permissionPresets')
      }
      if (callerPermissionPreset !== 'custom' && callerPermissionPreset !== 'default') {
        appendVerifiedDelegatedEvent(
          toolkit,
          childSession,
          'permission/preset',
          'preset',
          callerPermissionPreset,
          false,
        )
      }
    }
  }

  #verifyChild(childAgent: Agent, seedEvents: readonly SessionEvent[]): void {
    const { toolkit, services, effectiveSandboxMode, approvalPolicy, callerPermissionPreset } =
      this.#state
    const childSession = childAgent.session
    const { sandboxPolicy, approval, permissionPresets } = services

    verifyOverrideMatch(
      toolkit,
      'sandbox/mode',
      sandboxPolicy,
      childSession,
      this.#expectedSandbox(seedEvents),
      effectiveSandboxMode,
    )
    verifyOverrideMatch(toolkit, 'approval/policy', approval, childSession, approvalPolicy)

    if (typeof permissionPresets?.current === 'function') {
      const childPreset = tryBoundary(toolkit, 'cannot verify child permission preset', () =>
        permissionPresets.current!(childSession),
      )
      if (isElevatedPermissionPreset(callerPermissionPreset)) {
        if (childPreset !== callerPermissionPreset) {
          failVerifyMismatch(toolkit, 'permission/preset', callerPermissionPreset, childPreset)
        }
      } else if (callerPermissionPreset !== undefined && isElevatedPermissionPreset(childPreset)) {
        failBoundary(
          toolkit,
          `child session inherited elevated permission preset ${JSON.stringify(childPreset)} from seeded fork`,
        )
      }
    } else if (hasSeedEventType(seedEvents, 'permission/preset')) {
      failBoundary(
        toolkit,
        'cannot verify child permission preset without permissionPresets service',
      )
    }
  }
}

export function captureDelegatedBoundary(
  toolkit: DshProviderToolkit,
  hostCtx: Context,
  delegatingParent: Agent,
  memberName: string,
  forceReadOnlySandbox = false,
): DelegatedBoundary {
  const parentDepth = Math.max(
    delegatingParent.session.header.delegationDepth ?? 0,
    (delegatingParent.options as { readonly subagentDepth?: number }).subagentDepth ?? 0,
  )
  const delegationDepth = parentDepth + 1
  if (!Number.isSafeInteger(delegationDepth) || delegationDepth < 1) {
    failBoundary(
      toolkit,
      `invalid delegation depth ${String(delegationDepth)} for ${JSON.stringify(memberName)}`,
    )
  }

  const services: DelegatedServices = {
    permissionPresets: toolkit.lookupOptionalService(
      delegatingParent.ctx,
      'permissionPresets',
      hostCtx,
    ),
    sandboxPolicy: toolkit.lookupOptionalService(delegatingParent.ctx, 'sandboxPolicy', hostCtx),
    approval: toolkit.lookupOptionalService(delegatingParent.ctx, 'approval', hostCtx),
    agentPresets: toolkit.lookupOptionalService(delegatingParent.ctx, 'agentPresets', hostCtx),
  }
  const callerPermissionPreset =
    typeof services.permissionPresets?.current === 'function'
      ? tryBoundary(toolkit, 'cannot read parent permission preset', () =>
          services.permissionPresets!.current!(delegatingParent.session),
        )
      : undefined
  const { explicitSandboxMode, effectiveSandboxMode } = captureSandboxBoundary(
    toolkit,
    services.sandboxPolicy,
    delegatingParent.session,
  )

  return new DelegatedBoundary({
    toolkit,
    delegationDepth,
    agentPreset: captureAgentPreset(toolkit, services.agentPresets, delegatingParent),
    delegatingParent,
    callerPermissionPreset,
    explicitSandboxMode,
    effectiveSandboxMode,
    forceReadOnlySandbox,
    approvalPolicy: services.approval !== undefined ? ('never' as const) : undefined,
    services,
  })
}
