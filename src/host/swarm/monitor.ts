import type { Board } from '@host/board'
import { errorMessage } from '@host/platform'
import { deriveMemberState, isMemberWakeBlocked, type SwarmMemberRecord } from '@shared'
import { buildMonitorTickPrompt } from '@host/agent'
import type { WakeLogger } from '@host/wake'
import type { SwarmAgentAdapter, SwarmTurnDelivery } from './adapter.ts'
import { isSwarmStalledForMonitor } from './helpers.ts'

export interface MonitorTimerRegistryDeps {
  readonly board: Board
  readonly adapter: SwarmAgentAdapter
  readonly logger: WakeLogger
  readonly intervalMs: number
  readonly isClosed: () => boolean
  readonly canRunActiveTick?: () => boolean
  readonly getGeneration?: () => number
}

function isMonitorStoppedOrBusy(member: SwarmMemberRecord): boolean {
  return (
    isMemberWakeBlocked(member, false) ||
    member.paused ||
    member.phase === 'failed' ||
    deriveMemberState(member) === 'working'
  )
}

export class MonitorTimerRegistry {
  readonly #deps: MonitorTimerRegistryDeps
  readonly #active = new Set<string>()
  readonly #ticks = new Map<string, symbol>()

  constructor(deps: MonitorTimerRegistryDeps) {
    this.#deps = deps
  }

  #canRun(): boolean {
    const d = this.#deps
    return !d.isClosed() && !d.board.finished && (d.canRunActiveTick?.() ?? true)
  }

  start(name: string): void {
    const d = this.#deps
    const lower = name.toLowerCase()
    if (d.isClosed() || this.#active.has(lower) || !(d.canRunActiveTick?.() ?? true)) return
    this.#active.add(lower)
    d.adapter.startMonitorTimer(lower, d.intervalMs, () => {
      if (d.isClosed() || d.board.finished) return
      if (!(d.canRunActiveTick?.() ?? true)) {
        this.stop(lower)
        return
      }
      const current = d.board.member(lower)
      if (current === null || current.killed || current.retired === true) {
        this.stop(lower)
        return
      }
      if (this.#ticks.has(lower) || isMonitorStoppedOrBusy(current)) return
      if (!isSwarmStalledForMonitor(d.board.allMembers())) return
      void this.#dispatchTick(lower, { ...current }, d.getGeneration?.() ?? 0)
    })
  }

  stop(name: string): void {
    const lower = name.toLowerCase()
    this.#active.delete(lower)
    this.#ticks.delete(lower)
    this.#deps.adapter.stopMonitorTimer(lower)
  }

  stopAll(): void {
    for (const timerName of [...this.#active]) this.stop(timerName)
    this.#ticks.clear()
  }

  syncActive(executorName: string | null): void {
    const target = executorName !== null ? executorName.toLowerCase() : null
    for (const active of [...this.#active]) {
      if (active !== target) this.stop(active)
    }
    if (target !== null && !this.#active.has(target)) this.start(target)
  }

  async #dispatchTick(lower: string, before: SwarmMemberRecord, tickGen: number): Promise<void> {
    const d = this.#deps
    const token = Symbol('monitor-tick')
    this.#ticks.set(lower, token)
    const epoch = d.board.roundEpoch
    const origin = d.adapter.memberTurn?.(before)
    let woken: SwarmMemberRecord | undefined
    const genValid = () =>
      this.#ticks.get(lower) === token &&
      (d.getGeneration === undefined || d.getGeneration() === tickGen)
    const ownsWake = () => {
      if (
        !woken ||
        d.isClosed() ||
        d.board.finished ||
        d.board.roundEpoch !== epoch ||
        d.board.member(lower) !== woken ||
        isMemberWakeBlocked(woken, d.board.finished) ||
        woken.paused ||
        deriveMemberState(woken) !== 'working' ||
        woken.dsh_session_id !== before.dsh_session_id ||
        woken.conversation_id !== before.conversation_id
      )
        return false
      const turn = d.adapter.memberTurn?.(woken)
      const activeTick = this.#ticks.get(lower)
      return (
        (activeTick === undefined || activeTick === token) &&
        (origin == null || turn == null || origin === turn)
      )
    }
    try {
      if (!this.#canRun() || !genValid()) return
      const latest = d.board.member(lower)
      if (latest === null || isMonitorStoppedOrBusy(latest)) return
      woken = d.board.transitionMember(lower, { type: 'wake' })
      if (!this.#canRun() || !genValid()) {
        if (ownsWake()) this.#rollbackWake(lower, before)
        return
      }
      const delivery: SwarmTurnDelivery = {
        kind: 'monitor_tick',
        reason: 'monitor_tick',
        text: buildMonitorTickPrompt(),
        messages: [],
        triggerSeq: null,
        seqs: [],
      }
      await d.adapter.deliverTurn(woken, delivery, () => {
        if (!ownsWake()) return null
        if (this.#canRun() && genValid() && isSwarmStalledForMonitor(d.board.allMembers()))
          return delivery
        this.#rollbackWake(lower, before)
        return null
      })
    } catch (error: unknown) {
      d.logger.error(`monitor ${lower} tick failed: ${errorMessage(error)}`)
      if (ownsWake()) this.#rollbackWake(lower, before)
    } finally {
      if (this.#ticks.get(lower) === token) this.#ticks.delete(lower)
    }
  }

  #rollbackWake(lower: string, before: SwarmMemberRecord): void {
    const d = this.#deps
    try {
      if (deriveMemberState(before) === 'stopped') {
        d.board.transitionMember(lower, { type: 'stop', waitSince: before.wait_since })
      } else {
        d.board.transitionMember(lower, {
          type: 'park',
          since: before.wait_since,
          mentionsOnly: before.wake_mode !== 'anything',
        })
      }
    } catch (rollbackError: unknown) {
      d.logger.warn(`monitor ${lower} wake rollback failed: ${errorMessage(rollbackError)}`)
    }
  }
}
