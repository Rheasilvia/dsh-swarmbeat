import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyMemberLifecycleTransition,
  deriveMemberState,
  getRoleCapabilities,
  isCoordinatorMember,
  normalizeLegacyMemberRole,
  TaskBoardSnapshotSchema,
  type MemberLifecyclePatch,
  type MemberLifecycleTransition,
  type SwarmMemberRole,
  type TaskBoardSnapshot,
} from '@shared'
import { isPlainObject, nowIso, readJsonStrict } from './fs-store.ts'
import { isBoardStorageError, type BoardDiagnostic } from './diagnostics.ts'
import { loadValidatedBoardMetadata } from './metadata-validation.ts'
import type { MutableMemberRecord, PersistedSwarmStatus } from './types.ts'

export interface MountRecoveryReport {
  readonly recovered: boolean
  readonly mutated: boolean
  readonly interrupted: readonly string[]
  readonly waiting: readonly string[]
  readonly manual?: readonly string[]
  readonly paused: readonly string[]
  readonly live: readonly string[]
  readonly hasStoppedWorkers: boolean
}

const EMPTY_RECOVERY_REPORT: MountRecoveryReport = Object.freeze({
  recovered: false,
  mutated: false,
  interrupted: [],
  waiting: [],
  paused: [],
  live: [],
  hasStoppedWorkers: false,
})

export interface PersistedSwarmMemberLookup {
  readonly name: string
  readonly role: SwarmMemberRole
  readonly killed: boolean
  readonly retired: boolean
  readonly finished: boolean
  readonly wakeableAfterFinish: boolean
}

function readMemberMap(raw: unknown): Readonly<Record<string, unknown>> {
  if (!isPlainObject(raw)) return {}
  const members = raw['members']
  return isPlainObject(members) ? members : {}
}

function safeNormalizeRole(raw: unknown): SwarmMemberRole {
  try {
    return normalizeLegacyMemberRole(raw)
  } catch {
    return 'worker'
  }
}

export interface PersistedSwarmStatusReport {
  readonly status: PersistedSwarmStatus
  readonly diagnostic?: BoardDiagnostic
}

function hasPersistedBoardFiles(dir: string): boolean {
  return ['members.json', 'runtime.json', 'board.jsonl'].some((f) => existsSync(join(dir, f)))
}

function loadBoardMetadataForInspection(dir: string, swarmId: string) {
  return loadValidatedBoardMetadata({
    dir,
    membersFile: join(dir, 'members.json'),
    runtimeFile: join(dir, 'runtime.json'),
    swarmId,
    defaultCreatedAt: nowIso(),
  })
}

export function inspectPersistedSwarmMemberBySession(
  dir: string,
  sessionId: string,
): PersistedSwarmMemberLookup | null {
  const trimmedSessionId = sessionId.trim()
  if (trimmedSessionId.length === 0 || !hasPersistedBoardFiles(dir)) return null
  const metadata = loadBoardMetadataForInspection(dir, 'lookup')
  const indexByLower = (raw: unknown) => {
    const map = new Map<string, Readonly<Record<string, unknown>>>()
    for (const [key, value] of Object.entries(readMemberMap(raw))) {
      if (isPlainObject(value)) map.set(key.toLowerCase(), value)
    }
    return map
  }
  const rosterByLower = indexByLower(metadata.roster)
  const runtimeByLower = indexByLower(metadata.runtime)
  const finished = metadata.runtime.finished === true
  for (const name of new Set([...rosterByLower.keys(), ...runtimeByLower.keys()])) {
    const nat = rosterByLower.get(name)
    const rt = runtimeByLower.get(name)
    if (
      rt?.['dsh_session_id'] !== trimmedSessionId &&
      nat?.['conversation_id'] !== trimmedSessionId
    ) {
      continue
    }
    const role = safeNormalizeRole(nat?.['role'])
    return {
      name,
      role,
      killed: nat?.['killed'] === true,
      retired: rt?.['retired'] === true,
      finished,
      wakeableAfterFinish: getRoleCapabilities({ name, role }).wakeableAfterFinish,
    }
  }
  return null
}

export function inspectPersistedSwarmStatus(dir: string): PersistedSwarmStatusReport {
  if (!hasPersistedBoardFiles(dir)) return { status: 'missing' }
  try {
    const metadata = loadBoardMetadataForInspection(dir, 'status')
    const tasksPath = join(dir, 'tasks.json')
    if (existsSync(tasksPath)) {
      readJsonStrict<TaskBoardSnapshot>(tasksPath, 'tasks', (raw) => {
        const parsed = TaskBoardSnapshotSchema.safeParse(raw)
        return parsed.success ? parsed.data : null
      })
    }
    return { status: metadata.runtime.finished === true ? 'finished' : 'unfinished' }
  } catch (error) {
    if (isBoardStorageError(error)) {
      return { status: 'corrupt', diagnostic: error.diagnostic }
    }
    throw error
  }
}

export function readPersistedSwarmStatus(dir: string): PersistedSwarmStatus {
  return inspectPersistedSwarmStatus(dir).status
}

function applyTransitionIfChanged(
  member: MutableMemberRecord,
  transition: MemberLifecycleTransition,
  now: string,
): boolean {
  const { patch } = applyMemberLifecycleTransition(member, transition)
  const changed = (Object.keys(patch) as Array<keyof MemberLifecyclePatch>).some((key) => {
    const value = patch[key]
    return value !== undefined && member[key] !== value
  })
  if (!changed) return false
  Object.assign(member, patch, { updated_at: now })
  return true
}

function buildParkTransition(member: MutableMemberRecord): MemberLifecycleTransition {
  return {
    type: 'park',
    since: member.wait_since > 0 ? member.wait_since : member.last_read_seq,
    mentionsOnly: member.wake_mode !== 'anything',
  }
}

export function recoverRosterOnMount(
  membersMap: Map<string, MutableMemberRecord>,
  finished: boolean,
  options: {
    readonly enabled?: boolean
    readonly liveMemberStates?: ReadonlyMap<string, 'idle' | 'running'>
  } = {},
): MountRecoveryReport {
  if (options.enabled === false || finished || membersMap.size === 0) {
    return EMPTY_RECOVERY_REPORT
  }
  let mutated = false
  let hasWorkerRecord = false
  let hasStoppedWorkers = false
  const interrupted: string[] = []
  const waiting: string[] = []
  const manual: string[] = []
  const paused: string[] = []
  const live: string[] = []
  const now = nowIso()
  const apply = (member: MutableMemberRecord, transition: MemberLifecycleTransition): void => {
    if (applyTransitionIfChanged(member, transition, now)) mutated = true
  }
  const liveStateOf = (member: MutableMemberRecord): 'idle' | 'running' | undefined => {
    const sid = member.dsh_session_id ?? member.conversation_id ?? undefined
    return sid !== undefined ? options.liveMemberStates?.get(sid) : undefined
  }

  for (const member of membersMap.values()) {
    if (!isCoordinatorMember(member)) {
      hasWorkerRecord = true
      if (!member.killed && member.retired !== true) {
        if (member.manual_pause) {
          manual.push(member.name)
          const pause =
            member.manual_pause.state === 'stopping'
              ? { ...member.manual_pause, state: 'unconfirmed' as const }
              : member.manual_pause
          apply(member, { type: 'hold', pause })
          continue
        }
        const liveState = liveStateOf(member)
        if (liveState !== undefined) {
          live.push(member.name)
          apply(
            member,
            liveState === 'running' ? { type: 'resume_working' } : buildParkTransition(member),
          )
        } else {
          if (member.paused) paused.push(member.name)
          else {
            const state = deriveMemberState(member)
            if (state === 'working') interrupted.push(member.name)
            else if (state === 'waiting') waiting.push(member.name)
          }
          apply(member, { type: 'stop', waitSince: 0 })
          hasStoppedWorkers = true
        }
      }
    }
  }

  const coord = membersMap.get('coordinator')
  if (coord !== undefined && !coord.killed) {
    if (liveStateOf(coord) === 'running') apply(coord, { type: 'resume_working' })
    else if (deriveMemberState(coord) === 'working') apply(coord, buildParkTransition(coord))
    const shouldUnlock = hasWorkerRecord || coord.board_tools_unlock_pending === true
    if (shouldUnlock && (!coord.boardToolsUnlocked || coord.board_tools_unlock_pending === true)) {
      apply(coord, { type: 'unlock_board_tools' })
    }
  }

  return {
    recovered: true,
    mutated,
    interrupted,
    waiting,
    paused,
    ...(manual.length ? { manual } : {}),
    live,
    hasStoppedWorkers,
  }
}
