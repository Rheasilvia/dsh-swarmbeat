import { isCoordinatorMember, type SwarmMemberView } from '@shared'

export interface TokenUsageBuckets {
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

export type SessionTokenUsageStatus =
  'ready' | 'cached' | 'loading' | 'migration-required' | 'unavailable'

export interface SessionTokenUsageEntry {
  readonly status: SessionTokenUsageStatus
  readonly usage?: TokenUsageBuckets
}

export interface SessionTokenUsageSnapshot {
  readonly available: boolean
  readonly entries: Readonly<Record<string, SessionTokenUsageEntry>>
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseTokenUsageBuckets(raw: unknown): TokenUsageBuckets | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const uncachedInputTokens: unknown = Reflect.get(raw, 'uncachedInputTokens')
  const outputTokens: unknown = Reflect.get(raw, 'outputTokens')
  const cacheReadTokens: unknown = Reflect.get(raw, 'cacheReadTokens')
  const cacheWriteTokens: unknown = Reflect.get(raw, 'cacheWriteTokens')
  if (
    !isSafeNonNegativeInt(uncachedInputTokens) ||
    !isSafeNonNegativeInt(outputTokens) ||
    !isSafeNonNegativeInt(cacheReadTokens) ||
    !isSafeNonNegativeInt(cacheWriteTokens)
  ) {
    return undefined
  }
  return {
    uncachedInputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  }
}

export function resolveMemberSessionId(
  member: Pick<SwarmMemberView, 'name' | 'role' | 'dsh_session_id' | 'conversation_id'>,
  swarmId: string,
): string | null {
  const dshId = member.dsh_session_id?.trim()
  if (dshId !== undefined && dshId.length > 0) return dshId
  const convId = member.conversation_id?.trim()
  if (convId !== undefined && convId.length > 0) return convId
  if (isCoordinatorMember(member)) {
    const trimmedSwarm = swarmId.trim()
    return trimmedSwarm.length > 0 ? trimmedSwarm : null
  }
  return null
}
