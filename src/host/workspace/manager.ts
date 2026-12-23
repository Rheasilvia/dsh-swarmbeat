import { existsSync } from 'node:fs'
import { access, mkdir, readdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { removeTreeAsync } from '@host/platform'
import { SWARM_WORKSPACE_MODES, type SwarmWorkspaceMode, type WorkspaceDescriptor } from '@shared'
import { copyWorkspaceTree } from './copy.ts'
import {
  classifyBranchGitFailure,
  formatBranchFallbackNote,
  formatGitStepError,
  isGitFailure,
  readStdBuffer,
  readStdText,
  WorkspaceGitClient,
  type BranchFallbackReason,
  type WorkspaceGitRunner,
  type WorkspaceGitSpawnOptions,
  type WorkspaceGitSpawnResult,
} from './git.ts'

export type { WorkspaceGitRunner, WorkspaceGitSpawnOptions, WorkspaceGitSpawnResult }

export interface WorkspaceManagerHooks {
  readonly platform?: NodeJS.Platform
  readonly spawn?: WorkspaceGitRunner
  readonly spawnSync?: WorkspaceGitRunner
  readonly copyTree?: (
    from: string,
    to: string,
    excludedNames: readonly string[],
  ) => void | Promise<void>
  readonly removeTree?: (targetPath: string) => void | Promise<void>
}

export interface WorkspaceManagerOptions {
  readonly root?: string
  readonly baseDir: string
  readonly hooks?: WorkspaceManagerHooks
}

export interface CreateWorkspaceOptions {
  readonly memberName: string
  readonly kind?: SwarmWorkspaceMode
}

export interface ForkWorkspaceOptions {
  readonly memberName: string
}

type WorktreeAttempt =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: BranchFallbackReason; readonly detail: string }

function sanitizeMemberDirName(name: string): string {
  const sanitized = name.replace(/[^a-z0-9_-]/gi, '_').slice(0, 64)
  return sanitized.length > 0 ? sanitized : 'member'
}

function isSwarmWorkspaceMode(value: string): value is SwarmWorkspaceMode {
  return SWARM_WORKSPACE_MODES.some((mode) => mode === value)
}

function unsupportedWorkspaceModeError(value: unknown): Error {
  return new Error(
    `unsupported workspace action ${JSON.stringify(value)}; use inherit, share or branch`,
  )
}

function assertNeverMode(value: never): never {
  throw unsupportedWorkspaceModeError(value)
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch {
    return false
  }
}

export class WorkspaceManager {
  readonly root: string
  readonly baseDir: string
  readonly worktreeRoot: string
  private readonly git: WorkspaceGitClient
  private readonly platform: NodeJS.Platform
  private readonly removeTreeImpl: (targetPath: string) => void | Promise<void>
  private readonly copyTreeImpl:
    | ((from: string, to: string, excludedNames: readonly string[]) => void | Promise<void>)
    | undefined

  constructor(options: WorkspaceManagerOptions) {
    this.root = resolve(options.root ?? process.cwd())
    this.baseDir = resolve(options.baseDir)
    this.worktreeRoot = join(this.baseDir, 'workspaces')
    this.git = new WorkspaceGitClient(options.hooks?.spawn ?? options.hooks?.spawnSync)
    this.platform = options.hooks?.platform ?? process.platform
    this.removeTreeImpl = options.hooks?.removeTree ?? ((targetPath) => removeTreeAsync(targetPath))
    this.copyTreeImpl = options.hooks?.copyTree
  }

  isGitRepo(): boolean {
    return existsSync(join(this.root, '.git'))
  }

  async create(options: CreateWorkspaceOptions): Promise<WorkspaceDescriptor> {
    const kind = options.kind ?? 'inherit'
    if (!isSwarmWorkspaceMode(kind)) {
      throw unsupportedWorkspaceModeError(kind)
    }
    switch (kind) {
      case 'inherit':
        return { kind: 'inherit', path: this.root, owned: false }
      case 'share':
        return this.createShareWorkspace(options.memberName)
      case 'branch':
        return this.createBranchWorkspace(options.memberName)
      default:
        return assertNeverMode(kind)
    }
  }

  async fork(
    sourceWorkspace: WorkspaceDescriptor | null | undefined,
    options: ForkWorkspaceOptions,
  ): Promise<WorkspaceDescriptor | null> {
    if (sourceWorkspace === null || sourceWorkspace === undefined) {
      return null
    }
    switch (sourceWorkspace.kind) {
      case 'inherit':
        return null
      case 'share':
      case 'branch':
        break
      default:
        return assertNeverMode(sourceWorkspace.kind)
    }
    const sourcePath = sourceWorkspace.path
    if (sourcePath.length === 0 || !(await pathExists(sourcePath))) {
      throw new Error(`source workspace does not exist: ${sourcePath}`)
    }

    const dest = await this.prepareDestination(options.memberName)

    if (sourceWorkspace.kind === 'branch' && sourceWorkspace.worktree !== false) {
      const requireWorktree = sourceWorkspace.worktree === true
      const forkedWorktree = await this.forkGitWorktree(sourcePath, dest, requireWorktree)
      if (forkedWorktree !== null) {
        return forkedWorktree
      }
    }

    await this.copyOrRollback(sourcePath, dest, ['.git'])
    return {
      kind: sourceWorkspace.kind,
      path: dest,
      owned: true,
      worktree: false,
      forked_from: sourcePath,
      ...(sourceWorkspace.kind === 'branch'
        ? { note: sourceWorkspace.note ?? 'branch workspace forked as a private copy' }
        : {}),
    }
  }

  async remove(workspace: WorkspaceDescriptor | null | undefined): Promise<void> {
    if (
      workspace === null ||
      workspace === undefined ||
      !workspace.owned ||
      workspace.path.length === 0
    ) {
      return
    }
    if (workspace.kind === 'branch' && workspace.worktree === true) {
      await this.cleanupWorktreeDest(workspace.path)
      return
    }
    await this.removeTreeImpl(workspace.path)
  }

  private rootExcludedNames(): readonly string[] {
    return ['.git', 'node_modules', '.agy-swarm', basename(this.baseDir)]
  }

  private async prepareDestination(memberName: string): Promise<string> {
    await mkdir(this.worktreeRoot, { recursive: true })
    const dest = join(this.worktreeRoot, sanitizeMemberDirName(memberName))
    if (await pathExists(dest)) {
      await this.cleanupWorktreeDest(dest)
    }
    return dest
  }

  private async createShareWorkspace(memberName: string): Promise<WorkspaceDescriptor> {
    const dest = await this.prepareDestination(memberName)
    await this.copyOrRollback(this.root, dest, this.rootExcludedNames())
    return { kind: 'share', path: dest, owned: true, worktree: false }
  }

  private async createBranchWorkspace(memberName: string): Promise<WorkspaceDescriptor> {
    const dest = await this.prepareDestination(memberName)
    const attempt = await this.tryCreateGitWorktree(dest)
    if (attempt.ok) {
      return { kind: 'branch', path: dest, owned: true, worktree: true }
    }
    await this.copyOrRollback(this.root, dest, this.rootExcludedNames())
    return {
      kind: 'branch',
      path: dest,
      owned: true,
      worktree: false,
      note: formatBranchFallbackNote(attempt.reason, attempt.detail),
    }
  }

  private checkWorktreePrecondition(): {
    readonly reason: Extract<BranchFallbackReason, 'not-git-repo' | 'git-missing'>
    readonly detail: string
    readonly forkMessage: string
  } | null {
    if (!this.isGitRepo()) {
      return {
        reason: 'not-git-repo',
        detail: 'root is not a git repository',
        forkMessage: `cannot fork git worktree: root is not a git repository (${this.root})`,
      }
    }
    if (this.git.isMissing()) {
      return {
        reason: 'git-missing',
        detail: 'git executable is not available',
        forkMessage: 'cannot fork git worktree: git executable is not available',
      }
    }
    return null
  }

  private async tryCreateGitWorktree(dest: string): Promise<WorktreeAttempt> {
    const precondition = this.checkWorktreePrecondition()
    if (precondition !== null) {
      return { ok: false, reason: precondition.reason, detail: precondition.detail }
    }
    const headResult = await this.git.runText(['rev-parse', '--verify', 'HEAD'], this.root)
    if (isGitFailure(headResult)) {
      return { ok: false, ...classifyBranchGitFailure(headResult, 'head') }
    }
    const addResult = await this.git.runText(
      ['worktree', 'add', '--detach', dest, 'HEAD'],
      this.root,
    )
    if (isGitFailure(addResult)) {
      await this.cleanupWorktreeDest(dest)
      return { ok: false, ...classifyBranchGitFailure(addResult, 'worktree') }
    }
    return { ok: true }
  }

  private async copyOrRollback(
    from: string,
    dest: string,
    excludedNames: readonly string[],
  ): Promise<void> {
    try {
      await this.copyTree(from, dest, excludedNames)
    } catch (error) {
      await this.removeTreeImpl(dest)
      throw error
    }
  }

  private async cleanupWorktreeDest(dest: string): Promise<void> {
    if (this.isGitRepo() && !this.git.isMissing()) {
      await this.git.runText(['worktree', 'remove', '--force', dest], this.root)
    }
    if (await pathExists(dest)) {
      await this.removeTreeImpl(dest)
    }
    if (this.isGitRepo() && !this.git.isMissing()) {
      await this.git.runText(['worktree', 'prune'], this.root)
    }
  }

  private async forkGitWorktree(
    sourcePath: string,
    dest: string,
    requireWorktree: boolean,
  ): Promise<WorkspaceDescriptor | null> {
    const precondition = this.checkWorktreePrecondition()
    if (precondition !== null) {
      if (requireWorktree) {
        throw new Error(precondition.forkMessage)
      }
      return null
    }
    const headSource = (await pathExists(join(sourcePath, '.git'))) ? sourcePath : this.root
    const headResult = await this.git.runText(['rev-parse', '--verify', 'HEAD'], headSource)
    if (isGitFailure(headResult)) {
      if (requireWorktree) {
        throw formatGitStepError(
          'cannot resolve HEAD for branch workspace',
          headResult,
          'HEAD resolution failed',
        )
      }
      return null
    }
    const headRef = readStdText(headResult.stdout).trim()
    await this.git.runText(['worktree', 'prune'], this.root)
    const addResult = await this.git.runText(
      ['worktree', 'add', '--detach', dest, headRef],
      this.root,
    )
    if (isGitFailure(addResult)) {
      await this.cleanupWorktreeDest(dest)
      if (requireWorktree) {
        throw formatGitStepError(
          `git worktree add failed for ${dest}`,
          addResult,
          'git worktree add failed',
        )
      }
      return null
    }

    try {
      await this.syncStagedDiff(sourcePath, dest)
      for (const entry of await readdir(dest)) {
        if (entry === '.git') continue
        await this.removeTreeImpl(join(dest, entry))
      }
      await this.copyTree(sourcePath, dest, ['.git'])
      return {
        kind: 'branch',
        path: dest,
        owned: true,
        worktree: true,
        forked_from: sourcePath,
      }
    } catch (error) {
      await this.cleanupWorktreeDest(dest)
      throw error
    }
  }

  private async syncStagedDiff(sourcePath: string, dest: string): Promise<void> {
    if (!(await pathExists(join(sourcePath, '.git')))) {
      return
    }
    const diffResult = await this.git.runBinary(
      ['diff', '--cached', '--binary', '--full-index', '--no-renames', '--no-ext-diff', 'HEAD'],
      sourcePath,
    )
    if (isGitFailure(diffResult)) {
      throw formatGitStepError(
        `git diff --cached failed for ${sourcePath}`,
        diffResult,
        'git diff --cached failed',
      )
    }
    const diffStdout = readStdBuffer(diffResult.stdout)
    if (diffStdout.length === 0) {
      return
    }
    const applyResult = await this.git.runBinary(
      ['apply', '--cached', '--binary'],
      dest,
      diffStdout,
    )
    if (isGitFailure(applyResult)) {
      throw formatGitStepError(
        `git apply --cached failed for ${dest}`,
        applyResult,
        'git apply --cached failed',
      )
    }
  }

  private async copyTree(
    from: string,
    to: string,
    excludedNames: readonly string[],
  ): Promise<void> {
    if (this.copyTreeImpl !== undefined) {
      await this.copyTreeImpl(from, to, excludedNames)
      return
    }
    await copyWorkspaceTree(from, to, excludedNames, this.platform)
  }
}
