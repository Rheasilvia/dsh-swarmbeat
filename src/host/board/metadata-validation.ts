import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  isSwarmMemberRole,
  SWARM_MEMBER_PHASES,
  SWARM_MONITOR_MODES,
  SWARM_PUBLIC_ROLES,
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
const STATUS_SET = new Set('starting working waiting stopped inactive failed'.split(' '))
const PUBLIC_ROLE_SET = new Set<string>(SWARM_PUBLIC_ROLES)
const MONITOR_MODE_SET = new Set<string>(SWARM_MONITOR_MODES)

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkOpt(
  obj: Record<string, unknown>,
  keys: readonly string[],
  pred: (v: unknown) => boolean,
): boolean {
  return keys.every((k) => obj[k] === undefined || pred(obj[k]))
}

const isStr = (v: unknown) => typeof v === 'string'
const isBool = (v: unknown) => typeof v === 'boolean'
const isOptNullStr = (v: unknown) => v === null || isStr(v)
const isSeq = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const isFinNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
const inSet = (set: ReadonlySet<string>) => (v: unknown) => isStr(v) && set.has(v)

function isValidNativeMemberEntry(value: unknown): value is NativeMemberRecord {
  if (!isPlainObject(value)) return false
  const role = value['role']
  if (role !== undefined && role !== 'verifier' && !isSwarmMemberRole(role)) return false
  return (
    checkOpt(value, ['conversation_id', 'added_by'], isOptNullStr) &&
    checkOpt(value, ['killed'], isBool) &&
    checkOpt(value, ['model'], isStr) &&
    checkOpt(value, ['channels'], (v) => Array.isArray(v) && v.every(isStr)) &&
    checkOpt(value, ['wake_mode'], inSet(WAKE_SET)) &&
    checkOpt(value, ['phase'], inSet(PHASE_SET)) &&
    checkOpt(
      value,
      ['wait_since', 'last_read_seq', 'last_nudged_seq', 'last_park_blocked_seq'],
      isFinNum,
    )
  )
}

function isValidRuntimeMemberEntry(
  value: unknown,
  requireV2: boolean,
): value is RuntimeMemberRecord {
  if (!isPlainObject(value)) return false
  return (
    checkOpt(value, ['status'], inSet(STATUS_SET)) &&
    checkOpt(value, ['thread_id', 'task_id'], isStr) &&
    checkOpt(
      value,
      ['paused', 'finished', 'boardToolsUnlocked', 'board_tools_unlock_pending', 'retired'],
      isBool,
    ) &&
    checkOpt(value, ['duty'], (v) => v === 'verifier') &&
    checkOpt(value, ['confinement'], (v) => v === 'verified' || v === 'unverified') &&
    (!requireV2 || checkOpt(value, ['public_role'], inSet(PUBLIC_ROLE_SET)))
  )
}

export function validateMembersFileShape(raw: unknown): NativeMembersFile | null {
  if (!isPlainObject(raw) || !checkOpt(raw, ['title'], isStr)) return null
  const members = raw['members']
  if (!isPlainObject(members) || !Object.values(members).every(isValidNativeMemberEntry)) {
    return null
  }
  return {
    title: typeof raw['title'] === 'string' ? raw['title'] : '',
    members: members as Record<string, NativeMemberRecord>,
  }
}

export function validateRuntimeFileShape(raw: unknown): RuntimeStateFile | null {
  if (
    !isPlainObject(raw) ||
    !checkOpt(raw, ['finished', 'monitor_mode_explicit'], isBool) ||
    !checkOpt(
      raw,
      ['lifecycle'],
      (v) =>
        isPlainObject(v) &&
        isSeq(v['event_seq']) &&
        v['event_seq'] > 0 &&
        isSeq(v['board_seq']) &&
        checkOpt(
          v,
          ['done_seq'],
          (n) => raw['finished'] === true && isSeq(n) && n > 0 && n <= Number(v['board_seq']),
        ),
    ) ||
    !checkOpt(raw, ['created_at', 'swarm_id'], isStr) ||
    !checkOpt(
      raw,
      ['format_version'],
      (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1,
    ) ||
    !checkOpt(raw, ['monitor_mode'], inSet(MONITOR_MODE_SET)) ||
    !checkOpt(raw, ['monitor_threshold_ms'], (v) => isFinNum(v) && (v as number) > 0)
  ) {
    return null
  }
  const members = raw['members']
  if (!isPlainObject(members)) return null
  const requireV2 = typeof raw['format_version'] === 'number' && raw['format_version'] >= 2
  if (!Object.values(members).every((entry) => isValidRuntimeMemberEntry(entry, requireV2))) {
    return null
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
    function extErr(msg: string): never {
      throw new BoardStorageError('corrupt_extension', 'extensions', msg)
    }
    for (const [name, nat] of Object.entries(roster.members)) {
      if (nat.role === 'coordinator') continue
      const rt = runtime.members[name] ?? runtime.members[name.toLowerCase()]
      if (rt === undefined) {
        extErr('Version-2 board is missing runtime identity extension for an existing member.')
      }
      if (rt.public_role === undefined) {
        extErr('Version-2 board member is missing required public_role identity metadata.')
      }
      const roleMismatch =
        (rt.public_role === 'verifier' && (rt.duty !== 'verifier' || nat.role !== 'worker')) ||
        (rt.duty === 'verifier' && rt.public_role !== 'verifier') ||
        (rt.public_role === 'worker' && nat.role !== 'worker') ||
        (rt.public_role === 'monitor' && nat.role !== 'monitor') ||
        (rt.public_role === 'narrator' && nat.role !== 'narrator')
      if (roleMismatch) {
        extErr('Version-2 board member role and runtime identity extension disagree.')
      }
    }
  }

  return { roster, runtime, existed, legacyVerifierNames }
}
