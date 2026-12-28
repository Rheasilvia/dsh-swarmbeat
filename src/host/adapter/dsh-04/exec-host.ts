import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { DshProviderToolkit } from '@host/adapter'
import type {
  DshAllowedExecHost,
  Dsh04WorkingDirectoryService,
  DshExecHostPolicyService,
} from './sdk.ts'

export const LOCAL_ALLOWED_HOSTS: readonly DshAllowedExecHost[] = Object.freeze([
  Object.freeze({ kind: 'local' as const }),
])

export type ExecHostBoundaryFailureCode =
  'remote_host_active' | 'local_host_disallowed' | 'remote_wd_host'

export type ExecHostBoundaryCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: ExecHostBoundaryFailureCode; readonly reason: string }

export function createBoundaryError(
  toolkit: DshProviderToolkit,
  forked: boolean,
  message: string,
  cause?: unknown,
): Error {
  return forked
    ? toolkit.createForkBoundaryError(message, cause)
    : toolkit.createInvalidRequestError(message, cause)
}

export function assertCallerAllowsLocalExecHost(
  toolkit: DshProviderToolkit,
  hostCtx: Context,
  delegatingParent: Agent,
  forked: boolean,
): void {
  const wd = toolkit.lookupOptionalService<Dsh04WorkingDirectoryService>(
    delegatingParent.ctx,
    'workingDirectory',
    hostCtx,
  )
  if (typeof wd?.host === 'function') {
    const activeWdHost = wd.host(delegatingParent.session)
    if (activeWdHost !== undefined) {
      throw createBoundaryError(
        toolkit,
        forked,
        `caller targets remote execution host ${JSON.stringify(activeWdHost.id)}; SwarmBeat on DSH 0.4 supports local execution only`,
      )
    }
  }
  const execHostPolicy = toolkit.lookupOptionalService<DshExecHostPolicyService>(
    delegatingParent.ctx,
    'execHostPolicy',
    hostCtx,
  )
  if (execHostPolicy === undefined) return
  if (typeof execHostPolicy.currentHost === 'function') {
    const current = execHostPolicy.currentHost(delegatingParent.session)
    if (current.kind !== 'local') {
      throw createBoundaryError(
        toolkit,
        forked,
        `caller targets remote execution host ${JSON.stringify(current.id)}; SwarmBeat on DSH 0.4 supports local execution only`,
      )
    }
  }
  if (typeof execHostPolicy.allowedHosts === 'function') {
    const allowed = execHostPolicy.allowedHosts(delegatingParent.session)
    if (!allowed.some((entry) => entry.kind === 'local')) {
      throw createBoundaryError(
        toolkit,
        forked,
        'caller execution host policy disallows local execution; SwarmBeat on DSH 0.4 supports local execution only',
      )
    }
    if (
      allowed.some((entry) => entry.kind !== 'local') &&
      typeof execHostPolicy.setAllowedHosts !== 'function'
    ) {
      throw createBoundaryError(
        toolkit,
        forked,
        'execHostPolicy service cannot lock child session to local execution',
      )
    }
  }
}

export function lockSessionLocalExecHost(
  toolkit: DshProviderToolkit,
  primaryCtx: Context,
  fallbackCtx: Context,
  session: Session,
  fail: (message: string, cause?: unknown) => Error,
  authority: 'session' | 'delegating-parent' = 'session',
): void {
  if (authority === 'session') {
    const check = verifyLocalExecHostBoundary(toolkit, primaryCtx, session, { fallbackCtx })
    if (!check.ok) throw fail(check.reason)
  }
  const execHostPolicy = toolkit.lookupOptionalService<DshExecHostPolicyService>(
    primaryCtx,
    'execHostPolicy',
    fallbackCtx,
  )
  if (execHostPolicy === undefined) return
  if (typeof execHostPolicy.setAllowedHosts === 'function') {
    try {
      execHostPolicy.setAllowedHosts(session, LOCAL_ALLOWED_HOSTS)
    } catch (error) {
      throw fail(
        `failed to lock child session execution host policy to local-only: ${toolkit.errorMessage(error)}`,
        error,
      )
    }
  }
  if (typeof execHostPolicy.allowedHosts === 'function') {
    const allowed = execHostPolicy.allowedHosts(session)
    if (
      !allowed.some((entry) => entry.kind === 'local') ||
      allowed.some((entry) => entry.kind !== 'local')
    ) {
      throw fail('child session execution host policy is not locked to local-only')
    }
  }
  if (
    typeof execHostPolicy.canSwitchHosts === 'function' &&
    execHostPolicy.canSwitchHosts(session)
  ) {
    throw fail('child session still permits execution host switching after local-only lock')
  }
}

export function verifyLocalExecHostBoundary(
  toolkit: DshProviderToolkit,
  ctx: Context,
  session: Session,
  options?: { readonly requireLockedLocalOnly?: boolean; readonly fallbackCtx?: Context },
): ExecHostBoundaryCheckResult {
  const wd = toolkit.lookupOptionalService<Dsh04WorkingDirectoryService>(
    ctx,
    'workingDirectory',
    options?.fallbackCtx,
  )
  if (typeof wd?.host === 'function') {
    const wdHost = wd.host(session)
    if (wdHost !== undefined) {
      return {
        ok: false,
        code: 'remote_wd_host',
        reason: `workingDirectory targets remote execution host ${JSON.stringify(wdHost.id)}; SwarmBeat supports local execution only`,
      }
    }
  }
  const execHostPolicy = toolkit.lookupOptionalService<DshExecHostPolicyService>(
    ctx,
    'execHostPolicy',
    options?.fallbackCtx,
  )
  if (execHostPolicy === undefined) return { ok: true }
  if (typeof execHostPolicy.currentHost === 'function') {
    const current = execHostPolicy.currentHost(session)
    if (current.kind !== 'local') {
      return {
        ok: false,
        code: 'remote_host_active',
        reason: `session targets remote execution host ${JSON.stringify(current.id)}; SwarmBeat supports local execution only`,
      }
    }
  }
  if (typeof execHostPolicy.allowedHosts === 'function') {
    const allowed = execHostPolicy.allowedHosts(session)
    if (!allowed.some((entry) => entry.kind === 'local')) {
      return {
        ok: false,
        code: 'local_host_disallowed',
        reason: 'session execution host policy disallows local execution',
      }
    }
    if (
      options?.requireLockedLocalOnly === true &&
      allowed.some((entry) => entry.kind !== 'local')
    ) {
      return {
        ok: false,
        code: 'remote_host_active',
        reason: 'session execution host policy allows remote execution hosts',
      }
    }
  }
  return { ok: true }
}
