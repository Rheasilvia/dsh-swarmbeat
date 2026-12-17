import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canonicalizePath,
  isPathWithin,
  isSamePath,
  pathBasename,
  readErrorCode,
  removeTree,
  writeJsonAtomic,
} from '@host/platform'

const createdDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-platform-'))
  createdDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of createdDirs.splice(0, createdDirs.length)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('@host/platform paths', () => {
  it('canonicalizes existing symlinked paths and falls back to input spelling when missing', () => {
    const dir = makeTempDir()
    const realTarget = join(dir, 'real-target')
    const symlinkTarget = join(dir, 'symlink-target')
    mkdirSync(realTarget)
    symlinkSync(realTarget, symlinkTarget)

    expect(canonicalizePath(symlinkTarget)).toBe(realpathSync.native(realTarget))

    const missingPath = join(dir, 'does-not-exist', 'nested')
    expect(canonicalizePath(missingPath)).toBe(missingPath)

    expect(
      canonicalizePath('C:\\Users\\alice\\link', {
        realpathNative: () => 'C:\\Users\\alice\\physical',
      }),
    ).toBe('C:\\Users\\alice\\physical')

    expect(
      canonicalizePath('C:\\Users\\alice\\missing', {
        realpathNative: () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        },
      }),
    ).toBe('C:\\Users\\alice\\missing')
  })

  it('extracts basenames across POSIX, Windows backslashes, trailing separators, and drive roots', () => {
    expect(pathBasename('/tmp/work/swarm', { platform: 'linux' })).toBe('swarm')
    expect(pathBasename('/tmp/work/swarm///', { platform: 'linux' })).toBe('swarm')
    expect(pathBasename('/', { platform: 'linux' })).toBe('')
    expect(pathBasename('///', { platform: 'linux' })).toBe('')
    expect(pathBasename('', { platform: 'linux' })).toBe('')

    expect(pathBasename('C:\\Users\\alice\\swarm', { platform: 'win32' })).toBe('swarm')
    expect(pathBasename('C:\\Users\\alice\\swarm\\\\', { platform: 'win32' })).toBe('swarm')
    expect(pathBasename('C:/Users/alice/swarm/', { platform: 'win32' })).toBe('swarm')
    expect(pathBasename('C:\\', { platform: 'win32' })).toBe('')
    expect(pathBasename('C:/', { platform: 'win32' })).toBe('')
    expect(pathBasename('C:', { platform: 'win32' })).toBe('')
    expect(pathBasename('\\\\server\\share\\', { platform: 'win32' })).toBe('share')
    expect(pathBasename('\\\\server\\share\\dir\\', { platform: 'win32' })).toBe('dir')
    expect(pathBasename('', { platform: 'win32' })).toBe('')
  })

  it('compares paths after canonicalization with platform case sensitivity and trailing separator normalization', () => {
    const dir = makeTempDir()
    const realTarget = join(dir, 'real-dir')
    const symlinkTarget = join(dir, 'link-dir')
    mkdirSync(realTarget)
    symlinkSync(realTarget, symlinkTarget)

    expect(isSamePath(symlinkTarget, `${realTarget}/`)).toBe(true)

    expect(isSamePath('/Users/Alice/Repo/', '/users/alice/repo', { platform: 'darwin' })).toBe(true)
    expect(
      isSamePath('C:\\Users\\Alice\\Repo\\', 'c:/users/alice/repo', { platform: 'win32' }),
    ).toBe(true)
    expect(isSamePath('C:\\', 'c:/', { platform: 'win32' })).toBe(true)
    expect(isSamePath('/Users/Alice/Repo', '/users/alice/repo', { platform: 'linux' })).toBe(false)
    expect(isSamePath('/tmp/a/', '/tmp/a', { platform: 'linux' })).toBe(true)
    expect(isSamePath('C:\\Repo', 'D:\\Repo', { platform: 'win32' })).toBe(false)
    expect(isSamePath('', '', { platform: 'linux' })).toBe(false)
  })

  it('checks strict path containment with canonicalization, platform casing, and Windows drive roots', () => {
    const dir = makeTempDir()
    const realParent = join(dir, 'real-parent')
    const symlinkParent = join(dir, 'link-parent')
    const realChild = join(realParent, 'child')
    mkdirSync(realChild, { recursive: true })
    symlinkSync(realParent, symlinkParent)

    expect(isPathWithin(symlinkParent, realChild)).toBe(true)
    expect(isPathWithin(symlinkParent, realParent)).toBe(false)

    expect(isPathWithin('/tmp/parent/', '/tmp/parent/child', { platform: 'linux' })).toBe(true)
    expect(isPathWithin('/tmp/parent', '/tmp/parent', { platform: 'linux' })).toBe(false)
    expect(isPathWithin('/tmp/parent', '/tmp/parent-other', { platform: 'linux' })).toBe(false)
    expect(isPathWithin('/tmp/parent', '/tmp/other', { platform: 'linux' })).toBe(false)

    expect(isPathWithin('/Users/Alice/Repo', '/users/alice/repo/sub', { platform: 'darwin' })).toBe(
      true,
    )
    expect(isPathWithin('/Users/Alice/Repo', '/users/alice/repo', { platform: 'darwin' })).toBe(
      false,
    )
    expect(isPathWithin('/Users/Alice/Repo', '/users/alice/repo/sub', { platform: 'linux' })).toBe(
      false,
    )

    expect(
      isPathWithin('C:\\Users\\Alice\\Repo\\', 'c:/users/alice/repo/sub', { platform: 'win32' }),
    ).toBe(true)
    expect(isPathWithin('C:\\', 'C:\\Users', { platform: 'win32' })).toBe(true)
    expect(isPathWithin('C:\\Repo', 'D:\\Repo\\sub', { platform: 'win32' })).toBe(false)
    expect(isPathWithin('C:\\Repo', 'C:\\Repo2\\sub', { platform: 'win32' })).toBe(false)
    expect(isPathWithin('\\\\server\\share', '\\\\server\\share\\sub', { platform: 'win32' })).toBe(
      true,
    )
    expect(isPathWithin('\\\\server\\share', '\\\\other\\share\\sub', { platform: 'win32' })).toBe(
      false,
    )
    expect(isPathWithin('', '/tmp/a', { platform: 'linux' })).toBe(false)
    expect(isPathWithin('/tmp/a', 'relative/child', { platform: 'linux' })).toBe(false)
  })
})

describe('@host/platform fs', () => {
  it('writes JSON atomically, creates missing parent directories, and leaves no temp files', () => {
    const dir = makeTempDir()
    const target = join(dir, 'nested', 'state', 'board.json')

    writeJsonAtomic(target, { count: 2, ok: true })

    expect(readFileSync(target, 'utf8')).toBe('{\n  "count": 2,\n  "ok": true\n}\n')
    expect(readdirSync(join(dir, 'nested', 'state'))).toEqual(['board.json'])
  })

  it('stages unique sibling temp filenames with pid and UUID within the same millisecond', () => {
    const dir = makeTempDir()
    const target = join(dir, 'runtime.json')
    const stagedPaths: string[] = []
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)

    try {
      for (let index = 0; index < 3; index += 1) {
        writeJsonAtomic(
          target,
          { index },
          {
            pid: 4242,
            writeFileSync: (tempPath, data, encoding) => {
              stagedPaths.push(tempPath)
              writeFileSync(tempPath, data, encoding)
            },
          },
        )
      }
    } finally {
      nowSpy.mockRestore()
    }

    expect(stagedPaths).toHaveLength(3)
    expect(new Set(stagedPaths).size).toBe(3)
    for (const stagedPath of stagedPaths) {
      expect(stagedPath).toMatch(
        new RegExp(
          `^${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.4242\\.[0-9a-f-]{36}\\.tmp$`,
        ),
      )
      expect(existsSync(stagedPath)).toBe(false)
    }
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ index: 2 })
  })

  it('retries transient win32 lock errors on rename without unlinking destination first', () => {
    const dir = makeTempDir()
    const target = join(dir, 'members.json')
    writeFileSync(target, '{"initial":true}\n', 'utf8')

    const lockCodes = ['EPERM', 'EACCES', 'EBUSY', 'EBUSY'] as const
    const sleepCalls: number[] = []
    let renameAttempts = 0
    let unlinkCalledOnDestination = false

    writeJsonAtomic(
      target,
      { updated: true },
      {
        platform: 'win32',
        sleep: (ms) => {
          sleepCalls.push(ms)
        },
        unlinkSync: (path) => {
          if (path === target) {
            unlinkCalledOnDestination = true
          }
          rmSync(path, { force: true })
        },
        renameSync: (fromPath, toPath) => {
          const code = lockCodes[renameAttempts]
          renameAttempts += 1
          if (code !== undefined) {
            expect(readFileSync(toPath, 'utf8')).toBe('{"initial":true}\n')
            throw Object.assign(new Error(`${code}: locked`), { code })
          }
          writeFileSync(toPath, readFileSync(fromPath, 'utf8'), 'utf8')
          rmSync(fromPath, { force: true })
        },
      },
    )

    expect(renameAttempts).toBe(5)
    expect(sleepCalls).toEqual([10, 20, 40, 80])
    expect(unlinkCalledOnDestination).toBe(false)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ updated: true })

    let defaultSleepAttempts = 0
    writeJsonAtomic(
      target,
      { defaultSleep: true },
      {
        platform: 'win32',
        renameSync: (fromPath, toPath) => {
          defaultSleepAttempts += 1
          if (defaultSleepAttempts === 1) {
            throw Object.assign(new Error('EBUSY: transient'), { code: 'EBUSY' })
          }
          writeFileSync(toPath, readFileSync(fromPath, 'utf8'), 'utf8')
          rmSync(fromPath, { force: true })
        },
      },
    )
    expect(defaultSleepAttempts).toBe(2)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ defaultSleep: true })
  })

  it('exhausts bounded win32 lock retries, cleans up temp file, and preserves original error', () => {
    const dir = makeTempDir()
    const target = join(dir, 'view.json')
    const sleepCalls: number[] = []
    let renameAttempts = 0
    const terminalError = Object.assign(new Error('EBUSY: still locked'), { code: 'EBUSY' })

    expect(() =>
      writeJsonAtomic(
        target,
        { view: 1 },
        {
          platform: 'win32',
          sleep: (ms) => {
            sleepCalls.push(ms)
          },
          renameSync: () => {
            renameAttempts += 1
            throw terminalError
          },
        },
      ),
    ).toThrow(terminalError)

    expect(renameAttempts).toBe(5)
    expect(sleepCalls).toEqual([10, 20, 40, 80])
    expect(readdirSync(dir)).toEqual([])
  })

  it('does not retry lock errors on POSIX or non-lock errors on win32, and preserves original error if cleanup fails', () => {
    const dir = makeTempDir()
    const target = join(dir, 'state.json')
    const sleepCalls: number[] = []
    let posixAttempts = 0
    const posixLockError = Object.assign(new Error('EPERM: denied'), { code: 'EPERM' })

    expect(() =>
      writeJsonAtomic(
        target,
        { ok: false },
        {
          platform: 'linux',
          sleep: (ms) => {
            sleepCalls.push(ms)
          },
          renameSync: () => {
            posixAttempts += 1
            throw posixLockError
          },
        },
      ),
    ).toThrow(posixLockError)
    expect(posixAttempts).toBe(1)
    expect(sleepCalls).toEqual([])
    expect(readdirSync(dir)).toEqual([])

    const writeError = new Error('ENOSPC: disk full')
    let cleanupAttempted = false
    expect(() =>
      writeJsonAtomic(
        target,
        { ok: false },
        {
          platform: 'win32',
          writeFileSync: () => {
            throw writeError
          },
          unlinkSync: () => {
            cleanupAttempted = true
            throw new Error('ENOENT: temp missing')
          },
        },
      ),
    ).toThrow(writeError)
    expect(cleanupAttempted).toBe(true)

    let winNonLockAttempts = 0
    const enoentError = Object.assign(new Error('ENOENT: missing'), { code: 'ENOENT' })
    expect(() =>
      writeJsonAtomic(
        target,
        { ok: false },
        {
          platform: 'win32',
          sleep: (ms) => {
            sleepCalls.push(ms)
          },
          renameSync: () => {
            winNonLockAttempts += 1
            throw enoentError
          },
        },
      ),
    ).toThrow(enoentError)
    expect(winNonLockAttempts).toBe(1)
    expect(sleepCalls).toEqual([])
  })

  it('removes directory trees recursively with bounded retry options and ignores missing paths', () => {
    const dir = makeTempDir()
    const nested = join(dir, 'tree', 'sub')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, 'data.txt'), 'hello', 'utf8')

    removeTree(join(dir, 'tree'))
    expect(existsSync(join(dir, 'tree'))).toBe(false)

    expect(() => removeTree(join(dir, 'never-existed'))).not.toThrow()

    const rmCalls: Array<{
      readonly targetPath: string
      readonly options: {
        readonly recursive: boolean
        readonly force: boolean
        readonly maxRetries: number
        readonly retryDelay: number
      }
    }> = []

    removeTree('/tmp/example-tree', {
      rmSync: (targetPath, options) => {
        rmCalls.push({ targetPath, options })
      },
    })
    expect(rmCalls).toHaveLength(1)
    expect(rmCalls[0]?.targetPath).toBe('/tmp/example-tree')
    expect(rmCalls[0]?.options.recursive).toBe(true)
    expect(rmCalls[0]?.options.force).toBe(true)
    expect(rmCalls[0]?.options.maxRetries).toBeGreaterThan(0)
    expect(rmCalls[0]?.options.retryDelay).toBeGreaterThan(0)

    removeTree('/tmp/custom-tree', {
      maxRetries: 2,
      retryDelay: 15,
      rmSync: (targetPath, options) => {
        rmCalls.push({ targetPath, options })
      },
    })
    expect(rmCalls[1]).toEqual({
      targetPath: '/tmp/custom-tree',
      options: {
        recursive: true,
        force: true,
        maxRetries: 2,
        retryDelay: 15,
      },
    })
  })

  it('extracts string error codes safely via readErrorCode', () => {
    expect(readErrorCode(Object.assign(new Error('missing'), { code: 'ENOENT' }))).toBe('ENOENT')
    expect(readErrorCode({ code: 42 })).toBeUndefined()
    expect(readErrorCode(null)).toBeUndefined()
    expect(readErrorCode('ENOENT')).toBeUndefined()
  })
})
