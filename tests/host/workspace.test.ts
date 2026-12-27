import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  WorkspaceManager,
  type WorkspaceGitSpawnOptions,
  type WorkspaceGitSpawnResult,
} from '@host/workspace'

const createdDirs: string[] = []

const GIT_ENV_OVERRIDES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CEILING_DIRECTORIES',
  'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_ATTR_SOURCE',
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
  it('supports inherit, share, and branch modes and rejects unsupported workspace modes', async () => {
    const root = makeTempDir('dsh-agy-ws-modes-')
    const baseDir = makeTempDir('dsh-agy-ws-modes-data-')
    const manager = new WorkspaceManager({ root, baseDir })

    expect((await manager.create({ memberName: 'm-inherit', kind: 'inherit' })).kind).toBe(
      'inherit',
    )
    expect((await manager.create({ memberName: 'm-share', kind: 'share' })).kind).toBe('share')
    expect((await manager.create({ memberName: 'm-branch', kind: 'branch' })).kind).toBe('branch')
    await expect(
      manager.create({ memberName: 'm-invalid', kind: 'unknown' as never }),
    ).rejects.toThrow(/unsupported workspace action/i)
  })

  it('keeps inherit workspace untouched on remove', async () => {
    const root = makeTempDir('dsh-agy-ws-root-')
    const baseDir = makeTempDir('dsh-agy-ws-data-')
    writeFileSync(join(root, 'README.md'), 'hello\n', 'utf8')

    const manager = new WorkspaceManager({ root, baseDir })
    const handle = await manager.create({ memberName: 'alpha', kind: 'inherit' })
    expect(handle).toEqual({ kind: 'inherit', path: root, owned: false })
    await manager.remove(handle)
    expect(existsSync(join(root, 'README.md'))).toBe(true)
  })

  it('creates isolated share copy excluding .git and node_modules and deletes it on remove', async () => {
    const root = makeTempDir('dsh-agy-ws-share-')
    const baseDir = makeTempDir('dsh-agy-ws-share-data-')
    mkdirSync(join(root, '.git'))
    mkdirSync(join(root, 'node_modules'))
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'index.ts'), 'export const value = 1\n', 'utf8')
    writeFileSync(join(root, 'node_modules', 'dep.js'), 'ignored\n', 'utf8')

    const manager = new WorkspaceManager({ root, baseDir })
    const handle = await manager.create({ memberName: 'api_1', kind: 'share' })
    expect(handle.owned).toBe(true)
    expect(handle.worktree).toBe(false)
    expect(existsSync(join(handle.path, 'src', 'index.ts'))).toBe(true)
    expect(existsSync(join(handle.path, 'node_modules'))).toBe(false)
    expect(existsSync(join(handle.path, '.git'))).toBe(false)

    writeFileSync(join(handle.path, 'src', 'index.ts'), 'export const value = 2\n', 'utf8')
    expect(readFileSync(join(root, 'src', 'index.ts'), 'utf8')).toContain('1')

    await manager.remove(handle)
    expect(existsSync(handle.path)).toBe(false)
  })

  it('creates and cleans up real git worktree in branch mode, falling back to copy without commits', async () => {
    const nonGitRoot = makeTempDir('dsh-agy-ws-nogit-')
    const nonGitBase = makeTempDir('dsh-agy-ws-nogit-data-')
    writeFileSync(join(nonGitRoot, 'file.txt'), 'copy me\n', 'utf8')
    const fallbackManager = new WorkspaceManager({ root: nonGitRoot, baseDir: nonGitBase })
    const fallbackHandle = await fallbackManager.create({ memberName: 'worker-1', kind: 'branch' })
    expect(fallbackHandle.owned).toBe(true)
    expect(fallbackHandle.worktree).toBe(false)
    expect(fallbackHandle.note).toContain('fell back')
    expect(existsSync(join(fallbackHandle.path, 'file.txt'))).toBe(true)
    await fallbackManager.remove(fallbackHandle)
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
    const worktreeHandle = await gitManager.create({ memberName: 'worker-2', kind: 'branch' })
    expect(worktreeHandle.kind).toBe('branch')
    expect(worktreeHandle.owned).toBe(true)
    expect(worktreeHandle.worktree).toBe(true)
    expect(existsSync(join(worktreeHandle.path, 'tracked.txt'))).toBe(true)

    await gitManager.remove(worktreeHandle)
    expect(existsSync(worktreeHandle.path)).toBe(false)
  })

  it('forks share workspaces with uncommitted changes, returns null for inherit, and cleans up on copy failure', async () => {
    const root = makeTempDir('dsh-agy-ws-fork-share-')
    const baseDir = makeTempDir('dsh-agy-ws-fork-share-data-')
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'app.ts'), 'export const version = 1\n', 'utf8')
    writeFileSync(join(root, 'remove-me.txt'), 'gone later\n', 'utf8')

    const manager = new WorkspaceManager({ root, baseDir })
    const inheritHandle = await manager.create({ memberName: 'coord', kind: 'inherit' })
    expect(await manager.fork(null, { memberName: 'x' })).toBeNull()
    expect(await manager.fork(undefined, { memberName: 'x' })).toBeNull()
    expect(await manager.fork(inheritHandle, { memberName: 'x' })).toBeNull()

    await expect(
      manager.fork(
        { kind: 'share', path: join(baseDir, 'workspaces', 'missing'), owned: true },
        { memberName: 'beta' },
      ),
    ).rejects.toThrow(/source workspace does not exist/)

    const alpha = await manager.create({ memberName: 'alpha', kind: 'share' })
    writeFileSync(join(alpha.path, 'src', 'app.ts'), 'export const version = 2\n', 'utf8')
    writeFileSync(join(alpha.path, 'src', 'extra.ts'), 'export const extra = true\n', 'utf8')
    rmSync(join(alpha.path, 'remove-me.txt'))

    const beta = await manager.fork(alpha, { memberName: 'beta' })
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

    const failingCopyManager = new WorkspaceManager({
      root,
      baseDir,
      hooks: {
        copyTree: (_from, to) => {
          mkdirSync(to, { recursive: true })
          writeFileSync(join(to, 'partial.txt'), 'partial\n', 'utf8')
          throw new Error('simulated share copy failure')
        },
      },
    })
    await expect(failingCopyManager.fork(alpha, { memberName: 'gamma' })).rejects.toThrow(
      /simulated share copy failure/,
    )
    expect(existsSync(join(baseDir, 'workspaces', 'gamma'))).toBe(false)

    await manager.remove(beta)
    expect(existsSync(beta!.path)).toBe(false)
    expect(existsSync(alpha.path)).toBe(true)
  })

  it('does not fork the repository HEAD when a linked worktree has been removed and its path reused', async () => {
    const root = makeTempDir('dsh-agy-ws-link-root-')
    const baseDir = makeTempDir('dsh-agy-ws-link-base-')
    expect(runCleanGit(['init'], root)).toBe(0)
    expect(runCleanGit(['config', 'user.email', 'test@example.com'], root)).toBe(0)
    expect(runCleanGit(['config', 'user.name', 'Test User'], root)).toBe(0)
    expect(runCleanGit(['commit', '--allow-empty', '-m', 'init'], root)).toBe(0)
    const manager = new WorkspaceManager({ root, baseDir })
    const source = await manager.create({ memberName: 'source', kind: 'branch' })
    expect(source.worktree).toBe(true)
    expect(runCleanGit(['worktree', 'remove', source.path], root)).toBe(0)
    mkdirSync(source.path)
    writeFileSync(join(source.path, 'unrelated.txt'), 'unrelated')
    const before = readCleanGit(['worktree', 'list', '--porcelain'], root)
    await expect(manager.fork(source, { memberName: 'child' })).rejects.toThrow(/git worktree/i)
    expect(readCleanGit(['worktree', 'list', '--porcelain'], root)).toBe(before)
    expect(existsSync(join(baseDir, 'workspaces', 'child'))).toBe(false)
    expect(readFileSync(join(source.path, 'unrelated.txt'), 'utf8')).toBe('unrelated')
  })

  it('forks real git branch worktrees preserving staged and unstaged edits while stripping inherited git env vars', async () => {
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
    const alpha = await manager.create({ memberName: 'alpha', kind: 'branch' })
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

    let beta: Awaited<ReturnType<WorkspaceManager['fork']>>
    try {
      beta = await manager.fork(alpha, { memberName: 'beta' })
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

    const failingForkManager = new WorkspaceManager({
      root: gitRoot,
      baseDir: gitBase,
      hooks: {
        copyTree: () => {
          throw new Error('simulated worktree copy failure')
        },
      },
    })
    await expect(failingForkManager.fork(alpha, { memberName: 'gamma' })).rejects.toThrow(
      /simulated worktree copy failure/,
    )
    const gammaPath = join(gitBase, 'workspaces', 'gamma')
    expect(existsSync(gammaPath)).toBe(false)
    expect(readCleanGit(['worktree', 'list', '--porcelain'], gitRoot)).not.toContain(gammaPath)

    await manager.remove(beta)
    expect(existsSync(beta!.path)).toBe(false)
    const worktreesAfterRemove = readCleanGit(['worktree', 'list', '--porcelain'], gitRoot)
    expect(worktreesAfterRemove).not.toContain(beta!.path)
    expect(worktreesAfterRemove).toContain(alpha.path)

    const nonGitRoot = makeTempDir('dsh-agy-ws-fork-fallback-')
    const nonGitBase = makeTempDir('dsh-agy-ws-fork-fallback-data-')
    writeFileSync(join(nonGitRoot, 'plain.txt'), 'v1\n', 'utf8')
    const fallbackMgr = new WorkspaceManager({ root: nonGitRoot, baseDir: nonGitBase })
    const fallbackAlpha = await fallbackMgr.create({ memberName: 'alpha', kind: 'branch' })
    writeFileSync(join(fallbackAlpha.path, 'plain.txt'), 'v2\n', 'utf8')
    const fallbackBeta = await fallbackMgr.fork(fallbackAlpha, { memberName: 'beta' })
    expect(fallbackBeta).toMatchObject({
      kind: 'branch',
      path: join(nonGitBase, 'workspaces', 'beta'),
      owned: true,
      worktree: false,
      forked_from: fallbackAlpha.path,
    })
    expect(readFileSync(join(fallbackBeta!.path, 'plain.txt'), 'utf8')).toBe('v2\n')
  })

  it('classifies branch fallback reasons and caches git-missing per instance while keeping repo and HEAD uncached', async () => {
    const noGitRoot = makeTempDir('dsh-agy-ws-reason-nogit-')
    const noGitBase = makeTempDir('dsh-agy-ws-reason-nogit-data-')
    writeFileSync(join(noGitRoot, 'app.txt'), 'hello\n', 'utf8')
    let noGitSpawnCount = 0
    const noGitManager = new WorkspaceManager({
      root: noGitRoot,
      baseDir: noGitBase,
      hooks: {
        spawnSync: () => {
          noGitSpawnCount += 1
          return { status: 0, stdout: '', stderr: '' }
        },
      },
    })
    const noGitHandle = await noGitManager.create({ memberName: 'w-nogit', kind: 'branch' })
    expect(noGitHandle.worktree).toBe(false)
    expect(noGitHandle.note).toContain('fell back')
    expect(noGitHandle.note).toContain('not-git-repo')
    expect(noGitSpawnCount).toBe(0)

    expect(runCleanGit(['init'], noGitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.email', 'test@example.com'], noGitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.name', 'Test User'], noGitRoot)).toBe(0)
    expect(runCleanGit(['add', 'app.txt'], noGitRoot)).toBe(0)
    expect(runCleanGit(['commit', '-m', 'init'], noGitRoot)).toBe(0)
    const realAfterInitManager = new WorkspaceManager({ root: noGitRoot, baseDir: noGitBase })
    expect(noGitManager.isGitRepo()).toBe(true)
    const recoveredAfterInit = await realAfterInitManager.create({
      memberName: 'w-after-init',
      kind: 'branch',
    })
    expect(recoveredAfterInit.worktree).toBe(true)
    await realAfterInitManager.remove(recoveredAfterInit)

    const missingGitRoot = makeTempDir('dsh-agy-ws-reason-missing-')
    const missingGitBase = makeTempDir('dsh-agy-ws-reason-missing-data-')
    mkdirSync(join(missingGitRoot, '.git'))
    writeFileSync(join(missingGitRoot, 'app.txt'), 'missing git\n', 'utf8')
    let missingSpawnCalls = 0
    const missingGitManager = new WorkspaceManager({
      root: missingGitRoot,
      baseDir: missingGitBase,
      hooks: {
        spawnSync: () => {
          missingSpawnCalls += 1
          return {
            status: null,
            stdout: null,
            stderr: null,
            error: Object.assign(new Error('spawnSync git ENOENT\n  not on PATH'), {
              code: 'ENOENT',
            }),
          }
        },
      },
    })
    const missingFirst = await missingGitManager.create({
      memberName: 'w-missing-1',
      kind: 'branch',
    })
    const missingSecond = await missingGitManager.create({
      memberName: 'w-missing-2',
      kind: 'branch',
    })
    expect(missingSpawnCalls).toBe(1)
    expect(missingFirst.worktree).toBe(false)
    expect(missingFirst.note).toContain('fell back')
    expect(missingFirst.note).toContain('git-missing')
    expect(missingFirst.note).not.toMatch(/[\r\n]/)
    expect(missingSecond.worktree).toBe(false)
    expect(missingSecond.note).toContain('fell back')
    expect(missingSecond.note).toContain('git-missing')

    const noCommitRoot = makeTempDir('dsh-agy-ws-reason-nocommit-')
    const noCommitBase = makeTempDir('dsh-agy-ws-reason-nocommit-data-')
    expect(runCleanGit(['init'], noCommitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.email', 'test@example.com'], noCommitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.name', 'Test User'], noCommitRoot)).toBe(0)
    writeFileSync(join(noCommitRoot, 'draft.txt'), 'uncommitted\n', 'utf8')
    const noCommitManager = new WorkspaceManager({ root: noCommitRoot, baseDir: noCommitBase })
    const noCommitHandle = await noCommitManager.create({
      memberName: 'w-nocommit',
      kind: 'branch',
    })
    expect(noCommitHandle.worktree).toBe(false)
    expect(noCommitHandle.note).toContain('fell back')
    expect(noCommitHandle.note).toContain('no-commit')

    expect(runCleanGit(['add', 'draft.txt'], noCommitRoot)).toBe(0)
    expect(runCleanGit(['commit', '-m', 'first commit'], noCommitRoot)).toBe(0)
    const committedHandle = await noCommitManager.create({
      memberName: 'w-committed',
      kind: 'branch',
    })
    expect(committedHandle.worktree).toBe(true)
    await noCommitManager.remove(committedHandle)

    const errorRoot = makeTempDir('dsh-agy-ws-reason-error-')
    const errorBase = makeTempDir('dsh-agy-ws-reason-error-data-')
    mkdirSync(join(errorRoot, '.git'))
    writeFileSync(join(errorRoot, 'file.txt'), 'data\n', 'utf8')
    const worktreeErrorManager = new WorkspaceManager({
      root: errorRoot,
      baseDir: errorBase,
      hooks: {
        spawnSync: (_command, args) => {
          if (args.includes('rev-parse')) {
            return { status: 0, stdout: 'abc123\n', stderr: '' }
          }
          return {
            status: 128,
            stdout: '',
            stderr: 'fatal: could not lock worktree\n  permission denied\n\tdetails',
          }
        },
      },
    })
    const errorHandle = await worktreeErrorManager.create({ memberName: 'w-error', kind: 'branch' })
    expect(errorHandle.worktree).toBe(false)
    expect(errorHandle.note).toContain('fell back')
    expect(errorHandle.note).toContain('git-error')
    expect(errorHandle.note).not.toMatch(/[\r\n]/)
    expect(errorHandle.note).toContain('fatal: could not lock worktree permission denied details')

    const headErrorManager = new WorkspaceManager({
      root: errorRoot,
      baseDir: errorBase,
      hooks: {
        spawnSync: () => ({
          status: 128,
          stdout: '',
          stderr: 'fatal: detected dubious ownership in repository\n  owned by someone else',
        }),
      },
    })
    const headErrorHandle = await headErrorManager.create({
      memberName: 'w-head-err',
      kind: 'branch',
    })
    expect(headErrorHandle.worktree).toBe(false)
    expect(headErrorHandle.note).toContain('fell back')
    expect(headErrorHandle.note).toContain('git-error')
    expect(headErrorHandle.note).not.toContain('no-commit')
  })

  it('scrubs all inherited git config env vars and injects non-interactive flags on every git call', async () => {
    const gitRoot = makeTempDir('dsh-agy-ws-hardened-')
    const gitBase = makeTempDir('dsh-agy-ws-hardened-data-')
    expect(runCleanGit(['init'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.email', 'test@example.com'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.name', 'Test User'], gitRoot)).toBe(0)
    writeFileSync(join(gitRoot, 'tracked.txt'), 'v1\n', 'utf8')
    expect(runCleanGit(['add', 'tracked.txt'], gitRoot)).toBe(0)
    expect(runCleanGit(['commit', '-m', 'init'], gitRoot)).toBe(0)

    const recordedCalls: Array<{
      readonly command: string
      readonly args: readonly string[]
      readonly options: WorkspaceGitSpawnOptions
    }> = []

    const manager = new WorkspaceManager({
      root: gitRoot,
      baseDir: gitBase,
      hooks: {
        spawnSync: (command, args, options): WorkspaceGitSpawnResult => {
          recordedCalls.push({ command, args, options })
          if (options.encoding === 'utf8') {
            return spawnSync(command, [...args], {
              cwd: options.cwd,
              env: options.env,
              encoding: 'utf8',
            })
          }
          return spawnSync(command, [...args], {
            cwd: options.cwd,
            env: options.env,
            ...(options.input !== undefined ? { input: options.input } : {}),
            ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
          })
        },
      },
    })

    const savedEnv = new Map<string, string | undefined>()
    for (const key of GIT_ENV_OVERRIDES) {
      savedEnv.set(key, process.env[key])
      process.env[key] = `/tmp/bogus-${key}`
    }
    savedEnv.set('GIT_TERMINAL_PROMPT', process.env['GIT_TERMINAL_PROMPT'])
    process.env['GIT_TERMINAL_PROMPT'] = '1'

    try {
      const alpha = await manager.create({ memberName: 'alpha', kind: 'branch' })
      expect(alpha.worktree).toBe(true)
      writeFileSync(join(alpha.path, 'tracked.txt'), 'v2\n', 'utf8')
      expect(runCleanGit(['add', 'tracked.txt'], alpha.path)).toBe(0)
      const beta = await manager.fork(alpha, { memberName: 'beta' })
      expect(beta?.worktree).toBe(true)
      await manager.remove(beta)
      await manager.remove(alpha)
    } finally {
      for (const [key, value] of savedEnv.entries()) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, key)
        } else {
          process.env[key] = value
        }
      }
    }

    expect(recordedCalls.length).toBeGreaterThanOrEqual(6)
    expect(recordedCalls.some((call) => call.args.includes('diff'))).toBe(true)
    expect(recordedCalls.some((call) => call.args.includes('apply'))).toBe(true)
    for (const call of recordedCalls) {
      expect(call.command).toBe('git')
      expect(call.args.slice(0, 4)).toEqual([
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
      ])
      for (const key of GIT_ENV_OVERRIDES) {
        expect(call.options.env[key]).toBeUndefined()
      }
      expect(call.options.env['GIT_TERMINAL_PROMPT']).toBe('0')
      expect(call.options.env['GIT_LFS_SKIP_SMUDGE']).toBe('1')
      expect(call.options.env['GIT_NO_LAZY_FETCH']).toBe('1')
    }
  })

  it('cleans pre-existing stale destinations during create and enforces strict worktree fork rollback', async () => {
    const gitRoot = makeTempDir('dsh-agy-ws-cleanup-')
    const gitBase = makeTempDir('dsh-agy-ws-cleanup-data-')
    expect(runCleanGit(['init'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.email', 'test@example.com'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.name', 'Test User'], gitRoot)).toBe(0)
    writeFileSync(join(gitRoot, 'tracked.txt'), 'v1\n', 'utf8')
    expect(runCleanGit(['add', 'tracked.txt'], gitRoot)).toBe(0)
    expect(runCleanGit(['commit', '-m', 'init'], gitRoot)).toBe(0)

    const removedTrees: string[] = []
    const gitCalls: Array<readonly string[]> = []
    const manager = new WorkspaceManager({
      root: gitRoot,
      baseDir: gitBase,
      hooks: {
        removeTree: (targetPath) => {
          removedTrees.push(targetPath)
          rmSync(targetPath, { recursive: true, force: true })
        },
        spawnSync: (command, args, options) => {
          gitCalls.push(args)
          if (options.encoding === 'utf8') {
            return spawnSync(command, [...args], {
              cwd: options.cwd,
              env: options.env,
              encoding: 'utf8',
            })
          }
          return spawnSync(command, [...args], {
            cwd: options.cwd,
            env: options.env,
            ...(options.input !== undefined ? { input: options.input } : {}),
            ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
          })
        },
      },
    })

    const first = await manager.create({ memberName: 'worker-stale', kind: 'branch' })
    expect(first.worktree).toBe(true)
    expect(existsSync(first.path)).toBe(true)

    const recreated = await manager.create({ memberName: 'worker-stale', kind: 'branch' })
    expect(recreated.worktree).toBe(true)
    expect(gitCalls.some((args) => args.includes('worktree') && args.includes('remove'))).toBe(true)
    expect(gitCalls.some((args) => args.includes('worktree') && args.includes('prune'))).toBe(true)

    const staleSharePath = join(gitBase, 'workspaces', 'worker-share-stale')
    mkdirSync(staleSharePath, { recursive: true })
    writeFileSync(join(staleSharePath, 'leftover.txt'), 'old\n', 'utf8')
    const shareRecreated = await manager.create({ memberName: 'worker-share-stale', kind: 'share' })
    expect(removedTrees).toContain(staleSharePath)
    expect(existsSync(join(shareRecreated.path, 'leftover.txt'))).toBe(false)
    await manager.remove(shareRecreated)
    expect(removedTrees.filter((p) => p === staleSharePath).length).toBeGreaterThanOrEqual(2)

    const nonGitRoot = makeTempDir('dsh-agy-ws-strict-nogit-')
    const strictNonGitManager = new WorkspaceManager({ root: nonGitRoot, baseDir: gitBase })
    await expect(
      strictNonGitManager.fork(recreated, { memberName: 'strict-fail-nogit' }),
    ).rejects.toThrow(/not a git repository/i)
    expect(existsSync(join(gitBase, 'workspaces', 'strict-fail-nogit'))).toBe(false)

    const strictAddFailManager = new WorkspaceManager({
      root: gitRoot,
      baseDir: gitBase,
      hooks: {
        spawnSync: (command, args, options) => {
          if (args.includes('add')) {
            mkdirSync(join(gitBase, 'workspaces', 'strict-fail-add'), { recursive: true })
            writeFileSync(
              join(gitBase, 'workspaces', 'strict-fail-add', 'partial.txt'),
              'partial\n',
              'utf8',
            )
            return { status: 128, stdout: '', stderr: 'fatal: simulated worktree add failure' }
          }
          return spawnSync(command, [...args], {
            cwd: options.cwd,
            env: options.env,
            encoding: 'utf8',
          })
        },
      },
    })
    await expect(
      strictAddFailManager.fork(recreated, { memberName: 'strict-fail-add' }),
    ).rejects.toThrow(/git worktree add failed/i)
    expect(existsSync(join(gitBase, 'workspaces', 'strict-fail-add'))).toBe(false)

    writeFileSync(join(recreated.path, 'tracked.txt'), 'v2-staged\n', 'utf8')
    expect(runCleanGit(['add', 'tracked.txt'], recreated.path)).toBe(0)
    const strictApplyFailManager = new WorkspaceManager({
      root: gitRoot,
      baseDir: gitBase,
      hooks: {
        spawnSync: (command, args, options) => {
          if (args.includes('apply')) {
            return {
              status: 1,
              stdout: Buffer.alloc(0),
              stderr: Buffer.from('error: apply failed'),
            }
          }
          if (options.encoding === 'utf8') {
            return spawnSync(command, [...args], {
              cwd: options.cwd,
              env: options.env,
              encoding: 'utf8',
            })
          }
          return spawnSync(command, [...args], {
            cwd: options.cwd,
            env: options.env,
            ...(options.input !== undefined ? { input: options.input } : {}),
            ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
          })
        },
      },
    })
    const strictApplyDest = join(gitBase, 'workspaces', 'strict-fail-apply')
    await expect(
      strictApplyFailManager.fork(recreated, { memberName: 'strict-fail-apply' }),
    ).rejects.toThrow(/git apply --cached failed/i)
    expect(existsSync(strictApplyDest)).toBe(false)
    expect(readCleanGit(['worktree', 'list', '--porcelain'], gitRoot)).not.toContain(
      strictApplyDest,
    )

    const strictMissingGitManager = new WorkspaceManager({
      root: gitRoot,
      baseDir: gitBase,
      hooks: {
        spawnSync: () => ({
          status: null,
          stdout: null,
          stderr: null,
          error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
        }),
      },
    })
    await expect(
      strictMissingGitManager.fork(recreated, { memberName: 'strict-fail-enoent' }),
    ).rejects.toThrow(/cannot resolve HEAD|git executable is not available/i)
    expect(existsSync(join(gitBase, 'workspaces', 'strict-fail-enoent'))).toBe(false)

    await manager.remove(recreated)
  })

  it('respects canonical paths and platform case sensitivity for copyTree exclusions and self-containment', async () => {
    const root = makeTempDir('dsh-agy-ws-case-')
    mkdirSync(join(root, 'NODE_MODULES'))
    writeFileSync(join(root, 'NODE_MODULES', 'dep.js'), 'dep\n', 'utf8')
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'index.ts'), 'export const ok = true\n', 'utf8')

    const winBase = makeTempDir('dsh-agy-ws-case-win-')
    const winManager = new WorkspaceManager({
      root,
      baseDir: winBase,
      hooks: { platform: 'win32' },
    })
    const winHandle = await winManager.create({ memberName: 'win-worker', kind: 'share' })
    expect(existsSync(join(winHandle.path, 'NODE_MODULES'))).toBe(false)
    expect(existsSync(join(winHandle.path, 'src', 'index.ts'))).toBe(true)

    const darwinBase = makeTempDir('dsh-agy-ws-case-darwin-')
    const darwinManager = new WorkspaceManager({
      root,
      baseDir: darwinBase,
      hooks: { platform: 'darwin' },
    })
    const darwinHandle = await darwinManager.create({ memberName: 'mac-worker', kind: 'share' })
    expect(existsSync(join(darwinHandle.path, 'NODE_MODULES'))).toBe(false)
    expect(existsSync(join(darwinHandle.path, 'src', 'index.ts'))).toBe(true)

    if (process.platform === 'linux') {
      const linuxBase = makeTempDir('dsh-agy-ws-case-linux-')
      const linuxManager = new WorkspaceManager({
        root,
        baseDir: linuxBase,
        hooks: { platform: 'linux' },
      })
      const linuxHandle = await linuxManager.create({ memberName: 'linux-worker', kind: 'share' })
      expect(existsSync(join(linuxHandle.path, 'NODE_MODULES', 'dep.js'))).toBe(true)
    }

    const realRoot = makeTempDir('dsh-agy-ws-contain-real-')
    const subDir = join(realRoot, 'sub')
    mkdirSync(subDir)
    writeFileSync(join(realRoot, 'top.txt'), 'top\n', 'utf8')
    writeFileSync(join(subDir, 'inner.txt'), 'inner\n', 'utf8')
    const linkParent = makeTempDir('dsh-agy-ws-contain-link-')
    const linkRoot = join(linkParent, 'root-link')
    symlinkSync(realRoot, linkRoot)
    symlinkSync(subDir, join(realRoot, 'link-sub'))

    const nestedBase = join(realRoot, 'sub', 'data')
    const nestedManager = new WorkspaceManager({
      root: linkRoot,
      baseDir: nestedBase,
      hooks: { platform: 'darwin' },
    })
    const nestedHandle = await nestedManager.create({ memberName: 'nested', kind: 'share' })
    expect(existsSync(join(nestedHandle.path, 'top.txt'))).toBe(true)
    expect(existsSync(join(nestedHandle.path, 'sub'))).toBe(false)
    expect(existsSync(join(nestedHandle.path, 'link-sub'))).toBe(false)
  })

  it('runs workspace copy, git commands, and tree removal asynchronously without blocking event-loop timers', async () => {
    const gitRoot = makeTempDir('dsh-agy-ws-async-git-')
    const gitBase = makeTempDir('dsh-agy-ws-async-data-')
    expect(runCleanGit(['init'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.email', 'test@example.com'], gitRoot)).toBe(0)
    expect(runCleanGit(['config', 'user.name', 'Test User'], gitRoot)).toBe(0)
    writeFileSync(join(gitRoot, 'tracked.txt'), 'async\n', 'utf8')
    expect(runCleanGit(['add', 'tracked.txt'], gitRoot)).toBe(0)
    expect(runCleanGit(['commit', '-m', 'init'], gitRoot)).toBe(0)

    const ticks: string[] = []
    const realManager = new WorkspaceManager({ root: gitRoot, baseDir: gitBase })
    const timer = setInterval(() => {
      ticks.push('tick')
    }, 1)
    try {
      const sharePromise = realManager.create({ memberName: 'async-share', kind: 'share' })
      expect(sharePromise).toBeInstanceOf(Promise)
      const shareHandle = await sharePromise
      expect(existsSync(join(shareHandle.path, 'tracked.txt'))).toBe(true)

      const branchHandle = await realManager.create({ memberName: 'async-branch', kind: 'branch' })
      expect(branchHandle.worktree).toBe(true)

      await realManager.remove(branchHandle)
      await realManager.remove(shareHandle)
      expect(existsSync(branchHandle.path)).toBe(false)
      expect(existsSync(shareHandle.path)).toBe(false)
    } finally {
      clearInterval(timer)
    }
    expect(ticks.length).toBeGreaterThan(0)

    let asyncSpawnRan = false
    let asyncCopyRan = false
    let asyncRemoveRan = false
    const asyncHookManager = new WorkspaceManager({
      root: gitRoot,
      baseDir: gitBase,
      hooks: {
        spawn: async (_command, args) => {
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 5))
          asyncSpawnRan = true
          if (args.includes('rev-parse')) {
            return { status: 0, stdout: 'abc123\n', stderr: '' }
          }
          return { status: 128, stdout: '', stderr: 'fatal: simulated async error' }
        },
        copyTree: async (_from, to) => {
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 5))
          asyncCopyRan = true
          mkdirSync(to, { recursive: true })
          writeFileSync(join(to, 'copied.txt'), 'ok\n', 'utf8')
        },
        removeTree: async (targetPath) => {
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 5))
          asyncRemoveRan = true
          rmSync(targetPath, { recursive: true, force: true })
        },
      },
    })

    const fallbackHandle = await asyncHookManager.create({
      memberName: 'async-hook',
      kind: 'branch',
    })
    expect(asyncSpawnRan).toBe(true)
    expect(asyncCopyRan).toBe(true)
    expect(fallbackHandle.worktree).toBe(false)
    expect(existsSync(join(fallbackHandle.path, 'copied.txt'))).toBe(true)
    await asyncHookManager.remove(fallbackHandle)
    expect(asyncRemoveRan).toBe(true)
    expect(existsSync(fallbackHandle.path)).toBe(false)
  })
})
