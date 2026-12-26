import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  getRoleCapabilities,
  normalizeLegacyMemberRole,
  TaskBoardSnapshotSchema,
  type SwarmMemberRole,
  type TaskBoardSnapshot,
} from '@shared'
import { loadValidatedBoardMetadata } from '../codecs/board-metadata.ts'
import { isBoardStorageError, type BoardDiagnostic } from '../runtime/diagnostics.ts'
import { isPlainObject, nowIso, readJsonStrict } from '../runtime/file-io.ts'

const BOARD_STAMP_FILES = [
  'board.jsonl',
  'members.json',
  'runtime.json',
  'stage.json',
  'tasks.json',
] as const

export type PersistedSwarmStatus = 'missing' | 'unfinished' | 'finished' | 'corrupt'

export interface PersistedSwarmMemberLookup {
  readonly name: string
  readonly role: SwarmMemberRole
  readonly killed: boolean
  readonly retired: boolean
  readonly finished: boolean
  readonly wakeableAfterFinish: boolean
}

export interface PersistedSwarmStatusReport {
  readonly status: PersistedSwarmStatus
  readonly diagnostic?: BoardDiagnostic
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

export function hasPersistedBoardData(dir: string): boolean {
  return existsSync(join(dir, 'members.json')) || existsSync(join(dir, 'board.jsonl'))
}

export function readBoardFilesStamp(dir: string): string {
  return BOARD_STAMP_FILES.map((fileName) => {
    try {
      const st = statSync(join(dir, fileName))
      return `${String(st.mtimeMs)}:${String(st.size)}`
    } catch {
      return 'm'
    }
  }).join('|')
}
