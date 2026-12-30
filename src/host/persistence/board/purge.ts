import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { memberWorkspacesOf, type WorkspaceDescriptor } from '@shared'
import { removeTreeAsync } from '@host/platform'
import { isPlainObject, nowIso } from '../core/files.ts'
import type { BoardFormatPolicy } from './format.ts'
import { loadValidatedBoardMetadata } from './reader.ts'

export interface BoardPurgeInspection {
  readonly exists: boolean
  readonly workspaceRoot?: string
  readonly workspaces: readonly WorkspaceDescriptor[]
}

export interface RemainingWorkspaceEntry {
  readonly name: string
  readonly path: string
}

export interface BoardPurgeResult {
  readonly removedBoardDir: boolean
  readonly remainingWorkspaces: readonly RemainingWorkspaceEntry[]
}

function isOwnedPrivateDescriptor(raw: unknown): raw is WorkspaceDescriptor {
  if (!isPlainObject(raw)) return false
  return (
    raw['owned'] === true &&
    typeof raw['path'] === 'string' &&
    raw['path'].length > 0 &&
    (raw['kind'] === 'branch' || raw['kind'] === 'share')
  )
}

function collectFallbackRuntimeWorkspaces(dir: string): {
  readonly workspaceRoot?: string
  readonly workspaces: readonly WorkspaceDescriptor[]
} {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8'))
    if (!isPlainObject(raw)) return { workspaces: [] }
    const rawRoot = raw['workspace_root']
    const workspaceRoot = typeof rawRoot === 'string' && rawRoot.length > 0 ? rawRoot : undefined
    const workspaces: WorkspaceDescriptor[] = []
    const members = raw['members']
    if (isPlainObject(members)) {
      for (const member of Object.values(members)) {
        if (!isPlainObject(member)) continue
        const extra: readonly unknown[] = Array.isArray(member['workspaces'])
          ? member['workspaces']
          : []
        for (const ws of [member['workspace'], ...extra]) {
          if (isOwnedPrivateDescriptor(ws)) workspaces.push(ws)
        }
      }
    }
    return { ...(workspaceRoot !== undefined ? { workspaceRoot } : {}), workspaces }
  } catch {
    return { workspaces: [] }
  }
}

export function inspectBoardForPurge(
  dir: string,
  swarmId: string,
  policy?: BoardFormatPolicy,
): BoardPurgeInspection {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (stat === undefined) return { exists: false, workspaces: [] }
  if (!stat.isDirectory()) throw new Error(`Refusing to purge non-directory board path: ${dir}`)
  try {
    const meta = loadValidatedBoardMetadata({
      dir,
      membersFile: join(dir, 'members.json'),
      runtimeFile: join(dir, 'runtime.json'),
      swarmId,
      defaultCreatedAt: nowIso(),
      ...(policy !== undefined ? { policy } : {}),
      allowInterruptedJournal: true,
    })
    const workspaceRoot =
      typeof meta.runtime.workspace_root === 'string' && meta.runtime.workspace_root.length > 0
        ? meta.runtime.workspace_root
        : undefined
    const workspaces: WorkspaceDescriptor[] = []
    for (const member of Object.values(meta.runtime.members)) {
      for (const ws of memberWorkspacesOf(member)) {
        if (ws.owned && ws.kind !== 'inherit') workspaces.push(ws)
      }
    }
    return {
      exists: true,
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      workspaces,
    }
  } catch {
    const fallback = collectFallbackRuntimeWorkspaces(dir)
    return {
      exists: true,
      ...(fallback.workspaceRoot !== undefined ? { workspaceRoot: fallback.workspaceRoot } : {}),
      workspaces: fallback.workspaces,
    }
  }
}

async function pruneManifestsDirectory(
  manifestsDir: string,
  preservedNames: ReadonlySet<string>,
): Promise<void> {
  const stat = lstatSync(manifestsDir, { throwIfNoEntry: false })
  if (stat === undefined) return
  if (!stat.isDirectory()) {
    await removeTreeAsync(manifestsDir)
    return
  }
  const entries = readdirSync(manifestsDir)
  let kept = 0
  for (const name of entries) {
    if (name.endsWith('.json') && preservedNames.has(name.slice(0, -5))) {
      kept += 1
      continue
    }
    await removeTreeAsync(join(manifestsDir, name))
  }
  if (kept === 0) await removeTreeAsync(manifestsDir)
}

export async function purgeBoardDirectory(dir: string): Promise<BoardPurgeResult> {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (stat === undefined) return { removedBoardDir: false, remainingWorkspaces: [] }
  if (!stat.isDirectory()) throw new Error(`Refusing to purge non-directory board path: ${dir}`)

  const workspacesDir = join(dir, 'workspaces')
  const wsStat = lstatSync(workspacesDir, { throwIfNoEntry: false })
  let remainingWorkspaces: RemainingWorkspaceEntry[] = []
  let keepWorkspacesDir = false

  if (wsStat !== undefined) {
    if (!wsStat.isDirectory()) {
      keepWorkspacesDir = true
      remainingWorkspaces = [{ name: 'workspaces', path: workspacesDir }]
    } else {
      const names = readdirSync(workspacesDir)
      if (names.length > 0) {
        keepWorkspacesDir = true
        remainingWorkspaces = names.map((name) => ({ name, path: join(workspacesDir, name) }))
      }
    }
  }

  if (!keepWorkspacesDir) {
    await removeTreeAsync(dir)
    return { removedBoardDir: true, remainingWorkspaces: [] }
  }

  const preservedNames = new Set(remainingWorkspaces.map((entry) => entry.name))
  for (const entryName of readdirSync(dir)) {
    if (entryName === 'workspaces') continue
    const target = join(dir, entryName)
    if (entryName === 'manifests') {
      await pruneManifestsDirectory(target, preservedNames)
      continue
    }
    await removeTreeAsync(target)
  }
  return { removedBoardDir: false, remainingWorkspaces }
}
