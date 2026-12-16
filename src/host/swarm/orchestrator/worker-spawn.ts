import type { AddMemberInput, AppendPostResult, Board } from '@host/board'
import {
  buildForkNotice,
  buildForkPreamble,
  deriveForkSourceState,
  getRoleCapabilities,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmWorkspaceMode,
  type WorkspaceDescriptor,
} from '@shared'
import type { WorkspaceManager } from '@host/workspace'
import type {
  CreatedMemberBinding,
  ForkSourceSpec,
  SwarmAgentAdapter,
  SwarmMemberPrompt,
  SwarmPromptTarget,
  SwarmTurnDelivery,
} from '../adapter.ts'
import {
  createAddFailure,
  SwarmAddCodedError,
  type SwarmAddFailure,
  type ValidatedAddPlan,
} from './add-preflight.ts'
import type { PlannedMemberRequest } from './helpers.ts'
import {
  allocateMemberWorkspaces,
  cleanupMemberWorkspaces,
  formatExtraWorkspaceNotes,
} from './member-workspaces.ts'

export type AddedMemberSummary = {
  readonly name: string
  readonly conversation_id: string
  readonly fork_of: string | null
  readonly brief_seq: number
  readonly workspace: WorkspaceDescriptor
  readonly workspaces?: readonly WorkspaceDescriptor[]
}

export type SwarmAddSuccess = {
  readonly ok: true
  readonly members: readonly AddedMemberSummary[]
  readonly note: string
}

export type SwarmAddPartialFailure = {
  readonly ok: false
  readonly code: 'partial_failure'
  readonly reason: string
  readonly started: readonly string[]
  readonly failed: readonly string[]
  readonly unattempted: readonly string[]
}

export type SwarmAddOutcome = SwarmAddSuccess | SwarmAddFailure | SwarmAddPartialFailure

export interface SpawnWorkerInput {
  readonly board: Board
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly isClosed: () => boolean
  readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
  readonly adder: SwarmMemberRecord
  readonly role: SwarmMemberRole
  readonly requestedWorkspace: SwarmWorkspaceMode | undefined
  readonly workspaceKind: SwarmWorkspaceMode
  readonly plan: ValidatedAddPlan
  readonly request: PlannedMemberRequest
  readonly pendingMissedSeqs: ReadonlySet<number> | undefined
  readonly onMissedMentions: (seqs: readonly number[]) => void
}

async function cleanupFailedMemberSpawn(
  board: Board,
  workspaces: WorkspaceManager,
  adapter: SwarmAgentAdapter,
  memberName: string,
  allocatedWorkspaces: readonly WorkspaceDescriptor[],
  created: boolean,
  start: number,
  attemptedBrief: number | undefined,
  onMissedMentions: (seqs: readonly number[]) => void,
): Promise<void> {
  if (adapter.cleanupFailedMember !== undefined) {
    await Promise.resolve(adapter.cleanupFailedMember(memberName)).catch(() => undefined)
  } else if (created) {
    const failedMember = board.member(memberName)
    if (failedMember !== null) {
      await Promise.resolve(adapter.stopMember(failedMember)).catch(() => undefined)
    }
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
  cleanupMemberWorkspaces(workspaces, allocatedWorkspaces)
}

export function maybeMarkCoordinatorUnlockPending(board: Board, adderName: string): boolean {
  const latestAdder = board.member(adderName)
  if (
    latestAdder !== null &&
    getRoleCapabilities(latestAdder).requiresBoardToolUnlock &&
    !latestAdder.boardToolsUnlocked
  ) {
    board.transitionMember(latestAdder.name, { type: 'mark_unlock_pending' })
    return true
  }
  return false
}

export function buildRuntimeAddFailure(
  error: unknown,
  started: readonly string[],
  failedName: string,
  unattempted: readonly string[],
): SwarmAddFailure | SwarmAddPartialFailure {
  const reason = error instanceof Error ? error.message : String(error)
  if (
    started.length === 0 &&
    error instanceof SwarmAddCodedError &&
    error.code !== 'partial_failure'
  ) {
    return createAddFailure(error.code, reason)
  }
  return {
    ok: false,
    code: 'partial_failure',
    reason,
    started,
    failed: [failedName],
    unattempted,
  }
}

function currentForkSource(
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

function refreshForkSourceForAssignment(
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

function requireDispatchTarget(
  board: Board,
  isClosed: () => boolean,
  name: string,
): SwarmMemberRecord {
  const target = board.member(name)
  if (isClosed() || board.finished || target === null || target.killed) {
    throw new Error(`cannot dispatch an assignment to inactive member @${name}`)
  }
  return target
}

function initialAssignment(
  board: Board,
  isClosed: () => boolean,
  pendingMissedSeqs: ReadonlySet<number> | undefined,
  target: string,
  posted: AppendPostResult,
  brief: string,
  fork: ForkSourceSpec | null,
): SwarmTurnDelivery {
  const member = requireDispatchTarget(board, isClosed, target)
  const updates =
    pendingMissedSeqs !== undefined || posted.seq > member.last_read_seq + 1
      ? board
          .visibleTo(member)
          .filter(
            (msg) =>
              (msg.seq > member.last_read_seq || pendingMissedSeqs?.has(msg.seq)) &&
              msg.seq < posted.seq,
          )
      : []
  const messages = [...updates, posted.message]
  const assignment =
    fork === null ? brief : [fork.forkNotice, fork.forkPreamble, posted.message.text].join('\n\n')
  const notes = updates.map(
    (msg) => `[board] #${String(msg.seq)} @${msg.agent} in #${msg.channel}: ${msg.text}`,
  )
  return {
    kind: 'assignment',
    reason: 'assignment',
    text: [assignment, ...notes].join('\n\n'),
    messages,
    triggerSeq: posted.seq,
    seqs: messages.map((msg) => msg.seq),
    briefSeq: posted.seq,
  }
}

export async function spawnWorkerMember(input: SpawnWorkerInput): Promise<AddedMemberSummary> {
  const { board, workspaces, adapter, isClosed, adder, role, plan, request } = input
  const briefText = `@${request.name} ${request.brief}`

  let allocatedWorkspaces: readonly WorkspaceDescriptor[] = []
  let created = false
  let binding: CreatedMemberBinding
  const start = board.head
  let attemptedBrief: number | undefined
  let posted: AppendPostResult

  try {
    const forkSourceRecord =
      plan.forkSource !== null ? (board.member(plan.forkSource.name) ?? plan.forkSource) : null
    allocatedWorkspaces = allocateMemberWorkspaces({
      workspaces,
      memberName: request.name,
      role,
      requestedWorkspace: input.requestedWorkspace,
      defaultWorkspaceKind: input.workspaceKind,
      forkSource: forkSourceRecord,
    })
    const workspace = allocatedWorkspaces[0]!
    const extraWorkspaces = allocatedWorkspaces.length > 1 ? allocatedWorkspaces : undefined
    const assembled = input.assembleMemberPrompt({
      role,
      name: request.name,
      workspace,
    })
    const pendingInput: AddMemberInput = {
      name: request.name,
      role,
      conversation_id: null,
      model: plan.model,
      desired_model: plan.model,
      applied_model: plan.model,
      status: 'starting',
      phase: 'starting',
      wake_mode: 'working',
      wait_since: board.head,
      last_read_seq: board.head,
      channels: plan.effectiveChannels,
      added_by: adder.name,
      workspace,
      ...(extraWorkspaces !== undefined ? { workspaces: extraWorkspaces } : {}),
      fork_of: plan.forkSource !== null ? plan.forkSource.name : null,
      boardToolsUnlocked: true,
    }
    board.addMember(pendingInput)

    let briefPost: Promise<AppendPostResult> | undefined
    const appendBrief = (): Promise<AppendPostResult> => {
      requireDispatchTarget(board, isClosed, request.name)
      return (briefPost ??= board
        .append({
          agent: adder.name,
          text: briefText,
          channel: plan.homeChannel,
        })
        .then((entry) => {
          attemptedBrief = entry.seq
          return entry
        }))
    }

    const forkFrom = currentForkSource(board, plan, request.name, workspace, allocatedWorkspaces)
    binding = await adapter.createMember({
      name: request.name,
      role,
      model: plan.model,
      brief: request.brief,
      beforeActivate: async () =>
        initialAssignment(
          board,
          isClosed,
          input.pendingMissedSeqs,
          request.name,
          await appendBrief(),
          briefText,
          null,
        ).text,
      systemPrompt: assembled.fullText,
      promptSections: assembled.sections,
      ...(assembled.overviewFile !== undefined ? { overviewFile: assembled.overviewFile } : {}),
      workspace,
      ...(extraWorkspaces !== undefined ? { workspaces: extraWorkspaces } : {}),
      addedBy: adder.name,
      forkFrom,
    })
    created = true

    const member = board.updateMemberMetadata(request.name, {
      conversation_id: binding.conversationId,
      ...(binding.dshSubagentName !== undefined
        ? { dsh_subagent_name: binding.dshSubagentName }
        : {}),
      ...(binding.dshSessionId !== undefined ? { dsh_session_id: binding.dshSessionId } : {}),
    })

    posted = await appendBrief()
    if (binding.initialTurnDelivered !== true) {
      const assignment = initialAssignment(
        board,
        isClosed,
        input.pendingMissedSeqs,
        request.name,
        posted,
        request.brief,
        refreshForkSourceForAssignment(board, forkFrom, request.name),
      )
      await adapter.deliverTurn(member, assignment)
    }
    board.markRead(request.name, posted.seq)
    board.transitionMember(request.name, {
      type: 'complete_assignment',
      briefSeq: posted.seq,
    })

    return {
      name: request.name,
      conversation_id: binding.conversationId,
      fork_of: plan.forkSource !== null ? plan.forkSource.name : null,
      brief_seq: posted.seq,
      workspace,
      ...(extraWorkspaces !== undefined ? { workspaces: extraWorkspaces } : {}),
    }
  } catch (error) {
    await cleanupFailedMemberSpawn(
      board,
      workspaces,
      adapter,
      request.name,
      allocatedWorkspaces,
      created,
      start,
      attemptedBrief,
      input.onMissedMentions,
    )
    throw error
  }
}
