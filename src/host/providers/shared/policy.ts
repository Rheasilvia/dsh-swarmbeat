import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { DshProviderToolkit } from '@host/adapter'
import type { DshApprovalService, DshSandboxPolicyService } from '@host/compat'
import { failBoundary, tryBoundary } from './presets.ts'

export type SandboxModeValue = 'read-only' | 'workspace-write' | 'danger-full-access'

interface SessionEventAppender {
  append(type: string, data: unknown): void
}

export function readSandboxMode(
  sandboxPolicy: DshSandboxPolicyService | undefined,
  session: Agent['session'],
): string | undefined {
  if (sandboxPolicy === undefined) return undefined
  if (typeof sandboxPolicy.overrideOf === 'function') {
    const ov = sandboxPolicy.overrideOf(session)
    if (ov !== undefined) return ov
  }
  if (typeof sandboxPolicy.resolve === 'function') {
    return sandboxPolicy.resolve({ session })?.mode
  }
  return sandboxPolicy.defaultMode
}

export function readLastSessionEvent(
  session: Session,
  eventType: string,
): SessionEvent | undefined {
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (ev !== undefined && (ev.type as string) === eventType) return ev
  }
  return undefined
}

export function isSandboxMode(value: string): value is SandboxModeValue {
  return value === 'read-only' || value === 'workspace-write' || value === 'danger-full-access'
}

export function isElevatedPermissionPreset(
  preset: string | undefined,
): preset is 'auto' | 'danger-full-access' {
  return preset === 'auto' || preset === 'danger-full-access'
}

export function hasSeedEventType(seedEvents: readonly SessionEvent[], eventType: string): boolean {
  return seedEvents.some((ev) => (ev.type as string) === eventType)
}

export function captureSandboxBoundary(
  toolkit: DshProviderToolkit,
  sandboxPolicy: DshSandboxPolicyService | undefined,
  parentSession: Session,
): {
  readonly explicitSandboxMode: SandboxModeValue | undefined
  readonly effectiveSandboxMode: SandboxModeValue | undefined
} {
  const check = (raw: string | undefined, label: string): SandboxModeValue | undefined => {
    if (raw === undefined) return undefined
    if (!isSandboxMode(raw)) {
      failBoundary(toolkit, `unsupported ${label} sandbox mode ${JSON.stringify(raw)}`)
    }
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

export function failMissingService(
  toolkit: DshProviderToolkit,
  eventType: string,
  serviceName: string,
): never {
  failBoundary(
    toolkit,
    `cannot fork seeded session containing ${eventType} without ${serviceName} service`,
  )
}

export function failVerifyMismatch(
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

export function appendVerifiedDelegatedEvent(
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

export function verifyOverrideMatch(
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
