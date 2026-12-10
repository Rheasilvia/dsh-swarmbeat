import type { Board } from '#board'
import {
  isMonitorName,
  isNarratorName,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmModelDescriptor,
  type SwarmWorkspaceMode,
} from '#protocol'
import type { WakeEngine, WakeLogger } from '#wake'
import type { WorkspaceManager } from '#workspace'
import type { SwarmAgentAdapter } from './adapter.ts'

export interface SwarmOrchestratorOptions {
  readonly dir: string
  readonly swarmId?: string
  readonly workspaceRoot?: string
  readonly maxLiveWorkers?: number
  readonly monitorIntervalMs?: number
  readonly coordinatorCoalesceMs?: number
  readonly openBoardCommand?: string
  readonly logger?: WakeLogger
  readonly adapter: SwarmAgentAdapter
}

export interface EnsureCoordinatorOptions {
  readonly model?: string
  readonly conversationId?: string
  readonly dshSessionId?: string
}

interface PlannedMemberRequest {
  readonly name: string
  readonly brief: string
  readonly slice: string | null
}

export interface OrchestratorToolContext {
  readonly board: Board
  readonly wake: WakeEngine
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly logger: WakeLogger
  readonly maxLiveWorkers: number
  readonly artifactDir: string
  readonly openBoard: () => string
  readonly isClosed: () => boolean
  readonly stopMonitorTimer: (name: string) => void
  readonly stopAllMonitorTimers: () => void
  readonly emitStateChanged: () => void
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function asStringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null
  return value.map((entry) => String(entry))
}

export function asNumberArray(value: unknown): readonly number[] | null {
  if (!Array.isArray(value)) return null
  return value.map((entry) => Number(entry))
}

export function isQuotaError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return /quota|RESOURCE_EXHAUSTED|429/i.test(String(error))
  }
  const record = error as {
    readonly code?: unknown
    readonly status?: unknown
    readonly message?: unknown
  }
  if (record.status === 429) return true
  if (
    record.code === 'quota' ||
    record.code === 'RATE_LIMIT' ||
    record.code === 'RESOURCE_EXHAUSTED'
  ) {
    return true
  }
  return typeof record.message === 'string' && /quota|RESOURCE_EXHAUSTED|429/i.test(record.message)
}

export function parseWorkspaceMode(value: unknown): SwarmWorkspaceMode {
  if (value === undefined || value === null || value === '') return 'inherit'
  if (value === 'inherit' || value === 'share' || value === 'branch') return value
  throw new Error(
    `unsupported workspace action ${JSON.stringify(value)}; use inherit, share or branch`,
  )
}

export function buildPlannedRequests(
  baseName: string,
  brief: string,
  tasks: readonly string[] | null,
  n: number | null,
): readonly PlannedMemberRequest[] {
  if (tasks !== null) {
    return tasks.map((slice, index) => ({
      name: `${baseName}-${String(index + 1)}`,
      brief: `${brief}\n\nAssigned slice: ${slice}`,
      slice,
    }))
  }
  if (n !== null) {
    const out: PlannedMemberRequest[] = []
    for (let i = 1; i <= n; i += 1) {
      out.push({ name: `${baseName}-${String(i)}`, brief, slice: null })
    }
    return out
  }
  return [{ name: baseName, brief, slice: null }]
}

export function resolveMemberRole(name: string): SwarmMemberRole {
  if (isNarratorName(name)) return 'narrator'
  if (isMonitorName(name)) return 'monitor'
  return 'worker'
}

export function resolveRequestedModel(
  requested: string | undefined,
  fallback: string,
  models: readonly SwarmModelDescriptor[],
): string {
  const key = requested ?? fallback
  if (models.length === 0) return key
  if (requested === undefined && (key === 'default' || key.length === 0)) {
    const first = models[0]
    if (first !== undefined) return first.id
  }
  const exact = models.find((entry) => entry.id === key)
  if (exact !== undefined) return exact.id
  const matched = models.find((entry) => entry.id.startsWith(key) || entry.id.includes(key))
  if (matched !== undefined) return matched.id
  throw new Error(
    `model ${JSON.stringify(key)} is not one of ${models.map((m) => m.id).join(', ')}`,
  )
}

export function resolveForkSourceMember(
  board: Board,
  rawFork: string | undefined,
): SwarmMemberRecord | null {
  if (rawFork === undefined) return null
  let name = rawFork.trim()
  if (name.startsWith('@')) name = name.slice(1)
  if (name.length === 0) {
    throw new Error('cannot fork: an empty member name was given')
  }
  const source = board.member(name)
  if (source === null) {
    throw new Error(`cannot fork ${JSON.stringify(name)}: no swarm member with that name`)
  }
  return source
}

export function expandKillMemberTargets(board: Board, rawName: string): readonly string[] {
  const lower = rawName.toLowerCase()
  if (board.member(lower) !== null) return [lower]
  const pattern = new RegExp(`^${escapeRegExp(lower)}-\\d+$`)
  return board.memberNames().filter((entry) => pattern.test(entry))
}
