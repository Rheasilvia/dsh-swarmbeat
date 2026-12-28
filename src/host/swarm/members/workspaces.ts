import {
  memberWorkspacesOf,
  type SwarmMemberRecord,
  type SwarmWorkspaceMode,
  type WorkspaceDescriptor,
} from '@shared'
import { assertWorkspaceOwnership, assessHandoff, type WorkspaceManager } from '@host/workspace'
import type { Board } from '@host/board'
import type { SwarmAgentAdapter } from '../adapter.ts'
import { errorMessage, isSamePath, isPathWithin } from '@host/platform'
import { SwarmAddCodedError } from './preflight.ts'

export interface AllocateMemberWorkspacesInput {
  readonly workspaces: WorkspaceManager
  readonly memberName: string
  readonly paths: readonly string[] | undefined
  readonly requestedWorkspace: SwarmWorkspaceMode | undefined
  readonly defaultWorkspaceKind: SwarmWorkspaceMode
  readonly forkSource: SwarmMemberRecord | null
}

export function getForkableSourceWorkspaces(
  source: SwarmMemberRecord,
): readonly WorkspaceDescriptor[] {
  return memberWorkspacesOf(source).filter((ws) => ws.kind === 'share' || ws.kind === 'branch')
}

export async function cleanupFailedMemberSpawn(
  board: Board,
  workspaces: WorkspaceManager,
  adapter: SwarmAgentAdapter,
  memberName: string,
  allocatedWorkspaces: readonly WorkspaceDescriptor[],
  created: boolean,
  start: number,
  attemptedBrief: number | undefined,
  onMissedMentions: (seqs: readonly number[]) => void,
): Promise<readonly string[]> {
  let stopError: string | undefined
  try {
    if (adapter.cleanupFailedMember !== undefined) await adapter.cleanupFailedMember(memberName)
    else if (created) {
      const member = board.member(memberName)
      if (member) await adapter.stopMember(member)
      else stopError = 'cannot establish worker state'
    }
  } catch (error) {
    stopError = errorMessage(error)
  }
  const failed = board.member(memberName)
  if (failed && !failed.killed && board.head > start) {
    const missedSeqs: number[] = []
    for (const msg of board.visibleTo(failed)) {
      if (
        msg.seq > start &&
        msg.seq !== attemptedBrief &&
        board.concerns(failed, msg, { mentionsOnly: true })
      ) {
        missedSeqs.push(msg.seq)
      }
    }
    if (missedSeqs.length > 0) {
      onMissedMentions(missedSeqs)
    }
  }
  board.removePendingMember(memberName)
  return cleanupMemberWorkspaces(workspaces, allocatedWorkspaces, async (workspace) => {
    if (stopError !== undefined) throw new Error(stopError)
    if (failed?.killed) throw new Error('kill owns the release decision')
    const check = await assessHandoff(workspaces.root, workspaces.baseDir, workspace)
    if (attemptedBrief !== undefined && (!failed || !(await adapter.isMemberStopped?.(failed))))
      throw new Error('cannot confirm writer stopped')
    await check()
    if (board.isClosed) throw new Error('cannot check references on closed board')
    assertNoWorkspaceReferences(board, workspace)
  })
}

export function assertNoWorkspaceReferences(
  board: Board,
  workspace: WorkspaceDescriptor,
  owner?: SwarmMemberRecord,
): void {
  for (const member of board.allMembers()) {
    for (const other of memberWorkspacesOf(member)) {
      if (member === owner && other === workspace) continue
      if (
        (workspace.id && other.id === workspace.id) ||
        isSamePath(workspace.path, other.path) ||
        isPathWithin(workspace.path, other.path) ||
        (other.kind !== 'inherit' && isPathWithin(other.path, workspace.path)) ||
        (!member.killed &&
          !member.retired &&
          ((workspace.id && other.source_id === workspace.id) ||
            (other.forked_from && isSamePath(workspace.path, other.forked_from))))
      )
        throw new Error(`Workspace referenced by @${member.name}`)
    }
  }
}

async function cleanupMemberWorkspaces(
  workspaces: WorkspaceManager,
  allocated: readonly WorkspaceDescriptor[],
  verify?: (workspace: WorkspaceDescriptor) => Promise<void>,
): Promise<readonly string[]> {
  const retained: string[] = []
  for (const ws of allocated.toReversed()) {
    if (!ws.owned) continue
    try {
      await workspaces.remove(ws, verify ? () => verify(ws) : undefined)
    } catch (error) {
      retained.push(`${ws.path} (${errorMessage(error)})`)
    }
  }
  return retained
}

export async function allocateMemberWorkspaces(
  input: AllocateMemberWorkspacesInput,
): Promise<readonly WorkspaceDescriptor[]> {
  const { workspaces, memberName, paths, requestedWorkspace, defaultWorkspaceKind, forkSource } =
    input
  const shouldCloneSourceWorkspaces = forkSource !== null && requestedWorkspace === undefined
  const sourceWorkspaces = shouldCloneSourceWorkspaces
    ? getForkableSourceWorkspaces(forkSource)
    : []

  if (sourceWorkspaces.length > 0 || defaultWorkspaceKind !== 'share') {
    if (paths !== undefined)
      throw new SwarmAddCodedError(
        'invalid_request',
        'paths are only valid when creating a new share workspace',
      )
  } else if (!paths?.length) {
    throw new SwarmAddCodedError(
      'invalid_request',
      'share requires nonempty relative input paths; use ["."] for the whole eligible tree',
    )
  }
  if (sourceWorkspaces.length === 0) {
    return [
      await workspaces.create({
        memberName,
        kind: defaultWorkspaceKind,
        ...(paths !== undefined ? { paths } : {}),
      }),
    ]
  }

  const cloned: WorkspaceDescriptor[] = []
  try {
    for (const sourceWs of sourceWorkspaces) {
      if (
        cloned.some(
          (entry) =>
            isSamePath(entry.forked_from!, sourceWs.path) ||
            (sourceWs.id && sourceWs.id === entry.source_id),
        )
      )
        throw new Error('duplicate private workspace source')
      const forkedWs = await workspaces.fork(sourceWs, { memberName })
      if (forkedWs === null) {
        throw new Error(`cannot fork workspace of kind ${sourceWs.kind}`)
      }
      cloned.push(forkedWs)
    }
    for (const workspace of cloned)
      await assertWorkspaceOwnership(workspaces.root, workspaces.baseDir, workspace)
    return cloned
  } catch (cause) {
    const retained = await cleanupMemberWorkspaces(workspaces, cloned)
    const detail = retained.length ? `; retained for review: ${retained.join(', ')}` : ''
    throw new Error(
      `failed to fork every workspace for ${JSON.stringify(forkSource!.name)}: ${errorMessage(cause)}${detail}`,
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
