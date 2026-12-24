import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  isSwarmMemberRole,
  SWARM_MEMBER_PHASES,
  SWARM_WAKE_MODES,
  type NativeMemberRecord,
  type NativeMembersFile,
  type RuntimeMemberRecord,
  type RuntimeStateFile,
} from '@shared'
import { BoardStorageError } from './diagnostics.ts'
import { readJsonStrict } from './fs-store.ts'

const PHASE_SET = new Set<string>(SWARM_MEMBER_PHASES)
const WAKE_SET = new Set<string>(SWARM_WAKE_MODES)
const STATUS_SET = new Set<string>([
  'starting',
  'working',
  'waiting',
  'stopped',
  'inactive',
  'failed',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidRoleValue(value: unknown): boolean {
  return value === undefined || value === 'verifier' || isSwarmMemberRole(value)
}

function isValidNativeMemberEntry(value: unknown): value is NativeMemberRecord {
  if (!isPlainObject(value)) return false
  if (!isValidRoleValue(value['role'])) return false
  if (
    value['conversation_id'] !== undefined &&
    value['conversation_id'] !== null &&
    typeof value['conversation_id'] !== 'string'
  ) {
    return false
  }
  if (value['killed'] !== undefined && typeof value['killed'] !== 'boolean') return false
  if (value['model'] !== undefined && typeof value['model'] !== 'string') return false
  if (
    value['added_by'] !== undefined &&
    value['added_by'] !== null &&
    typeof value['added_by'] !== 'string'
  ) {
    return false
  }
  if (
    value['channels'] !== undefined &&
    (!Array.isArray(value['channels']) || !value['channels'].every((c) => typeof c === 'string'))
  ) {
    return false
  }
  if (
    value['wake_mode'] !== undefined &&
    (typeof value['wake_mode'] !== 'string' || !WAKE_SET.has(value['wake_mode']))
  ) {
    return false
  }
  if (
    value['phase'] !== undefined &&
    (typeof value['phase'] !== 'string' || !PHASE_SET.has(value['phase']))
  ) {
    return false
  }
  for (const numKey of [
    'wait_since',
    'last_read_seq',
    'last_nudged_seq',
    'last_park_blocked_seq',
  ] as const) {
    const entry = value[numKey]
    if (entry !== undefined && (typeof entry !== 'number' || !Number.isFinite(entry))) {
      return false
    }
  }
  return true
}

function isValidRuntimeMemberEntry(
  value: unknown,
  requireV2: boolean,
): value is RuntimeMemberRecord {
  if (!isPlainObject(value)) return false
  if (
    value['status'] !== undefined &&
    (typeof value['status'] !== 'string' || !STATUS_SET.has(value['status']))
  ) {
    return false
  }
  for (const boolKey of [
    'paused',
    'finished',
    'boardToolsUnlocked',
    'board_tools_unlock_pending',
    'retired',
  ] as const) {
    const entry = value[boolKey]
    if (entry !== undefined && typeof entry !== 'boolean') return false
  }
  if (value['duty'] !== undefined && value['duty'] !== 'verifier') return false
  if (
    value['confinement'] !== undefined &&
    value['confinement'] !== 'verified' &&
    value['confinement'] !== 'unverified'
  ) {
    return false
  }
  if (requireV2 && value['public_role'] !== undefined) {
    const pr = value['public_role']
    if (
      pr !== 'coordinator' &&
      pr !== 'worker' &&
      pr !== 'verifier' &&
      pr !== 'monitor' &&
      pr !== 'narrator'
    ) {
      return false
    }
  }
  return true
}

export function validateMembersFileShape(raw: unknown): NativeMembersFile | null {
  if (!isPlainObject(raw)) return null
  if (raw['title'] !== undefined && typeof raw['title'] !== 'string') return null
  const members = raw['members']
  if (!isPlainObject(members)) return null
  for (const entry of Object.values(members)) {
    if (!isValidNativeMemberEntry(entry)) return null
  }
  return {
    title: typeof raw['title'] === 'string' ? raw['title'] : '',
    members: members as Record<string, NativeMemberRecord>,
  }
}

export function validateRuntimeFileShape(raw: unknown): RuntimeStateFile | null {
  if (!isPlainObject(raw)) return null
  if (raw['finished'] !== undefined && typeof raw['finished'] !== 'boolean') return null
  if (raw['created_at'] !== undefined && typeof raw['created_at'] !== 'string') return null
  if (raw['swarm_id'] !== undefined && typeof raw['swarm_id'] !== 'string') return null
  if (raw['format_version'] !== undefined) {
    const fv = raw['format_version']
    if (typeof fv !== 'number' || !Number.isInteger(fv) || fv < 1) return null
  }
  if (
    raw['monitor_mode'] !== undefined &&
    raw['monitor_mode'] !== 'off' &&
    raw['monitor_mode'] !== 'passive' &&
    raw['monitor_mode'] !== 'active'
  ) {
    return null
  }
  if (
    raw['monitor_mode_explicit'] !== undefined &&
    typeof raw['monitor_mode_explicit'] !== 'boolean'
  ) {
    return null
  }
  if (
    raw['monitor_threshold_ms'] !== undefined &&
    (typeof raw['monitor_threshold_ms'] !== 'number' ||
      !Number.isFinite(raw['monitor_threshold_ms']) ||
      raw['monitor_threshold_ms'] <= 0)
  ) {
    return null
  }
  const members = raw['members']
  if (!isPlainObject(members)) return null
  const requireV2 = typeof raw['format_version'] === 'number' && raw['format_version'] >= 2
  for (const entry of Object.values(members)) {
    if (!isValidRuntimeMemberEntry(entry, requireV2)) return null
  }
  return raw as unknown as RuntimeStateFile
}

export interface LoadedBoardMetadata {
  readonly roster: NativeMembersFile
  readonly runtime: RuntimeStateFile
  readonly existed: boolean
  readonly legacyVerifierNames: ReadonlySet<string>
}

export function collectLegacyVerifierNames(
  rawMembers: Readonly<Record<string, unknown>>,
): ReadonlySet<string> {
  const names = new Set<string>()
  for (const [key, value] of Object.entries(rawMembers)) {
    if (isPlainObject(value) && value['role'] === 'verifier') {
      names.add(key.toLowerCase())
    }
  }
  return names
}

export function loadValidatedBoardMetadata(options: {
  readonly dir: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly swarmId: string
  readonly defaultCreatedAt: string
}): LoadedBoardMetadata {
  const hasMembers = existsSync(options.membersFile)
  const hasRuntime = existsSync(options.runtimeFile)
  const hasBoard = existsSync(join(options.dir, 'board.jsonl'))
  const hasTasks = existsSync(join(options.dir, 'tasks.json'))
  const hasSwarmLogs =
    existsSync(join(options.dir, 'events.jsonl')) ||
    existsSync(join(options.dir, 'receipts.jsonl')) ||
    existsSync(join(options.dir, 'seq-floor.json'))
  const existed = hasMembers || hasRuntime || hasBoard || hasTasks

  if (!hasMembers && (hasRuntime || hasBoard || hasTasks)) {
    throw new BoardStorageError(
      'missing_required_file',
      'members',
      'Swarm board members metadata is missing on an existing board.',
    )
  }
  if (!hasRuntime && (hasBoard || hasTasks || (hasMembers && hasSwarmLogs))) {
    throw new BoardStorageError(
      'missing_required_file',
      'runtime',
      'Swarm board runtime metadata is missing on an existing board; refusing to reopen or downgrade member roles.',
    )
  }

  let legacyVerifierNames = new Set<string>()
  const membersResult = readJsonStrict(options.membersFile, 'members', (raw) => {
    const validated = validateMembersFileShape(raw)
    if (validated !== null && isPlainObject(raw) && isPlainObject(raw['members'])) {
      legacyVerifierNames = new Set(collectLegacyVerifierNames(raw['members']))
    }
    return validated
  })
  const runtimeResult = readJsonStrict(options.runtimeFile, 'runtime', validateRuntimeFileShape)

  const roster: NativeMembersFile = membersResult.found
    ? membersResult.value
    : { title: '', members: {} }
  const runtime: RuntimeStateFile = runtimeResult.found
    ? runtimeResult.value
    : {
        swarm_id: options.swarmId,
        created_at: options.defaultCreatedAt,
        finished: false,
        members: {},
      }

  const formatVersion =
    'format_version' in runtime && typeof runtime.format_version === 'number'
      ? runtime.format_version
      : 1
  if (formatVersion >= 2) {
    for (const [name, nat] of Object.entries(roster.members)) {
      if (nat.role === 'coordinator') continue
      const rt = runtime.members[name] ?? runtime.members[name.toLowerCase()]
      if (rt === undefined) {
        throw new BoardStorageError(
          'corrupt_extension',
          'extensions',
          'Version-2 board is missing runtime identity extension for an existing member.',
        )
      }
      if (rt.public_role === undefined) {
        throw new BoardStorageError(
          'corrupt_extension',
          'extensions',
          'Version-2 board member is missing required public_role identity metadata.',
        )
      }
      const roleMismatch =
        (rt.public_role === 'verifier' && (rt.duty !== 'verifier' || nat.role !== 'worker')) ||
        (rt.duty === 'verifier' && rt.public_role !== 'verifier') ||
        (rt.public_role === 'worker' && nat.role !== 'worker') ||
        (rt.public_role === 'monitor' && nat.role !== 'monitor') ||
        (rt.public_role === 'narrator' && nat.role !== 'narrator')
      if (roleMismatch) {
        throw new BoardStorageError(
          'corrupt_extension',
          'extensions',
          'Version-2 board member role and runtime identity extension disagree.',
        )
      }
    }
  }

  return { roster, runtime, existed, legacyVerifierNames }
}
