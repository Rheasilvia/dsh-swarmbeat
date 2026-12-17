import {
  isAuxiliaryMember,
  isCoordinatorMember,
  type SwarmMemberView,
  type WorkstreamView,
} from '@shared'
import {
  parseTokenUsageBuckets,
  resolveMemberSessionId,
  type SessionTokenUsageSnapshot,
  type TokenUsageBuckets,
} from '@client/domain/token-usage'
import { matchWorkstreamOwners } from '@client/domain/workstream-owners'

export interface RoleTokenUsageBreakdown {
  readonly coordinator: TokenUsageBuckets
  readonly workers: TokenUsageBuckets
  readonly auxiliary: TokenUsageBuckets
}

export interface AggregatedTokenUsage {
  readonly buckets: TokenUsageBuckets
  readonly totalTokens: number
  readonly cacheHitPercent: string | null
  readonly countedSessions: number
  readonly loadingSessions: number
  readonly migrationRequiredSessions: number
  readonly unavailableSessions: number
  readonly isPartial: boolean
}

export interface OverallTokenUsageSummary extends AggregatedTokenUsage {
  readonly available: boolean
  readonly roles: RoleTokenUsageBreakdown
}

export interface WorkstreamTokenUsageSummary extends AggregatedTokenUsage {
  readonly available: boolean
  readonly shared: boolean
  readonly sharedMembers: readonly string[]
}

type RoleCategory = keyof RoleTokenUsageBreakdown

interface MutableBuckets {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

const ROLE_PRIORITY: Readonly<Record<RoleCategory, number>> = {
  coordinator: 3,
  workers: 2,
  auxiliary: 1,
}

function emptyMutableBuckets(): MutableBuckets {
  return {
    uncachedInputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }
}

function addBuckets(target: MutableBuckets, source: TokenUsageBuckets): void {
  target.uncachedInputTokens += source.uncachedInputTokens
  target.outputTokens += source.outputTokens
  target.cacheReadTokens += source.cacheReadTokens
  target.cacheWriteTokens += source.cacheWriteTokens
}

function billedInputTokens(buckets: TokenUsageBuckets): number {
  return buckets.uncachedInputTokens + buckets.cacheReadTokens + buckets.cacheWriteTokens
}

export function totalTokenCount(buckets: TokenUsageBuckets): number {
  return billedInputTokens(buckets) + buckets.outputTokens
}

export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  const scaled = (candidate: number): string =>
    candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10)
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return `${scaled(value / 1_000)}K`
  return `${scaled(value / 1_000_000)}M`
}

export function formatExactTokens(value: number, groupSeparator = ','): string {
  const safe = Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0
  const digits = String(safe)
  const groups: string[] = []
  for (let end = digits.length; end > 0; end -= 3) {
    groups.unshift(digits.slice(Math.max(0, end - 3), end))
  }
  return groups.join(groupSeparator)
}

function roundedPercentUnits(cacheReadTokens: number, denominator: number): number {
  const scale = 100
  const doubledScale = 200
  const denominatorQuotient = Math.floor(denominator / doubledScale)
  const denominatorRemainder = denominator % doubledScale
  let lower = 0
  let upper = scale
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    const threshold =
      factor * denominatorQuotient + Math.ceil((factor * denominatorRemainder) / doubledScale)
    if (cacheReadTokens >= threshold) lower = candidate
    else upper = candidate - 1
  }
  return lower
}

export function formatCacheHitPercent(cacheReadTokens: number, billedInput: number): string | null {
  if (!Number.isFinite(billedInput) || billedInput <= 0) return null
  if (cacheReadTokens >= billedInput) return '100'
  if (cacheReadTokens <= 0) return '0'
  const missedInputTokens = billedInput - cacheReadTokens
  const roundedUnits = roundedPercentUnits(cacheReadTokens, billedInput)
  if (roundedUnits < 100) return String(roundedUnits)

  let distinguishingPlaces = 1
  let scaledDoubleGap = missedInputTokens * 200
  const denominatorTens = Math.floor(billedInput / 10)
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10
    distinguishingPlaces += 1
  }
  const denominatorOnes = billedInput % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor((factor * denominatorOnes) / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return `99.${'9'.repeat(distinguishingPlaces - 1)}${String(10 - roundedLoss)}`
}

function roleCategoryOf(member: Pick<SwarmMemberView, 'name' | 'role'>): RoleCategory {
  if (isCoordinatorMember(member)) return 'coordinator'
  if (isAuxiliaryMember(member)) return 'auxiliary'
  return 'workers'
}

export function aggregateOverallTokenUsage(
  members: readonly Pick<SwarmMemberView, 'name' | 'role' | 'dsh_session_id' | 'conversation_id'>[],
  swarmId: string,
  snapshot: SessionTokenUsageSnapshot,
): OverallTokenUsageSummary {
  const deduped = new Map<string, { readonly sessionId: string | null; category: RoleCategory }>()
  for (const member of members) {
    const sessionId = resolveMemberSessionId(member, swarmId)
    const key = sessionId !== null ? `session:${sessionId}` : `pending:${member.name.toLowerCase()}`
    const category = roleCategoryOf(member)
    const existing = deduped.get(key)
    if (existing === undefined) {
      deduped.set(key, { sessionId, category })
    } else if (ROLE_PRIORITY[category] > ROLE_PRIORITY[existing.category]) {
      existing.category = category
    }
  }

  const totalBuckets = emptyMutableBuckets()
  const roleBuckets: Record<RoleCategory, MutableBuckets> = {
    coordinator: emptyMutableBuckets(),
    workers: emptyMutableBuckets(),
    auxiliary: emptyMutableBuckets(),
  }

  if (!snapshot.available) {
    return {
      available: false,
      buckets: totalBuckets,
      totalTokens: 0,
      cacheHitPercent: null,
      countedSessions: 0,
      loadingSessions: 0,
      migrationRequiredSessions: 0,
      unavailableSessions: deduped.size,
      isPartial: false,
      roles: roleBuckets,
    }
  }

  let countedSessions = 0
  let loadingSessions = 0
  let migrationRequiredSessions = 0
  let unavailableSessions = 0

  for (const { sessionId, category } of deduped.values()) {
    if (sessionId === null) {
      unavailableSessions += 1
      continue
    }
    const entry = Object.hasOwn(snapshot.entries, sessionId)
      ? snapshot.entries[sessionId]
      : undefined
    if (entry === undefined) {
      unavailableSessions += 1
      continue
    }
    const readableUsage =
      entry.status === 'ready' || entry.status === 'cached' || entry.status === 'loading'
        ? parseTokenUsageBuckets(entry.usage)
        : undefined
    if (readableUsage !== undefined) {
      addBuckets(totalBuckets, readableUsage)
      addBuckets(roleBuckets[category], readableUsage)
      countedSessions += 1
      continue
    }
    if (entry.status === 'loading') {
      loadingSessions += 1
    } else if (entry.status === 'migration-required') {
      migrationRequiredSessions += 1
    } else {
      unavailableSessions += 1
    }
  }

  const billed = billedInputTokens(totalBuckets)
  const total = totalTokenCount(totalBuckets)
  const omitted = loadingSessions + migrationRequiredSessions + unavailableSessions

  return {
    available: true,
    buckets: totalBuckets,
    totalTokens: total,
    cacheHitPercent:
      countedSessions > 0 ? formatCacheHitPercent(totalBuckets.cacheReadTokens, billed) : null,
    countedSessions,
    loadingSessions,
    migrationRequiredSessions,
    unavailableSessions,
    isPartial: countedSessions > 0 && omitted > 0,
    roles: roleBuckets,
  }
}

export function findSharedWorkstreamOwners(
  workstreams: readonly Pick<WorkstreamView, 'id' | 'owners' | 'short' | 'refs'>[],
  members: readonly Pick<SwarmMemberView, 'name' | 'role'>[],
): ReadonlySet<string> {
  const counts = new Map<string, number>()
  for (const ws of workstreams) {
    for (const owner of matchWorkstreamOwners(ws, members)) {
      const key = owner.name.toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  const shared = new Set<string>()
  for (const [key, count] of counts) {
    if (count >= 2) shared.add(key)
  }
  return shared
}

export function aggregateWorkstreamTokenUsage(
  matchedOwners: readonly Pick<
    SwarmMemberView,
    'name' | 'role' | 'dsh_session_id' | 'conversation_id'
  >[],
  swarmId: string,
  snapshot: SessionTokenUsageSnapshot,
  sharedOwnerNames: ReadonlySet<string>,
): WorkstreamTokenUsageSummary {
  const base = aggregateOverallTokenUsage(matchedOwners, swarmId, snapshot)
  const sharedMembers = matchedOwners
    .filter((owner) => sharedOwnerNames.has(owner.name.toLowerCase()))
    .map((owner) => owner.name)
  return {
    available: base.available,
    buckets: base.buckets,
    totalTokens: base.totalTokens,
    cacheHitPercent: base.cacheHitPercent,
    countedSessions: base.countedSessions,
    loadingSessions: base.loadingSessions,
    migrationRequiredSessions: base.migrationRequiredSessions,
    unavailableSessions: base.unavailableSessions,
    isPartial: base.isPartial,
    shared: sharedMembers.length > 0,
    sharedMembers,
  }
}
