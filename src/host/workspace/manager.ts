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

const GIT_ENV_OVERRIDES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
] as const

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of GIT_ENV_OVERRIDES) {
    Reflect.deleteProperty(env, key)
  }
  return env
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
      const result = spawnSync('git', ['worktree', 'add', '--detach', dest, 'HEAD'], {
        cwd: this.root,
        env: cleanGitEnv(),
        encoding: 'utf8',
      })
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
      spawnSync('git', ['worktree', 'remove', '--force', workspace.path], {
        cwd: this.root,
        env: cleanGitEnv(),
        encoding: 'utf8',
      })
      if (!existsSync(workspace.path)) return
    }
    rmSync(workspace.path, { recursive: true, force: true })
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
