import {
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
