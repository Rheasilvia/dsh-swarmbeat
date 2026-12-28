import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, statfs } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import type { WorkspaceDescriptor } from '@shared'
import { readErrorCode } from '@host/platform'
import { hasWorktreeLink } from './git.ts'
import { fileIdentity, Snapshot } from './snapshot.ts'

const Manifest = z.object({
  version: z.literal(1),
  identity: z.string(),
  entries: z.array(z.tuple([z.string(), z.string()])).nullable(),
})

function digest(bytes: string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export async function workspaceFingerprint(path: string, skipGitLink = false): Promise<string> {
  const snapshot = new Snapshot()
  const entries = await snapshot.tree(path, skipGitLink)
  await snapshot.verify()
  return digest(JSON.stringify([...entries]))
}

async function directory(path: string): Promise<string> {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isDirectory()) throw new Error(`Invalid workspace directory: ${path}`)
  return fileIdentity(stat)
}

const OVERLAYFS_SUPER_MAGIC = 0x794c7630

async function pinProject(path: string) {
  if ((await statfs(path)).type !== OVERLAYFS_SUPER_MAGIC) return
  const file = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    return { file, original: await file.stat({ bigint: true }) }
  } catch (error) {
    await file.close()
    throw error
  }
}

export class ProjectDirectory {
  #pin?: ReturnType<typeof pinProject>

  async identities(path: string): Promise<readonly [string, ...string[]]> {
    const pin = await (this.#pin ??= pinProject(path).catch(() => undefined))
    const current = await directory(path)
    if (pin && fileIdentity(pin.original) !== current) {
      const held = await pin.file.stat({ bigint: true })
      if (
        held.dev === pin.original.dev &&
        held.ino === pin.original.ino &&
        fileIdentity(held) === current
      )
        return [current, fileIdentity(pin.original)]
    }
    return [current]
  }

  close(): void {
    void this.#pin?.then((pin) => pin?.file.close()).catch(() => undefined)
    this.#pin = Promise.resolve(undefined)
  }
}

export interface WorkspaceLocation {
  readonly root: string
  readonly baseDir: string
  readonly project: ProjectDirectory
}

async function location(
  baseDir: string,
  workspace: WorkspaceDescriptor,
  create = false,
): Promise<string> {
  const id = z.uuid().safeParse(workspace.id)
  if (
    !id.success ||
    !workspace.owned ||
    workspace.kind === 'inherit' ||
    workspace.path !== resolve(baseDir, 'workspaces', id.data)
  ) {
    throw new Error('Cannot prove private workspace ownership or baseline')
  }
  const folder = join(baseDir, 'manifests')
  if (create) {
    try {
      await mkdir(folder, { mode: 0o700 })
    } catch (error) {
      if (readErrorCode(error) !== 'EEXIST') throw error
    }
  }
  await directory(folder)
  return join(folder, id.data + '.json')
}

async function identities(scope: WorkspaceLocation, ws: WorkspaceDescriptor) {
  const { root, baseDir } = scope
  const project = await realpath(root)
  const parent = join(baseDir, 'workspaces')
  const git = ws.worktree === true
  if (git && (ws.kind !== 'branch' || !hasWorktreeLink(ws.path))) {
    throw new Error(`Invalid Git workspace link: ${ws.path}`)
  }
  const projects = await scope.project.identities(project)
  const roots = [
    await directory(baseDir),
    await directory(parent),
    await directory(ws.path),
    await realpath(ws.path),
    git ? await new Snapshot().destination(ws.path, '.git') : null,
  ]
  return projects.map((id) =>
    digest(
      JSON.stringify([ws.id, ws.kind, git, ws.source_id, ws.forked_from, project, id, ...roots]),
    ),
  )
}

function validRelative(path: string): boolean {
  return (
    !isAbsolute(path) &&
    path.split(sep).every((part) => part !== '' && part !== '..' && part !== '.')
  )
}

export async function readManifest(
  scope: WorkspaceLocation,
  workspace: WorkspaceDescriptor,
): Promise<z.infer<typeof Manifest>> {
  const path = await location(scope.baseDir, workspace)
  const expected = await lstat(path, { bigint: true })
  if (!expected.isFile() || expected.nlink !== 1n) throw new Error('Invalid workspace manifest')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat({ bigint: true })
    if (fileIdentity(stat) !== fileIdentity(expected))
      throw new Error('Workspace manifest changed while opening')
    const bytes = await file.readFile('utf8')
    if (digest(bytes) !== workspace.baseline_id)
      throw new Error('Workspace baseline does not match')
    const manifest = Manifest.parse(JSON.parse(bytes) as unknown)
    if (
      !(await identities(scope, workspace)).includes(manifest.identity) ||
      manifest.entries?.some(([relative]) => !validRelative(relative))
    ) {
      throw new Error('Workspace ownership or baseline has changed')
    }
    return manifest
  } finally {
    await file.close()
  }
}

export async function assertWorkspaceOwnership(
  scope: WorkspaceLocation,
  workspace: WorkspaceDescriptor,
): Promise<void> {
  await readManifest(scope, workspace)
}

export async function recordWorkspace(
  scope: WorkspaceLocation,
  workspace: WorkspaceDescriptor,
  source?: WorkspaceDescriptor,
): Promise<WorkspaceDescriptor> {
  const path = await location(scope.baseDir, workspace, true)
  const [owner] = await identities(scope, workspace)
  const snapshot = new Snapshot()
  let entries: [string, string][] | null = null
  if (source !== undefined) {
    if (source.id || source.baseline_id) {
      entries = (await readManifest(scope, source)).entries
    }
  } else if (workspace.worktree !== true) {
    entries = [...(await snapshot.tree(workspace.path))]
  }
  await snapshot.verify()
  if ((await identities(scope, workspace))[0] !== owner)
    throw new Error('Workspace changed during registration')
  const bytes = JSON.stringify({ version: 1, identity: owner, entries }) + '\n'
  const file = await open(path, 'wx', 0o400)
  try {
    await file.writeFile(bytes)
    await file.sync()
  } finally {
    await file.close()
  }
  return { ...workspace, baseline_id: digest(bytes) }
}
