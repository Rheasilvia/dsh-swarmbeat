import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MemberConfinementState } from '@shared'
import type { DshMemberWorkspaceBindingInput, DshProviderToolkit } from '@host/adapter'
import type { DshSandboxPolicyService } from '@host/compat'

interface WritableRootGrantContext {
  readonly toolkit: DshProviderToolkit
  readonly ctx: Context
  readonly session: Agent['session']
  readonly activeWorkingDirectory: string | undefined
  readonly registeredDirs: string[]
  readonly disposers: Array<() => void>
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

export function resolveDsh03VerifierConfinement(
  toolkit: DshProviderToolkit,
  ctx: Context,
  session: Agent['session'],
): MemberConfinementState {
  const sandboxPolicy = toolkit.lookupOptionalService(ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined) return 'unverified'
  if (readSandboxMode(sandboxPolicy, session) === 'read-only') return 'verified'
  const appender = session as unknown as { append?: (type: string, data: unknown) => void }
  if (typeof appender.append === 'function') {
    try {
      appender.append('sandbox/mode', { mode: 'read-only', source: 'verifier_confinement' })
      if (readSandboxMode(sandboxPolicy, session) === 'read-only') return 'verified'
    } catch {
      return 'unverified'
    }
  }
  return 'unverified'
}

function grantSessionWritableRoot(grantCtx: WritableRootGrantContext, directory: string): void {
  mkdirSync(directory, { recursive: true })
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

  if (workspace !== null && (forked || workspace.kind !== 'inherit')) {
    const wd = toolkit.lookupOptionalService(ctx, 'workingDirectory')
    try {
      const matches = () => {
        if (typeof wd?.get !== 'function') return false
        const current = wd.get(agent.session)
        return typeof current === 'string' && toolkit.isSamePath(current, workspace.path)
      }
      if (workspace.kind !== 'inherit' || !matches()) {
        if (workspace.owned && workspace.path.length > 0) {
          mkdirSync(workspace.path, { recursive: true })
        }
        if (typeof wd?.set === 'function') {
          await wd.set(agent, workspace.path)
        } else if (forked) {
          throw new Error('working directory setter unavailable')
        }
      }
      if (forked && !matches()) throw new Error('working directory not confirmed')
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
      grantSessionWritableRoot(grantCtx, dirname(overviewFile))
    }
    return writableDisposers
  } catch (error) {
    for (const dispose of writableDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        continue
      }
    }
    throw error
  }
}
