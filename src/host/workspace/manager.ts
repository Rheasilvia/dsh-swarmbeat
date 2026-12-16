import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { SWARM_WORKSPACE_MODES, type SwarmWorkspaceMode, type WorkspaceDescriptor } from '@shared'

export interface WorkspaceManagerOptions {
  readonly root?: string
  readonly baseDir: string
}

export interface CreateWorkspaceOptions {
  readonly memberName: string
  readonly kind?: SwarmWorkspaceMode
}

export interface ForkWorkspaceOptions {
  readonly memberName: string
}

const GIT_ENV_OVERRIDES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
] as const

const GIT_DIFF_MAX_BUFFER_BYTES = 64 * 1024 * 1024

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of GIT_ENV_OVERRIDES) {
    Reflect.deleteProperty(env, key)
  }
  return env
}

function runGitText(args: readonly string[], cwd: string) {
  return spawnSync('git', [...args], {
    cwd,
    env: cleanGitEnv(),
    encoding: 'utf8',
  })
}

function sanitizeMemberDirName(name: string): string {
  const sanitized = name.replace(/[^a-z0-9_-]/gi, '_').slice(0, 64)
  return sanitized.length > 0 ? sanitized : 'member'
}

function isSwarmWorkspaceMode(value: string): value is SwarmWorkspaceMode {
  return SWARM_WORKSPACE_MODES.some((mode) => mode === value)
}

export class WorkspaceManager {
  readonly root: string
  readonly baseDir: string
  readonly worktreeRoot: string

  constructor(options: WorkspaceManagerOptions) {
    this.root = resolve(options.root ?? process.cwd())
    this.baseDir = resolve(options.baseDir)
    this.worktreeRoot = join(this.baseDir, 'workspaces')
  }

  isGitRepo(): boolean {
    return existsSync(join(this.root, '.git'))
  }

  create(options: CreateWorkspaceOptions): WorkspaceDescriptor {
    const kind = options.kind ?? 'inherit'
    if (!isSwarmWorkspaceMode(kind)) {
      throw new Error(
        `unsupported workspace action ${JSON.stringify(kind)}; use inherit, share or branch`,
      )
    }
    if (kind === 'inherit') {
      return { kind: 'inherit', path: this.root, owned: false }
    }

    mkdirSync(this.worktreeRoot, { recursive: true })
    const dest = join(this.worktreeRoot, sanitizeMemberDirName(options.memberName))
    if (existsSync(dest)) {
      rmSync(dest, { recursive: true, force: true })
    }

    if (kind === 'branch' && this.isGitRepo()) {
      const result = runGitText(['worktree', 'add', '--detach', dest, 'HEAD'], this.root)
      if (result.status === 0) {
        return { kind: 'branch', path: dest, owned: true, worktree: true }
      }
    }

    try {
      this.copyTree(this.root, dest, ['.git', 'node_modules', '.agy-swarm', basename(this.baseDir)])
    } catch (error) {
      rmSync(dest, { recursive: true, force: true })
      throw error
    }
    return {
      kind,
      path: dest,
      owned: true,
      worktree: false,
      ...(kind === 'branch'
        ? {
            note: 'branch workspace fell back to a private copy (the root is not a git repository or has no commit)',
          }
        : {}),
    }
  }

  fork(
    sourceWorkspace: WorkspaceDescriptor | null | undefined,
    options: ForkWorkspaceOptions,
  ): WorkspaceDescriptor | null {
    if (
      sourceWorkspace === null ||
      sourceWorkspace === undefined ||
      (sourceWorkspace.kind !== 'share' && sourceWorkspace.kind !== 'branch')
    ) {
      return null
    }
    const sourcePath = sourceWorkspace.path
    if (sourcePath.length === 0 || !existsSync(sourcePath)) {
      throw new Error(`source workspace does not exist: ${sourcePath}`)
    }

    mkdirSync(this.worktreeRoot, { recursive: true })
    const dest = join(this.worktreeRoot, sanitizeMemberDirName(options.memberName))
    if (existsSync(dest)) {
      this.cleanupWorktreeDest(dest)
    }

    if (
      sourceWorkspace.kind === 'branch' &&
      this.isGitRepo() &&
      sourceWorkspace.worktree !== false
    ) {
      const forkedWorktree = this.forkGitWorktree(
        sourcePath,
        dest,
        sourceWorkspace.worktree === true,
      )
      if (forkedWorktree !== null) {
        return forkedWorktree
      }
    }

    try {
      this.copyTree(sourcePath, dest, ['.git'])
    } catch (error) {
      rmSync(dest, { recursive: true, force: true })
      throw error
    }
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

  remove(workspace: WorkspaceDescriptor | null | undefined): void {
    if (
      workspace === null ||
      workspace === undefined ||
      !workspace.owned ||
      workspace.path.length === 0
    ) {
      return
    }
    if (workspace.kind === 'branch' && workspace.worktree === true) {
      this.cleanupWorktreeDest(workspace.path)
      return
    }
    rmSync(workspace.path, { recursive: true, force: true })
  }

  private cleanupWorktreeDest(dest: string): void {
    runGitText(['worktree', 'remove', '--force', dest], this.root)
    if (existsSync(dest)) {
      rmSync(dest, { recursive: true, force: true })
    }
    runGitText(['worktree', 'prune'], this.root)
  }

  private forkGitWorktree(
    sourcePath: string,
    dest: string,
    requireWorktree: boolean,
  ): WorkspaceDescriptor | null {
    const headSource = existsSync(join(sourcePath, '.git')) ? sourcePath : this.root
    const headResult = runGitText(['rev-parse', '--verify', 'HEAD'], headSource)
    if (headResult.status !== 0) {
      if (requireWorktree) {
        throw new Error(`cannot resolve HEAD for branch workspace: ${headResult.stderr.trim()}`)
      }
      return null
    }
    const headRef = headResult.stdout.trim()
    runGitText(['worktree', 'prune'], this.root)
    const addResult = runGitText(['worktree', 'add', '--detach', dest, headRef], this.root)
    if (addResult.status !== 0) {
      this.cleanupWorktreeDest(dest)
      if (requireWorktree) {
        throw new Error(`git worktree add failed for ${dest}: ${addResult.stderr.trim()}`)
      }
      return null
    }

    try {
      if (existsSync(join(sourcePath, '.git'))) {
        const diffResult = spawnSync(
          'git',
          ['diff', '--cached', '--binary', '--full-index', '--no-renames', '--no-ext-diff', 'HEAD'],
          {
            cwd: sourcePath,
            env: cleanGitEnv(),
            maxBuffer: GIT_DIFF_MAX_BUFFER_BYTES,
          },
        )
        if (diffResult.status !== 0) {
          throw new Error(
            `git diff --cached failed for ${sourcePath}: ${diffResult.stderr.toString('utf8').trim()}`,
          )
        }
        if (diffResult.stdout.length > 0) {
          const applyResult = spawnSync('git', ['apply', '--cached', '--binary'], {
            cwd: dest,
            env: cleanGitEnv(),
            input: diffResult.stdout,
            maxBuffer: GIT_DIFF_MAX_BUFFER_BYTES,
          })
          if (applyResult.status !== 0) {
            throw new Error(
              `git apply --cached failed for ${dest}: ${applyResult.stderr.toString('utf8').trim()}`,
            )
          }
        }
      }
      for (const entry of readdirSync(dest)) {
        if (entry === '.git') continue
        rmSync(join(dest, entry), { recursive: true, force: true })
      }
      this.copyTree(sourcePath, dest, ['.git'])
      return {
        kind: 'branch',
        path: dest,
        owned: true,
        worktree: true,
        forked_from: sourcePath,
      }
    } catch (error) {
      this.cleanupWorktreeDest(dest)
      throw error
    }
  }

  private copyTree(from: string, to: string, excludedNames: readonly string[]): void {
    const resolvedFrom = resolve(from)
    const resolvedTo = resolve(to)
    const excluded = new Set(excludedNames.map((entry) => resolve(resolvedFrom, entry)))
    mkdirSync(resolvedTo, { recursive: true })
    for (const entry of readdirSync(resolvedFrom, { withFileTypes: true })) {
      const srcPath = join(resolvedFrom, entry.name)
      const destPath = join(resolvedTo, entry.name)
      if (
        excluded.has(srcPath) ||
        resolvedTo === srcPath ||
        resolvedTo.startsWith(`${srcPath}${sep}`)
      ) {
        continue
      }
      cpSync(srcPath, destPath, {
        recursive: true,
        dereference: false,
        filter: (src) => !excluded.has(resolve(src)),
      })
    }
  }
}
