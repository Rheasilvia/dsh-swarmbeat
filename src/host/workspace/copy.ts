import { constants, type BigIntStats } from 'node:fs'
import { chmod, lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { parseRelativePathSegments } from '@shared'
import { fileIdentity } from './snapshot.ts'

interface InputTree {
  selected: boolean
  readonly children: Map<string, InputTree>
}

interface CopyOptions {
  readonly paths: readonly string[] | undefined
  readonly baseDir: string
  readonly platform: NodeJS.Platform
  readonly worktree: boolean
}

const excludedNames = new Set(
  '.git .hg .svn .bzr node_modules .pnpm-store .venv venv __pycache__ .swarm-data .agy-swarm agy-swarm .swarmbeat .dsh .dsh-dev .ssh .aws .gnupg .kube .netrc .npmrc .pypirc .git-credentials .docker .gcloud .npm .yarn .bundle .gradle .m2 .azure .terraform .cache vendor'.split(
    ' ',
  ),
)
const sensitiveName =
  /^(?:\.env(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa)|credentials(?:\.json)?|.*\.(?:pem|key|p12|pfx))$/iu

function selectInputs(paths: readonly string[] | undefined): InputTree {
  const root: InputTree = { selected: paths === undefined, children: new Map() }
  for (const path of paths ?? []) {
    if (path === '.') {
      root.selected = true
      continue
    }
    let node = root
    let parts: readonly string[]
    try {
      if (path !== path.trim()) throw new Error('unexpected surrounding whitespace')
      parts = parseRelativePathSegments(path)
    } catch (cause) {
      throw new Error(`share paths must be safe relative inputs: ${JSON.stringify(path)}`, {
        cause,
      })
    }
    for (const part of parts) {
      const child: InputTree = node.children.get(part) ?? { selected: false, children: new Map() }
      node.children.set(part, child)
      node = child
    }
    node.selected = true
  }
  return root
}

function stamp(stat: BigIntStats): string {
  return [fileIdentity(stat), stat.size, stat.mode, stat.ctimeNs, stat.mtimeNs].join(':')
}

async function copyFile(from: string, to: string, expected: string): Promise<void> {
  const input = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (stamp(await input.stat({ bigint: true })) !== expected)
      throw new Error(`input changed while opening: ${from}`)
    const output = await open(to, 'wx', 0o600)
    try {
      await output.writeFile(input.createReadStream({ autoClose: false }))
    } finally {
      await output.close()
    }
  } finally {
    await input.close()
  }
}

async function filenames(path: string): Promise<string[]> {
  return (await readdir(path, { encoding: 'buffer' })).map((bytes) => {
    const name = bytes.toString()
    if (!Buffer.from(name).equals(bytes)) throw new Error(`invalid filename in ${path}`)
    return name
  })
}

function summarize(entries: readonly string[]): string {
  const sample: string[] = []
  let remaining = 900
  for (const entry of entries) {
    remaining -= JSON.stringify(entry).length + 1
    if (remaining < 0) break
    sample.push(entry)
  }
  const omitted = entries.length - sample.length
  return JSON.stringify(sample) + (omitted ? ` and ${String(omitted)} more` : '')
}

export async function copyWorkspaceTree(
  from: string,
  to: string,
  options: CopyOptions,
): Promise<string | undefined> {
  const root = await realpath(from)
  const insensitive = options.platform === 'win32' || options.platform === 'darwin'
  const normalize = (value: string) => (insensitive ? value.toLowerCase() : value)
  const base = normalize(await realpath(options.baseDir))
  const scoped = options.paths !== undefined
  const observed = new Map<string, string>()
  const exclusions: string[] = []
  const visit = async (
    relative: string,
    node: InputTree | undefined,
    all: boolean,
  ): Promise<void> => {
    const src = join(root, relative)
    const dst = join(to, relative)
    const info = await lstat(src, { bigint: true })
    if (!info.isDirectory() && (!info.isFile() || info.nlink !== 1n || info.mode & 0o6000n)) {
      throw new Error(`unsupported workspace link, special file or unsafe mode: ${src}`)
    }
    if (normalize(await realpath(src)) !== normalize(src))
      throw new Error(`workspace path redirected: ${src}`)
    const expected = stamp(info)
    observed.set(src, expected)
    if (info.isDirectory()) {
      if (relative) await mkdir(dst, { mode: 0o700 })
      const recursive = all || node?.selected === true
      const required = node?.children ?? new Map<string, InputTree>()
      const names = recursive ? await filenames(src) : [...required.keys()]
      if (recursive) {
        for (const name of required.keys()) {
          if (!names.includes(name))
            throw new Error(`required input is missing: ${join(src, name)}`)
        }
      }
      for (const name of names) {
        if (!relative && options.worktree && name === '.git') continue
        const child = join(relative, name)
        if (
          scoped &&
          (excludedNames.has(normalize(name)) ||
            sensitiveName.test(name) ||
            normalize(child).endsWith(join('.config', 'gcloud')) ||
            normalize(join(root, child)) === base)
        ) {
          if (required.has(name)) throw new Error(`required input is excluded: ${child}`)
          exclusions.push(child)
          continue
        }
        await visit(child, required.get(name), recursive)
      }
    } else {
      if (node?.children.size) throw new Error(`expected a directory: ${src}`)
      await copyFile(src, dst, expected)
    }
    if (relative) await chmod(dst, Number(info.mode & 0o7777n))
  }
  if (scoped && normalize(root) === base)
    throw new Error('project root cannot be the board data directory')
  await visit('', selectInputs(options.paths), false)
  for (const [file, version] of observed) {
    if (stamp(await lstat(file, { bigint: true })) !== version)
      throw new Error(`workspace input changed during copy: ${file}`)
  }
  const notes: string[] = []
  if (options.paths && !options.paths.includes('.'))
    notes.push(`Only selected inputs were copied: ${summarize(options.paths)}.`)
  if (exclusions.length)
    notes.push(
      `Excluded ${String(exclusions.length)} input(s) from this copy: ${summarize(exclusions)}.`,
    )
  return notes.length ? [...notes, 'Coverage is incomplete.'].join(' ') : undefined
}
