import { z } from 'zod'
import type { Board } from '@host/board'
import {
  deriveMemberState,
  isAuxiliaryMember,
  isCoordinatorMember,
  isMonitorMember,
  matchGroupMembers,
  parseMentions,
  SWARM_MONITOR_MODES,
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

export function resolveEffectiveMonitorMode(board: Board): SwarmMonitorMode {
  if (board.monitorModeExplicit && board.monitorMode !== undefined) {
    return board.monitorMode
  }
  const hasLiveMonitor = board
    .allMembers()
    .some((member) => !member.killed && member.retired !== true && isMonitorMember(member))
  return hasLiveMonitor ? 'active' : 'passive'
}

export function resolveActiveMonitorExecutor(board: Board): SwarmMemberRecord | null {
  const candidates = board
    .allMembers()
    .filter((member) => !member.killed && member.retired !== true && isMonitorMember(member))
    .sort((a, b) => a.name.localeCompare(b.name))
  return candidates[0] ?? null
}

function hasUnfinishedWork(board: Board): boolean {
  const tasks = board.tasksSnapshot().tasks
  if (tasks.length > 0) {
    return tasks.some((task) => task.state !== 'done')
  }
  const liveOwners = board
    .allMembers()
    .filter(
      (member) =>
        !member.killed &&
        member.retired !== true &&
        !isCoordinatorMember(member) &&
        !isAuxiliaryMember(member),
    )
  return !board.finished && liveOwners.length > 0
}

function buildIncidentKey(board: Board): string {
  const round = board.currentRoundStartSeq()
  const taskVersion = board.tasksSnapshot().version
  return `r${String(round)}:h${String(board.head)}:tv${String(taskVersion)}`
}

export interface StallControllerDeps {
  readonly board: Board
  readonly getMaxLiveWorkers: () => number
  readonly hasPendingWakes: () => boolean
  readonly isClosed: () => boolean
  readonly emitStateChanged: () => void
  readonly syncActiveTimer: (name: string | null) => void
  readonly stopActiveTimers: () => void
}

export class StallController {
  private readonly deps: StallControllerDeps
  private generation = 0
  private passiveTimer: ReturnType<typeof setInterval> | null = null
  private passiveIntervalMs = 0
  private idleSinceMs: number | null = null

  constructor(deps: StallControllerDeps) {
    this.deps = deps
  }

  currentGeneration(): number {
    return this.generation
  }

  effectiveMode(): SwarmMonitorMode {
    return resolveEffectiveMonitorMode(this.deps.board)
  }

  thresholdMs(): number {
    return this.deps.board.monitorThresholdMs ?? DEFAULT_PASSIVE_STALL_THRESHOLD_MS
  }

  buildActiveStatusNote(): string | null {
    if (this.effectiveMode() !== 'active') return null
    const executor = resolveActiveMonitorExecutor(this.deps.board)
    if (executor === null) {
      const live = this.deps.board.liveWorkerCount()
      const max = this.deps.getMaxLiveWorkers()
      return `Active mode enabled, but no live monitor member exists (capacity: ${String(live)}/${String(max)}). Add a monitor or switch to passive/off.`
    }
    if (executor.manual_pause || executor.paused || executor.phase === 'failed') {
      return `Active monitor @${executor.name} is paused or failed; resume or switch its model before active ticks resume.`
    }
    return null
  }

  syncRuntimeState(): void {
    const mode = this.effectiveMode()
    const note = this.buildActiveStatusNote()
    this.deps.board.setMonitorStatusNote(note)
    if (this.deps.isClosed() || this.deps.board.finished) {
      this.stopPassiveTimer()
      this.deps.stopActiveTimers()
      return
    }
    if (mode === 'off') {
      this.stopPassiveTimer()
      this.deps.stopActiveTimers()
      this.idleSinceMs = null
      this.deps.board.setStallAlert(null)
      return
    }
    if (mode === 'passive') {
      this.deps.stopActiveTimers()
      this.startPassiveTimer()
      return
    }
    this.stopPassiveTimer()
    this.idleSinceMs = null
    this.deps.board.setStallAlert(null)
    const executor = resolveActiveMonitorExecutor(this.deps.board)
    this.deps.syncActiveTimer(executor?.name ?? null)
  }

  bumpGeneration(): number {
    this.generation += 1
    return this.generation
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
    this.bumpGeneration()
    this.idleSinceMs = null
    this.deps.board.setMonitorConfig(mode, thresholdMs)
    if (mode !== 'passive') {
      this.deps.board.setStallAlert(null)
    }
    this.syncRuntimeState()
    const executor = mode === 'active' ? resolveActiveMonitorExecutor(this.deps.board) : null
    const statusNote = this.buildActiveStatusNote()
    const note =
      mode === 'off'
        ? 'Monitor disabled. Pending ticks and passive alerts were cleared without killing any member.'
        : mode === 'passive'
          ? `Passive host stall detection enabled (threshold ${String(this.thresholdMs())}ms).`
          : (statusNote ?? `Active monitor bound to @${executor!.name}.`)
    this.deps.emitStateChanged()
    return {
      mode,
      threshold_ms: this.thresholdMs(),
      active_monitor: executor?.name ?? null,
      stall_alert: this.deps.board.stallAlert,
      note,
    }
  }

  recordProgress(): void {
    this.idleSinceMs = null
    if (this.deps.board.stallAlert !== null) {
      this.deps.board.setStallAlert(null)
    }
  }

  onFinishOrClose(): void {
    this.bumpGeneration()
    this.idleSinceMs = null
    this.stopPassiveTimer()
    this.deps.stopActiveTimers()
  }

  prepareReopen(): void {
    this.bumpGeneration()
    this.idleSinceMs = null
    this.deps.board.setStallAlert(null)
  }

  onReopen(): void {
    this.prepareReopen()
    this.syncRuntimeState()
  }

  canMonitorPostStall(actor: SwarmMemberRecord): boolean {
    if (!isMonitorMember(actor)) return true
    if (this.deps.isClosed() || this.deps.board.finished) return false
    if (this.effectiveMode() !== 'active') return false
    const executor = resolveActiveMonitorExecutor(this.deps.board)
    return executor !== null && executor.name === actor.name
  }

  assertMonitorCanPost(actor: SwarmMemberRecord, text: string): void {
    if (!isMonitorMember(actor)) return
    if (this.deps.isClosed() || this.deps.board.finished) {
      throw new Error('monitor cannot post on a closed or finished swarm')
    }
    const mode = this.effectiveMode()
    if (mode !== 'active') {
      throw new Error(`monitor cannot post while monitor mode is "${mode}"`)
    }
    const executor = resolveActiveMonitorExecutor(this.deps.board)
    if (executor === null || executor.name !== actor.name) {
      throw new Error('only the single active monitor executor can post')
    }
    const board = this.deps.board
    const parsed = parseMentions(text, {
      roster: board.memberNames(),
      channels: board.listChannels().map((ch) => ch.name),
      acceptUnknownChannels: true,
    })
    if (parsed.all) {
      throw new Error('monitor cannot broadcast @all; address one actionable member')
    }
    if (parsed.channels.length > 0) {
      throw new Error('monitor cannot broadcast to channels; address one actionable member')
    }
    const targets = new Set<string>()
    for (const rawName of parsed.names) {
      const lower = rawName.toLowerCase()
      if (board.member(lower) !== null) {
        targets.add(lower)
      } else {
        for (const matched of matchGroupMembers(lower, board.memberNames())) {
          targets.add(matched.toLowerCase())
        }
      }
    }
    targets.delete(actor.name.toLowerCase())
    if (targets.size !== 1) {
      throw new Error('monitor must address exactly one actionable member')
    }
    const [onlyTarget] = [...targets]
    const targetMember = onlyTarget !== undefined ? board.member(onlyTarget) : null
    if (
      targetMember === null ||
      targetMember.killed ||
      targetMember.retired === true ||
      isAuxiliaryMember(targetMember)
    ) {
      throw new Error('monitor can only address one live non-auxiliary member')
    }
    const citedSeqs: number[] = []
    for (const match of text.matchAll(/(?:^|[^\w@#])#(\d+)\b/gu)) {
      const parsedSeq = Number(match[1])
      if (Number.isSafeInteger(parsedSeq) && parsedSeq > 0) {
        citedSeqs.push(parsedSeq)
      }
    }
    if (board.posts().length > 0 && citedSeqs.length === 0) {
      throw new Error('active monitor report must cite at least one existing board post (#seq)')
    }
    for (const seq of citedSeqs) {
      if (!board.hasPostSeq(seq)) {
        throw new Error(`monitor report cites non-existent board post #${String(seq)}`)
      }
    }
  }

  evaluatePassiveNow(): void {
    if (this.deps.isClosed() || this.deps.board.finished || this.effectiveMode() !== 'passive') {
      return
    }
    const board = this.deps.board
    if (!this.isPassiveStallEligible()) {
      this.idleSinceMs = null
      if (board.stallAlert !== null) {
        board.setStallAlert(null)
      }
      return
    }
    const now = Date.now()
    if (this.idleSinceMs === null) {
      this.idleSinceMs = now
    }
    const elapsed = now - this.idleSinceMs
    const threshold = this.thresholdMs()
    const incidentKey = buildIncidentKey(board)
    if (board.stallAlert?.incident_key === incidentKey) {
      return
    }
    if (elapsed < threshold) return
    const alert: SwarmStallAlert = {
      incident_key: incidentKey,
      since_iso: new Date(this.idleSinceMs).toISOString(),
      board_seq: board.head,
      reason: `All active members have waited for ${String(Math.round(elapsed / 60_000))}m with unfinished work.`,
      idle_ms: elapsed,
    }
    board.setStallAlert(alert)
    this.deps.emitStateChanged()
  }

  private isPassiveStallEligible(): boolean {
    const board = this.deps.board
    if (this.deps.hasPendingWakes()) return false
    if (!hasUnfinishedWork(board)) return false
    const tasks = board.tasksSnapshot().tasks
    if (tasks.some((task) => task.state === 'waiting' && task.waiting?.provider_type === 'user')) {
      return false
    }
    const nonAux = board
      .allMembers()
      .filter((member) => !member.killed && member.retired !== true && !isAuxiliaryMember(member))
    const owners = nonAux.filter((member) => !isCoordinatorMember(member))
    if (owners.length === 0 && tasks.length === 0) return false
    if (
      owners.length > 0 &&
      owners.every((member) => Boolean(member.manual_pause) || member.paused)
    ) {
      return false
    }
    return nonAux.every((member) => {
      const state = deriveMemberState(member)
      return state === 'waiting' || state === 'stopped'
    })
  }

  private startPassiveTimer(): void {
    const threshold = this.thresholdMs()
    const desiredInterval = Math.min(
      MAX_PASSIVE_CHECK_INTERVAL_MS,
      Math.max(MIN_PASSIVE_CHECK_INTERVAL_MS, Math.floor(threshold / 2)),
    )
    if (this.passiveTimer !== null && this.passiveIntervalMs === desiredInterval) return
    this.stopPassiveTimer()
    this.passiveIntervalMs = desiredInterval
    this.passiveTimer = setInterval(() => {
      this.evaluatePassiveNow()
    }, desiredInterval)
    if (typeof this.passiveTimer.unref === 'function') this.passiveTimer.unref()
  }

  private stopPassiveTimer(): void {
    if (this.passiveTimer !== null) {
      clearInterval(this.passiveTimer)
      this.passiveTimer = null
    }
    this.passiveIntervalMs = 0
  }
}
