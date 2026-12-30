import { lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import type { WorkspaceDescriptor } from '@shared'
import { errorMessage } from '@host/platform'
import { assessHandoff } from './handoff.ts'
import { WorkspaceManager } from './manager.ts'

export interface PreservedPrivateWorkspace {
  readonly path: string
  readonly reason: string
}

export interface ReclaimPrivateWorkspacesResult {
  readonly reclaimed: readonly string[]
  readonly preserved: readonly PreservedPrivateWorkspace[]
}

export async function reclaimPrivateWorkspaces(input: {
  readonly baseDir: string
  readonly workspaceRoot?: string
  readonly workspaces: readonly WorkspaceDescriptor[]
}): Promise<ReclaimPrivateWorkspacesResult> {
  const unique = new Map<string, WorkspaceDescriptor>()
  for (const ws of input.workspaces) {
    if (!ws.owned || ws.kind === 'inherit') continue
    const key = ws.id ?? resolve(ws.path)
    if (!unique.has(key)) unique.set(key, ws)
  }
  const present = [...unique.values()].filter(
    (ws) => lstatSync(ws.path, { throwIfNoEntry: false }) !== undefined,
  )
  if (present.length === 0) return { reclaimed: [], preserved: [] }
  if (!input.workspaceRoot) {
    return {
      reclaimed: [],
      preserved: present.map((ws) => ({
        path: ws.path,
        reason: 'workspace root is unavailable to verify handoff',
      })),
    }
  }
  const manager = new WorkspaceManager({ root: input.workspaceRoot, baseDir: input.baseDir })
  const reclaimed: string[] = []
  const preserved: PreservedPrivateWorkspace[] = []
  try {
    for (const ws of present.toReversed()) {
      try {
        const recheck = await assessHandoff(manager, ws)
        await manager.remove(ws, recheck)
        reclaimed.push(ws.path)
      } catch (error) {
        preserved.push({ path: ws.path, reason: errorMessage(error) })
      }
    }
  } finally {
    manager.project.close()
  }
  return { reclaimed, preserved }
}
