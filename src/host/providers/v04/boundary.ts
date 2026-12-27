import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { DshProviderToolkit } from '@host/adapter'
import type { WorkspaceDescriptor } from '@shared'
import { verifyLocalExecHostBoundary, type ExecHostBoundaryFailureCode } from './exec-host.ts'
import type { Dsh04WorkingDirectoryAccessRequest } from './sdk.ts'

export type BoundaryFailureCode =
  | ExecHostBoundaryFailureCode
  | 'missing_worktree'
  | 'symlink_escape'
  | 'unrestricted_mode'
  | 'workspace_root_mismatch'
  | 'extra_root_unreadable'
  | 'unauthorized_extra_root'
  | 'unprovable_boundary'

export type BoundaryCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: BoundaryFailureCode; readonly reason: string }

export interface PinnedWorkspace {
  readonly declaredPath: string
  readonly physicalPath: string
}

export interface TrackedMemberBoundary {
  readonly memberName: string
  readonly isolated: boolean
  readonly assignedWorkspaces: readonly PinnedWorkspace[]
  readonly grantedPhysicalDirs: Set<string>
}

type DirectoryInspection =
  | { readonly ok: true; readonly physicalPath: string }
  | {
      readonly ok: false
      readonly code: 'missing_worktree' | 'symlink_escape'
      readonly reason: string
    }

export function inspectPhysicalDirectory(
  targetPath: string,
  label = 'directory',
): DirectoryInspection {
  if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
    return {
      ok: false,
      code: 'missing_worktree',
      reason: `${label} path is empty`,
    }
  }
  const resolved = resolve(targetPath)
  try {
    const stat = lstatSync(resolved)
    if (stat.isSymbolicLink()) {
      return {
        ok: false,
        code: 'symlink_escape',
        reason: `${label} ${JSON.stringify(targetPath)} is a symbolic link`,
      }
    }
    if (!stat.isDirectory()) {
      return {
        ok: false,
        code: 'missing_worktree',
        reason: `${label} ${JSON.stringify(targetPath)} is not a directory`,
      }
    }
    return { ok: true, physicalPath: realpathSync.native(resolved) }
  } catch {
    return {
      ok: false,
      code: 'missing_worktree',
      reason: `${label} ${JSON.stringify(targetPath)} does not exist or is unreadable`,
    }
  }
}

export function resolveIsolatedMemberWorkspaces(
  toolkit: DshProviderToolkit,
  input: {
    readonly workspace: WorkspaceDescriptor | null
    readonly workspaces?: readonly WorkspaceDescriptor[]
    readonly verifier: boolean
    readonly narrator: boolean
  },
): readonly WorkspaceDescriptor[] {
  if (input.verifier || input.narrator) return []
  const all = toolkit.memberWorkspacesOf({
    workspace: input.workspace,
    ...(input.workspaces !== undefined ? { workspaces: input.workspaces } : {}),
  })
  return all.filter((ws) => ws.kind !== 'inherit' || ws.owned)
}

export function pinAssignedWorkspaces(
  workspaces: readonly WorkspaceDescriptor[],
):
  | { readonly ok: true; readonly pinned: readonly PinnedWorkspace[] }
  | { readonly ok: false; readonly code: BoundaryFailureCode; readonly reason: string } {
  const pinned: PinnedWorkspace[] = []
  for (const ws of workspaces) {
    const checked = inspectPhysicalDirectory(ws.path, 'assigned isolated workspace')
    if (!checked.ok) return checked
    pinned.push({ declaredPath: resolve(ws.path), physicalPath: checked.physicalPath })
  }
  return { ok: true, pinned }
}

function isSameOrWithinAny(
  toolkit: DshProviderToolkit,
  assigned: readonly PinnedWorkspace[],
  candidatePhysical: string,
  allowSubdirectory: boolean,
): boolean {
  return assigned.some(
    (ws) =>
      toolkit.isSamePath(ws.physicalPath, candidatePhysical) ||
      (allowSubdirectory && toolkit.isPathWithin(ws.physicalPath, candidatePhysical)),
  )
}

export function verifyIsolatedBoundary(
  toolkit: DshProviderToolkit,
  ctx: Context,
  session: Session,
  assignedWorkspaces: readonly PinnedWorkspace[],
): BoundaryCheckResult {
  if (assignedWorkspaces.length === 0) {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'isolated worker has no assigned workspaces to verify',
    }
  }
  for (const ws of assignedWorkspaces) {
    const checked = inspectPhysicalDirectory(ws.declaredPath, 'assigned isolated workspace')
    if (!checked.ok) return checked
    if (!toolkit.isSamePath(checked.physicalPath, ws.physicalPath)) {
      return {
        ok: false,
        code: 'symlink_escape',
        reason: `assigned workspace ${JSON.stringify(ws.declaredPath)} now resolves to ${JSON.stringify(checked.physicalPath)} instead of pinned ${JSON.stringify(ws.physicalPath)}`,
      }
    }
  }

  const hostCheck = verifyLocalExecHostBoundary(toolkit, ctx, session, {
    requireLockedLocalOnly: true,
  })
  if (!hostCheck.ok) return hostCheck

  const wd = toolkit.lookupOptionalService(ctx, 'workingDirectory')
  if (wd === undefined || typeof wd.get !== 'function') {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'workingDirectory service is unavailable to verify isolated worker cwd',
    }
  }
  const cwd = wd.get(session)
  const cwdCheck = inspectPhysicalDirectory(cwd, 'working directory')
  if (!cwdCheck.ok) return cwdCheck
  if (!isSameOrWithinAny(toolkit, assignedWorkspaces, cwdCheck.physicalPath, false)) {
    return {
      ok: false,
      code: 'workspace_root_mismatch',
      reason: `working directory ${JSON.stringify(cwdCheck.physicalPath)} is outside assigned isolated workspaces`,
    }
  }

  const sandboxPolicy = toolkit.lookupOptionalService(ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined || typeof sandboxPolicy.resolve !== 'function') {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'sandboxPolicy.resolve is unavailable to verify isolated worker writable roots',
    }
  }
  const resolved = sandboxPolicy.resolve({ session })
  if (
    resolved === undefined ||
    typeof resolved.workspaceRoot !== 'string' ||
    resolved.workspaceRoot.length === 0
  ) {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'sandboxPolicy.resolve returned no workspaceRoot for isolated worker',
    }
  }
  if (resolved.mode === 'danger-full-access') {
    return {
      ok: false,
      code: 'unrestricted_mode',
      reason: 'isolated worker cannot run under danger-full-access sandbox mode',
    }
  }
  const rootCheck = inspectPhysicalDirectory(resolved.workspaceRoot, 'sandbox workspaceRoot')
  if (!rootCheck.ok) return rootCheck
  if (!isSameOrWithinAny(toolkit, assignedWorkspaces, rootCheck.physicalPath, false)) {
    return {
      ok: false,
      code: 'workspace_root_mismatch',
      reason: `sandbox workspaceRoot ${JSON.stringify(rootCheck.physicalPath)} is outside assigned isolated workspaces`,
    }
  }

  for (const extra of resolved.additionalWritableRoots ?? []) {
    const extraCheck = inspectPhysicalDirectory(extra, 'additionalWritableRoot')
    if (!extraCheck.ok) {
      return {
        ok: false,
        code: extraCheck.code === 'symlink_escape' ? 'symlink_escape' : 'extra_root_unreadable',
        reason: extraCheck.reason,
      }
    }
    if (!isSameOrWithinAny(toolkit, assignedWorkspaces, extraCheck.physicalPath, true)) {
      return {
        ok: false,
        code: 'unauthorized_extra_root',
        reason: `additionalWritableRoot ${JSON.stringify(extraCheck.physicalPath)} is outside assigned isolated workspaces`,
      }
    }
  }

  return { ok: true }
}

type WorkingDirectoryAccessSubscriber = (
  event: 'working-directory/access',
  listener: (
    request: Dsh04WorkingDirectoryAccessRequest,
    next: () => Promise<string>,
  ) => Promise<string>,
) => () => void

export function installWorkingDirectoryAccessGuard(
  toolkit: DshProviderToolkit,
  ctx: Context,
  agent: Agent,
  readBoundary: () => TrackedMemberBoundary,
): () => void {
  if (typeof ctx.on !== 'function') return () => undefined
  const subscribe = ctx.on.bind(ctx) as unknown as WorkingDirectoryAccessSubscriber
  return subscribe('working-directory/access', async (request, next) => {
    if (request.agent.session !== agent.session && request.agent.id !== agent.id) {
      return next()
    }
    const boundary = readBoundary()
    if (request.host !== undefined && request.host !== null) {
      throw new Error(
        `SwarmBeat local execution guard: refusing remote execution host ${JSON.stringify(request.host.id)} for @${boundary.memberName}`,
      )
    }
    if (!boundary.isolated) {
      return next()
    }
    const wd = toolkit.lookupOptionalService(ctx, 'workingDirectory')
    const current = wd?.get?.(agent.session) ?? ''
    if (request.path === null) {
      const currentCheck = inspectPhysicalDirectory(current, 'assigned isolated workspace')
      if (
        !currentCheck.ok ||
        !isSameOrWithinAny(toolkit, boundary.assignedWorkspaces, currentCheck.physicalPath, false)
      ) {
        throw new Error(
          `SwarmBeat isolation guard: assigned workspace ${JSON.stringify(current)} is unavailable for @${boundary.memberName}; refusing fallback to ${JSON.stringify(agent.session.header.cwd ?? 'default directory')}`,
        )
      }
      for (const ws of boundary.assignedWorkspaces) {
        const wsCheck = inspectPhysicalDirectory(ws.declaredPath, 'assigned isolated workspace')
        if (!wsCheck.ok || !toolkit.isSamePath(wsCheck.physicalPath, ws.physicalPath)) {
          throw new Error(
            `SwarmBeat isolation guard: assigned workspace ${JSON.stringify(ws.declaredPath)} is unavailable or changed for @${boundary.memberName}`,
          )
        }
      }
      return next()
    }
    const candidate =
      request.path.length === 0
        ? ''
        : isAbsolute(request.path)
          ? request.path
          : resolve(current.length > 0 ? current : '.', request.path)
    const targetCheck = inspectPhysicalDirectory(candidate, 'requested working directory')
    if (
      !targetCheck.ok ||
      !isSameOrWithinAny(toolkit, boundary.assignedWorkspaces, targetCheck.physicalPath, false)
    ) {
      throw new Error(
        `SwarmBeat isolation guard: refusing working directory move to ${JSON.stringify(request.path)} outside assigned workspaces for @${boundary.memberName}`,
      )
    }
    return next()
  })
}

interface TrackedBoundaryRecord {
  boundary: TrackedMemberBoundary
  disposeGuard: () => void
  refCount: number
}

export class Dsh04BoundaryRegistry {
  readonly #tracked = new WeakMap<Session, TrackedBoundaryRecord>()

  get(session: Session): TrackedMemberBoundary | undefined {
    return this.#tracked.get(session)?.boundary
  }

  bind(
    toolkit: DshProviderToolkit,
    ctx: Context,
    agent: Agent,
    boundary: TrackedMemberBoundary,
  ): () => void {
    const existing = this.#tracked.get(agent.session)
    let record: TrackedBoundaryRecord
    if (existing !== undefined) {
      existing.boundary = boundary
      existing.refCount += 1
      record = existing
    } else {
      const created: TrackedBoundaryRecord = {
        boundary,
        disposeGuard: () => undefined,
        refCount: 1,
      }
      created.disposeGuard = installWorkingDirectoryAccessGuard(
        toolkit,
        ctx,
        agent,
        () => created.boundary,
      )
      this.#tracked.set(agent.session, created)
      record = created
    }

    let released = false
    return () => {
      if (released) return
      released = true
      record.refCount -= 1
      if (record.refCount <= 0 && this.#tracked.get(agent.session) === record) {
        this.#tracked.delete(agent.session)
        record.disposeGuard()
      }
    }
  }

  verify(toolkit: DshProviderToolkit, ctx: Context, session: Session): BoundaryCheckResult {
    const entry = this.#tracked.get(session)?.boundary
    if (entry === undefined) return { ok: true }
    if (entry.isolated) {
      return verifyIsolatedBoundary(toolkit, ctx, session, entry.assignedWorkspaces)
    }
    return verifyLocalExecHostBoundary(toolkit, ctx, session, { requireLockedLocalOnly: true })
  }
}
