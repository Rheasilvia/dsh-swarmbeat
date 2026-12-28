import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  getRoleCapabilities,
  normalizeLegacyMemberRole,
  TaskBoardSnapshotSchema,
  type SwarmMemberRole,
  type TaskBoardSnapshot,
} from '@shared'
import {
  BOARD_MIGRATION_JOURNAL_REL,
  DEFAULT_BOARD_FORMAT_POLICY,
  detectBoardFormat,
  type BoardMetadataLoadInput,
  hasBoardMigrationJournal,
  type BoardFormatPolicy,
} from './format.ts'
import { loadBuiltInBoardMetadata, type LoadedBoardMetadata } from './metadata.ts'
import { isBoardStorageError, type BoardDiagnostic } from '../core/diagnostics.ts'
import { isPlainObject, nowIso, readJsonStrict } from '../core/files.ts'

const BOARD_STAMP_FILES = [
  'board.jsonl',
  'members.json',
  'runtime.json',
  'stage.json',
  'tasks.json',
  'events.jsonl',
  'receipts.jsonl',
  BOARD_MIGRATION_JOURNAL_REL,
] as const

const BOARD_PRESENCE_FILES = ['members.json', 'runtime.json', 'board.jsonl', 'tasks.json'] as const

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
  return hasBoardMigrationJournal(dir) || BOARD_PRESENCE_FILES.some((f) => existsSync(join(dir, f)))
}

export function loadValidatedBoardMetadata(
  options: BoardMetadataLoadInput & {
    readonly policy?: BoardFormatPolicy
    readonly allowInterruptedJournal?: boolean
  },
): LoadedBoardMetadata {
  const policy = options.policy ?? DEFAULT_BOARD_FORMAT_POLICY
  const detected = detectBoardFormat(options.dir, policy, {
    ...(options.allowInterruptedJournal !== undefined
      ? { allowInterruptedJournal: options.allowInterruptedJournal }
      : {}),
  })
  const customReader = policy.readers.get(detected.version)
  if (customReader !== undefined) {
    return customReader.readMetadata(options)
  }
  return loadBuiltInBoardMetadata(options)
}

function loadBoardMetadataForInspection(dir: string, swarmId: string, policy?: BoardFormatPolicy) {
  return loadValidatedBoardMetadata({
    dir,
    membersFile: join(dir, 'members.json'),
    runtimeFile: join(dir, 'runtime.json'),
    swarmId,
    defaultCreatedAt: nowIso(),
    ...(policy !== undefined ? { policy } : {}),
  })
}

export function inspectPersistedSwarmMemberBySession(
  dir: string,
  sessionId: string,
  policy?: BoardFormatPolicy,
): PersistedSwarmMemberLookup | null {
  const trimmedSessionId = sessionId.trim()
  if (trimmedSessionId.length === 0 || !hasPersistedBoardFiles(dir)) return null
  const metadata = loadBoardMetadataForInspection(dir, 'lookup', policy)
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

export function inspectPersistedSwarmStatus(
  dir: string,
  policy?: BoardFormatPolicy,
): PersistedSwarmStatusReport {
  if (!hasPersistedBoardFiles(dir)) return { status: 'missing' }
  try {
    const metadata = loadBoardMetadataForInspection(dir, 'status', policy)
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

export function readPersistedSwarmStatus(
  dir: string,
  policy?: BoardFormatPolicy,
): PersistedSwarmStatus {
  return inspectPersistedSwarmStatus(dir, policy).status
}

export function hasPersistedBoardData(dir: string): boolean {
  return hasPersistedBoardFiles(dir)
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
