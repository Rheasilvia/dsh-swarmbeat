import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyMemberLifecycleTransition,
  deriveMemberState,
  getRoleCapabilities,
  isCoordinatorMember,
  normalizeLegacyMemberRole,
  type MemberLifecyclePatch,
  type MemberLifecycleTransition,
  type SwarmMemberRole,
} from '@shared'
import { TaskBoardSnapshotSchema, type TaskBoardSnapshot } from '@shared'
import { readJsonStrict } from './fs-store.ts'
import { nowIso } from './fs-store.ts'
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

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

export function inspectPersistedSwarmMemberBySession(
  dir: string,
  sessionId: string,
): PersistedSwarmMemberLookup | null {
  const trimmedSessionId = sessionId.trim()
  if (trimmedSessionId.length === 0) return null
  const membersPath = join(dir, 'members.json')
  const runtimePath = join(dir, 'runtime.json')
  if (
    !existsSync(membersPath) &&
    !existsSync(runtimePath) &&
    !existsSync(join(dir, 'board.jsonl'))
  ) {
    return null
  }
  const metadata = loadValidatedBoardMetadata({
    dir,
    membersFile: membersPath,
    runtimeFile: runtimePath,
    swarmId: 'lookup',
    defaultCreatedAt: nowIso(),
  })
  const rosterByLower = new Map<string, Readonly<Record<string, unknown>>>()
  for (const [key, value] of Object.entries(readMemberMap(metadata.roster))) {
    if (isPlainObject(value)) rosterByLower.set(key.toLowerCase(), value)
  }
  const runtimeByLower = new Map<string, Readonly<Record<string, unknown>>>()
  for (const [key, value] of Object.entries(readMemberMap(metadata.runtime))) {
    if (isPlainObject(value)) runtimeByLower.set(key.toLowerCase(), value)
  }
  const allNames = new Set<string>([...rosterByLower.keys(), ...runtimeByLower.keys()])
  const finished = metadata.runtime.finished === true
  for (const name of allNames) {
    const nat = rosterByLower.get(name)
    const rt = runtimeByLower.get(name)
    const matchesDshSession = rt?.['dsh_session_id'] === trimmedSessionId
    const matchesConversation = nat?.['conversation_id'] === trimmedSessionId
    if (!matchesDshSession && !matchesConversation) continue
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
  const membersPath = join(dir, 'members.json')
  const runtimePath = join(dir, 'runtime.json')
  const boardPath = join(dir, 'board.jsonl')
  if (!existsSync(membersPath) && !existsSync(runtimePath) && !existsSync(boardPath)) {
    return { status: 'missing' }
  }
  try {
    const metadata = loadValidatedBoardMetadata({
      dir,
      membersFile: membersPath,
      runtimeFile: runtimePath,
      swarmId: 'status',
      defaultCreatedAt: nowIso(),
    })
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

function syncLiveMemberOnMount(
  member: MutableMemberRecord,
  liveState: 'idle' | 'running',
  now: string,
): boolean {
  return applyTransitionIfChanged(
    member,
    liveState === 'running' ? { type: 'resume_working' } : buildParkTransition(member),
    now,
  )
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
          if (applyTransitionIfChanged(member, { type: 'hold', pause }, now)) mutated = true
          continue
        }
        const sessionId = member.dsh_session_id ?? member.conversation_id ?? undefined
        const liveState =
          sessionId !== undefined ? options.liveMemberStates?.get(sessionId) : undefined
        if (liveState !== undefined) {
          live.push(member.name)
          if (syncLiveMemberOnMount(member, liveState, now)) {
            mutated = true
          }
        } else {
          if (member.paused) {
            paused.push(member.name)
          } else {
            const state = deriveMemberState(member)
            if (state === 'working') {
              interrupted.push(member.name)
            } else if (state === 'waiting') {
              waiting.push(member.name)
            }
          }
          if (applyTransitionIfChanged(member, { type: 'stop', waitSince: 0 }, now)) {
            mutated = true
          }
          hasStoppedWorkers = true
        }
      }
    }
  }

  const coord = membersMap.get('coordinator')
  if (coord !== undefined && !coord.killed) {
    const coordSessionId = coord.dsh_session_id ?? coord.conversation_id ?? undefined
    const coordLiveState =
      coordSessionId !== undefined ? options.liveMemberStates?.get(coordSessionId) : undefined
    if (coordLiveState === 'running') {
      if (applyTransitionIfChanged(coord, { type: 'resume_working' }, now)) {
        mutated = true
      }
    } else if (deriveMemberState(coord) === 'working') {
      if (applyTransitionIfChanged(coord, buildParkTransition(coord), now)) {
        mutated = true
      }
    }
    const shouldUnlock = hasWorkerRecord || coord.board_tools_unlock_pending === true
    if (shouldUnlock && (!coord.boardToolsUnlocked || coord.board_tools_unlock_pending === true)) {
      if (applyTransitionIfChanged(coord, { type: 'unlock_board_tools' }, now)) {
        mutated = true
      }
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
