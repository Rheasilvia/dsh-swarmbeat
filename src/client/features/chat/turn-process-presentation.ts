import type { SwarmTurnPhaseMetadata } from '@client/domain/swarm-surface-state'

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
