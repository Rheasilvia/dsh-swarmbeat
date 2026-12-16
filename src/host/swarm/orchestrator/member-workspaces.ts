import {
  isAuxiliaryMember,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmWorkspaceMode,
  type WorkspaceDescriptor,
} from '@shared'
import type { WorkspaceManager } from '@host/workspace'

export interface AllocateMemberWorkspacesInput {
  readonly workspaces: WorkspaceManager
  readonly memberName: string
  readonly role: SwarmMemberRole
  readonly requestedWorkspace: SwarmWorkspaceMode | undefined
  readonly defaultWorkspaceKind: SwarmWorkspaceMode
  readonly forkSource: SwarmMemberRecord | null
}

export function getForkableSourceWorkspaces(
  source: SwarmMemberRecord,
): readonly WorkspaceDescriptor[] {
  const raw =
    source.workspaces !== undefined && source.workspaces.length > 0
      ? source.workspaces
      : source.workspace !== null
        ? [source.workspace]
        : []
  return raw.filter((ws) => ws.kind === 'share' || ws.kind === 'branch')
}

export function cleanupMemberWorkspaces(
  workspaces: WorkspaceManager,
  allocated: readonly WorkspaceDescriptor[],
): void {
  for (let index = allocated.length - 1; index >= 0; index -= 1) {
    const ws = allocated[index]
    if (ws === undefined) continue
    try {
      workspaces.remove(ws)
    } catch {
      continue
    }
  }
}

export function allocateMemberWorkspaces(
  input: AllocateMemberWorkspacesInput,
): readonly WorkspaceDescriptor[] {
  const { workspaces, memberName, role, requestedWorkspace, defaultWorkspaceKind, forkSource } =
    input
  const skipForkForAuxiliary =
    requestedWorkspace === undefined && isAuxiliaryMember({ name: memberName, role })
  const sourceWorkspaces =
    forkSource !== null && requestedWorkspace !== 'inherit' && !skipForkForAuxiliary
      ? getForkableSourceWorkspaces(forkSource)
      : []

  if (sourceWorkspaces.length === 0) {
    return [
      workspaces.create({
        memberName,
        kind: defaultWorkspaceKind,
      }),
    ]
  }

  const cloned: WorkspaceDescriptor[] = []
  try {
    for (let index = 0; index < sourceWorkspaces.length; index += 1) {
      const sourceWs = sourceWorkspaces[index]!
      const targetName = index === 0 ? memberName : `${memberName}-${String(index + 1)}`
      const forkedWs = workspaces.fork(sourceWs, { memberName: targetName })
      if (forkedWs === null) {
        throw new Error(`cannot fork workspace of kind ${sourceWs.kind}`)
      }
      cloned.push(forkedWs)
    }
    return cloned
  } catch (cause) {
    cleanupMemberWorkspaces(workspaces, cloned)
    throw new Error(
      `failed to fork every workspace for ${JSON.stringify(forkSource!.name)}; add it with workspace inherit instead`,
      { cause },
    )
  }
}

export function formatExtraWorkspaceNotes(
  allocatedWorkspaces: readonly WorkspaceDescriptor[],
): readonly string[] {
  if (allocatedWorkspaces.length <= 1) return []
  return allocatedWorkspaces
    .slice(1)
    .map(
      (ws, index) =>
        `Additional cloned writable workspace #${String(index + 2)} (${ws.kind}): ${ws.path}`,
    )
}
