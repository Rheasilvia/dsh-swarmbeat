import type { Board } from '@host/board'
import {
  buildHeadHookNotice,
  getRoleCapabilities,
  isCoordinatorMember,
  isMemberWakeBlocked,
  isNarratorMember,
  type SwarmMemberRecord,
} from '@shared'
import type { SettleTurnResult, StopCheckResult, WakeEngine } from '@host/wake'
import {
  buildDeferredWaitResult,
  isCoordinatorSilentOnUnaddressed,
  recordMemberTurnEnd,
  shouldTrackUnaddressedWorkerPost,
} from './helpers.ts'
import { buildCoordinatorIdleParkNote } from './narrator-guards.ts'
import {
  applyCoordinatorSuggestPrompt,
  applyDeferredTurnSuggestPrompt,
  resolveCoordinatorSuggestPrompt,
  resolveDeferredSuggestPrompt,
  type DeferredParkSnapshot,
} from './prompt-suggestion.ts'
import { stepMentions, type WorkingMentions } from './working-mentions.ts'
import type { SwarmWaitResult } from './tool-outcomes.ts'

export interface TurnStartOptions {
  readonly userInitiated?: boolean
  readonly boardWake?: boolean
}

export interface PreStepMessage {
  readonly source: {
    readonly kind?: string | undefined
    readonly form?: string | undefined
    readonly seqs?: readonly number[]
    readonly reason?: string | undefined
  }
}

export interface PreStepContext {
  readonly step: number
  readonly messages: readonly PreStepMessage[]
}

export interface PreStepOutcome {
  readonly mentions?: WorkingMentions
  readonly headHookText?: string
  readonly recoveryNoticeText?: string
}

interface MemberTurnState {
  userInitiated: boolean
  boardWakeTurn: boolean
  visibleAssistantText: boolean
  selfModelSwitch: boolean
  deferredPark: boolean
  deferredMentionsOnly: boolean
  deferredSuggestPrompt: string | null
  deferredParkSeq: number | null
  turnSetSuggestPrompt: boolean
  unaddressedPostSeq: number | null
  unaddressedPostWarnedSeq: number | null
}

function emptyTurnState(options: TurnStartOptions = {}): MemberTurnState {
  const boardWakeTurn = options.boardWake === true
  const userInitiated = !boardWakeTurn && options.userInitiated === true
  return {
    userInitiated,
    boardWakeTurn,
    visibleAssistantText: false,
    selfModelSwitch: false,
    deferredPark: false,
    deferredMentionsOnly: true,
    deferredSuggestPrompt: null,
    deferredParkSeq: null,
    turnSetSuggestPrompt: false,
    unaddressedPostSeq: null,
    unaddressedPostWarnedSeq: null,
  }
}

function inputMessagesOf(messages: readonly PreStepMessage[]): readonly PreStepMessage[] {
  return messages.filter((msg) => msg.source.form !== 'snapshot')
}

export function isBoardWakeTriggerBatch(messages: readonly PreStepMessage[]): boolean {
  const inputMessages = inputMessagesOf(messages)
  if (inputMessages.length === 0) return false
  const hasBoardWake = inputMessages.some((msg) => msg.source.kind === 'agy-swarm/board-wake')
  const hasNonBoardWake = inputMessages.some((msg) => msg.source.kind !== 'agy-swarm/board-wake')
  return hasBoardWake && !hasNonBoardWake
}

export { buildDeferredWaitResult, recordMemberTurnEnd }

export function executeSwarmWait(
  deps: { readonly board: Board; readonly wake: WakeEngine; readonly turnState: TurnStateTracker },
  actor: SwarmMemberRecord,
  input: {
    readonly since: number
    readonly mentions_only?: boolean | undefined
    readonly suggest_prompt?: string | null | undefined
  },
): SwarmWaitResult {
  const suggestedPrompt = resolveCoordinatorSuggestPrompt(actor, input.suggest_prompt)
  const mentionsOnly =
    input.mentions_only === undefined ? !isNarratorMember(actor) : input.mentions_only !== false
  if (deps.turnState.shouldDeferCoordinatorWait(actor)) {
    deps.turnState.markDeferredPark(actor.name, mentionsOnly, suggestedPrompt, deps.board.head)
    return buildDeferredWaitResult()
  }
  if (suggestedPrompt !== undefined) deps.turnState.clearDeferredPark(actor.name, true)
  if (
    !deps.turnState.hasSelfModelSwitch(actor.name) &&
    deps.wake.unreadMentions(actor).length === 0
  ) {
    const note = deps.turnState.consumeUnaddressedPostWarning(deps.board, actor)
    if (note !== null) {
      return {
        ok: true as const,
        parked: false as const,
        blocked: true as const,
        reason: 'unaddressed_post' as const,
        messages: [] as const,
        note,
      }
    }
  }
  const result = deps.wake.park(actor.name, {
    since: input.since,
    mentionsOnly,
    bypassWaitCheck: deps.turnState.hasSelfModelSwitch(actor.name),
  })
  if (result.parked) {
    const deferred = deps.turnState.deferredParkOf(actor.name)
    deps.turnState.clearDeferredPark(actor.name)
    const activePrompt = suggestedPrompt ?? resolveDeferredSuggestPrompt(deferred, result.since)
    applyCoordinatorSuggestPrompt(deps.board, actor, activePrompt, result.since, {
      clearWhenMissing: true,
    })
    deps.turnState.markTurnSuggestPrompt(actor.name, activePrompt != null)
    const idleNote = isCoordinatorMember(actor)
      ? buildCoordinatorIdleParkNote(deps.board)
      : undefined
    return {
      ok: true as const,
      ...result,
      ...(idleNote !== undefined ? { note: idleNote } : {}),
    }
  }
  return { ok: true as const, ...result }
}

export class TurnStateTracker {
  private readonly states = new Map<string, MemberTurnState>()
  private readonly pendingRecoveryNotices = new Map<string, string>()

  reset(memberName: string, options: TurnStartOptions = {}): void {
    this.states.set(memberName.toLowerCase(), emptyTurnState(options))
  }

  clear(memberName: string): void {
    this.states.delete(memberName.toLowerCase())
  }

  queueRecoveryNotice(memberName: string, notice: string): void {
    this.pendingRecoveryNotices.set(memberName.toLowerCase(), notice)
  }

  clearRecoveryNotices(): void {
    this.pendingRecoveryNotices.clear()
  }

  private consumeRecoveryNotice(memberName: string): string | undefined {
    const lower = memberName.toLowerCase()
    const notice = this.pendingRecoveryNotices.get(lower)
    if (notice !== undefined) this.pendingRecoveryNotices.delete(lower)
    return notice
  }

  private ensure(memberName: string): MemberTurnState {
    const lower = memberName.toLowerCase()
    const existing = this.states.get(lower)
    if (existing !== undefined) return existing
    const created = emptyTurnState()
    this.states.set(lower, created)
    return created
  }

  setVisibleAssistantText(memberName: string, visible: boolean): void {
    this.ensure(memberName).visibleAssistantText = visible
  }
  markSelfModelSwitch(memberName: string): void {
    this.ensure(memberName).selfModelSwitch = true
  }
  hasSelfModelSwitch(memberName: string): boolean {
    return this.states.get(memberName.toLowerCase())?.selfModelSwitch === true
  }

  shouldDeferCoordinatorWait(actor: SwarmMemberRecord): boolean {
    if (!isCoordinatorMember(actor)) return false
    const s = this.states.get(actor.name.toLowerCase())
    return (
      s !== undefined &&
      s.userInitiated &&
      !s.boardWakeTurn &&
      !s.visibleAssistantText &&
      !s.selfModelSwitch
    )
  }

  markDeferredPark(
    name: string,
    mentionsOnly: boolean,
    suggestPrompt?: string,
    seq?: number,
  ): void {
    const state = this.ensure(name)
    state.deferredPark = true
    state.deferredMentionsOnly = mentionsOnly
    state.deferredParkSeq = seq ?? null
    if (suggestPrompt !== undefined) state.deferredSuggestPrompt = suggestPrompt
  }

  clearDeferredPark(memberName: string, keepActive = false): void {
    const state = this.states.get(memberName.toLowerCase())
    if (state === undefined) return
    if (!keepActive) state.deferredPark = false
    state.deferredSuggestPrompt = null
    state.deferredParkSeq = null
  }

  markTurnSuggestPrompt(memberName: string, set: boolean): void {
    this.ensure(memberName).turnSetSuggestPrompt = set
  }

  deferredParkOf(memberName: string): DeferredParkSnapshot {
    const state = this.states.get(memberName.toLowerCase())
    return {
      active: state?.deferredPark === true,
      mentionsOnly: state?.deferredMentionsOnly !== false,
      suggestPrompt: state?.deferredSuggestPrompt ?? null,
      boardSeq: state?.deferredParkSeq ?? null,
    }
  }

  recordWorkerPost(
    memberName: string,
    seq: number,
    outcome: {
      readonly addressed: boolean
      readonly checkpoint: boolean
      readonly warned: boolean
    },
  ): void {
    const state = this.ensure(memberName)
    if (outcome.addressed) {
      state.unaddressedPostSeq = null
      state.unaddressedPostWarnedSeq = null
      return
    }
    if (outcome.checkpoint) return
    state.unaddressedPostSeq = seq
    if (outcome.warned) state.unaddressedPostWarnedSeq = seq
  }

  consumeUnaddressedPostWarning(board: Board, actor: SwarmMemberRecord): string | null {
    if (this.hasSelfModelSwitch(actor.name) || !shouldTrackUnaddressedWorkerPost(actor)) return null
    const state = this.states.get(actor.name.toLowerCase())
    if (
      state === undefined ||
      state.unaddressedPostSeq === null ||
      state.unaddressedPostWarnedSeq === state.unaddressedPostSeq
    ) {
      return null
    }
    const deferredCoord = this.deferredParkOf('coordinator').active
    if (!isCoordinatorSilentOnUnaddressed(board, { coordinatorDeferredPark: deferredCoord })) {
      return null
    }
    const seq = state.unaddressedPostSeq
    state.unaddressedPostWarnedSeq = seq
    return `Your post #${String(seq)} had no @mention, so nobody was woken (@coordinator is in mentions mode). Post a brief follow-up mentioning @coordinator or the next @peer if someone should act or reply; otherwise end your turn again to leave it as a passive note.`
  }

  handlePreStep(
    deps: { readonly board: Board; readonly wake: WakeEngine; readonly isClosed: () => boolean },
    memberName: string,
    context: PreStepContext,
  ): PreStepOutcome | null {
    if (deps.isClosed()) return null
    const member = deps.board.member(memberName)
    if (member === null || isMemberWakeBlocked(member, deps.board.finished)) return null
    const recoveryNoticeText = this.consumeRecoveryNotice(member.name)
    let headHookText: string | undefined
    if (context.step === 1) {
      const inputMessages = inputMessagesOf(context.messages)
      if (inputMessages.length > 0) {
        const state = this.ensure(member.name)
        if (isBoardWakeTriggerBatch(inputMessages)) {
          state.boardWakeTurn = true
          state.userInitiated = false
        } else {
          state.boardWakeTurn = false
          state.userInitiated = inputMessages.some((msg) => msg.source.kind === 'user')
          const head = deps.board.head
          headHookText = buildHeadHookNotice(head, member.last_read_seq)
          deps.wake.nudge(member.name, head, false)
        }
      }
    }
    const mentions =
      !getRoleCapabilities(member).requiresBoardToolUnlock || member.boardToolsUnlocked
        ? stepMentions(deps.wake, member, context)
        : undefined
    if (!mentions && headHookText === undefined && recoveryNoticeText === undefined) return null
    return {
      ...(mentions ? { mentions } : {}),
      ...(headHookText !== undefined ? { headHookText } : {}),
      ...(recoveryNoticeText !== undefined ? { recoveryNoticeText } : {}),
    }
  }

  async settleTurn(
    deps: {
      readonly board: Board
      readonly wake: WakeEngine
      readonly isClosed: () => boolean
      readonly markFirstTurnUnlockPending: (name: string) => void
      readonly emitStateChanged: () => void
    },
    memberName: string,
    options: { readonly finished?: boolean; readonly bypassParkGuard?: boolean } = {},
  ): Promise<SettleTurnResult> {
    if (deps.isClosed()) return { action: 'none' }
    const current = deps.board.member(memberName)
    if (current === null || isMemberWakeBlocked(current, deps.board.finished)) {
      return { action: 'none' }
    }
    const bypassParkGuard = options.bypassParkGuard ?? this.hasSelfModelSwitch(memberName)
    const deferred = this.deferredParkOf(memberName)
    const boardToolsLocked =
      getRoleCapabilities(current).requiresBoardToolUnlock && !current.boardToolsUnlocked
    const settled = await deps.wake.settleAfterTurn(memberName, {
      ...options,
      bypassParkGuard,
      ...(boardToolsLocked ? { boardToolsLocked: true } : {}),
      ...(deferred.active
        ? { deferredPark: true, deferredMentionsOnly: deferred.mentionsOnly }
        : {}),
    })
    const latest = deps.board.member(memberName)
    if (deps.isClosed() || latest === null || isMemberWakeBlocked(latest, deps.board.finished)) {
      return { action: 'none' }
    }
    if (settled.action === 'parked') {
      const waitSince = deps.board.member(memberName)?.wait_since ?? deps.board.head
      const explicitInTurn =
        this.states.get(memberName.toLowerCase())?.turnSetSuggestPrompt === true
      applyDeferredTurnSuggestPrompt(deps.board, current, deferred, waitSince, explicitInTurn)
    }
    this.clearDeferredPark(memberName)
    deps.markFirstTurnUnlockPending(memberName)
    deps.emitStateChanged()
    return settled
  }

  checkStop(
    deps: { readonly board: Board; readonly wake: WakeEngine },
    memberName: string,
  ): StopCheckResult {
    if (this.hasSelfModelSwitch(memberName)) return { allow: true }
    const member = deps.board.member(memberName)
    if (member === null || isMemberWakeBlocked(member, deps.board.finished)) return { allow: true }
    if (getRoleCapabilities(member).requiresBoardToolUnlock && !member.boardToolsUnlocked) {
      return { allow: true }
    }
    const wakeGuard = deps.wake.checkStop(memberName)
    if (!wakeGuard.allow) {
      this.clearDeferredPark(memberName)
      return wakeGuard
    }
    const note = this.consumeUnaddressedPostWarning(deps.board, member)
    if (note !== null) {
      this.clearDeferredPark(memberName)
      return { allow: false, unread: [], note, reason: 'unaddressed_post' }
    }
    return { allow: true }
  }
}
