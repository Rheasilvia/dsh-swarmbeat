import { join } from 'node:path'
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

export type AddedMemberSummary = {
  readonly name: string
  readonly conversation_id: string
  readonly fork_of: string | null
  readonly brief_seq: number
  readonly workspace: WorkspaceDescriptor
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
  readonly artifactDir: string
  readonly isClosed: () => boolean
  readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
  readonly adder: SwarmMemberRecord
  readonly role: SwarmMemberRole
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
  workspace: WorkspaceDescriptor | null,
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
  workspaces.remove(workspace)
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
  artifactDir: string,
  plan: ValidatedAddPlan,
  target: string,
): ForkSourceSpec | null {
  const { forkSource, forkSnapshot } = plan
  if (forkSource === null) return null
  const source = board.member(forkSource.name) ?? forkSource
  const sourceState = deriveForkSourceState(source)
  return {
    name: source.name,
    conversationId: forkSource.conversation_id,
    ...(forkSource.dsh_session_id !== undefined ? { dshSessionId: forkSource.dsh_session_id } : {}),
    ...(forkSnapshot !== null ? { snapshot: forkSnapshot } : {}),
    sourceState,
    forkNotice: buildForkNotice({
      sourceConversationId:
        forkSource.conversation_id ?? forkSnapshot?.sourceSessionId ?? source.name,
      oldArtifactDir: join(artifactDir, source.name),
      newArtifactDir: join(artifactDir, target),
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
  const { board, workspaces, adapter, artifactDir, isClosed, adder, role, plan, request } = input
  const briefText = `@${request.name} ${request.brief}`

  let workspace: WorkspaceDescriptor | null = null
  let created = false
  let binding: CreatedMemberBinding
  const start = board.head
  let attemptedBrief: number | undefined
  let posted: AppendPostResult

  try {
    workspace = workspaces.create({
      memberName: request.name,
      kind: input.workspaceKind,
    })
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
      channels: [],
      added_by: adder.name,
      workspace,
      fork_of: plan.forkSource !== null ? plan.forkSource.name : null,
      boardToolsUnlocked: true,
    }
    board.addMember(pendingInput)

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
          channel: plan.homeChannel,
          validateMentions: false,
        })
        attemptedBrief = entry.seq
        return entry
      })())
    }

    const forkFrom = currentForkSource(board, artifactDir, plan, request.name)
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
    }
  } catch (error) {
    await cleanupFailedMemberSpawn(
      board,
      workspaces,
      adapter,
      request.name,
      workspace,
      created,
      start,
      attemptedBrief,
      input.onMissedMentions,
    )
    throw error
  }
}
