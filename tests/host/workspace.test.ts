import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceManager } from '@host/workspace'

const createdDirs: string[] = []

const GIT_ENV_OVERRIDES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
] as const

function runCleanGit(args: readonly string[], cwd: string): number | null {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of GIT_ENV_OVERRIDES) {
    Reflect.deleteProperty(env, key)
  }
  return spawnSync('git', [...args], { cwd, env, encoding: 'utf8' }).status
}

function readCleanGit(args: readonly string[], cwd: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of GIT_ENV_OVERRIDES) {
    Reflect.deleteProperty(env, key)
  }
  const result = spawnSync('git', [...args], { cwd, env, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  return result.stdout
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of createdDirs.splice(0, createdDirs.length)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('workspace package', () => {
  it('supports inherit, share, and branch modes and rejects unsupported workspace modes', () => {
    const root = makeTempDir('dsh-agy-ws-modes-')
    const baseDir = makeTempDir('dsh-agy-ws-modes-data-')
    const manager = new WorkspaceManager({ root, baseDir })

    expect(manager.create({ memberName: 'm-inherit', kind: 'inherit' }).kind).toBe('inherit')
    expect(manager.create({ memberName: 'm-share', kind: 'share' }).kind).toBe('share')
    expect(manager.create({ memberName: 'm-branch', kind: 'branch' }).kind).toBe('branch')
    expect(() => manager.create({ memberName: 'm-invalid', kind: 'unknown' as never })).toThrow(
      /unsupported workspace action/i,
    )
  })

  it('keeps inherit workspace untouched on remove', () => {
    const root = makeTempDir('dsh-agy-ws-root-')
    const baseDir = makeTempDir('dsh-agy-ws-data-')
    writeFileSync(join(root, 'README.md'), 'hello\n', 'utf8')

    const manager = new WorkspaceManager({ root, baseDir })
    const handle = manager.create({ memberName: 'alpha', kind: 'inherit' })
    expect(handle).toEqual({ kind: 'inherit', path: root, owned: false })
    manager.remove(handle)
    expect(existsSync(join(root, 'README.md'))).toBe(true)
  })

  it('creates isolated share copy excluding .git and node_modules and deletes it on remove', () => {
    const root = makeTempDir('dsh-agy-ws-share-')
    const baseDir = makeTempDir('dsh-agy-ws-share-data-')
    mkdirSync(join(root, '.git'))
    mkdirSync(join(root, 'node_modules'))
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'index.ts'), 'export const value = 1\n', 'utf8')
    writeFileSync(join(root, 'node_modules', 'dep.js'), 'ignored\n', 'utf8')

    const manager = new WorkspaceManager({ root, baseDir })
    const handle = manager.create({ memberName: 'api_1', kind: 'share' })
    expect(handle.owned).toBe(true)
    expect(handle.worktree).toBe(false)
    expect(existsSync(join(handle.path, 'src', 'index.ts'))).toBe(true)
    expect(existsSync(join(handle.path, 'node_modules'))).toBe(false)
    expect(existsSync(join(handle.path, '.git'))).toBe(false)

    writeFileSync(join(handle.path, 'src', 'index.ts'), 'export const value = 2\n', 'utf8')
    expect(readFileSync(join(root, 'src', 'index.ts'), 'utf8')).toContain('1')

    manager.remove(handle)
    expect(existsSync(handle.path)).toBe(false)
  })

  it('creates and cleans up real git worktree in branch mode, falling back to copy without commits', () => {
    const nonGitRoot = makeTempDir('dsh-agy-ws-nogit-')
    const nonGitBase = makeTempDir('dsh-agy-ws-nogit-data-')
    writeFileSync(join(nonGitRoot, 'file.txt'), 'copy me\n', 'utf8')
    const fallbackManager = new WorkspaceManager({ root: nonGitRoot, baseDir: nonGitBase })
    const fallbackHandle = fallbackManager.create({ memberName: 'worker-1', kind: 'branch' })
    expect(fallbackHandle.owned).toBe(true)
    expect(fallbackHandle.worktree).toBe(false)
    expect(fallbackHandle.note).toContain('fell back')
    expect(existsSync(join(fallbackHandle.path, 'file.txt'))).toBe(true)
    fallbackManager.remove(fallbackHandle)
    expect(existsSync(fallbackHandle.path)).toBe(false)

    const gitRoot = makeTempDir('dsh-agy-ws-git-')
    const gitBase = makeTempDir('dsh-agy-ws-git-data-')
    expect(runCleanGit(['init'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.email', 'test@example.com'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.name', 'Test User'], gitRoot)).toBe(0)
    writeFileSync(join(gitRoot, 'tracked.txt'), 'v1\n', 'utf8')
    expect(runCleanGit(['add', 'tracked.txt'], gitRoot)).toBe(0)
    expect(runCleanGit(['commit', '-m', 'init'], gitRoot)).toBe(0)

    const gitManager = new WorkspaceManager({ root: gitRoot, baseDir: gitBase })
    const worktreeHandle = gitManager.create({ memberName: 'worker-2', kind: 'branch' })
    expect(worktreeHandle.kind).toBe('branch')
    expect(worktreeHandle.owned).toBe(true)
    expect(worktreeHandle.worktree).toBe(true)
    expect(existsSync(join(worktreeHandle.path, 'tracked.txt'))).toBe(true)

    gitManager.remove(worktreeHandle)
    expect(existsSync(worktreeHandle.path)).toBe(false)
  })

  it('forks share workspaces with uncommitted changes, returns null for inherit, and cleans up on copy failure', () => {
    const root = makeTempDir('dsh-agy-ws-fork-share-')
    const baseDir = makeTempDir('dsh-agy-ws-fork-share-data-')
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'app.ts'), 'export const version = 1\n', 'utf8')
    writeFileSync(join(root, 'remove-me.txt'), 'gone later\n', 'utf8')

    const manager = new WorkspaceManager({ root, baseDir })
    const inheritHandle = manager.create({ memberName: 'coord', kind: 'inherit' })
    expect(manager.fork(null, { memberName: 'x' })).toBeNull()
    expect(manager.fork(undefined, { memberName: 'x' })).toBeNull()
    expect(manager.fork(inheritHandle, { memberName: 'x' })).toBeNull()

    expect(() =>
      manager.fork(
        { kind: 'share', path: join(baseDir, 'workspaces', 'missing'), owned: true },
        { memberName: 'beta' },
      ),
    ).toThrow(/source workspace does not exist/)

    const alpha = manager.create({ memberName: 'alpha', kind: 'share' })
    writeFileSync(join(alpha.path, 'src', 'app.ts'), 'export const version = 2\n', 'utf8')
    writeFileSync(join(alpha.path, 'src', 'extra.ts'), 'export const extra = true\n', 'utf8')
    rmSync(join(alpha.path, 'remove-me.txt'))

    const beta = manager.fork(alpha, { memberName: 'beta' })
    expect(beta).toEqual({
      kind: 'share',
      path: join(baseDir, 'workspaces', 'beta'),
      owned: true,
      worktree: false,
      forked_from: alpha.path,
    })
    expect(readFileSync(join(beta!.path, 'src', 'app.ts'), 'utf8')).toBe(
      'export const version = 2\n',
    )
    expect(readFileSync(join(beta!.path, 'src', 'extra.ts'), 'utf8')).toBe(
      'export const extra = true\n',
    )
    expect(existsSync(join(beta!.path, 'remove-me.txt'))).toBe(false)

    writeFileSync(join(beta!.path, 'src', 'app.ts'), 'export const version = 3\n', 'utf8')
    expect(readFileSync(join(alpha.path, 'src', 'app.ts'), 'utf8')).toBe(
      'export const version = 2\n',
    )
    expect(readFileSync(join(root, 'src', 'app.ts'), 'utf8')).toBe('export const version = 1\n')

    const blockedFile = join(alpha.path, 'secret.txt')
    writeFileSync(blockedFile, 'locked\n', 'utf8')
    chmodSync(blockedFile, 0o000)
    try {
      expect(() => manager.fork(alpha, { memberName: 'gamma' })).toThrow()
      expect(existsSync(join(baseDir, 'workspaces', 'gamma'))).toBe(false)
    } finally {
      chmodSync(blockedFile, 0o644)
    }

    manager.remove(beta)
    expect(existsSync(beta!.path)).toBe(false)
    expect(existsSync(alpha.path)).toBe(true)
  })

  it('forks real git branch worktrees preserving staged and unstaged edits while stripping inherited git env vars', () => {
    const gitRoot = makeTempDir('dsh-agy-ws-fork-git-')
    const gitBase = makeTempDir('dsh-agy-ws-fork-git-data-')
    expect(runCleanGit(['init'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.email', 'test@example.com'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.name', 'Test User'], gitRoot)).toBe(0)
    writeFileSync(join(gitRoot, 'tracked.txt'), 'v1\n', 'utf8')
    writeFileSync(join(gitRoot, 'delete-staged.txt'), 'remove via git rm\n', 'utf8')
    writeFileSync(join(gitRoot, 'delete-unstaged.txt'), 'remove via fs\n', 'utf8')
    expect(runCleanGit(['add', '.'], gitRoot)).toBe(0)
    expect(runCleanGit(['commit', '-m', 'init'], gitRoot)).toBe(0)

    const manager = new WorkspaceManager({ root: gitRoot, baseDir: gitBase })
    const alpha = manager.create({ memberName: 'alpha', kind: 'branch' })
    expect(alpha.worktree).toBe(true)

    writeFileSync(join(alpha.path, 'ahead.txt'), 'alpha commit\n', 'utf8')
    expect(runCleanGit(['add', 'ahead.txt'], alpha.path)).toBe(0)
    expect(runCleanGit(['commit', '-m', 'alpha worktree commit'], alpha.path)).toBe(0)

    writeFileSync(join(alpha.path, 'tracked.txt'), 'v2-staged\n', 'utf8')
    expect(runCleanGit(['add', 'tracked.txt'], alpha.path)).toBe(0)
    writeFileSync(join(alpha.path, 'tracked.txt'), 'v3-working\n', 'utf8')

    writeFileSync(join(alpha.path, 'staged-new.txt'), 'added-to-index\n', 'utf8')
    expect(runCleanGit(['add', 'staged-new.txt'], alpha.path)).toBe(0)
    expect(runCleanGit(['rm', 'delete-staged.txt'], alpha.path)).toBe(0)
    rmSync(join(alpha.path, 'delete-unstaged.txt'))
    writeFileSync(join(alpha.path, 'untracked.txt'), 'local-note\n', 'utf8')

    const alphaStatus = readCleanGit(['status', '--porcelain'], alpha.path)
    const alphaCachedDiff = readCleanGit(['diff', '--cached'], alpha.path)
    const alphaWorkingDiff = readCleanGit(['diff'], alpha.path)
    const alphaHead = readCleanGit(['rev-parse', 'HEAD'], alpha.path)

    const savedEnv = new Map<string, string | undefined>()
    for (const key of GIT_ENV_OVERRIDES) {
      savedEnv.set(key, process.env[key])
      process.env[key] = `/tmp/bogus-${key}`
    }

    let beta: ReturnType<WorkspaceManager['fork']>
    try {
      beta = manager.fork(alpha, { memberName: 'beta' })
    } finally {
      for (const [key, value] of savedEnv.entries()) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, key)
        } else {
          process.env[key] = value
        }
      }
    }

    expect(beta).toEqual({
      kind: 'branch',
      path: join(gitBase, 'workspaces', 'beta'),
      owned: true,
      worktree: true,
      forked_from: alpha.path,
    })
    expect(readCleanGit(['rev-parse', 'HEAD'], beta!.path)).toBe(alphaHead)
    expect(readCleanGit(['status', '--porcelain'], beta!.path)).toBe(alphaStatus)
    expect(readCleanGit(['diff', '--cached'], beta!.path)).toBe(alphaCachedDiff)
    expect(readCleanGit(['diff'], beta!.path)).toBe(alphaWorkingDiff)
    expect(readFileSync(join(beta!.path, 'tracked.txt'), 'utf8')).toBe('v3-working\n')
    expect(readFileSync(join(beta!.path, 'staged-new.txt'), 'utf8')).toBe('added-to-index\n')
    expect(readFileSync(join(beta!.path, 'untracked.txt'), 'utf8')).toBe('local-note\n')
    expect(existsSync(join(beta!.path, 'delete-staged.txt'))).toBe(false)
    expect(existsSync(join(beta!.path, 'delete-unstaged.txt'))).toBe(false)

    writeFileSync(join(beta!.path, 'tracked.txt'), 'beta-only\n', 'utf8')
    expect(readFileSync(join(alpha.path, 'tracked.txt'), 'utf8')).toBe('v3-working\n')
    expect(readFileSync(join(gitRoot, 'tracked.txt'), 'utf8')).toBe('v1\n')

    const blockedFile = join(alpha.path, 'locked.txt')
    writeFileSync(blockedFile, 'locked\n', 'utf8')
    chmodSync(blockedFile, 0o000)
    try {
      expect(() => manager.fork(alpha, { memberName: 'gamma' })).toThrow()
      const gammaPath = join(gitBase, 'workspaces', 'gamma')
      expect(existsSync(gammaPath)).toBe(false)
      expect(readCleanGit(['worktree', 'list', '--porcelain'], gitRoot)).not.toContain(gammaPath)
    } finally {
      chmodSync(blockedFile, 0o644)
    }

    manager.remove(beta)
    expect(existsSync(beta!.path)).toBe(false)
    const worktreesAfterRemove = readCleanGit(['worktree', 'list', '--porcelain'], gitRoot)
    expect(worktreesAfterRemove).not.toContain(beta!.path)
    expect(worktreesAfterRemove).toContain(alpha.path)

    const nonGitRoot = makeTempDir('dsh-agy-ws-fork-fallback-')
    const nonGitBase = makeTempDir('dsh-agy-ws-fork-fallback-data-')
    writeFileSync(join(nonGitRoot, 'plain.txt'), 'v1\n', 'utf8')
    const fallbackMgr = new WorkspaceManager({ root: nonGitRoot, baseDir: nonGitBase })
    const fallbackAlpha = fallbackMgr.create({ memberName: 'alpha', kind: 'branch' })
    writeFileSync(join(fallbackAlpha.path, 'plain.txt'), 'v2\n', 'utf8')
    const fallbackBeta = fallbackMgr.fork(fallbackAlpha, { memberName: 'beta' })
    expect(fallbackBeta).toMatchObject({
      kind: 'branch',
      path: join(nonGitBase, 'workspaces', 'beta'),
      owned: true,
      worktree: false,
      forked_from: fallbackAlpha.path,
    })
    expect(readFileSync(join(fallbackBeta!.path, 'plain.txt'), 'utf8')).toBe('v2\n')
  })
})
