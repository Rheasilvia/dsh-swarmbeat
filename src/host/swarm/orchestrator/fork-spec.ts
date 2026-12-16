import type { Board } from '@host/board'
import {
  buildForkNotice,
  buildForkPreamble,
  deriveForkSourceState,
  type WorkspaceDescriptor,
} from '@shared'
import type { ForkSourceSpec } from '../adapter.ts'
import type { ValidatedAddPlan } from './add-preflight.ts'
import { formatExtraWorkspaceNotes } from './member-workspaces.ts'

export function buildForkSourceSpec(
  board: Board,
  plan: ValidatedAddPlan,
  target: string,
  workspace: WorkspaceDescriptor,
  allocatedWorkspaces: readonly WorkspaceDescriptor[],
): ForkSourceSpec | null {
  const { forkSource, forkSnapshot } = plan
  if (forkSource === null) return null
  const source = board.member(forkSource.name) ?? forkSource
  const sourceState = deriveForkSourceState(source)
  const extraWorkspaceNotes = formatExtraWorkspaceNotes(allocatedWorkspaces)
  return {
    name: source.name,
    conversationId: forkSource.conversation_id,
    ...(forkSource.dsh_session_id !== undefined ? { dshSessionId: forkSource.dsh_session_id } : {}),
    ...(forkSnapshot !== null ? { snapshot: forkSnapshot } : {}),
    sourceState,
    forkNotice: buildForkNotice({
      sourceConversationId:
        forkSnapshot?.sourceSessionId ??
        forkSource.dsh_session_id ??
        forkSource.conversation_id ??
        source.name,
      workspacePath: workspace.path,
      ...(source.workspace?.path !== undefined
        ? { sourceWorkspacePath: source.workspace.path }
        : {}),
      ...(extraWorkspaceNotes.length > 0 ? { notes: extraWorkspaceNotes } : {}),
    }),
    forkPreamble: buildForkPreamble({ target, source: source.name, sourceState }),
  }
}

export function refreshForkSourceSpec(
  board: Board,
  fork: ForkSourceSpec | null,
  target: string,
): ForkSourceSpec | null {
  if (fork === null) return null
  const latest = board.member(fork.name)
  if (latest === null) return fork
  const sourceState = deriveForkSourceState(latest)
  if (sourceState === fork.sourceState) return fork
  return {
    ...fork,
    sourceState,
    forkPreamble: buildForkPreamble({ target, source: fork.name, sourceState }),
  }
}
