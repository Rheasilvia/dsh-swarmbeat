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
  readonly workingNames: readonly string[]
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

const EMPTY_SUMMARY: WorkerSurfaceSummary = {
  coordinator: null,
  allWorkers: [],
  liveWorkers: [],
  workingWorkers: [],
  workingNames: [],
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
  const workingNames = workingWorkers.map((member) => member.name)
  const pausedWorkers = liveWorkers.filter(
    (member) => member.paused || member.pauseState !== undefined,
  )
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
    workingNames,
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
