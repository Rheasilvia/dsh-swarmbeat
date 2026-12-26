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
import { buildCoordinatorIdleParkNote } from './commands/guards.ts'
import {
  applyCoordinatorSuggestPrompt,
  applyDeferredTurnSuggestPrompt,
  resolveCoordinatorSuggestPrompt,
  resolveDeferredSuggestPrompt,
  type DeferredParkSnapshot,
} from './commands/guards.ts'
import { stepMentions, type WorkingMentions } from './mentions.ts'
import type { SwarmWaitResult } from './commands/outcomes.ts'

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
  uInit: boolean
  bWake: boolean
  visText: boolean
  selfSw: boolean
  dPark: boolean
  dMent: boolean
  dPrompt: string | null
  dSeq: number | null
  setPrompt: boolean
  unSeq: number | null
  warnSeq: number | null
}

function emptyTurnState(options: TurnStartOptions = {}): MemberTurnState {
  const bWake = options.boardWake === true
  return {
    uInit: !bWake && options.userInitiated === true,
    bWake,
    visText: false,
    selfSw: false,
    dPark: false,
    dMent: true,
    dPrompt: null,
    dSeq: null,
    setPrompt: false,
    unSeq: null,
    warnSeq: null,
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
  const { board, wake, turnState } = deps
  const suggestedPrompt = resolveCoordinatorSuggestPrompt(actor, input.suggest_prompt)
  const mentionsOnly =
    input.mentions_only === undefined ? !isNarratorMember(actor) : input.mentions_only !== false
  const block = (reason: 'unaddressed_post' | 'no_active_workers', note: string) => ({
    ok: true as const,
    parked: false as const,
    blocked: true as const,
    reason,
    messages: [] as const,
    note,
  })
  if (turnState.shouldDeferCoordinatorWait(actor)) {
    const idleNote = !wake.hasPendingWakes() ? buildCoordinatorIdleParkNote(board, true) : undefined
    if (idleNote !== undefined) return block('no_active_workers', idleNote)
    turnState.markDeferredPark(actor.name, mentionsOnly, suggestedPrompt, board.head)
    return buildDeferredWaitResult()
  }
  if (suggestedPrompt !== undefined) turnState.clearDeferredPark(actor.name, true)
  if (!turnState.hasSelfModelSwitch(actor.name) && wake.unreadMentions(actor).length === 0) {
    const note = turnState.consumeUnaddressedPostWarning(actor)
    if (note !== null) return block('unaddressed_post', note)
  }
  const result = wake.park(actor.name, {
    since: input.since,
    mentionsOnly,
    bypassWaitCheck: turnState.hasSelfModelSwitch(actor.name),
  })
  if (result.parked) {
    const deferred = turnState.deferredParkOf(actor.name)
    turnState.clearDeferredPark(actor.name)
    const activePrompt = suggestedPrompt ?? resolveDeferredSuggestPrompt(deferred, result.since)
    applyCoordinatorSuggestPrompt(board, actor, activePrompt, result.since, {
      clearWhenMissing: true,
    })
    turnState.markTurnSuggestPrompt(actor.name, activePrompt != null)
    const idleNote = isCoordinatorMember(actor) ? buildCoordinatorIdleParkNote(board) : undefined
    return {
      ok: true as const,
      ...result,
      ...(idleNote !== undefined ? { note: idleNote } : {}),
    }
  }
  return { ok: true as const, ...result }
}

export class TurnStateTracker {
  readonly #board: Board
  readonly #wake: WakeEngine
  readonly #isClosed: () => boolean
  readonly #states = new Map<string, MemberTurnState>()
  readonly #notices = new Map<string, string>()

  constructor(board: Board, wake: WakeEngine, isClosed: () => boolean) {
    this.#board = board
    this.#wake = wake
    this.#isClosed = isClosed
  }

  reset(memberName: string, options: TurnStartOptions = {}): void {
    this.#states.set(memberName.toLowerCase(), emptyTurnState(options))
  }

  clear(memberName: string): void {
    this.#states.delete(memberName.toLowerCase())
  }

  queueRecoveryNotice(memberName: string, notice: string): void {
    this.#notices.set(memberName.toLowerCase(), notice)
  }

  clearRecoveryNotices(): void {
    this.#notices.clear()
  }

  #consumeRecoveryNotice(memberName: string): string | undefined {
    const lower = memberName.toLowerCase()
    const notice = this.#notices.get(lower)
    if (notice !== undefined) this.#notices.delete(lower)
    return notice
  }

  #ensure(memberName: string): MemberTurnState {
    const lower = memberName.toLowerCase()
    const existing = this.#states.get(lower)
    if (existing !== undefined) return existing
    const created = emptyTurnState()
    this.#states.set(lower, created)
    return created
  }

  setVisibleAssistantText(memberName: string, visible: boolean): void {
    this.#ensure(memberName).visText = visible
  }
  markSelfModelSwitch(memberName: string): void {
    this.#ensure(memberName).selfSw = true
  }
  hasSelfModelSwitch(memberName: string): boolean {
    return this.#states.get(memberName.toLowerCase())?.selfSw === true
  }

  shouldDeferCoordinatorWait(actor: SwarmMemberRecord): boolean {
    if (!isCoordinatorMember(actor)) return false
    const s = this.#states.get(actor.name.toLowerCase())
    return s !== undefined && s.uInit && !s.bWake && !s.visText && !s.selfSw
  }

  markDeferredPark(
    name: string,
    mentionsOnly: boolean,
    suggestPrompt?: string,
    seq?: number,
  ): void {
    const state = this.#ensure(name)
    state.dPark = true
    state.dMent = mentionsOnly
    state.dSeq = seq ?? null
    if (suggestPrompt !== undefined) state.dPrompt = suggestPrompt
  }

  clearDeferredPark(memberName: string, keepActive = false): void {
    const state = this.#states.get(memberName.toLowerCase())
    if (state === undefined) return
    if (!keepActive) state.dPark = false
    state.dPrompt = null
    state.dSeq = null
  }

  markTurnSuggestPrompt(memberName: string, set: boolean): void {
    this.#ensure(memberName).setPrompt = set
  }

  deferredParkOf(memberName: string): DeferredParkSnapshot {
    const state = this.#states.get(memberName.toLowerCase())
    return {
      active: state?.dPark === true,
      mentionsOnly: state?.dMent !== false,
      suggestPrompt: state?.dPrompt ?? null,
      boardSeq: state?.dSeq ?? null,
    }
  }

  recordWorkerPost(
    memberName: string,
    seq: number,
    outcome: {
      readonly addressed: boolean
      readonly checkpoint: boolean
    },
  ): void {
    const state = this.#ensure(memberName)
    if (outcome.addressed) {
      state.unSeq = null
      state.warnSeq = null
      return
    }
    if (outcome.checkpoint) return
    state.unSeq = seq
  }

  consumeUnaddressedPostWarning(actor: SwarmMemberRecord): string | null {
    if (this.hasSelfModelSwitch(actor.name) || !shouldTrackUnaddressedWorkerPost(actor)) return null
    const state = this.#states.get(actor.name.toLowerCase())
    if (state === undefined || state.unSeq === null || state.warnSeq === state.unSeq) return null
    const deferredCoord = this.deferredParkOf('coordinator').active
    if (
      !isCoordinatorSilentOnUnaddressed(this.#board, { coordinatorDeferredPark: deferredCoord })
    ) {
      return null
    }
    const seq = state.unSeq
    state.warnSeq = seq
    return `Your post #${String(seq)} had no @mention, so nobody was woken (@coordinator is in mentions mode). Post a brief follow-up mentioning @coordinator or the next @peer if someone should act or reply; otherwise end your turn again to leave it as a passive note.`
  }

  #activeMember(memberName: string): SwarmMemberRecord | null {
    if (this.#isClosed()) return null
    const member = this.#board.member(memberName)
    return member === null || isMemberWakeBlocked(member, this.#board.finished) ? null : member
  }

  #boardToolsLocked(member: SwarmMemberRecord): boolean {
    return getRoleCapabilities(member).requiresBoardToolUnlock && !member.boardToolsUnlocked
  }

  handlePreStep(memberName: string, context: PreStepContext): PreStepOutcome | null {
    const member = this.#activeMember(memberName)
    if (member === null) return null
    const recoveryNoticeText = this.#consumeRecoveryNotice(member.name)
    let headHookText: string | undefined
    if (context.step === 1) {
      const inputMessages = inputMessagesOf(context.messages)
      if (inputMessages.length > 0) {
        const state = this.#ensure(member.name)
        if (isBoardWakeTriggerBatch(inputMessages)) {
          state.bWake = true
          state.uInit = false
        } else {
          state.bWake = false
          state.uInit = inputMessages.some((msg) => msg.source.kind === 'user')
          const head = this.#board.head
          headHookText = buildHeadHookNotice(head, member.last_read_seq)
          this.#wake.nudge(member.name, head, false)
        }
      }
    }
    const mentions = this.#boardToolsLocked(member)
      ? undefined
      : stepMentions(this.#wake, member, context)
    if (!mentions && headHookText === undefined && recoveryNoticeText === undefined) return null
    return {
      ...(mentions ? { mentions } : {}),
      ...(headHookText !== undefined ? { headHookText } : {}),
      ...(recoveryNoticeText !== undefined ? { recoveryNoticeText } : {}),
    }
  }

  async settleTurn(
    markFirstTurnUnlockPending: (name: string) => void,
    emitStateChanged: () => void,
    memberName: string,
    options: { readonly finished?: boolean; readonly bypassParkGuard?: boolean } = {},
  ): Promise<SettleTurnResult> {
    const current = this.#activeMember(memberName)
    if (current === null) return { action: 'none' }
    const bypassParkGuard = options.bypassParkGuard ?? this.hasSelfModelSwitch(memberName)
    const deferred = this.deferredParkOf(memberName)
    const settled = await this.#wake.settleAfterTurn(memberName, {
      ...options,
      bypassParkGuard,
      ...(this.#boardToolsLocked(current) ? { boardToolsLocked: true } : {}),
      ...(deferred.active
        ? { deferredPark: true, deferredMentionsOnly: deferred.mentionsOnly }
        : {}),
    })
    if (this.#activeMember(memberName) === null) return { action: 'none' }
    if (settled.action === 'parked') {
      const waitSince = this.#board.member(memberName)?.wait_since ?? this.#board.head
      const explicitInTurn = this.#states.get(memberName.toLowerCase())?.setPrompt === true
      applyDeferredTurnSuggestPrompt(this.#board, current, deferred, waitSince, explicitInTurn)
    }
    this.clearDeferredPark(memberName)
    markFirstTurnUnlockPending(memberName)
    emitStateChanged()
    return settled
  }

  checkStop(memberName: string): StopCheckResult {
    if (this.hasSelfModelSwitch(memberName)) return { allow: true }
    const member = this.#activeMember(memberName)
    if (member === null || this.#boardToolsLocked(member)) return { allow: true }
    const wakeGuard = this.#wake.checkStop(memberName)
    if (!wakeGuard.allow) {
      this.clearDeferredPark(memberName)
      return wakeGuard
    }
    const note = this.consumeUnaddressedPostWarning(member)
    if (note !== null) {
      this.clearDeferredPark(memberName)
      return { allow: false, unread: [], note, reason: 'unaddressed_post' }
    }
    return { allow: true }
  }
}
