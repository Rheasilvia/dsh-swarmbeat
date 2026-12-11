import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'

export interface SwarmTurnPhaseMetadata {
  readonly finished: boolean
  readonly hasWorkers: boolean
}

export interface WorkerSurfaceSummary {
  readonly coordinator: SwarmMemberView | null
  readonly allWorkers: readonly SwarmMemberView[]
  readonly liveWorkers: readonly SwarmMemberView[]
  readonly workingWorkers: readonly SwarmMemberView[]
  readonly waitingWorkers: readonly SwarmMemberView[]
  readonly pausedWorkers: readonly SwarmMemberView[]
  readonly counts: {
    readonly total: number
    readonly live: number
    readonly working: number
    readonly waiting: number
    readonly paused: number
  }
  readonly hasWorkersOrHistory: boolean
  readonly hasActiveLiveWorkers: boolean
  readonly coordinatorWaitingForWorkers: boolean
}

export type InputPlaceholderMode = 'none' | 'workers-running' | 'coordinator-working'

export type TurnProcessMode = 'native' | 'swarm-coordinated'

export type TurnProcessStatusKind = 'stopped' | 'failed' | 'coordinated' | 'completed'

export interface TurnProcessPresentation {
  readonly mode: TurnProcessMode
  readonly statusKind: TurnProcessStatusKind
  readonly alwaysOpen: boolean
}

export interface TurnDurationPart {
  readonly text: string
  readonly numeric: boolean
}

export interface TurnDurationUnits {
  readonly hour: string
  readonly minute: string
  readonly second: string
}

const EMPTY_SUMMARY: WorkerSurfaceSummary = {
  coordinator: null,
  allWorkers: [],
  liveWorkers: [],
  workingWorkers: [],
  waitingWorkers: [],
  pausedWorkers: [],
  counts: { total: 0, live: 0, working: 0, waiting: 0, paused: 0 },
  hasWorkersOrHistory: false,
  hasActiveLiveWorkers: false,
  coordinatorWaitingForWorkers: false,
}

export function deriveWorkerSurfaceSummary(
  snapshot: SwarmProjectionSnapshot | null,
): WorkerSurfaceSummary {
  if (snapshot === null) return EMPTY_SUMMARY
  const coordinator = snapshot.members.find((member) => member.role === 'coordinator') ?? null
  const allWorkers = snapshot.members.filter((member) => member.role !== 'coordinator')
  const liveWorkers = allWorkers.filter((member) => !member.killed && member.state !== 'stopped')
  const workingWorkers = liveWorkers.filter((member) => member.state === 'working')
  const pausedWorkers = liveWorkers.filter((member) => member.paused)
  const waitingWorkers = liveWorkers.filter((member) => member.state !== 'working')
  const hasWorkersOrHistory = allWorkers.length > 0 || snapshot.head > 0
  const hasActiveLiveWorkers = !snapshot.finished && liveWorkers.length > 0
  const coordinatorWaitingForWorkers =
    hasActiveLiveWorkers && coordinator?.state !== 'working' && workingWorkers.length > 0

  return {
    coordinator,
    allWorkers,
    liveWorkers,
    workingWorkers,
    waitingWorkers,
    pausedWorkers,
    counts: {
      total: allWorkers.length,
      live: liveWorkers.length,
      working: workingWorkers.length,
      waiting: waitingWorkers.length,
      paused: pausedWorkers.length,
    },
    hasWorkersOrHistory,
    hasActiveLiveWorkers,
    coordinatorWaitingForWorkers,
  }
}

export function resolveSwarmDisplayTitle(
  snapshot: Pick<SwarmProjectionSnapshot, 'title'> | null,
  fallbackTitle: string,
): string {
  const trimmed = snapshot?.title.trim() ?? ''
  return trimmed.length > 0 ? trimmed : fallbackTitle
}

export function resolveInputPlaceholderMode(
  snapshot: SwarmProjectionSnapshot | null,
): InputPlaceholderMode {
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (!summary.hasActiveLiveWorkers) return 'none'
  return summary.coordinatorWaitingForWorkers ? 'workers-running' : 'coordinator-working'
}

export function formatSessionActionsBadge(snapshot: SwarmProjectionSnapshot | null): string | null {
  if (snapshot === null) return null
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (!summary.hasWorkersOrHistory) return null
  if (snapshot.finished || summary.counts.live === 0) {
    return `#${String(snapshot.head)}`
  }
  return `${String(summary.counts.working)}/${String(summary.counts.live)}`
}

export function shouldRenderSwarmCommandCard(node: {
  readonly args: string | null
  readonly outcome: { readonly kind: 'success' | 'error'; readonly text?: string } | null
}): boolean {
  if (node.outcome?.kind === 'error') return true
  return (node.args?.trim() ?? '').length === 0
}

export function formatTurnDurationParts(
  elapsedMs: number,
  units: TurnDurationUnits,
): readonly TurnDurationPart[] {
  const clampedMs = Math.max(1_000, elapsedMs)
  const total = Math.floor(clampedMs / 1_000)
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  const parts: TurnDurationPart[] = []
  if (hours > 0) {
    parts.push({ text: String(hours), numeric: true }, { text: units.hour, numeric: false })
  }
  if (total >= 60) {
    parts.push({ text: String(minutes), numeric: true }, { text: units.minute, numeric: false })
  }
  parts.push({ text: String(seconds), numeric: true }, { text: units.second, numeric: false })
  return parts
}

export function resolveTurnProcessPresentation(
  turnSwarm: SwarmTurnPhaseMetadata | undefined,
  reasonKind?: 'end_turn' | 'aborted' | 'interrupted' | 'error' | (string & {}),
): TurnProcessPresentation {
  if (reasonKind === 'aborted' || reasonKind === 'interrupted') {
    return { mode: 'native', statusKind: 'stopped', alwaysOpen: true }
  }
  if (reasonKind === 'error') {
    return { mode: 'native', statusKind: 'failed', alwaysOpen: true }
  }
  if (turnSwarm !== undefined && !turnSwarm.finished && turnSwarm.hasWorkers) {
    return { mode: 'swarm-coordinated', statusKind: 'coordinated', alwaysOpen: false }
  }
  return { mode: 'native', statusKind: 'completed', alwaysOpen: false }
}
