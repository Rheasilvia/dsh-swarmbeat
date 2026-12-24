import type { Board } from '@host/board'
import {
  deriveMemberState,
  getPublicRoleCapabilities,
  getRoleCapabilities,
  isAuxiliaryMember,
  isCoordinatorMember,
  matchGroupMembers,
  parseMentions,
  resolveEffectiveRole,
  SWARM_SILENT_USER_WAIT_REMINDER,
  SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
  type SwarmMemberDuty,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmModelDescriptor,
  type SwarmPromptVariant,
  type SwarmPublicRole,
  type SwarmToolName,
  type SwarmWorkspaceMode,
} from '@shared'
import type { WakeEngine } from '@host/wake'
import type { SwarmWaitDeferredResult } from './tool-outcomes.ts'
export {
  buildOrchestratorBoardOptions,
  buildOrchestratorPromptCapabilities,
  createDefaultWakeLogger,
  resolveOrchestratorLiveConfig,
  type EnsureCoordinatorOptions,
  type SwarmOrchestratorOptions,
} from './options.ts'

export const DISPATCH_TURN_NOTE =
  'post_message, read_board, swarm_wait and stage_artifact are not available until your next turn. Finish planned swarm calls (add, task assign or assign_reviewer), then end this turn with a brief reply. Workers wake you via @coordinator.'

export interface PlannedMemberRequest {
  readonly name: string
  readonly brief: string
  readonly slice: string | null
}

export function isQuotaError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return /quota|RESOURCE_EXHAUSTED|429/i.test(String(error))
  }
  const record = error as {
    readonly code?: unknown
    readonly status?: unknown
    readonly message?: unknown
  }
  if (record.status === 429) return true
  if (
    record.code === 'quota' ||
    record.code === 'RATE_LIMIT' ||
    record.code === 'RESOURCE_EXHAUSTED'
  ) {
    return true
  }
  return typeof record.message === 'string' && /quota|RESOURCE_EXHAUSTED|429/i.test(record.message)
}

function buildPoolShardingInstruction(baseName: string, copyIndex: number, total: number): string {
  return (
    `copy ${String(copyIndex)} of ${String(total)} in the @${baseName} group; ` +
    `when sharding a directory, list, or stream of @${baseName} posts without per-worker assignments, ` +
    `take items where 0-based index mod ${String(total)} == ${String(copyIndex - 1)} unless directed otherwise`
  )
}

export function buildPlannedRequests(
  baseName: string,
  brief: string,
  tasks: readonly string[] | null,
  n: number | null,
): readonly PlannedMemberRequest[] {
  if (tasks !== null) {
    return tasks.map((slice, index) => ({
      name: `${baseName}-${String(index + 1)}`,
      brief: `${brief}\n\nAssigned slice: ${slice}`,
      slice,
    }))
  }
  if (n !== null) {
    const out: PlannedMemberRequest[] = []
    for (let i = 1; i <= n; i += 1) {
      const workerBrief =
        n > 1 ? `${brief}\n\n${buildPoolShardingInstruction(baseName, i, n)}` : brief
      out.push({ name: `${baseName}-${String(i)}`, brief: workerBrief, slice: null })
    }
    return out
  }
  return [{ name: baseName, brief, slice: null }]
}

export function resolveMemberWorkspaceMode(
  requested: SwarmWorkspaceMode | undefined,
  defaultMode: SwarmWorkspaceMode,
  member: {
    readonly name: string
    readonly role?: SwarmMemberRole
    readonly duty?: SwarmMemberDuty
    readonly public_role?: SwarmPublicRole
  },
): SwarmWorkspaceMode {
  if (requested !== undefined) return requested
  if (getPublicRoleCapabilities(member).readOnlyWorkspace) return 'inherit'
  return defaultMode
}

export function resolveRequestedModel(
  requested: string | undefined,
  fallback: string,
  models: readonly SwarmModelDescriptor[],
): string {
  if (requested !== undefined && requested.trim().length === 0) {
    throw new Error('model cannot be empty')
  }
  const key = requested ?? fallback
  if (models.length === 0) return key
  if (requested === undefined && (key === 'default' || key.length === 0)) {
    const first = models[0]
    if (first !== undefined) return first.id
  }
  const exact = models.find((entry) => entry.id === key)
  if (exact !== undefined) return exact.id
  const matched = models.find((entry) => entry.id.startsWith(key) || entry.id.includes(key))
  if (matched !== undefined) return matched.id
  throw new Error(
    `model ${JSON.stringify(key)} is not one of ${models.map((m) => m.id).join(', ')}`,
  )
}

export function expandKillMemberTargets(board: Board, rawName: string): readonly string[] {
  const lower = rawName.toLowerCase()
  if (board.member(lower) !== null) return [lower]
  return matchGroupMembers(lower, board.memberNames())
}

export function isSwarmStalledForMonitor(members: readonly SwarmMemberRecord[]): boolean {
  const nonAuxiliary = members.filter((member) => !member.killed && !isAuxiliaryMember(member))
  const owners = nonAuxiliary.filter((member) => !isCoordinatorMember(member))
  if (owners.length && owners.every((member) => member.manual_pause)) return false
  return (
    nonAuxiliary.length > 0 &&
    nonAuxiliary.every((member) => {
      const state = deriveMemberState(member)
      return state === 'waiting' || state === 'stopped'
    })
  )
}

export function hasTaskAssignmentThisRound(
  board: Board,
  variant: SwarmPromptVariant = 'base',
): boolean {
  if (variant === 'sizing') return true
  const workers = board
    .workers({ includeKilled: true })
    .filter(
      (member) =>
        getPublicRoleCapabilities(member).countsAsTaskWorker && member.conversation_id !== null,
    )
  const start = board.currentRoundStartSeq()
  return board
    .posts()
    .some(
      (post) =>
        post.seq > start &&
        post.agent === 'coordinator' &&
        workers.some(
          (member) =>
            (!board.isUnread(post.seq, member.name, member.last_read_seq) ||
              (Math.max(member.last_read_seq, member.last_nudged_seq) >= post.seq &&
                (!board.hasDeferredRead(post.seq, member.name) ||
                  board
                    .deliveryDetail(post.seq)
                    .recipients.some(
                      (r) => r.recipient === member.name && r.status === 'admitted',
                    )))) &&
            board.concerns(member, post, { mentionsOnly: true }),
        ),
    )
}

export function isCheckpointPost(text: string): boolean {
  return /^\s*\[checkpoint\]/i.test(text)
}

export function shouldTrackUnaddressedWorkerPost(actor: SwarmMemberRecord): boolean {
  return actor.role !== 'coordinator' && !isAuxiliaryMember(actor)
}

export function hasEffectiveBoardMention(board: Board, actorName: string, text: string): boolean {
  const liveOtherRoster = board
    .allMembers()
    .filter((member) => !member.killed && member.name !== actorName)
    .map((member) => member.name)
  const activeChannels = board
    .listChannels()
    .filter((ch) => !ch.archived)
    .map((ch) => ch.name)
  const effective = parseMentions(text, {
    roster: liveOtherRoster,
    channels: activeChannels,
  })
  return effective.names.length > 0 || effective.all || effective.channels.length > 0
}

export function isCoordinatorSilentOnUnaddressed(
  board: Board,
  options?: { readonly coordinatorDeferredPark?: boolean },
): boolean {
  const coordinator = board.coordinator()
  return (
    coordinator !== null &&
    !coordinator.finished &&
    coordinator.wake_mode !== 'anything' &&
    (deriveMemberState(coordinator) !== 'working' || options?.coordinatorDeferredPark === true)
  )
}

export function shouldWarnUnaddressedPost(
  board: Board,
  actor: SwarmMemberRecord,
  text: string,
  options?: { readonly coordinatorDeferredPark?: boolean },
): boolean {
  if (!shouldTrackUnaddressedWorkerPost(actor) || !/^\s*\[(done|stall|quota)\]/i.test(text)) {
    return false
  }
  if (hasEffectiveBoardMention(board, actor.name, text)) {
    return false
  }
  return isCoordinatorSilentOnUnaddressed(board, options)
}

export function resolveWorkerPromptChannels(
  board: Board,
  target: {
    readonly name: string
    readonly role: SwarmMemberRole
    readonly channels?: readonly string[]
    readonly homeChannel?: string
  },
): { readonly channels?: readonly string[]; readonly homeChannel?: string } {
  if (resolveEffectiveRole({ name: target.name, role: target.role }) !== 'worker') {
    return {}
  }
  const existing = board.member(target.name)
  const rawChannels = target.channels ?? existing?.channels
  if (rawChannels === undefined) return {}
  const normalized = rawChannels.map((ch) => ch.trim().replace(/^#/, '').toLowerCase())
  if (normalized.includes('*')) {
    return { channels: ['*'] }
  }
  const hasExplicit = target.channels !== undefined
  const active = normalized.filter((ch) => {
    if (ch.length === 0 || ch === 'main') return false
    const info = board.getChannel(ch)
    return hasExplicit ? info?.archived !== true : info !== null && !info.archived
  })
  const requestedHome = target.homeChannel?.trim().replace(/^#/, '').toLowerCase()
  if (requestedHome !== undefined && requestedHome !== 'main' && active.includes(requestedHome)) {
    return { channels: active, homeChannel: requestedHome }
  }
  if (existing !== null) {
    const boardHome = board.homeChannelOf(existing)
    if (boardHome !== 'main' && active.includes(boardHome)) {
      return { channels: active, homeChannel: boardHome }
    }
  }
  return { channels: active }
}

export function collectUnreadMentionWarning(
  board: Board,
  wake: WakeEngine,
  actor: SwarmMemberRecord,
  postedSeq: number,
): string | null {
  const current = board.member(actor.name) ?? actor
  if (current.last_read_seq >= postedSeq) {
    return null
  }
  const firstUnread = wake.unreadMentions(current).find((msg) => msg.seq < postedSeq)
  if (firstUnread === undefined) {
    return null
  }
  return `Unread #${String(firstUnread.seq)} calls on you. Call read_board with since=${String(current.last_read_seq)} and no filters to catch up.`
}

export function buildDeferredWaitResult(): SwarmWaitDeferredResult {
  return {
    ok: true as const,
    parked: false as const,
    deferred: true as const,
    reminder: SWARM_SILENT_USER_WAIT_REMINDER,
    text: SWARM_SILENT_USER_WAIT_REMINDER,
    marker: SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
    note: SWARM_SILENT_USER_WAIT_REMINDER,
  }
}

export function recordMemberTurnEnd(
  board: Board,
  closed: boolean,
  memberName: string,
  lastTurnEnd: number,
): void {
  if (closed || !Number.isSafeInteger(lastTurnEnd) || lastTurnEnd < 0) return
  const existing = board.member(memberName)
  if (
    existing === null ||
    (existing.dsh_last_turn_end !== undefined && lastTurnEnd <= existing.dsh_last_turn_end)
  ) {
    return
  }
  board.updateMemberMetadata(memberName, { dsh_last_turn_end: lastTurnEnd })
}

export function isMemberBlockedAfterFinish(
  board: Board,
  member: SwarmMemberRecord | null,
): boolean {
  return board.finished && (member === null || !getRoleCapabilities(member).wakeableAfterFinish)
}

export function assertSwarmToolAllowedWhenFinished(
  board: Board,
  member: SwarmMemberRecord,
  toolName: SwarmToolName,
  rawArgs: Readonly<Record<string, unknown>>,
  isClosing = false,
): void {
  if (!board.finished && !isClosing) return
  if (!board.finished && isClosing && toolName === 'swarm' && rawArgs['action'] === 'add') return
  if (!getRoleCapabilities(member).wakeableAfterFinish) {
    throw new Error('the swarm is finished; reopen it with /swarmit before using swarm tools')
  }
  const action = rawArgs['action']
  if (toolName === 'read_board' || toolName === 'swarm_wait') return
  if (toolName === 'swarm' && (action === 'status' || action === 'models')) return
  throw new Error('the swarm is finished; reopen it with /swarmit before mutating swarm state')
}
