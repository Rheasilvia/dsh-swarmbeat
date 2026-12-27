import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { DshProviderToolkit, IsolationFailureCode } from '@host/adapter'
import {
  installWorkingDirectoryAccessGuard as installSharedWorkingDirectoryAccessGuard,
  pinAssignedWorkspaces,
  resolveIsolatedMemberWorkspaces,
  type PinnedWorkspace,
} from '../shared/boundary.ts'
import { verifyLocalExecHostBoundary, type ExecHostBoundaryFailureCode } from './exec-host.ts'

export { pinAssignedWorkspaces, resolveIsolatedMemberWorkspaces, type PinnedWorkspace }

export type BoundaryFailureCode = ExecHostBoundaryFailureCode | IsolationFailureCode

export type BoundaryCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: BoundaryFailureCode; readonly reason: string }

export interface TrackedMemberBoundary {
  readonly memberName: string
  readonly isolated: boolean
  readonly assignedWorkspaces: readonly PinnedWorkspace[]
  readonly grantedPhysicalDirs: Set<string>
}

export function verifyIsolatedBoundary(
  toolkit: DshProviderToolkit,
  ctx: Context,
  session: Session,
  assignedWorkspaces: readonly PinnedWorkspace[],
): BoundaryCheckResult {
  const hostCheck = verifyLocalExecHostBoundary(toolkit, ctx, session, {
    requireLockedLocalOnly: true,
  })
  if (!hostCheck.ok) return hostCheck

  return toolkit.isolation.verifyIsolatedBoundary(ctx, session, assignedWorkspaces)
}

export function installWorkingDirectoryAccessGuard(
  toolkit: DshProviderToolkit,
  ctx: Context,
  agent: Agent,
  readBoundary: () => TrackedMemberBoundary,
): () => void {
  return installSharedWorkingDirectoryAccessGuard(toolkit, ctx, agent, readBoundary, {
    rejectRemoteHost: true,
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
