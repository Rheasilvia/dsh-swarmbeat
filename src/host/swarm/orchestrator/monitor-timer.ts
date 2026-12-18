import type { Board } from '@host/board'
import { deriveMemberState, isMonitorMember, type SwarmMemberRecord } from '@shared'
import { buildMonitorTickPrompt } from '@shared/prompts'
import type { WakeLogger } from '@host/wake'
import type { SwarmAgentAdapter, SwarmTurnDelivery } from '../adapter.ts'
import { isSwarmStalledForMonitor } from './helpers.ts'

export interface MonitorTimerRegistryDeps {
  readonly board: Board
  readonly adapter: SwarmAgentAdapter
  readonly logger: WakeLogger
  readonly intervalMs: number
  readonly isClosed: () => boolean
}

export class MonitorTimerRegistry {
  private readonly board: Board
  private readonly adapter: SwarmAgentAdapter
  private readonly logger: WakeLogger
  private readonly intervalMs: number
  private readonly isClosed: () => boolean
  private readonly activeTimers = new Set<string>()
  private readonly inFlightTicks = new Map<string, symbol>()

  constructor(deps: MonitorTimerRegistryDeps) {
    this.board = deps.board
    this.adapter = deps.adapter
    this.logger = deps.logger
    this.intervalMs = deps.intervalMs
    this.isClosed = deps.isClosed
  }

  start(name: string): void {
    const lower = name.toLowerCase()
    if (this.isClosed() || this.activeTimers.has(lower)) return
    this.activeTimers.add(lower)
    this.adapter.startMonitorTimer(lower, this.intervalMs, () => {
      if (this.isClosed() || this.board.finished) return
      const current = this.board.member(lower)
      if (current === null || current.killed) {
        this.stop(lower)
        return
      }
      if (
        this.inFlightTicks.has(lower) ||
        current.paused ||
        current.phase === 'failed' ||
        deriveMemberState(current) === 'working'
      ) {
        return
      }
      if (!isSwarmStalledForMonitor(this.board.allMembers())) return
      void this.dispatchTick(lower, { ...current })
    })
  }

  stop(name: string): void {
    const lower = name.toLowerCase()
    this.activeTimers.delete(lower)
    this.inFlightTicks.delete(lower)
    this.adapter.stopMonitorTimer(lower)
  }

  stopAll(): void {
    for (const timerName of [...this.activeTimers]) {
      this.stop(timerName)
    }
    this.inFlightTicks.clear()
  }

  resumeLive(): void {
    if (this.isClosed() || this.board.finished) return
    for (const member of this.board.allMembers()) {
      if (!member.killed && isMonitorMember(member)) {
        this.start(member.name)
      }
    }
  }

  private async dispatchTick(lower: string, before: SwarmMemberRecord): Promise<void> {
    const token = Symbol('monitor-tick')
    this.inFlightTicks.set(lower, token)
    let transitioned = false
    try {
      if (this.isClosed() || this.board.finished) return
      const latest = this.board.member(lower)
      if (
        latest === null ||
        latest.killed ||
        latest.paused ||
        latest.phase === 'failed' ||
        deriveMemberState(latest) === 'working'
      ) {
        return
      }
      const woken = this.board.transitionMember(lower, { type: 'wake' })
      transitioned = true
      if (this.isClosed() || this.board.finished) {
        this.rollbackWake(lower, before)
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
      await this.adapter.deliverTurn(woken, delivery)
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      this.logger.error(`monitor ${lower} tick failed: ${detail}`)
      if (transitioned && !this.isClosed() && !this.board.finished) {
        this.rollbackWake(lower, before)
      }
    } finally {
      if (this.inFlightTicks.get(lower) === token) {
        this.inFlightTicks.delete(lower)
      }
    }
  }

  private rollbackWake(lower: string, before: SwarmMemberRecord): void {
    try {
      const latest = this.board.member(lower)
      if (
        latest === null ||
        latest.killed ||
        latest.finished ||
        latest.paused ||
        latest.phase === 'failed' ||
        deriveMemberState(latest) !== 'working'
      ) {
        return
      }
      if (deriveMemberState(before) === 'stopped') {
        this.board.transitionMember(lower, { type: 'stop', waitSince: before.wait_since })
      } else {
        this.board.transitionMember(lower, {
          type: 'park',
          since: before.wait_since,
          mentionsOnly: before.wake_mode !== 'anything',
        })
      }
    } catch (rollbackError: unknown) {
      const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
      this.logger.warn(`monitor ${lower} wake rollback failed: ${detail}`)
    }
  }
}
