import { SWARM_ADDABLE_ROLES, SWARM_MEMBER_ROLES } from './constants.ts'
import type {
  SwarmAddableRole,
  SwarmMemberDuty,
  SwarmMemberRole,
  SwarmMemberRecord,
  SwarmPublicRole,
} from './types.ts'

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

export interface PublicRoleCapabilities {
  readonly countsAsTaskWorker: boolean
  readonly canAddHelpers: boolean
  readonly canVerifyTask: boolean
  readonly canOwnTask: boolean
  readonly readOnlyWorkspace: boolean
}

export interface RoleTargetMember {
  readonly name: string
  readonly role?: SwarmMemberRole
  readonly duty?: SwarmMemberDuty
  readonly public_role?: SwarmPublicRole
  readonly channels?: readonly string[]
  readonly sees_all_channels?: boolean
}

const BASE_ROLE_CAPABILITIES: RoleCapabilities = {
  seesAllChannels: false,
  isAuxiliary: false,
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
}

export const ROLE_CAPABILITIES: Readonly<Record<SwarmMemberRole, RoleCapabilities>> = {
  coordinator: {
    ...BASE_ROLE_CAPABILITIES,
    seesAllChannels: true,
    canStageArtifact: true,
    stoppedOnFinish: false,
    canBeKilled: false,
    canSetTitle: true,
    requiresBoardToolUnlock: true,
    coalescesWakes: true,
    canSwitchManagedModels: true,
    canSuggestPrompt: true,
  },
  worker: {
    ...BASE_ROLE_CAPABILITIES,
    canStageArtifact: true,
    canSwitchManagedModels: true,
  },
  monitor: {
    ...BASE_ROLE_CAPABILITIES,
    seesAllChannels: true,
    isAuxiliary: true,
  },
  narrator: {
    ...BASE_ROLE_CAPABILITIES,
    seesAllChannels: true,
    isAuxiliary: true,
    canPostMessage: false,
    wakeableAfterFinish: true,
    stoppedOnFinish: false,
  },
}

const VERIFIER_ROLE_CAPABILITIES: RoleCapabilities = {
  ...ROLE_CAPABILITIES.worker,
  canStageArtifact: false,
  canSwitchManagedModels: false,
}

const BASE_PUBLIC_CAPABILITIES: PublicRoleCapabilities = {
  countsAsTaskWorker: false,
  canAddHelpers: false,
  canVerifyTask: false,
  canOwnTask: false,
  readOnlyWorkspace: true,
}

export const PUBLIC_ROLE_CAPABILITIES: Readonly<Record<SwarmPublicRole, PublicRoleCapabilities>> = {
  coordinator: { ...BASE_PUBLIC_CAPABILITIES, canAddHelpers: true, readOnlyWorkspace: false },
  worker: {
    ...BASE_PUBLIC_CAPABILITIES,
    countsAsTaskWorker: true,
    canAddHelpers: true,
    canOwnTask: true,
    readOnlyWorkspace: false,
  },
  verifier: { ...BASE_PUBLIC_CAPABILITIES, canVerifyTask: true },
  monitor: BASE_PUBLIC_CAPABILITIES,
  narrator: BASE_PUBLIC_CAPABILITIES,
}

export function isSwarmMemberRole(raw: unknown): raw is SwarmMemberRole {
  return typeof raw === 'string' && (SWARM_MEMBER_ROLES as readonly string[]).includes(raw)
}

export function isSwarmAddableRole(raw: unknown): raw is SwarmAddableRole {
  return typeof raw === 'string' && (SWARM_ADDABLE_ROLES as readonly string[]).includes(raw)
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

export function isVerifierMember(
  member:
    | {
        readonly role?: SwarmMemberRole
        readonly duty?: SwarmMemberDuty | undefined
        readonly public_role?: SwarmPublicRole | undefined
      }
    | null
    | undefined,
): boolean {
  if (member === null || member === undefined) return false
  if (member.role !== undefined && member.role !== 'worker') return false
  return member.duty === 'verifier' || member.public_role === 'verifier'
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

export function resolvePublicRole(member: {
  readonly name: string
  readonly role?: SwarmMemberRole
  readonly duty?: SwarmMemberDuty | undefined
  readonly public_role?: SwarmPublicRole | undefined
}): SwarmPublicRole {
  const effective = resolveEffectiveRole(member)
  if (effective === 'worker' && isVerifierMember(member)) return 'verifier'
  return effective
}

export function getRoleCapabilities(member: {
  readonly name: string
  readonly role?: SwarmMemberRole
  readonly duty?: SwarmMemberDuty | undefined
  readonly public_role?: SwarmPublicRole | undefined
}): RoleCapabilities {
  if (isVerifierMember(member)) return VERIFIER_ROLE_CAPABILITIES
  return ROLE_CAPABILITIES[resolveEffectiveRole(member)]
}

export function getPublicRoleCapabilities(member: {
  readonly name: string
  readonly role?: SwarmMemberRole
  readonly duty?: SwarmMemberDuty | undefined
  readonly public_role?: SwarmPublicRole | undefined
}): PublicRoleCapabilities {
  return PUBLIC_ROLE_CAPABILITIES[resolvePublicRole(member)]
}

export interface ResolvedAddIdentity {
  readonly role: SwarmMemberRole
  readonly publicRole: SwarmAddableRole
  readonly duty?: SwarmMemberDuty
}

function aliasRoleForName(name: string): SwarmAddableRole | null {
  if (isNarratorName(name)) return 'narrator'
  if (isMonitorName(name)) return 'monitor'
  if (isVerifierName(name)) return 'verifier'
  return null
}

export function resolveRequestedAddIdentity(params: {
  readonly name: string
  readonly requestedRole?: unknown
  readonly adder: RoleTargetMember
}):
  | { readonly ok: true; readonly identity: ResolvedAddIdentity }
  | { readonly ok: false; readonly reason: string } {
  const lower = params.name.trim().toLowerCase()
  const alias = aliasRoleForName(lower)
  let publicRole: SwarmAddableRole
  if (params.requestedRole === undefined) {
    publicRole = alias ?? 'worker'
  } else {
    if (params.requestedRole === 'coordinator') {
      return {
        ok: false,
        reason: 'role "coordinator" cannot be added; only the host root session is coordinator',
      }
    }
    if (!isSwarmAddableRole(params.requestedRole)) {
      return {
        ok: false,
        reason: `invalid role ${JSON.stringify(params.requestedRole)}: expected one of ${SWARM_ADDABLE_ROLES.join(', ')}`,
      }
    }
    publicRole = params.requestedRole
    if (alias !== null && alias !== publicRole) {
      return {
        ok: false,
        reason: `name ${JSON.stringify(lower)} is a reserved alias for role ${JSON.stringify(alias)} and conflicts with explicit role ${JSON.stringify(publicRole)}`,
      }
    }
  }
  const adderPublicRole = resolvePublicRole(params.adder)
  if (!PUBLIC_ROLE_CAPABILITIES[adderPublicRole].canAddHelpers) {
    return { ok: false, reason: `${adderPublicRole} members cannot add swarm members` }
  }
  if (publicRole !== 'worker' && adderPublicRole !== 'coordinator') {
    return {
      ok: false,
      reason: `only the coordinator can add ${publicRole} members`,
    }
  }
  if (publicRole === 'verifier') {
    return { ok: true, identity: { role: 'worker', publicRole: 'verifier', duty: 'verifier' } }
  }
  return { ok: true, identity: { role: publicRole, publicRole } }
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

export function activeMonitorExecutor(
  members: Iterable<SwarmMemberRecord>,
): SwarmMemberRecord | null {
  return (
    [...members]
      .filter((m) => !m.killed && !m.retired && isMonitorMember(m))
      .sort((a, b) => a.name.localeCompare(b.name))[0] ?? null
  )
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
  actor: RoleTargetMember,
  target: { readonly name: string; readonly added_by?: string | null },
): boolean {
  const effectiveActor = resolveEffectiveRole(actor)
  if (effectiveActor === 'coordinator') return true
  const actorLower = actor.name.toLowerCase()
  if (target.name.toLowerCase() === actorLower) {
    return getRoleCapabilities(actor).canSwitchOwnModel
  }
  return (
    getRoleCapabilities(actor).canSwitchManagedModels &&
    target.added_by?.toLowerCase() === actorLower
  )
}
