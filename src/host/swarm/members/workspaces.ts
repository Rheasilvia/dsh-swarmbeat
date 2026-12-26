import {
  isAuxiliaryMember,
  memberWorkspacesOf,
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
  return memberWorkspacesOf(source).filter((ws) => ws.kind === 'share' || ws.kind === 'branch')
}

export async function cleanupMemberWorkspaces(
  workspaces: WorkspaceManager,
  allocated: readonly WorkspaceDescriptor[],
): Promise<void> {
  for (let index = allocated.length - 1; index >= 0; index -= 1) {
    const ws = allocated[index]
    if (ws === undefined) continue
    try {
      await workspaces.remove(ws)
    } catch {
      continue
    }
  }
}

export async function allocateMemberWorkspaces(
  input: AllocateMemberWorkspacesInput,
): Promise<readonly WorkspaceDescriptor[]> {
  const { workspaces, memberName, role, requestedWorkspace, defaultWorkspaceKind, forkSource } =
    input
  const shouldCloneSourceWorkspaces =
    forkSource !== null &&
    requestedWorkspace === undefined &&
    !isAuxiliaryMember({ name: memberName, role })
  const sourceWorkspaces = shouldCloneSourceWorkspaces
    ? getForkableSourceWorkspaces(forkSource)
    : []

  if (sourceWorkspaces.length === 0) {
    return [
      await workspaces.create({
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
      const forkedWs = await workspaces.fork(sourceWs, { memberName: targetName })
      if (forkedWs === null) {
        throw new Error(`cannot fork workspace of kind ${sourceWs.kind}`)
      }
      cloned.push(forkedWs)
    }
    return cloned
  } catch (cause) {
    await cleanupMemberWorkspaces(workspaces, cloned)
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
