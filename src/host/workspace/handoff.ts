import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { WorkspaceDescriptor } from '@shared'
import { errorMessage, isPathWithin, isSamePath } from '@host/platform'
import { formatGitStepError, isGitFailure, readStdText, WorkspaceGitClient } from './git.ts'
import { assertWorkspaceOwnership, readManifest, type WorkspaceLocation } from './manifest.ts'
import { Snapshot } from './snapshot.ts'

type Recheck = () => Promise<void>

async function verifyGit(root: string, path: string): Promise<string> {
  const git = new WorkspaceGitClient()
  const run = async (cwd: string, ...args: string[]) => {
    const result = await git.runBinary(args, cwd)
    if (isGitFailure(result)) throw formatGitStepError('Cannot confirm Git handoff', result)
    return readStdText(result.stdout).trim()
  }
  const common = async (cwd: string) =>
    realpath(resolve(cwd, await run(cwd, 'rev-parse', '--git-common-dir')))
  if (!isSamePath(await common(root), await common(path)))
    throw new Error('Unrelated Git repository')
  const head = await run(path, 'rev-parse', '--verify', 'HEAD')
  if (
    await run(
      path,
      '--no-optional-locks',
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--ignored',
      '--ignore-submodules=none',
    )
  ) {
    throw new Error('Uncommitted or unmerged changes')
  }
  const index = await run(path, 'ls-files', '-v', '-z')
  if (index.split('\0').some((entry) => entry && !entry.startsWith('H '))) {
    throw new Error('Cannot verify Git paths hidden by index flags')
  }
  if (await run(path, 'stash', 'list', '-n', '1')) throw new Error('Stashed changes')
  const ancestor = await git.runText(['merge-base', '--is-ancestor', head, 'HEAD'], root)
  if (isGitFailure(ancestor)) throw new Error('Unmerged local commits or unresolved destination')
  return head
}

async function copyProof(
  root: string,
  baseDir: string,
  path: string,
  baseline: [string, string][],
): Promise<Recheck> {
  const snapshot = new Snapshot()
  const original = new Map(baseline)
  const current = await snapshot.tree(path)
  const pending: string[] = []
  for (const relative of new Set([...original.keys(), ...current.keys()])) {
    const value = current.get(relative)
    if (value === original.get(relative)) continue
    const target = join(root, relative)
    if (isSamePath(baseDir, target) || isPathWithin(baseDir, target)) {
      throw new Error(`Private board data cannot be a handoff destination: ${relative}`)
    }
    if (value !== (await snapshot.destination(root, relative))) pending.push(relative)
  }
  if (pending.length) {
    throw new Error(
      `Unmerged changes in ${pending.length} path(s): ${JSON.stringify(pending.slice(0, 12))}`,
    )
  }
  return () => snapshot.verify()
}

export async function assessHandoff(
  scope: WorkspaceLocation,
  workspace: WorkspaceDescriptor,
): Promise<Recheck> {
  const { root, baseDir } = scope
  const invalid = (error: unknown) =>
    new Error(`Cannot verify ${workspace.kind} workspace ${workspace.path}: ${errorMessage(error)}`)
  let recheck: Recheck
  try {
    const { entries } = await readManifest(scope, workspace)
    if (workspace.worktree === true) {
      const head = await verifyGit(root, workspace.path)
      recheck = async () => {
        if ((await verifyGit(root, workspace.path)) !== head)
          throw new Error('Git HEAD changed during handoff')
      }
    } else {
      if (!entries) throw new Error('Original copy baseline unavailable')
      recheck = await copyProof(await realpath(root), baseDir, workspace.path, entries)
    }
  } catch (error) {
    throw invalid(error)
  }
  return async () => {
    try {
      await assertWorkspaceOwnership(scope, workspace)
      await recheck()
    } catch (error) {
      throw invalid(error)
    }
  }
}
