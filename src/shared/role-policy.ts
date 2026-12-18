import { SWARM_MEMBER_ROLES } from './constants.ts'
import type { SwarmMemberRole } from './types.ts'

export interface RoleCapabilities {
  readonly seesAllChannels: boolean
  readonly isAuxiliary: boolean
  readonly canPostMessage: boolean
  readonly canStageArtifact: boolean
  readonly wakeableAfterFinish: boolean
  readonly stoppedOnFinish: boolean
  readonly canBeKilled: boolean
  readonly canSetTitle: boolean
  readonly requiresBoardToolUnlock: boolean
  readonly coalescesWakes: boolean
  readonly canSwitchOwnModel: boolean
  readonly canSwitchManagedModels: boolean
  readonly canSuggestPrompt: boolean
}

export interface RoleTargetMember {
  readonly name: string
  readonly role?: SwarmMemberRole
  readonly channels?: readonly string[]
  readonly sees_all_channels?: boolean
}

export const ROLE_CAPABILITIES: Readonly<Record<SwarmMemberRole, RoleCapabilities>> = {
  coordinator: {
    seesAllChannels: true,
    isAuxiliary: false,
    canPostMessage: true,
    canStageArtifact: true,
    wakeableAfterFinish: false,
    stoppedOnFinish: false,
    canBeKilled: false,
    canSetTitle: true,
    requiresBoardToolUnlock: true,
    coalescesWakes: true,
    canSwitchOwnModel: true,
    canSwitchManagedModels: true,
    canSuggestPrompt: true,
  },
  worker: {
    seesAllChannels: false,
    isAuxiliary: false,
    canPostMessage: true,
    canStageArtifact: true,
    wakeableAfterFinish: false,
    stoppedOnFinish: true,
    canBeKilled: true,
    canSetTitle: false,
    requiresBoardToolUnlock: false,
    coalescesWakes: false,
    canSwitchOwnModel: true,
    canSwitchManagedModels: true,
    canSuggestPrompt: false,
  },
  monitor: {
    seesAllChannels: true,
    isAuxiliary: true,
    canPostMessage: true,
    canStageArtifact: false,
    wakeableAfterFinish: false,
    stoppedOnFinish: true,
    canBeKilled: true,
    canSetTitle: false,
    requiresBoardToolUnlock: false,
    coalescesWakes: false,
    canSwitchOwnModel: true,
    canSwitchManagedModels: false,
    canSuggestPrompt: false,
  },
  narrator: {
    seesAllChannels: true,
    isAuxiliary: true,
    canPostMessage: false,
    canStageArtifact: false,
    wakeableAfterFinish: true,
    stoppedOnFinish: false,
    canBeKilled: true,
    canSetTitle: false,
    requiresBoardToolUnlock: false,
    coalescesWakes: false,
    canSwitchOwnModel: true,
    canSwitchManagedModels: false,
    canSuggestPrompt: false,
  },
}

export function isSwarmMemberRole(raw: unknown): raw is SwarmMemberRole {
  return typeof raw === 'string' && (SWARM_MEMBER_ROLES as readonly string[]).includes(raw)
}

export function parseCanonicalMemberRole(raw: unknown): SwarmMemberRole {
  if (isSwarmMemberRole(raw)) return raw
  throw new Error(
    `invalid swarm member role ${JSON.stringify(raw)}: expected one of ${SWARM_MEMBER_ROLES.join(', ')}`,
  )
}

export function normalizeLegacyMemberRole(raw: unknown): SwarmMemberRole {
  if (raw === undefined || raw === 'verifier') return 'worker'
  return parseCanonicalMemberRole(raw)
}

export function isNarratorName(name: string): boolean {
  return /^narrator(-\d+)?$/.test(name.toLowerCase())
}

export function isMonitorName(name: string): boolean {
  return /^monitor(-\d+)?$/.test(name.toLowerCase())
}

export function isVerifierName(name: string): boolean {
  return /^verifier(-\d+)?$/.test(name.toLowerCase())
}

export function resolveEffectiveRole(member: {
  readonly name: string
  readonly role?: SwarmMemberRole
}): SwarmMemberRole {
  if (member.role === 'coordinator') return 'coordinator'
  if (member.role === 'narrator' || isNarratorName(member.name)) return 'narrator'
  if (member.role === 'monitor' || isMonitorName(member.name)) return 'monitor'
  return 'worker'
}

export function getRoleCapabilities(member: {
  readonly name: string
  readonly role?: SwarmMemberRole
}): RoleCapabilities {
  return ROLE_CAPABILITIES[resolveEffectiveRole(member)]
}

export function isCoordinatorMember(member: RoleTargetMember | null | undefined): boolean {
  if (member === null || member === undefined) return false
  return resolveEffectiveRole(member) === 'coordinator'
}

export function isAuxiliaryMember(member: RoleTargetMember | null | undefined): boolean {
  if (member === null || member === undefined) return false
  return getRoleCapabilities(member).isAuxiliary
}

export function isNarratorMember(member: RoleTargetMember | null | undefined): boolean {
  if (member === null || member === undefined) return false
  return resolveEffectiveRole(member) === 'narrator'
}

export function isMonitorMember(member: RoleTargetMember | null | undefined): boolean {
  if (member === null || member === undefined) return false
  return resolveEffectiveRole(member) === 'monitor'
}

export function seesAllChannels(member: RoleTargetMember | null | undefined): boolean {
  if (member === null || member === undefined) return false
  if (member.sees_all_channels === true) return true
  if (Array.isArray(member.channels) && member.channels.includes('*')) return true
  return getRoleCapabilities(member).seesAllChannels
}

export function canSuggestPrompt(member: RoleTargetMember | null | undefined): boolean {
  if (member === null || member === undefined) return false
  return getRoleCapabilities(member).canSuggestPrompt
}

export function canStageArtifact(member: RoleTargetMember | null | undefined): boolean {
  if (member === null || member === undefined) return false
  return getRoleCapabilities(member).canStageArtifact
}

export function canSwitchMemberModel(
  actor: { readonly name: string; readonly role?: SwarmMemberRole },
  target: { readonly name: string; readonly added_by?: string | null },
): boolean {
  const effectiveActor = resolveEffectiveRole(actor)
  if (effectiveActor === 'coordinator') return true
  const actorLower = actor.name.toLowerCase()
  if (target.name.toLowerCase() === actorLower) {
    return ROLE_CAPABILITIES[effectiveActor].canSwitchOwnModel
  }
  return (
    ROLE_CAPABILITIES[effectiveActor].canSwitchManagedModels &&
    target.added_by?.toLowerCase() === actorLower
  )
}
