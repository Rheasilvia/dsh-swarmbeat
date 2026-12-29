import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import type * as FileSystem from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { assessHandoff, WorkspaceManager } from '@host/workspace'

const overlay = vi.hoisted(() => ({
  root: '',
  changed: '',
  follows: false,
  readable: true,
  closed: vi.fn(),
}))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FileSystem>()
  return {
    ...fs,
    statfs: async (path: string) =>
      path === overlay.root ? { type: 0x794c7630 } : fs.statfs(path),
    lstat: async (path: string, options?: { bigint?: boolean }) => {
      if (!options?.bigint) return fs.lstat(path, options)
      const stat = await fs.lstat(path, { bigint: true })
      if (path === overlay.changed) stat.birthtimeNs += 1n
      return stat
    },
    open: async (...args: Parameters<typeof fs.open>) => {
      if (args[0] !== overlay.root) return fs.open(...args)
      if (!overlay.readable) throw new Error('Cannot pin project')
      const bound = await fs.lstat(overlay.root, { bigint: true })
      return {
        stat: async () => ({
          ...bound,
          birthtimeNs: bound.birthtimeNs + (overlay.follows ? 1n : 0n),
        }),
        close: overlay.closed,
      }
    },
  }
})

async function setup(readable = true) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'swarm-project-')))
  const root = join(dir, 'repo')
  const baseDir = join(dir, 'board')
  mkdirSync(root)
  overlay.root = root
  overlay.readable = readable
  overlay.closed.mockClear()
  const manager = new WorkspaceManager({ root, baseDir })
  onTestFinished(() => {
    manager.project.close()
    overlay.root = ''
    overlay.changed = ''
    overlay.follows = false
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(join(root, 'input'), 'original')
  const share = await manager.create({ memberName: 'verifier', kind: 'share', paths: ['.'] })
  const fork = () => manager.fork(share, { memberName: 'next' })
  return { manager, root, baseDir, share, fork }
}

it('keeps a share usable across a verified OverlayFS copy-up without rewriting its baseline', async () => {
  const { manager, root, baseDir, share, fork } = await setup()
  const manifest = join(baseDir, 'manifests', share.id + '.json')
  const before = readFileSync(manifest)
  writeFileSync(join(root, 'verdict.json'), '{}')
  overlay.changed = root
  overlay.follows = true
  await expect(fork()).resolves.toMatchObject({ source_id: share.id })
  expect(readFileSync(manifest)).toEqual(before)
  expect(existsSync(join(share.path, 'verdict.json'))).toBe(false)
  const recheck = await assessHandoff(manager, share)
  await recheck()
  renameSync(root, root + '-old')
  mkdirSync(root)
  await expect(recheck()).rejects.toThrow(/ownership/i)
  await expect(fork()).rejects.toThrow(/ownership/i)
  expect(readFileSync(join(share.path, 'input'), 'utf8')).toBe('original')
  manager.project.close()
  manager.project.close()
  await Promise.resolve()
  expect(overlay.closed).toHaveBeenCalledTimes(1)
})

it('requires live proof for a prior stamp and records the current stamp on new shares', async () => {
  const { manager, root, baseDir, share } = await setup()
  overlay.changed = root
  overlay.follows = true
  const next = await manager.create({ memberName: 'second', kind: 'share', paths: ['.'] })
  manager.project.close()
  const reopened = new WorkspaceManager({ root, baseDir })
  onTestFinished(() => reopened.project.close())
  await expect(reopened.fork(share, { memberName: 'stale' })).rejects.toThrow(/ownership/i)
  await expect(reopened.fork(next, { memberName: 'valid' })).resolves.toMatchObject({
    source_id: next.id,
  })
})

it.each(['project', 'private root', 'unavailable handle'])(
  'rejects an unproven birth time change with unchanged device and inode (%s)',
  async (target) => {
    const { root, share, fork } = await setup(target !== 'unavailable handle')
    overlay.changed = target === 'private root' ? share.path : root
    await expect(fork()).rejects.toThrow(/ownership/i)
    expect(readFileSync(join(share.path, 'input'), 'utf8')).toBe('original')
  },
)

async function handoff() {
  const { manager, root, share, fork, baseDir } = await setup()
  const copy = join(share.path, 'input')
  const destination = join(root, 'input')
  const assess = () => assessHandoff(manager, share)
  const verify = async () => {
    const recheck = await assess()
    await expect(recheck()).resolves.toBeUndefined()
  }
  return { manager, root, baseDir, share, fork, copy, destination, assess, verify }
}

it('blocks a deletion-only handoff until the destination is also absent', async () => {
  const { copy, destination, assess, verify } = await handoff()
  rmSync(copy)
  await expect(assess()).rejects.toThrow(/Unmerged changes in 1 path.*input/)
  expect(readFileSync(destination, 'utf8')).toBe('original')
  rmSync(destination)
  await verify()
})

it('ignores project edits when the private input matches its baseline', async () => {
  const { destination, verify } = await handoff()
  writeFileSync(destination, 'new project content')
  await verify()
  expect(readFileSync(destination, 'utf8')).toBe('new project content')
})

it('retains the original handoff baseline for outstanding fork edits after restart', async () => {
  const { manager, root, baseDir, share, fork, copy, destination } = await handoff()
  writeFileSync(copy, 'pending')
  const child = (await fork())!
  expect(child.path).not.toBe(share.path)
  manager.project.close()
  const reopened = new WorkspaceManager({ root, baseDir })
  onTestFinished(() => reopened.project.close())
  await expect(assessHandoff(reopened, share)).rejects.toThrow(/Unmerged changes.*input/)
  await expect(assessHandoff(reopened, child)).rejects.toThrow(/Unmerged changes.*input/)
  writeFileSync(destination, 'pending')
  const recheck = await assessHandoff(reopened, child)
  await expect(recheck()).resolves.toBeUndefined()
})

it('requires matching file modes even when the bytes are unchanged', async () => {
  const { copy, destination, assess, verify } = await handoff()
  chmodSync(copy, 0o444)
  await expect(assess()).rejects.toThrow(/Unmerged changes in 1 path.*input/)
  chmodSync(destination, 0o444)
  await verify()
})

it('requires the destination directory when a private file becomes an empty directory', async () => {
  const { copy, destination, assess, verify } = await handoff()
  rmSync(copy)
  mkdirSync(copy)
  await expect(assess()).rejects.toThrow(/Unmerged changes in 1 path.*input/)
  rmSync(destination)
  mkdirSync(destination)
  await verify()
})

it('requires a new child even when its destination directory already matches', async () => {
  const { copy, destination, assess, verify } = await handoff()
  for (const path of [copy, destination]) {
    rmSync(path)
    mkdirSync(path)
  }
  writeFileSync(join(copy, 'result'), 'new')
  await expect(assess()).rejects.toThrow(/Unmerged changes in 1 path.*result/)
  writeFileSync(join(destination, 'result'), 'new')
  await verify()
})

it.each(['copy', 'destination'] as const)('rejects a %s edit after handoff proof', async (side) => {
  const current = await handoff()
  writeFileSync(current.copy, 'merged')
  writeFileSync(current.destination, 'merged')
  const recheck = await current.assess()
  writeFileSync(current[side], 'later change')
  await expect(recheck()).rejects.toThrow(/Workspace changed during handoff.*input/)
})
