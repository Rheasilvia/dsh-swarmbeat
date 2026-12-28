import { existsSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { errorMessage, removeTreeAsync } from '@host/platform'
import type { SwarmWorkspaceMode, WorkspaceDescriptor } from '@shared'
import { pinRoot, reserveRoot } from './allocation.ts'
import { copyWorkspaceTree } from './copy.ts'
import {
  classifyBranchGitFailure,
  formatGitStepError,
  hasWorktreeLink,
  isGitFailure,
  readStdBuffer,
  readStdText,
  WorkspaceGitClient,
  type WorkspaceGitRunner,
  type WorkspaceGitSpawnOptions,
  type WorkspaceGitSpawnResult,
} from './git.ts'
import {
  assertWorkspaceOwnership,
  ProjectDirectory,
  recordWorkspace,
  workspaceFingerprint,
} from './manifest.ts'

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
  readonly paths?: readonly string[]
}

export interface ForkWorkspaceOptions {
  readonly memberName: string
}

function unsupportedWorkspaceModeError(value: unknown): Error {
  return new Error(
    `unsupported workspace action ${JSON.stringify(value)}; use inherit, share or branch`,
  )
}

export class WorkspaceManager {
  readonly project = new ProjectDirectory()
  readonly root: string
  readonly baseDir: string
  readonly worktreeRoot: string
  private readonly git: WorkspaceGitClient
  private readonly plat: NodeJS.Platform
  private readonly rmTree: (targetPath: string) => void | Promise<void>
  private readonly cpTree: WorkspaceManagerHooks['copyTree']
  private readonly readers = new Map<string, number>()
  private readonly removing = new Set<string>()

  constructor(options: WorkspaceManagerOptions) {
    this.root = resolve(options.root ?? process.cwd())
    this.baseDir = resolve(options.baseDir)
    this.worktreeRoot = join(this.baseDir, 'workspaces')
    this.git = new WorkspaceGitClient(options.hooks?.spawn ?? options.hooks?.spawnSync)
    this.plat = options.hooks?.platform ?? process.platform
    this.rmTree = options.hooks?.removeTree ?? ((targetPath) => removeTreeAsync(targetPath))
    this.cpTree = options.hooks?.copyTree
  }

  isGitRepo(): boolean {
    return existsSync(join(this.root, '.git'))
  }

  async create(options: CreateWorkspaceOptions): Promise<WorkspaceDescriptor> {
    const kind = options.kind ?? 'inherit'
    if (kind !== 'share' && options.paths !== undefined)
      throw new Error('paths are only valid when creating a new share workspace')
    switch (kind) {
      case 'inherit':
        return { kind: 'inherit', path: this.root, owned: false }
      case 'share':
        if (!options.paths?.length)
          throw new Error(
            'share requires nonempty relative input paths; use ["."] for the whole eligible tree',
          )
        return this.materialize(false, undefined, options.paths)
      case 'branch':
        return this.materialize(true)
      default:
        throw unsupportedWorkspaceModeError(kind)
    }
  }

  hasReaders(workspace: WorkspaceDescriptor): boolean {
    return this.readers.has(workspace.id ?? workspace.path)
  }

  async fork(
    source: WorkspaceDescriptor | null | undefined,
    _options: ForkWorkspaceOptions,
  ): Promise<WorkspaceDescriptor | null> {
    if (!source || source.kind === 'inherit') return null
    if (source.kind !== 'share' && source.kind !== 'branch') {
      throw unsupportedWorkspaceModeError(source.kind)
    }
    const key = source.id ?? source.path
    if (this.removing.has(key))
      throw new Error(`source workspace is being released: ${source.path}`)
    this.readers.set(key, (this.readers.get(key) ?? 0) + 1)
    try {
      await this.validateSource(source)
      return await this.materialize(source.kind === 'branch' && source.worktree !== false, source)
    } finally {
      const remaining = (this.readers.get(key) ?? 1) - 1
      if (remaining > 0) this.readers.set(key, remaining)
      else this.readers.delete(key)
    }
  }

  private async validateSource(source: WorkspaceDescriptor): Promise<void> {
    const path = source.path
    if (!path || !existsSync(path)) throw new Error(`source workspace does not exist: ${path}`)
    if (
      !source.owned ||
      dirname(resolve(path)) !== this.worktreeRoot ||
      !(await lstat(this.worktreeRoot)).isDirectory() ||
      !(await lstat(path)).isDirectory() ||
      dirname(await realpath(path)) !== (await realpath(this.worktreeRoot))
    )
      throw new Error(`invalid private workspace source: ${path}`)
    if (source.kind === 'branch' && source.worktree !== false && !hasWorktreeLink(path))
      throw new Error(`source Git worktree is missing or disconnected: ${path}`)
    if (source.id !== undefined || source.baseline_id !== undefined)
      await assertWorkspaceOwnership(this, source)
  }

  async remove(
    workspace: WorkspaceDescriptor | null | undefined,
    verify?: () => void | Promise<void>,
  ): Promise<void> {
    if (!workspace?.owned || workspace.kind === 'inherit') return
    const key = workspace.id ?? workspace.path
    if (this.hasReaders(workspace) || this.removing.has(key))
      throw new Error(`workspace is still in use: ${workspace.path}`)
    this.removing.add(key)
    try {
      const ensurePinned = pinRoot(workspace.path)
      await assertWorkspaceOwnership(this, workspace)
      await verify?.()
      ensurePinned()
      await this.removeRoot(workspace.path, workspace.worktree === true, verify === undefined)
    } finally {
      this.removing.delete(key)
    }
  }

  private async removeRoot(path: string, worktree: boolean, rollback = true): Promise<void> {
    if (!worktree) return this.rmTree(path)
    if (!hasWorktreeLink(path)) throw new Error(`cannot release disconnected Git worktree: ${path}`)
    const result = await this.git.runText(
      ['worktree', 'remove', ...(rollback ? ['--force'] : []), path],
      this.root,
    )
    if (isGitFailure(result))
      throw formatGitStepError(`git worktree remove failed for ${path}`, result)
  }

  private async materialize(
    worktree: boolean,
    source?: WorkspaceDescriptor,
    paths?: readonly string[],
  ): Promise<WorkspaceDescriptor> {
    const allocation = await reserveRoot(this.worktreeRoot)
    const { id, path, verify } = allocation
    try {
      const before = source && (await workspaceFingerprint(source.path, worktree))
      const head = worktree ? await this.addWorktree(path, source?.path) : undefined
      await verify()
      let note = source?.note
      if (source || !worktree) {
        const from = source?.path ?? this.root
        if (this.cpTree) await this.cpTree(from, path, worktree ? ['.git'] : [])
        else {
          const exclusions = await copyWorkspaceTree(from, path, {
            baseDir: this.baseDir,
            paths,
            platform: this.plat,
            worktree,
          })
          if (exclusions) note = exclusions
        }
      }
      if (source) {
        if (worktree && head) await this.verifyIndex(source.path, path, head)
        await this.validateSource(source)
        if (
          before !== (await workspaceFingerprint(path, worktree)) ||
          before !== (await workspaceFingerprint(source.path, worktree))
        )
          throw new Error(`workspace changed during fork: ${source.path}`)
      }
      await verify()
      const descriptor = await recordWorkspace(
        this,
        {
          id,
          path,
          kind: worktree ? 'branch' : 'share',
          owned: true,
          worktree,
          ...(source ? { forked_from: source.path } : {}),
          ...(source?.id ? { source_id: source.id } : {}),
          ...(note ? { note } : {}),
        },
        source,
      )
      await verify()
      return descriptor
    } catch (cause) {
      try {
        if (existsSync(path)) {
          await verify()
          await this.removeRoot(path, worktree && hasWorktreeLink(path))
        }
      } catch (cleanupError) {
        throw new Error(
          `${errorMessage(cause)}; review retained workspace ${path}: ${errorMessage(cleanupError)}`,
          { cause },
        )
      }
      throw cause
    }
  }

  private async resolveHead(cwd: string): Promise<string> {
    if (!this.isGitRepo())
      throw new Error('cannot create branch (not-git-repo): root is not a git repository')
    if (this.git.isMissing())
      throw new Error('cannot create branch (git-missing): git executable is not available')
    const result = await this.git.runText(['rev-parse', '--verify', 'HEAD'], cwd)
    if (isGitFailure(result)) {
      const { reason, detail } = classifyBranchGitFailure(result, 'head')
      throw new Error(`cannot resolve HEAD for branch workspace (${reason}): ${detail}`)
    }
    return readStdText(result.stdout).trim()
  }

  private async addWorktree(path: string, source?: string): Promise<string> {
    const head = await this.resolveHead(source ?? this.root)
    const args = ['worktree', 'add', '--detach', ...(source ? ['--no-checkout'] : []), path, head]
    const result = await this.git.runText(args, this.root)
    if (isGitFailure(result)) {
      const { reason, detail } = classifyBranchGitFailure(result, 'worktree')
      throw new Error(`git worktree add failed (${reason}): ${detail}`)
    }
    if (!hasWorktreeLink(path)) throw new Error(`Git did not create a connected worktree: ${path}`)
    if (source) {
      const index = await this.git.runText(['read-tree', head], path)
      if (isGitFailure(index)) throw formatGitStepError('cannot initialize fork index', index)
      await this.syncDiff(source, path)
    }
    return head
  }

  private async verifyIndex(source: string, path: string, head: string): Promise<void> {
    const entries = async (cwd: string) => {
      const index = await this.git.runBinary(['ls-files', '--stage', '-v', '-z'], cwd)
      if (isGitFailure(index)) throw formatGitStepError('cannot verify fork index', index)
      return readStdBuffer(index.stdout)
    }
    if (
      head !== (await this.resolveHead(source)) ||
      !(await entries(source)).equals(await entries(path))
    ) {
      throw new Error(`Git HEAD or index changed during fork: ${source}`)
    }
  }

  private async syncDiff(sourcePath: string, dest: string): Promise<void> {
    const diffResult = await this.git.runBinary(
      ['diff', '--cached', '--binary', '--full-index', '--no-renames', '--no-ext-diff', 'HEAD'],
      sourcePath,
    )
    if (isGitFailure(diffResult)) {
      throw formatGitStepError(`git diff --cached failed for ${sourcePath}`, diffResult)
    }
    const diffStdout = readStdBuffer(diffResult.stdout)
    if (diffStdout.length === 0) return
    const applyResult = await this.git.runBinary(
      ['apply', '--cached', '--binary'],
      dest,
      diffStdout,
    )
    if (isGitFailure(applyResult)) {
      throw formatGitStepError(`git apply --cached failed for ${dest}`, applyResult)
    }
  }
}
