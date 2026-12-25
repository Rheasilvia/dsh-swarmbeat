import type { AddMemberInput, AppendPostResult, Board } from '@host/board'
import { errorMessage } from '@host/platform'
import {
  getRoleCapabilities,
  isVerifierMember,
  type MemberTaskReference,
  type SwarmMemberDuty,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmPublicRole,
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
import { buildForkSourceSpec, refreshForkSourceSpec } from './fork-spec.ts'
import type { PlannedMemberRequest } from './helpers.ts'
import { allocateMemberWorkspaces, cleanupMemberWorkspaces } from './member-workspaces.ts'

export const VERIFIER_SCOPE_NOTE =
  'Verifier access is read-only even in a new directory. Never change permissions or share browser control. Run checks in memory. Post concise evidence without encoded files. Have a Worker run one-shot browser checks and save reports.'

export type AddedMemberSummary = MemberTaskReference & {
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
  readonly duty?: SwarmMemberDuty
  readonly publicRole?: SwarmPublicRole
  readonly requestedWorkspace: SwarmWorkspaceMode | undefined
  readonly workspaceKind: SwarmWorkspaceMode
  readonly plan: ValidatedAddPlan
  readonly request: PlannedMemberRequest
  readonly pendingMissedSeqs: ReadonlySet<number> | undefined
  readonly onMissedMentions: (seqs: readonly number[]) => void
  readonly onMemberWorkspaceReady?: (memberName: string) => void | Promise<void>
  readonly onMemberSpawnFailed?: (memberName: string) => void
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
  await cleanupMemberWorkspaces(workspaces, allocatedWorkspaces)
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
  const reason = errorMessage(error)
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
  if (isVerifierMember(member)) notes.push(VERIFIER_SCOPE_NOTE)
  const { task_id, thread_id } = posted.message
  if (task_id || thread_id)
    notes.unshift(
      `[board] Initial references ${JSON.stringify({ thread_id, task_id })}. Check current assignment with task get or list.`,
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
    allocatedWorkspaces = await allocateMemberWorkspaces({
      workspaces,
      memberName: request.name,
      role,
      requestedWorkspace: input.requestedWorkspace,
      defaultWorkspaceKind: input.workspaceKind,
      forkSource: forkSourceRecord,
    })
    if (isClosed() || board.finished) {
      throw new Error(`cannot add inactive member @${request.name} to a closed or finished swarm`)
    }
    const workspace = allocatedWorkspaces[0]!
    const extraWorkspaces = allocatedWorkspaces.length > 1 ? allocatedWorkspaces : undefined
    const assembled = input.assembleMemberPrompt({
      role,
      ...(input.duty !== undefined ? { duty: input.duty } : {}),
      ...(input.publicRole !== undefined ? { publicRole: input.publicRole } : {}),
      name: request.name,
      workspace,
      channels: plan.effectiveChannels,
      homeChannel: plan.homeChannel,
    })
    const pendingInput: AddMemberInput = {
      ...plan.references,
      name: request.name,
      role,
      ...(input.duty !== undefined ? { duty: input.duty } : {}),
      ...(input.publicRole !== undefined ? { public_role: input.publicRole } : {}),
      conversation_id: null,
      model: plan.selection.model,
      desired_model: plan.selection.model,
      applied_model: plan.selection.model,
      status: 'starting',
      phase: 'starting',
      wake_mode: 'working',
      wait_since: board.head,
      last_read_seq: board.head,
      channels: [],
      added_by: adder.name,
      workspace,
      ...(extraWorkspaces !== undefined ? { workspaces: extraWorkspaces } : {}),
      fork_of: plan.forkSource !== null ? plan.forkSource.name : null,
      boardToolsUnlocked: true,
    }
    board.addMember(pendingInput)
    await input.onMemberWorkspaceReady?.(request.name)

    let briefPost: Promise<AppendPostResult> | undefined
    const appendBrief = (): Promise<AppendPostResult> => {
      requireDispatchTarget(board, isClosed, request.name)
      return (briefPost ??= (async () => {
        for (const ch of plan.effectiveChannels) {
          await board.subscribe({
            name: request.name,
            channel: ch,
            by: adder.name,
          })
        }
        const entry = await board.append({
          agent: adder.name,
          text: briefText,
          directed_brief: true,
          ...plan.references,
          channel: plan.homeChannel,
          validateMentions: false,
        })
        attemptedBrief = entry.seq
        return entry
      })())
    }

    const forkFrom = buildForkSourceSpec(board, plan, request.name, workspace, allocatedWorkspaces)
    binding = await adapter.createMember({
      name: request.name,
      role,
      ...(input.duty !== undefined ? { duty: input.duty } : {}),
      ...(input.publicRole !== undefined ? { publicRole: input.publicRole } : {}),
      selection: plan.selection,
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
      ...(binding.confinement !== undefined ? { confinement: binding.confinement } : {}),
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
        refreshForkSourceSpec(board, forkFrom, request.name),
      )
      try {
        await adapter.deliverTurn(member, assignment)
      } catch (deliverError) {
        board.recordDeliveryOutcome({
          seq: posted.seq,
          recipient: request.name,
          status: 'failed',
          path: 'brief',
          reason:
            deliverError instanceof Error ? deliverError.message.slice(0, 120) : 'brief_failed',
        })
        throw deliverError
      }
    }
    board.recordDeliveryOutcome({
      seq: posted.seq,
      recipient: request.name,
      status: 'admitted',
      path: 'brief',
    })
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
      ...plan.references,
      workspace,
      ...(extraWorkspaces !== undefined ? { workspaces: extraWorkspaces } : {}),
    }
  } catch (error) {
    input.onMemberSpawnFailed?.(request.name)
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
