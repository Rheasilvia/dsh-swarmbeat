import type { Board } from '@host/board'
import { deriveMemberState, isMonitorMember } from '@shared'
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
  private readonly inFlightTicks = new Set<string>()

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
        deriveMemberState(current) === 'working'
      ) {
        return
      }
      if (!isSwarmStalledForMonitor(this.board.allMembers())) return
      const delivery: SwarmTurnDelivery = {
        kind: 'monitor_tick',
        reason: 'monitor_tick',
        text: buildMonitorTickPrompt(),
        messages: [],
        triggerSeq: null,
        seqs: [],
      }
      this.inFlightTicks.add(lower)
      Promise.resolve(this.adapter.deliverTurn(current, delivery))
        .catch((error: unknown) => {
          this.logger.error(`monitor ${lower} tick failed: ${String(error)}`)
        })
        .finally(() => {
          this.inFlightTicks.delete(lower)
        })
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
}
