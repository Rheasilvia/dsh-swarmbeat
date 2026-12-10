import type { SwarmMemberRole } from './types.ts'

export interface RoleCapabilities {
  readonly seesAllChannels: boolean
  readonly isAuxiliary: boolean
  readonly canPostMessage: boolean
  readonly wakeableAfterFinish: boolean
  readonly stoppedOnFinish: boolean
  readonly canBeKilled: boolean
  readonly canSetTitle: boolean
  readonly requiresBoardToolUnlock: boolean
  readonly coalescesWakes: boolean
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
    wakeableAfterFinish: false,
    stoppedOnFinish: false,
    canBeKilled: false,
    canSetTitle: true,
    requiresBoardToolUnlock: true,
    coalescesWakes: true,
  },
  worker: {
    seesAllChannels: false,
    isAuxiliary: false,
    canPostMessage: true,
    wakeableAfterFinish: false,
    stoppedOnFinish: true,
    canBeKilled: true,
    canSetTitle: false,
    requiresBoardToolUnlock: false,
    coalescesWakes: false,
  },
  verifier: {
    seesAllChannels: false,
    isAuxiliary: false,
    canPostMessage: true,
    wakeableAfterFinish: false,
    stoppedOnFinish: true,
    canBeKilled: true,
    canSetTitle: false,
    requiresBoardToolUnlock: false,
    coalescesWakes: false,
  },
  monitor: {
    seesAllChannels: true,
    isAuxiliary: true,
    canPostMessage: true,
    wakeableAfterFinish: false,
    stoppedOnFinish: true,
    canBeKilled: true,
    canSetTitle: false,
    requiresBoardToolUnlock: false,
    coalescesWakes: false,
  },
  narrator: {
    seesAllChannels: true,
    isAuxiliary: true,
    canPostMessage: false,
    wakeableAfterFinish: true,
    stoppedOnFinish: false,
    canBeKilled: true,
    canSetTitle: false,
    requiresBoardToolUnlock: false,
    coalescesWakes: false,
  },
}

export function isNarratorName(name: string): boolean {
  return /^narrator(-\d+)?$/.test(name.toLowerCase())
}

export function isMonitorName(name: string): boolean {
  return /^monitor(-\d+)?$/.test(name.toLowerCase())
}

export function resolveEffectiveRole(member: {
  readonly name: string
  readonly role?: SwarmMemberRole
}): SwarmMemberRole {
  if (member.role === 'coordinator') return 'coordinator'
  if (member.role === 'narrator' || isNarratorName(member.name)) return 'narrator'
  if (member.role === 'monitor' || isMonitorName(member.name)) return 'monitor'
  if (member.role === 'verifier') return 'verifier'
  return member.role ?? 'worker'
}

export function getRoleCapabilities(member: {
  readonly name: string
  readonly role?: SwarmMemberRole
}): RoleCapabilities {
  return ROLE_CAPABILITIES[resolveEffectiveRole(member)]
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
  return getRoleCapabilities(member).seesAllChannels
}
