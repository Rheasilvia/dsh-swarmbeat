import type { AddMemberInput, AppendPostResult, Board, MemberMetadataPatch } from '@host/board'
import {
  deriveMemberState,
  getRoleCapabilities,
  type SwarmMemberRecord,
  type WorkspaceDescriptor,
} from '@shared'
import type { CreatedMemberBinding, SwarmAgentAdapter } from '../adapter.ts'
import { assertIndependentReviewsAccepted } from './independent-review.ts'
import type { EnsureCoordinatorOptions } from './helpers.ts'

interface MemberStopFailure {
  readonly name: string
  readonly error: unknown
}

function rethrowStopFailures(failures: readonly MemberStopFailure[]): void {
  if (failures.length === 0) return
  if (failures.length === 1) {
    const only = failures[0]!
    if (only.error instanceof Error && only.error.message.includes(only.name)) {
      throw only.error
    }
    const detail = only.error instanceof Error ? only.error.message : String(only.error)
    throw new Error(`failed to stop @${only.name} on finish: ${detail}`, { cause: only.error })
  }
  const names = failures.map((failure) => `@${failure.name}`).join(', ')
  throw new AggregateError(
    failures.map((failure) => failure.error),
    `failed to stop ${String(failures.length)} swarm members on finish (${names})`,
  )
}

export function buildCoordinatorMetadataPatch(
  existing: SwarmMemberRecord,
  options: EnsureCoordinatorOptions,
  created: CreatedMemberBinding | undefined,
): MemberMetadataPatch {
  const nextConversationId = options.conversationId ?? created?.conversationId
  const nextDshSessionId = options.dshSessionId ?? created?.dshSessionId
  return {
    ...(nextConversationId !== undefined && nextConversationId !== existing.conversation_id
      ? { conversation_id: nextConversationId }
      : {}),
    ...(nextDshSessionId !== undefined && nextDshSessionId !== existing.dsh_session_id
      ? { dsh_session_id: nextDshSessionId }
      : {}),
  }
}

export function buildCoordinatorMemberInput(params: {
  readonly swarmId: string
  readonly model: string
  readonly workspace: WorkspaceDescriptor
  readonly options: EnsureCoordinatorOptions
  readonly created: CreatedMemberBinding | undefined
}): AddMemberInput {
  const { swarmId, model, workspace, options, created } = params
  const dshSessionId = options.dshSessionId ?? created?.dshSessionId
  return {
    name: 'coordinator',
    role: 'coordinator',
    conversation_id:
      options.conversationId ?? created?.conversationId ?? `conv-coordinator-${swarmId}`,
    model,
    desired_model: model,
    applied_model: model,
    status: 'waiting',
    phase: 'waiting',
    wake_mode: 'mentions',
    wait_since: 0,
    last_read_seq: 0,
    workspace,
    boardToolsUnlocked: false,
    ...(dshSessionId !== undefined ? { dsh_session_id: dshSessionId } : {}),
  }
}

export async function stopMembersOnFinish(
  board: Board,
  adapter: SwarmAgentAdapter,
  doneSeq: number,
  emitStateChanged: () => void,
): Promise<void> {
  const stopFailures: MemberStopFailure[] = []
  try {
    for (const name of board.memberNames()) {
      if (board.isClosed) return
      const entry = board.member(name)
      if (
        entry === null ||
        entry.killed ||
        entry.retired === true ||
        !getRoleCapabilities(entry).stoppedOnFinish
      )
        continue
      try {
        await adapter.stopMember(entry)
        if (board.isClosed) return
        board.transitionMember(entry.name, {
          type: 'stop',
          waitSince: doneSeq,
          clearManualPause: true,
        })
      } catch (error) {
        if (board.isClosed) return
        stopFailures.push({ name: entry.name, error })
      }
    }
  } finally {
    if (!board.isClosed) {
      try {
        await adapter.onSwarmFinished?.()
      } finally {
        if (!board.isClosed) emitStateChanged()
      }
    }
  }
  if (!board.isClosed) rethrowStopFailures(stopFailures)
}

export interface FinishRoundDeps {
  readonly board: Board
  readonly adapter: SwarmAgentAdapter
  readonly clearRecoveryNotices?: (() => void) | undefined
  readonly stopAllMonitorTimers: () => void
  readonly onSwarmFinished?: (() => void) | undefined
  readonly emitStateChanged: () => void
}

export async function finishRound(
  deps: FinishRoundDeps,
  coordinator: SwarmMemberRecord,
  postMessage: () => Promise<AppendPostResult>,
): Promise<AppendPostResult> {
  const posted = await postMessage()
  deps.board.assertWritable()
  assertIndependentReviewsAccepted(deps.board)
  deps.board.setFinished(true, posted.seq)
  deps.clearRecoveryNotices?.()
  deps.board.transitionMember(coordinator.name, {
    type: 'finish',
    waitSince: posted.seq,
  })
  deps.stopAllMonitorTimers()
  deps.onSwarmFinished?.()
  await stopMembersOnFinish(deps.board, deps.adapter, posted.seq, deps.emitStateChanged)
  return posted
}

export function reconcileMembersOnReopen(board: Board, adapter: SwarmAgentAdapter): void {
  const liveStates = adapter.snapshotLiveMemberStates?.()
  for (const name of board.memberNames()) {
    const member = board.member(name)
    if (
      member === null ||
      member.role === 'coordinator' ||
      member.killed ||
      member.retired === true ||
      member.manual_pause
    ) {
      continue
    }
    const sessionId = member.dsh_session_id ?? member.conversation_id ?? undefined
    const liveState = sessionId !== undefined ? liveStates?.get(sessionId) : undefined
    const state = deriveMemberState(member)
    if (liveState === 'running') {
      if (state !== 'working') {
        board.transitionMember(member.name, { type: 'resume_working' })
      }
      continue
    }
    if (liveState === 'idle') {
      if (state === 'working') {
        board.transitionMember(member.name, {
          type: 'park',
          since: member.wait_since > 0 ? member.wait_since : member.last_read_seq,
          mentionsOnly: true,
        })
      }
      continue
    }
    if (getRoleCapabilities(member).stoppedOnFinish) {
      if (state !== 'stopped' || member.wake_mode === 'working' || member.paused) {
        board.transitionMember(member.name, { type: 'stop', waitSince: 0 })
      }
      continue
    }
    if (state === 'working' || member.wake_mode === 'working') {
      board.transitionMember(member.name, { type: 'stop', waitSince: 0 })
    }
  }
}

export interface ReopenRoundDeps {
  readonly board: Board
  readonly adapter: SwarmAgentAdapter
  readonly ensureCoordinator: (options: { readonly model?: string }) => SwarmMemberRecord
  readonly clearRecoveryNotices?: (() => void) | undefined
  readonly resumeLiveMonitorTimers: () => void
  readonly onActivated?: (() => void) | undefined
  readonly emitStateChanged: () => void
}

export async function reopenRound(
  deps: ReopenRoundDeps,
  options: { readonly model?: string },
): Promise<SwarmMemberRecord> {
  try {
    deps.ensureCoordinator(options)
    deps.adapter.onSwarmReopened?.()
  } catch (error) {
    await deps.adapter.onSwarmFinished?.()
    throw error
  }
  try {
    await deps.board.postSystem('[reopened] Starting a new swarm round on this board.')
  } catch (error) {
    await deps.adapter.onSwarmFinished?.()
    throw error
  }
  let updated: SwarmMemberRecord
  try {
    deps.clearRecoveryNotices?.()
    deps.board.setPromptSuggestion(null)
    deps.board.setFinished(false)
    reconcileMembersOnReopen(deps.board, deps.adapter)
    updated = deps.board.transitionMember('coordinator', {
      type: 'reopen',
      ...(options.model !== undefined ? { model: options.model } : {}),
    })
  } catch (error) {
    deps.board.setFinished(true)
    await deps.adapter.onSwarmFinished?.()
    throw error
  }
  deps.resumeLiveMonitorTimers()
  deps.onActivated?.()
  deps.emitStateChanged()
  return updated
}
