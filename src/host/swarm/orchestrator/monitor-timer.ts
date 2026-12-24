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
  readonly canRunActiveTick?: () => boolean
  readonly getGeneration?: () => number
}

export class MonitorTimerRegistry {
  private readonly deps: MonitorTimerRegistryDeps
  private readonly active = new Set<string>()
  private readonly ticks = new Map<string, symbol>()

  constructor(deps: MonitorTimerRegistryDeps) {
    this.deps = deps
  }

  private canRun(): boolean {
    const d = this.deps
    return !d.isClosed() && !d.board.finished && (d.canRunActiveTick?.() ?? true)
  }

  start(name: string): void {
    const d = this.deps
    const lower = name.toLowerCase()
    if (d.isClosed() || this.active.has(lower) || !(d.canRunActiveTick?.() ?? true)) return
    this.active.add(lower)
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
      if (
        this.ticks.has(lower) ||
        current.paused ||
        current.phase === 'failed' ||
        deriveMemberState(current) === 'working'
      ) {
        return
      }
      if (!isSwarmStalledForMonitor(d.board.allMembers())) return
      void this.dispatchTick(lower, { ...current }, d.getGeneration?.() ?? 0)
    })
  }

  stop(name: string): void {
    const lower = name.toLowerCase()
    this.active.delete(lower)
    this.ticks.delete(lower)
    this.deps.adapter.stopMonitorTimer(lower)
  }

  stopAll(): void {
    for (const timerName of [...this.active]) this.stop(timerName)
    this.ticks.clear()
  }

  syncActive(executorName: string | null): void {
    const target = executorName !== null ? executorName.toLowerCase() : null
    for (const active of [...this.active]) {
      if (active !== target) this.stop(active)
    }
    if (target !== null && !this.active.has(target)) this.start(target)
  }

  resumeLive(): void {
    if (!this.canRun()) return
    const primary = this.deps.board
      .allMembers()
      .filter((member) => !member.killed && member.retired !== true && isMonitorMember(member))
      .sort((a, b) => a.name.localeCompare(b.name))[0]
    if (primary !== undefined) this.start(primary.name)
  }

  private async dispatchTick(
    lower: string,
    before: SwarmMemberRecord,
    tickGen: number,
  ): Promise<void> {
    const d = this.deps
    const token = Symbol('monitor-tick')
    this.ticks.set(lower, token)
    let transitioned = false
    const genValid = () => d.getGeneration === undefined || d.getGeneration() === tickGen
    try {
      if (!this.canRun() || !genValid()) return
      const latest = d.board.member(lower)
      if (
        latest === null ||
        latest.killed ||
        latest.retired === true ||
        latest.paused ||
        latest.phase === 'failed' ||
        deriveMemberState(latest) === 'working'
      ) {
        return
      }
      const woken = d.board.transitionMember(lower, { type: 'wake' })
      transitioned = true
      if (!this.canRun() || !genValid()) {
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
      await d.adapter.deliverTurn(woken, delivery)
    } catch (error: unknown) {
      d.logger.error(
        `monitor ${lower} tick failed: ${error instanceof Error ? error.message : String(error)}`,
      )
      if (transitioned && !d.isClosed() && !d.board.finished) this.rollbackWake(lower, before)
    } finally {
      if (this.ticks.get(lower) === token) this.ticks.delete(lower)
    }
  }

  private rollbackWake(lower: string, before: SwarmMemberRecord): void {
    const d = this.deps
    try {
      const latest = d.board.member(lower)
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
        d.board.transitionMember(lower, { type: 'stop', waitSince: before.wait_since })
      } else {
        d.board.transitionMember(lower, {
          type: 'park',
          since: before.wait_since,
          mentionsOnly: before.wake_mode !== 'anything',
        })
      }
    } catch (rollbackError: unknown) {
      d.logger.warn(
        `monitor ${lower} wake rollback failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
      )
    }
  }
}
