import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MemberConfinementState, WorkspaceDescriptor } from '@shared'
import type {
  DshMemberWorkspaceBindingInput,
  DshProviderToolkit,
  DshWorkspacePreflightInput,
} from '@host/adapter'
import type { Dsh04WorkingDirectoryService, Dsh04WorkspaceRegistry } from './sdk.ts'
import { resolveSharedVerifierConfinement } from '../shared/setup.ts'
import {
  pinAssignedWorkspaces,
  resolveIsolatedMemberWorkspaces,
  verifyIsolatedBoundary,
  type Dsh04BoundaryRegistry,
  type PinnedWorkspace,
  type TrackedMemberBoundary,
} from './boundary.ts'
import {
  createBoundaryError,
  lockSessionLocalExecHost,
  verifyLocalExecHostBoundary,
} from './exec-host.ts'

export function checkDsh04WorkspacePreflight(
  toolkit: DshProviderToolkit,
  input: DshWorkspacePreflightInput,
): void {
  const { ctx, rootAgent, parentAgent, workspaceMode } = input
  if (workspaceMode !== 'branch' && workspaceMode !== 'share') return
  const registry = toolkit.lookupOptionalService<Partial<Dsh04WorkspaceRegistry>>(
    parentAgent.ctx,
    'workspaceRegistry',
    ctx,
  )
  if (
    typeof registry?.resolveBySession !== 'function' ||
    typeof registry.environments?.get !== 'function'
  ) {
    return
  }
  const parentSessionId = parentAgent.session.id
  const rootSessionId = rootAgent.session.id
  const workspace =
    registry.resolveBySession(parentSessionId) ??
    (parentSessionId !== rootSessionId ? registry.resolveBySession(rootSessionId) : undefined)
  if (workspace === undefined || typeof workspace.defaultEnvironmentId !== 'string') return
  const environment = registry.environments.get(workspace.defaultEnvironmentId)
  const resources: readonly unknown[] | undefined = environment?.resources
  if (!Array.isArray(resources)) return
  const dirCount = resources.filter(
    (resource) =>
      typeof resource === 'object' &&
      resource !== null &&
      (resource as { readonly kind?: unknown }).kind === 'dir',
  ).length
  if (dirCount < 2) return
  throw toolkit.createMultiDirWorkspaceError(
    `Cannot create an isolated "${workspaceMode}" worker in a multi-directory workspace (${String(dirCount)} directories mounted). DSH 0.4 automatically grants sibling workspace directories to subagent sessions at turn start, which conflicts with single-root private workspace isolation. Use workspace: "inherit" with disjoint file paths, or switch to a single-directory workspace.`,
  )
}

export function resolveDsh04VerifierConfinement(
  toolkit: DshProviderToolkit,
  ctx: Context,
  session: Agent['session'],
): MemberConfinementState {
  const hostCheck = verifyLocalExecHostBoundary(toolkit, ctx, session)
  if (!hostCheck.ok) return 'unverified'
  return resolveSharedVerifierConfinement(toolkit, ctx, session)
}

function grantPhysicalWritableRoot(
  toolkit: DshProviderToolkit,
  ctx: Context,
  agent: Agent,
  directory: string,
  alreadyGranted: Set<string>,
  activeCwd: string | undefined,
): (() => void) | null {
  const sandboxPolicy = toolkit.lookupOptionalService(ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined || typeof sandboxPolicy.registerWritableRoot !== 'function') {
    return null
  }
  const physical = toolkit.canonicalizePath(directory)
  if (activeCwd !== undefined && toolkit.isSamePath(activeCwd, physical)) return null
  for (const existing of alreadyGranted) {
    if (toolkit.isSamePath(existing, physical)) return null
  }
  const disposeGrant = sandboxPolicy.registerWritableRoot(agent.session, physical)
  alreadyGranted.add(physical)
  return () => {
    alreadyGranted.delete(physical)
    disposeGrant()
  }
}

export function registerOwnedExtraWritableRoots(
  toolkit: DshProviderToolkit,
  ctx: Context,
  agent: Agent,
  workspaces: readonly WorkspaceDescriptor[],
  alreadyGranted: Set<string>,
): Array<() => void> {
  const activeCwd = toolkit.readAgentWorkingDirectory(ctx, agent)
  const disposers: Array<() => void> = []
  try {
    for (const ws of workspaces) {
      if (!ws.owned || ws.path.length === 0) continue
      const disposeGrant = grantPhysicalWritableRoot(
        toolkit,
        ctx,
        agent,
        ws.path,
        alreadyGranted,
        activeCwd,
      )
      if (disposeGrant !== null) disposers.push(disposeGrant)
    }
    return disposers
  } catch (error) {
    toolkit.drainDisposers(disposers)
    throw error
  }
}

function registerNarratorOverviewRoot(
  toolkit: DshProviderToolkit,
  ctx: Context,
  agent: Agent,
  overviewFile: string,
  alreadyGranted: Set<string>,
): (() => void) | null {
  const dir = dirname(overviewFile)
  mkdirSync(dir, { recursive: true })
  return grantPhysicalWritableRoot(
    toolkit,
    ctx,
    agent,
    dir,
    alreadyGranted,
    toolkit.readAgentWorkingDirectory(ctx, agent),
  )
}

export async function bindDsh04MemberWorkspaces(
  toolkit: DshProviderToolkit,
  boundaries: Dsh04BoundaryRegistry,
  input: DshMemberWorkspaceBindingInput,
): Promise<readonly (() => void)[]> {
  const {
    ctx,
    agent,
    memberName,
    forked,
    verifier,
    narrator,
    workspace,
    workspaces,
    overviewFile,
  } = input
  const fail = (message: string, cause?: unknown) =>
    createBoundaryError(toolkit, forked, message, cause)

  const isolatedDescriptors = resolveIsolatedMemberWorkspaces(toolkit, {
    workspace,
    ...(workspaces !== undefined ? { workspaces } : {}),
    verifier,
    narrator,
  })
  const isIsolated = isolatedDescriptors.length > 0

  let pinnedIsolated: readonly PinnedWorkspace[] = []
  if (isIsolated) {
    const pinned = pinAssignedWorkspaces(toolkit, isolatedDescriptors)
    if (!pinned.ok) throw fail(pinned.reason)
    pinnedIsolated = pinned.pinned
  }

  lockSessionLocalExecHost(toolkit, agent.ctx, ctx, agent.session, fail)

  const wd = toolkit.lookupOptionalService<Dsh04WorkingDirectoryService>(
    agent.ctx,
    'workingDirectory',
    ctx,
  )
  if (workspace !== null) {
    const currentCwd = typeof wd?.get === 'function' ? wd.get(agent.session) : undefined
    const matchesCwd =
      typeof currentCwd === 'string' && toolkit.isSamePath(currentCwd, workspace.path)
    const needsSet = !matchesCwd || (forked && workspace.kind !== 'inherit')
    if (needsSet && (forked || isIsolated)) {
      if (typeof wd?.set !== 'function') {
        throw fail(
          `cannot configure local working directory for ${JSON.stringify(memberName)}: workingDirectory.set is unavailable`,
        )
      }
      try {
        await wd.set(agent, workspace.path, undefined, null)
      } catch (cause) {
        throw fail(
          `cannot set local working directory for ${JSON.stringify(memberName)}: ${toolkit.errorMessage(cause)}`,
          cause,
        )
      }
    }
    if (forked || isIsolated) {
      if (
        typeof wd?.get !== 'function' ||
        !toolkit.isSamePath(wd.get(agent.session), workspace.path)
      ) {
        throw fail(`cannot verify working directory for ${JSON.stringify(memberName)}`)
      }
      if (typeof wd.host === 'function' && wd.host(agent.session) !== undefined) {
        throw fail(`working directory for ${JSON.stringify(memberName)} retained a remote host`)
      }
    }
  }

  const existingTracked = boundaries.get(agent.session)
  const grantedPhysicalDirs = existingTracked?.grantedPhysicalDirs ?? new Set<string>()
  const boundary: TrackedMemberBoundary = {
    memberName,
    isolated: isIsolated,
    assignedWorkspaces: pinnedIsolated,
    grantedPhysicalDirs,
  }

  const disposers: Array<() => void> = []
  try {
    if (!verifier) {
      const targetWorkspaces = toolkit.memberWorkspacesOf({
        workspace,
        ...(workspaces !== undefined ? { workspaces } : {}),
      })
      disposers.push(
        ...registerOwnedExtraWritableRoots(
          toolkit,
          ctx,
          agent,
          targetWorkspaces,
          grantedPhysicalDirs,
        ),
      )
    }
    if (narrator && overviewFile !== undefined && overviewFile.length > 0) {
      const overviewDisposer = registerNarratorOverviewRoot(
        toolkit,
        ctx,
        agent,
        overviewFile,
        grantedPhysicalDirs,
      )
      if (overviewDisposer !== null) disposers.push(overviewDisposer)
    }

    disposers.push(boundaries.bind(toolkit, ctx, agent, boundary))

    const check = isIsolated
      ? verifyIsolatedBoundary(toolkit, ctx, agent.session, pinnedIsolated)
      : verifyLocalExecHostBoundary(toolkit, ctx, agent.session, { requireLockedLocalOnly: true })
    if (!check.ok) {
      throw fail(check.reason)
    }

    return disposers
  } catch (error) {
    toolkit.drainDisposers(disposers)
    throw error
  }
}
