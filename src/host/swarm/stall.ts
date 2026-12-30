import { z } from 'zod'
import type { Board } from '@host/board'
import { buildMonitorTickPrompt } from '@host/agent'
import { errorMessage } from '@host/platform'
import type { WakeLogger } from '@host/wake'
import type { SwarmAgentAdapter, SwarmTurnDelivery } from './adapter.ts'
import { assessStall, available } from './monitor.ts'
import {
  deriveMemberState,
  isAuxiliaryMember,
  activeMonitorExecutor,
  SWARM_MONITOR_MODES,
  type BoardPostRecord,
  type SwarmMemberRecord,
  type SwarmMonitorMode,
  type SwarmStallAlert,
} from '@shared'

export const DEFAULT_PASSIVE_STALL_THRESHOLD_MS = 1_200_000
const MAX_PASSIVE_CHECK_INTERVAL_MS = 30_000
const MIN_PASSIVE_CHECK_INTERVAL_MS = 1_000

export const SwarmMonitorArgsSchema = z.object({
  mode: z.enum(SWARM_MONITOR_MODES),
  threshold_ms: z.number().int().positive().max(86_400_000).optional(),
})

export type SwarmMonitorArgs = z.infer<typeof SwarmMonitorArgsSchema>

export interface SwarmMonitorToolOutcome {
  readonly ok: true
  readonly mode: SwarmMonitorMode
  readonly threshold_ms: number
  readonly active_monitor: string | null
  readonly stall_alert: SwarmStallAlert | null
  readonly note: string
  readonly open_board: string
}

export interface StallControllerDeps {
  readonly board: Board
  readonly adapter: SwarmAgentAdapter
  readonly logger: WakeLogger
  readonly intervalMs: number
  readonly isClosed: () => boolean
  readonly getMaxLiveWorkers: () => number
  readonly hasPendingWork: () => boolean
  readonly emitStateChanged: () => void
}

interface Tick {
  readonly key: string
  readonly executor: SwarmMemberRecord
  readonly session: string | null | undefined
  alertSeq?: number
}

export class StallController {
  readonly #deps: StallControllerDeps
  #timer: ReturnType<typeof setInterval> | undefined
  #schedule = ''
  #tick: Tick | undefined
  #dispatching = false
  #since = Date.now()
  #mounted = false

  constructor(deps: StallControllerDeps) {
    this.#deps = deps
  }

  #executor() {
    return activeMonitorExecutor(this.#deps.board.allMembers())
  }

  #mode(): SwarmMonitorMode {
    return this.#deps.board.monitorMode ?? (this.#executor() ? 'active' : 'passive')
  }

  #thresholdMs(): number {
    return this.#deps.board.monitorThresholdMs ?? DEFAULT_PASSIVE_STALL_THRESHOLD_MS
  }

  #activeNote(): string | null {
    if (this.#mode() !== 'active') return null
    const executor = this.#executor()
    if (executor === null) {
      const live = this.#deps.board.liveWorkerCount()
      const max = this.#deps.getMaxLiveWorkers()
      return `No live Monitor. Capacity ${String(live)}/${String(max)}. Add one or switch to passive/off.`
    }
    if (executor.manual_pause || executor.paused || executor.phase === 'failed') {
      return `Monitor @${executor.name} unavailable. Resume or switch its model.`
    }
    return null
  }

  syncRuntimeState(): void {
    const { board, isClosed, intervalMs } = this.#deps
    const mode = this.#mode()
    board.setMonitorStatusNote(this.#activeNote())
    if (mode !== 'passive') board.setStallAlert(null)
    const interval =
      mode === 'active' && this.#executor()
        ? intervalMs
        : mode === 'passive'
          ? Math.min(
              MAX_PASSIVE_CHECK_INTERVAL_MS,
              Math.max(MIN_PASSIVE_CHECK_INTERVAL_MS, Math.floor(this.#thresholdMs() / 2)),
            )
          : 0
    if (isClosed() || board.finished || !interval) return this.onFinishOrClose()
    const schedule = mode + interval
    if (this.#schedule === schedule) return
    clearInterval(this.#timer)
    this.#schedule = schedule
    const timer = setInterval(() => {
      if (this.#timer !== timer || isClosed() || board.finished) return
      const executor = mode === 'active' ? this.#executor() : null
      if (this.#mode() !== mode || (mode === 'active' && !executor)) return this.syncRuntimeState()
      this.#evaluate(executor)
    }, interval)
    this.#timer = timer
    timer.unref?.()
    const recovery = board.mountRecovery
    if (
      !this.#mounted &&
      mode === 'passive' &&
      recovery.lastActivity &&
      !recovery.interrupted.length
    ) {
      this.#since = Math.max(
        recovery.lastActivity,
        Date.parse(board.posts().at(-1)?.time ?? '') || 0,
        ...board.tasksSnapshot().tasks.map((t) => Date.parse(t.updated_at) || 0),
      )
      this.#evaluate(null)
    }
    this.#mounted = true
  }

  setMode(
    mode: SwarmMonitorMode,
    thresholdMs?: number,
  ): {
    readonly mode: SwarmMonitorMode
    readonly threshold_ms: number
    readonly active_monitor: string | null
    readonly stall_alert: SwarmStallAlert | null
    readonly note: string
  } {
    this.recordProgress()
    this.#deps.board.setMonitorConfig(mode, thresholdMs)
    this.syncRuntimeState()
    const executor = mode === 'active' ? this.#executor() : null
    const statusNote = this.#activeNote()
    const note =
      mode === 'off'
        ? 'Monitor disabled. Members retained.'
        : mode === 'passive'
          ? `Passive threshold ${String(this.#thresholdMs())}ms.`
          : (statusNote ?? `Active monitor bound to @${executor!.name}.`)
    this.#deps.emitStateChanged()
    return {
      mode,
      threshold_ms: this.#thresholdMs(),
      active_monitor: executor?.name ?? null,
      stall_alert: this.#deps.board.stallAlert,
      note,
    }
  }

  recordProgress(): void {
    this.#since = Date.now()
    this.#tick = undefined
    this.#deps.board.setStallAlert(null)
  }

  onFinishOrClose(): void {
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#schedule = ''
    this.recordProgress()
  }

  hasActiveMonitor(): boolean {
    const executor = this.#executor()
    return (
      !this.#deps.isClosed() &&
      !this.#deps.board.finished &&
      this.#mode() === 'active' &&
      this.#timer !== undefined &&
      executor !== null &&
      available(executor)
    )
  }

  endTurn(name: string): void {
    if (this.#tick?.executor.name === name && !this.#tick.alertSeq) this.#tick = undefined
  }

  canDeliverAlert(seq: number, recipient: SwarmMemberRecord): boolean {
    const { board } = this.#deps
    const tick = this.#tick
    if (tick?.alertSeq !== seq || !this.#current(tick) || !available(recipient)) return false
    const incident = assessStall(board, recipient)
    return incident?.key === tick.key && incident.targets.has(recipient.name)
  }

  prepareAlert(actor: SwarmMemberRecord, text: string, to: readonly string[], kind?: string) {
    const mode = this.#mode()
    if (mode !== 'active') {
      throw new Error(`monitor cannot post while monitor mode is "${mode}"`)
    }
    const board = this.#deps.board
    if (to.some((t) => t === '@all' || t.startsWith('@#')))
      throw new Error('monitor cannot broadcast to @all or channels')
    if (to.length !== 1 || !to[0]?.startsWith('@'))
      throw new Error('monitor must address exactly one actionable member')
    const name = to[0].slice(1)
    const targetMember = board.member(name)
    if (
      targetMember === null ||
      targetMember.killed ||
      targetMember.retired === true ||
      isAuxiliaryMember(targetMember)
    ) {
      throw new Error('monitor can only address one live non-auxiliary member')
    }
    const start = board.currentRoundStartSeq()
    let cited = false
    for (const match of text.matchAll(/(?:^|[^\w@#])#(\d+)\b/gu)) {
      const seq = Number(match[1])
      if (!board.hasPostSeq(seq)) throw new Error(`unknown #${String(seq)} in monitor report`)
      if (seq > start) cited = true
    }
    if (!cited) throw new Error('monitor must cite at least one #seq in this round')
    if (kind !== 'stall' && (kind !== undefined || !/^\s*\[stall\]/i.test(text)))
      throw new Error('monitor must send a [stall] alert')
    const tick = this.#tick
    if (!tick || tick.executor !== actor) throw new Error('monitor needs a current host Tick')
    const beforeCommit = () => {
      if (!this.#current(tick) || tick.alertSeq || deriveMemberState(actor) !== 'working')
        throw new Error('monitor Tick expired or already reported')
      const incident = this.#incident()
      if (incident?.key !== tick.key || !incident.targets.has(name))
        throw new Error('monitor needs a current actionable target')
    }
    beforeCommit()
    return {
      monitorAlert: true as const,
      beforeCommit,
      onCommitted: (post: BoardPostRecord) => {
        tick.alertSeq = post.seq
      },
    }
  }

  #incident() {
    const d = this.#deps
    return d.isClosed() || d.board.finished || d.hasPendingWork() ? null : assessStall(d.board)
  }

  #evaluate(executor: SwarmMemberRecord | null): void {
    const { board } = this.#deps
    const incident = this.#incident()
    if (!incident) {
      this.#since = Date.now()
      if (board.stallAlert) {
        board.setStallAlert(null)
        this.#deps.emitStateChanged()
      }
      return
    }
    const elapsed = Date.now() - this.#since
    if (executor) {
      if (
        elapsed < this.#deps.intervalMs ||
        this.#dispatching ||
        !available(executor) ||
        deriveMemberState(executor) === 'working' ||
        board.monitorTickKey === incident.key ||
        !incident.hasEvidence
      )
        return
      void this.#dispatch({
        key: incident.key,
        executor,
        session: executor.dsh_session_id ?? executor.conversation_id,
      })
      return
    }
    if (board.stallAlert?.incident_key === incident.key || elapsed < this.#thresholdMs()) return
    board.setStallAlert({
      incident_key: incident.key,
      since_iso: new Date(this.#since).toISOString(),
      board_seq: board.head,
      reason: `All active members have waited for ${String(Math.round(elapsed / 60_000))}m with unfinished work.`,
      idle_ms: elapsed,
    })
    this.#deps.emitStateChanged()
  }

  #current(tick: Tick): boolean {
    const { executor } = tick
    return (
      this.#tick === tick &&
      !this.#deps.isClosed() &&
      !this.#deps.board.finished &&
      this.#mode() === 'active' &&
      this.#executor() === executor &&
      available(executor) &&
      (executor.dsh_session_id ?? executor.conversation_id) === tick.session
    )
  }

  async #dispatch(tick: Tick) {
    const { board, adapter, logger, isClosed } = this.#deps
    const { executor } = tick
    const valid = () => this.#current(tick) && this.#incident()?.key === tick.key
    const before = { ...executor }
    const { name } = before
    const epoch = board.roundEpoch
    const origin = adapter.memberTurn?.(before)
    const ownsWake = () => {
      const turn = adapter.memberTurn?.(executor)
      return (
        !isClosed() &&
        !board.finished &&
        board.roundEpoch === epoch &&
        board.member(name) === executor &&
        available(executor) &&
        deriveMemberState(executor) === 'working' &&
        executor.dsh_session_id === before.dsh_session_id &&
        executor.conversation_id === before.conversation_id &&
        (origin == null || turn == null || origin === turn)
      )
    }
    let sent = false
    this.#dispatching = true
    this.#tick = tick
    try {
      board.transitionMember(name, { type: 'wake' })
      if (!valid()) return
      const delivery: SwarmTurnDelivery = {
        kind: 'monitor_tick',
        reason: 'monitor_tick',
        text: buildMonitorTickPrompt(),
        messages: [],
        triggerSeq: null,
        seqs: [],
      }
      let cancelled = false
      await adapter.deliverTurn(executor, delivery, () => {
        cancelled = !ownsWake() || !valid()
        return cancelled ? null : delivery
      })
      sent = !cancelled
      if (sent && !isClosed() && !board.finished && board.roundEpoch === epoch)
        board.monitorTickKey = tick.key
    } catch (error) {
      logger.error(`monitor ${name} tick failed: ${errorMessage(error)}`)
    } finally {
      this.#dispatching = false
      if (!sent && this.#tick === tick) this.#tick = undefined
      if (!sent && ownsWake()) {
        board.transitionMember(
          name,
          before.status === 'stopped'
            ? { type: 'stop', waitSince: before.wait_since }
            : {
                type: 'park',
                since: before.wait_since,
                mentionsOnly: before.wake_mode !== 'anything',
              },
        )
      }
    }
  }
}
