import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  DshMemberWorkspaceBindingInput,
  DshProviderToolkit,
  PinnedWorkspace,
} from '@host/adapter'
import {
  installWorkingDirectoryAccessGuard,
  pinAssignedWorkspaces,
  resolveIsolatedMemberWorkspaces,
} from '../shared/boundary.ts'

interface WritableRootGrantContext {
  readonly toolkit: DshProviderToolkit
  readonly ctx: Context
  readonly session: Agent['session']
  readonly activeWorkingDirectory: string | undefined
  readonly registeredDirs: string[]
  readonly disposers: Array<() => void>
}

function grantSessionWritableRoot(grantCtx: WritableRootGrantContext, directory: string): void {
  const physicalDirectory = grantCtx.toolkit.canonicalizePath(directory)
  if (
    grantCtx.activeWorkingDirectory !== undefined &&
    grantCtx.toolkit.isSamePath(grantCtx.activeWorkingDirectory, physicalDirectory)
  ) {
    return
  }
  if (
    grantCtx.registeredDirs.some((existing) =>
      grantCtx.toolkit.isSamePath(existing, physicalDirectory),
    )
  ) {
    return
  }
  const sandboxPolicy = grantCtx.toolkit.lookupOptionalService(grantCtx.ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined || typeof sandboxPolicy.registerWritableRoot !== 'function') {
    return
  }
  grantCtx.registeredDirs.push(physicalDirectory)
  const dispose = sandboxPolicy.registerWritableRoot(grantCtx.session, physicalDirectory)
  grantCtx.disposers.push(dispose)
}

export async function bindDsh03MemberWorkspaces(
  toolkit: DshProviderToolkit,
  assignments: WeakMap<Agent['session'], readonly PinnedWorkspace[]>,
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

  const pinned = pinAssignedWorkspaces(toolkit, resolveIsolatedMemberWorkspaces(toolkit, input))
  if (!pinned.ok) {
    const message = `SwarmBeat isolation guard: ${pinned.reason} for @${memberName}`
    throw forked ? toolkit.createForkBoundaryError(message) : new Error(message)
  }

  const mustConfirm = forked || pinned.pinned.length > 0
  if (workspace !== null && (mustConfirm || workspace.kind !== 'inherit')) {
    const wd = toolkit.lookupOptionalService(ctx, 'workingDirectory')
    try {
      if (wd?.host?.(agent.session) !== undefined)
        throw new Error('cannot bind a remote execution host to a local workspace')
      const matches = () => {
        if (typeof wd?.get !== 'function') return false
        const current = wd.get(agent.session)
        return typeof current === 'string' && toolkit.isSamePath(current, workspace.path)
      }
      if (workspace.kind !== 'inherit' || !matches()) {
        if (typeof wd?.set === 'function') {
          await wd.set(agent, workspace.path)
        } else if (mustConfirm) {
          throw new Error('working directory setter unavailable')
        }
      }
      if (mustConfirm && !matches()) {
        throw new Error(`cannot confirm assigned working directory for @${memberName}`)
      }
    } catch (cause) {
      if (!forked) throw cause
      throw toolkit.createForkBoundaryError(
        `cannot verify the workspace for forked worker ${JSON.stringify(memberName)}`,
        cause,
      )
    }
  }

  const activeWorkingDirectory = toolkit.readAgentWorkingDirectory(ctx, agent)
  const writableDisposers: Array<() => void> = []
  const grantCtx: WritableRootGrantContext = {
    toolkit,
    ctx,
    session: agent.session,
    activeWorkingDirectory,
    registeredDirs: [],
    disposers: writableDisposers,
  }

  try {
    if (!verifier) {
      const targetWorkspaces = toolkit.memberWorkspacesOf({
        workspace,
        ...(workspaces !== undefined ? { workspaces } : {}),
      })
      for (const ws of targetWorkspaces) {
        if (ws.owned && ws.path.length > 0) {
          grantSessionWritableRoot(grantCtx, ws.path)
        }
      }
    }
    if (narrator && overviewFile !== undefined && overviewFile.length > 0) {
      mkdirSync(dirname(overviewFile), { recursive: true })
      grantSessionWritableRoot(grantCtx, dirname(overviewFile))
    }
    if (pinned.pinned.length > 0) {
      const check = toolkit.isolation.verifyIsolatedBoundary(ctx, agent.session, pinned.pinned)
      if (!check.ok)
        throw forked ? toolkit.createForkBoundaryError(check.reason) : new Error(check.reason)
      assignments.set(agent.session, pinned.pinned)
      writableDisposers.push(() => {
        if (assignments.get(agent.session) === pinned.pinned) assignments.delete(agent.session)
      })
      writableDisposers.push(
        installWorkingDirectoryAccessGuard(
          toolkit,
          ctx,
          agent,
          () => ({
            memberName,
            isolated: true,
            assignedWorkspaces: pinned.pinned,
          }),
          { rejectRemoteHost: true },
        ),
      )
    }
    return writableDisposers
  } catch (error) {
    toolkit.drainDisposers(writableDisposers)
    throw error
  }
}
