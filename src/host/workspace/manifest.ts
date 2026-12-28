import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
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

async function identity(root: string, baseDir: string, ws: WorkspaceDescriptor): Promise<string> {
  const project = await realpath(root)
  const parent = join(baseDir, 'workspaces')
  const git = ws.worktree === true
  if (git && (ws.kind !== 'branch' || !hasWorktreeLink(ws.path))) {
    throw new Error(`Invalid Git workspace link: ${ws.path}`)
  }
  return digest(
    JSON.stringify([
      ws.id,
      ws.kind,
      git,
      ws.source_id,
      ws.forked_from,
      project,
      await directory(project),
      await directory(baseDir),
      await directory(parent),
      await directory(ws.path),
      await realpath(ws.path),
      git ? await new Snapshot().destination(ws.path, '.git') : null,
    ]),
  )
}

function validRelative(path: string): boolean {
  return (
    !isAbsolute(path) &&
    path.split(sep).every((part) => part !== '' && part !== '..' && part !== '.')
  )
}

export async function readManifest(
  root: string,
  baseDir: string,
  workspace: WorkspaceDescriptor,
): Promise<z.infer<typeof Manifest>> {
  const path = await location(baseDir, workspace)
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
      manifest.identity !== (await identity(root, baseDir, workspace)) ||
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
  root: string,
  baseDir: string,
  workspace: WorkspaceDescriptor,
): Promise<void> {
  await readManifest(root, baseDir, workspace)
}

export async function recordWorkspace(
  root: string,
  baseDir: string,
  workspace: WorkspaceDescriptor,
  source?: WorkspaceDescriptor,
): Promise<WorkspaceDescriptor> {
  const path = await location(baseDir, workspace, true)
  const owner = await identity(root, baseDir, workspace)
  const snapshot = new Snapshot()
  let entries: [string, string][] | null = null
  if (source !== undefined) {
    if (source.id || source.baseline_id) {
      entries = (await readManifest(root, baseDir, source)).entries
    }
  } else if (workspace.worktree !== true) {
    entries = [...(await snapshot.tree(workspace.path))]
  }
  await snapshot.verify()
  if ((await identity(root, baseDir, workspace)) !== owner)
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
