import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  isCoordinatorMember,
  isSwarmMemberRole,
  SWARM_MEMBER_PHASES,
  SWARM_MONITOR_MODES,
  SWARM_PUBLIC_ROLES,
  SWARM_WAKE_MODES,
  type BoardRecord,
  type NativeMemberRecord,
  type NativeMembersFile,
  type RuntimeMemberRecord,
  type RuntimeStateFile,
} from '@shared'
import { BoardStorageError } from '../core/diagnostics.ts'
import { isPlainObject, readJsonStrict } from '../core/files.ts'
import type { BoardFormatReader, BoardMetadataLoadInput } from './format.ts'
import { parseBoardLogFile } from './parser.ts'

const PHASE_SET = new Set<string>(SWARM_MEMBER_PHASES)
const WAKE_SET = new Set<string>(SWARM_WAKE_MODES)
const STATUS_SET = new Set('starting working waiting stopped inactive failed'.split(' '))
const PUBLIC_ROLE_SET = new Set<string>(SWARM_PUBLIC_ROLES)
const MONITOR_MODE_SET = new Set<string>(SWARM_MONITOR_MODES)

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
    !checkOpt(raw, ['created_at', 'swarm_id', 'monitor_tick_key'], isStr) ||
    !checkOpt(raw, ['format_version'], (v) => v === 1 || v === 2 || v === 3) ||
    (raw['format_version'] === 3 && !isSeq(raw['legacy_through_seq'])) ||
    !checkOpt(raw, ['monitor_mode'], inSet(MONITOR_MODE_SET)) ||
    !checkOpt(raw, ['monitor_threshold_ms'], (v) => isFinNum(v) && (v as number) > 0)
  ) {
    return null
  }
  const members = raw['members']
  if (!isPlainObject(members)) return null
  const requireV2 = raw['format_version'] === 2 || raw['format_version'] === 3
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

export function assertValidV2MemberExtensions(
  members: NativeMembersFile['members'],
  runtimeMembers: RuntimeStateFile['members'],
  onError: (message: string) => never,
): void {
  for (const [name, nat] of Object.entries(members)) {
    if (isCoordinatorMember({ name, ...(isSwarmMemberRole(nat.role) ? { role: nat.role } : {}) })) {
      continue
    }
    const rt = runtimeMembers[name] ?? runtimeMembers[name.toLowerCase()]
    if (rt === undefined) {
      onError('Swarm board is missing runtime identity extension for an existing member.')
    }
    if (rt.public_role === undefined) {
      onError('Swarm board member is missing required public_role identity metadata.')
    }
    const expectedRole = rt.public_role === 'verifier' ? 'worker' : rt.public_role
    if ((rt.public_role === 'verifier') !== (rt.duty === 'verifier') || nat.role !== expectedRole) {
      onError('Swarm board member role and runtime identity extension disagree.')
    }
  }
}

export function assertDeliveryBoundary(
  runtime: RuntimeStateFile,
  records: readonly BoardRecord[],
): void {
  const boundary = runtime.legacy_through_seq
  if (!isSeq(boundary) || boundary > (records.at(-1)?.seq ?? 0)) {
    throw new BoardStorageError(
      'invalid_schema',
      'runtime',
      'Invalid legacy board sequence boundary.',
    )
  }
  for (const record of records) {
    if (record.seq <= boundary || 'control' in record) continue
    if (!('route' in record) || !isPlainObject(record.route)) {
      throw new BoardStorageError(
        'invalid_schema',
        'board',
        'Missing board post route after the legacy boundary.',
      )
    }
  }
}

export function loadBuiltInBoardMetadata(options: BoardMetadataLoadInput): LoadedBoardMetadata {
  const hasFile = (name: string) => existsSync(join(options.dir, name))
  const hasMembers = existsSync(options.membersFile)
  const hasRuntime = existsSync(options.runtimeFile)
  const hasBoardOrTasks = hasFile('board.jsonl') || hasFile('tasks.json')
  const hasSwarmLogs =
    hasFile('events.jsonl') || hasFile('receipts.jsonl') || hasFile('seq-floor.json')
  const existed = hasMembers || hasRuntime || hasBoardOrTasks

  if (!hasMembers && (hasRuntime || hasBoardOrTasks)) {
    throw new BoardStorageError(
      'missing_required_file',
      'members',
      'Swarm board members metadata is missing on an existing board.',
    )
  }
  if (!hasRuntime && (hasBoardOrTasks || (hasMembers && hasSwarmLogs))) {
    throw new BoardStorageError(
      'missing_required_file',
      'runtime',
      'Swarm board runtime metadata is missing on an existing board; refusing to reopen or downgrade member roles.',
    )
  }

  let legacyVerifierNames: ReadonlySet<string> = new Set<string>()
  const membersResult = readJsonStrict(options.membersFile, 'members', (raw) => {
    const validated = validateMembersFileShape(raw)
    if (validated !== null) {
      legacyVerifierNames = collectLegacyVerifierNames(
        (raw as Record<string, unknown>)['members'] as Record<string, unknown>,
      )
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

  if (runtime.format_version === 2 || runtime.format_version === 3) {
    assertValidV2MemberExtensions(roster.members, runtime.members, (msg) => {
      throw new BoardStorageError('corrupt_extension', 'extensions', msg)
    })
  }

  if (runtime.format_version === 3) {
    const records = options.records ?? parseBoardLogFile(join(options.dir, 'board.jsonl')).records
    assertDeliveryBoundary(runtime, records)
  }
  return { roster, runtime, existed, legacyVerifierNames }
}

export const DEFAULT_BOARD_FORMAT_READERS: readonly BoardFormatReader[] = [
  { version: 1, readMetadata: loadBuiltInBoardMetadata },
  { version: 2, readMetadata: loadBuiltInBoardMetadata },
  { version: 3, readMetadata: loadBuiltInBoardMetadata },
]
