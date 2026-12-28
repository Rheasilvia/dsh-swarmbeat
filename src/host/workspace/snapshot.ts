import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { readErrorCode } from '@host/platform'

export function fileIdentity(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':')
}

function version(stat: BigIntStats | undefined): string {
  if (stat === undefined) return 'absent'
  return [fileIdentity(stat), stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

async function inspect(path: string): Promise<BigIntStats | undefined> {
  try {
    const stat = await lstat(path, { bigint: true })
    if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1n)) {
      throw new Error(`Cannot verify workspace link or special file: ${path}`)
    }
    return stat
  } catch (error) {
    if (readErrorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

async function fingerprint(path: string, stat: BigIntStats): Promise<string> {
  const mode = String(stat.mode & 0o7777n)
  if (stat.isDirectory()) return 'directory:' + mode
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (version(await file.stat({ bigint: true })) !== version(stat)) {
      throw new Error(`Workspace changed while opening ${path}`)
    }
    const hash = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk)
    return `file:${mode}:${hash.digest('hex')}`
  } finally {
    await file.close()
  }
}

export class Snapshot {
  readonly #observed = new Map<string, string>()

  async #observe(path: string): Promise<BigIntStats | undefined> {
    const stat = await inspect(path)
    const stamp = version(stat)
    const previous = this.#observed.get(path)
    if (previous !== undefined && stamp !== previous) {
      throw new Error(`Workspace changed during handoff: ${path}`)
    }
    this.#observed.set(path, stamp)
    return stat
  }

  async verify(): Promise<void> {
    for (const path of [...this.#observed.keys()].reverse()) await this.#observe(path)
  }

  async tree(root: string, skipGitLink = false): Promise<Map<string, string>> {
    const entries = new Map<string, string>()
    const pending = ['']
    while (pending.length > 0) {
      const relative = pending.pop()!
      const path = join(root, relative)
      const stat = await this.#observe(path)
      if (!stat || (!relative && !stat.isDirectory())) {
        throw new Error(`Workspace path missing: ${path}`)
      }
      if (relative) entries.set(relative, await fingerprint(path, stat))
      if (!stat.isDirectory()) continue
      const names = await readdir(path, { encoding: 'buffer' })
      for (const name of names.sort((a, b) => a.compare(b))) {
        const decoded = name.toString()
        if (!name.equals(Buffer.from(decoded))) throw new Error(`Invalid filename in ${path}`)
        if (skipGitLink && !relative && decoded === '.git') continue
        pending.push(join(relative, decoded))
      }
    }
    return entries
  }

  async destination(root: string, relative: string): Promise<string | undefined> {
    let current = root
    for (const segment of relative.split(sep)) {
      current = join(current, segment)
      const stat = await this.#observe(current)
      if (!stat) return undefined
      if (current === join(root, relative)) return fingerprint(current, stat)
      if (!stat.isDirectory()) return undefined
    }
    throw new Error(`Invalid workspace path: ${relative}`)
  }
}
