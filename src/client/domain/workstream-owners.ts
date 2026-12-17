import {
  isAuxiliaryMember,
  isCoordinatorMember,
  type SwarmMemberView,
  type WorkstreamView,
} from '@shared'

export function workstreamIdForMember(name: string): string {
  return `ws-${name.replace(/[^a-z0-9-]/gu, '-') || 'member'}`
}

export function isEligibleWorkstreamOwner(member: Pick<SwarmMemberView, 'name' | 'role'>): boolean {
  return !isCoordinatorMember(member) && !isAuxiliaryMember(member)
}

function collectMatchedMembers<T extends Pick<SwarmMemberView, 'name' | 'role'>>(
  candidates: Iterable<string>,
  eligibleByLower: ReadonlyMap<string, T>,
): readonly T[] {
  const seen = new Set<string>()
  const matched: T[] = []
  for (const rawName of candidates) {
    const key = rawName.toLowerCase()
    if (seen.has(key)) continue
    const member = eligibleByLower.get(key)
    if (member === undefined) continue
    seen.add(key)
    matched.push(member)
  }
  return matched
}

export function matchWorkstreamOwners<T extends Pick<SwarmMemberView, 'name' | 'role'>>(
  workstream: Pick<WorkstreamView, 'id' | 'owners' | 'short' | 'refs'>,
  members: readonly T[],
): readonly T[] {
  const eligible = members.filter(isEligibleWorkstreamOwner)
  if (eligible.length === 0) return []

  const eligibleByLower = new Map<string, T>()
  for (const member of eligible) {
    const key = member.name.toLowerCase()
    if (!eligibleByLower.has(key)) {
      eligibleByLower.set(key, member)
    }
  }

  if (workstream.owners !== undefined && workstream.owners.length > 0) {
    const ownerCandidates = workstream.owners
      .map((entry) => entry.trim().replace(/^@/u, '').trim())
      .filter((entry) => entry.length > 0)
    const fromOwners = collectMatchedMembers(ownerCandidates, eligibleByLower)
    if (fromOwners.length > 0) return fromOwners
  }

  const refCandidates = workstream.refs
    .map((ref) => ref.trim())
    .filter((ref) => ref.startsWith('@') && !ref.startsWith('@#'))
    .map((ref) => ref.slice(1).trim())
    .filter((name) => name.length > 0)
  if (refCandidates.length > 0) {
    const fromRefs = collectMatchedMembers(refCandidates, eligibleByLower)
    if (fromRefs.length > 0) return fromRefs
  }

  const normalizedTitle = workstream.short.title.trim().replace(/^@/u, '').toLowerCase()
  const wsIdLower = workstream.id.trim().toLowerCase()
  return eligible.filter((member) => {
    const lowerName = member.name.toLowerCase()
    return (
      lowerName === normalizedTitle ||
      wsIdLower === `ws-${lowerName}` ||
      wsIdLower === workstreamIdForMember(member.name).toLowerCase()
    )
  })
}
