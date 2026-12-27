import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  BOARD_EVENT_CUT_PHASES,
  NATIVE_MEMBER_KEYS,
  StageArtifactViewSchema,
  TaskBoardSnapshotSchema,
  TaskRecordSchema,
  type BoardEventRecord,
  type BoardPostRecord,
  type TaskBoardSnapshot,
} from '@shared'
import { BoardStorageError, type BoardDiagnosticFileCategory } from '../core/diagnostics.ts'
import { isPlainObject, nowIso, readJsonLines, readJsonStrict } from '../core/files.ts'
import {
  parseRuntimeVersionHeader,
  type BoardFormatPolicy,
  type BoardManagedFileName,
} from './format.ts'
import { readSeqFloorState } from './lock.ts'
import { validateMembersFileShape, validateRuntimeFileShape } from './metadata.ts'
import { isControlRecord, parseBoardLogFile } from './parser.ts'

const NATIVE_KEY_SET = new Set<string>(NATIVE_MEMBER_KEYS)
const CUT_PHASE_SET = new Set<string>(BOARD_EVENT_CUT_PHASES)
const RECEIPT_TYPE_SET = new Set(
  'targets outcome warnings pending dispatched notified read omitted'.split(' '),
)
const TASK_EVENT_TYPES = new Set(
  'goal_updated thread_created thread_updated task_created task_updated task_assigned task_reviewer_assigned task_moved task_reopened task_acceptance_invalidated task_submitted task_verdict'.split(
    ' ',
  ),
)

export const PersistedTaskWithPendingSchema = TaskBoardSnapshotSchema.extend({
  pending_event: z
    .object({
      event_seq: z.number().int().positive(),
      board_seq: z.number().int().min(0),
      cut_phase: z.literal('between_posts'),
      time: z.string(),
      actor: z.string().min(1),
      type: z.string().min(1),
      object_id: z.string().optional(),
      data: z.record(z.string(), z.unknown()),
      prev_task: TaskRecordSchema.optional(),
    })
    .optional(),
})

export const StageManifestTargetSchema = z.object({
  version: z.literal(1),
  stageVersion: z.number().int().min(0).optional(),
  artifacts: z.array(StageArtifactViewSchema),
  fingerprints: z
    .record(
      z.string().min(1),
      z.object({
        generationId: z.string().min(1),
        sha256: z.string().regex(/^[0-9a-f]{64}$/iu),
        identity: z.string().min(1),
      }),
    )
    .optional(),
})

function failVal(file: BoardDiagnosticFileCategory, message: string): never {
  throw new BoardStorageError('migration_failed', file, message)
}

export function readStageArtifactIdsFromPath(stagePath: string | null): readonly string[] {
  if (stagePath === null || !existsSync(stagePath)) return []
  try {
    const parsed = StageManifestTargetSchema.safeParse(JSON.parse(readFileSync(stagePath, 'utf8')))
    return parsed.success ? parsed.data.artifacts.map((item) => item.id) : []
  } catch {
    return []
  }
}

function validateEventsFile(
  eventsPath: string | null,
  maxBoardSeq: number,
): { readonly events: readonly BoardEventRecord[]; readonly eventHead: number } {
  if (eventsPath === null || !existsSync(eventsPath)) return { events: [], eventHead: 0 }
  const events: BoardEventRecord[] = []
  let prevSeq = 0
  for (const line of readJsonLines(eventsPath)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      failVal('events', 'Target events.jsonl contains corrupt JSON.')
    }
    if (!isPlainObject(parsed)) failVal('events', 'Target events.jsonl contains non-object entry.')
    const eventSeq = parsed['event_seq']
    const boardSeq = parsed['board_seq']
    const cutPhase = parsed['cut_phase']
    const actor = parsed['actor']
    const type = parsed['type']
    if (
      typeof eventSeq !== 'number' ||
      !Number.isSafeInteger(eventSeq) ||
      eventSeq <= prevSeq ||
      typeof boardSeq !== 'number' ||
      !Number.isSafeInteger(boardSeq) ||
      boardSeq < 0 ||
      boardSeq > maxBoardSeq ||
      typeof cutPhase !== 'string' ||
      !CUT_PHASE_SET.has(cutPhase) ||
      typeof actor !== 'string' ||
      actor.length === 0 ||
      typeof type !== 'string' ||
      type.length === 0 ||
      !isPlainObject(parsed['data'])
    ) {
      failVal('events', 'Target events.jsonl failed sequence or schema validation.')
    }
    prevSeq = eventSeq
    events.push(parsed as unknown as BoardEventRecord)
  }
  return { events, eventHead: prevSeq }
}

function validateReceiptsFile(receiptsPath: string | null, maxBoardSeq: number): void {
  if (receiptsPath === null || !existsSync(receiptsPath)) return
  for (const line of readJsonLines(receiptsPath)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      failVal('migration', 'Target receipts.jsonl contains corrupt JSON.')
    }
    if (!isPlainObject(parsed)) failVal('migration', 'Target receipts.jsonl contains non-object.')
    const seq = parsed['seq']
    const type = parsed['type']
    if (
      typeof seq !== 'number' ||
      !Number.isSafeInteger(seq) ||
      seq <= 0 ||
      (maxBoardSeq > 0 && seq > maxBoardSeq) ||
      typeof type !== 'string' ||
      !RECEIPT_TYPE_SET.has(type)
    ) {
      failVal('migration', 'Target receipts.jsonl failed record validation.')
    }
  }
}

function validateTasksSnapshot(
  swarmId: string,
  tasksPath: string | null,
  events: readonly BoardEventRecord[],
  eventHead: number,
  postSeqs: ReadonlySet<number>,
  hasBoardPosts: boolean,
): TaskBoardSnapshot | null {
  const taskEvents = events.filter((ev) => TASK_EVENT_TYPES.has(ev.type))
  const latestTaskSeq = taskEvents[taskEvents.length - 1]?.event_seq ?? 0
  if (tasksPath === null || !existsSync(tasksPath)) {
    if (latestTaskSeq > 0) failVal('tasks', 'Target tasks.json is missing committed task events.')
    return null
  }
  const res = readJsonStrict(tasksPath, 'tasks', (raw) => {
    const parsed = PersistedTaskWithPendingSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  })
  if (!res.found) failVal('tasks', 'Target tasks.json could not be read.')
  const snap = res.value
  if (snap.swarmId !== swarmId) failVal('tasks', 'Target tasks.json swarmId mismatch.')
  if (snap.eventHead < latestTaskSeq) failVal('tasks', 'Target tasks.json eventHead lags events.')
  if (snap.eventHead > eventHead) {
    const p = snap.pending_event
    if (p === undefined || p.event_seq !== snap.eventHead || snap.eventHead !== eventHead + 1) {
      failVal('tasks', 'Target tasks.json eventHead exceeds events.jsonl head.')
    }
  }
  const threadIds = new Set(snap.threads.map((t) => t.id))
  const taskIds = new Set(snap.tasks.map((t) => t.id))
  const subIds = new Set(snap.submissions.map((s) => s.id))
  const verdictIds = new Set(snap.verdicts.map((v) => v.id))
  for (const task of snap.tasks) {
    if (!threadIds.has(task.thread_id)) failVal('tasks', 'Target task references missing thread.')
    if (hasBoardPosts && task.brief_seq !== null && !postSeqs.has(task.brief_seq)) {
      failVal('tasks', 'Target task brief_seq references missing board post.')
    }
  }
  for (const sub of snap.submissions) {
    if (!taskIds.has(sub.task_id)) failVal('tasks', 'Target submission references missing task.')
  }
  for (const v of snap.verdicts) {
    if (!taskIds.has(v.task_id) || !subIds.has(v.submission_id)) {
      failVal('tasks', 'Target verdict references missing task or submission.')
    }
  }
  for (const ev of taskEvents) {
    if (ev.type === 'task_created') {
      const id = (ev.data['task'] as { readonly id?: unknown } | undefined)?.id
      if (typeof id === 'string' && !taskIds.has(id)) {
        failVal('tasks', 'Target tasks.json is missing a committed task.')
      }
    } else if (ev.type === 'task_verdict') {
      const id = (ev.data['verdict'] as { readonly id?: unknown } | undefined)?.id
      if (typeof id === 'string' && !verdictIds.has(id)) {
        failVal('tasks', 'Target tasks.json is missing a committed verdict.')
      }
      if (typeof id === 'string') verdictIds.delete(id)
    }
  }
  if (verdictIds.size > 0 && snap.pending_event?.type !== 'task_verdict') {
    failVal('tasks', 'Target tasks.json contains uncommitted verdict.')
  }
  return snap
}

function validateStageReferences(
  stagePath: string | null,
  taskSnapshot: TaskBoardSnapshot | null,
  sourceStageArtifactIds?: readonly string[],
): void {
  const targetStageIds = new Set<string>()
  if (stagePath !== null && existsSync(stagePath)) {
    let parsedRaw: unknown
    try {
      parsedRaw = JSON.parse(readFileSync(stagePath, 'utf8'))
    } catch {
      failVal('migration', 'Target stage.json contains corrupt JSON.')
    }
    const parsed = StageManifestTargetSchema.safeParse(parsedRaw)
    if (!parsed.success) failVal('migration', 'Target stage.json failed schema validation.')
    for (const artifact of parsed.data.artifacts) {
      if (targetStageIds.has(artifact.id)) {
        failVal('migration', 'Target stage.json contains duplicate artifact id.')
      }
      targetStageIds.add(artifact.id)
    }
    for (const fpId of Object.keys(parsed.data.fingerprints ?? {})) {
      if (!targetStageIds.has(fpId)) {
        failVal('migration', 'Target stage.json fingerprint references unknown artifact.')
      }
    }
  }
  if (taskSnapshot === null || sourceStageArtifactIds === undefined) return
  const sourceSet = new Set(sourceStageArtifactIds)
  for (const ref of [
    ...taskSnapshot.submissions.flatMap((s) => s.evidence),
    ...taskSnapshot.verdicts.flatMap((v) => v.evidence),
  ]) {
    if (
      ref.artifact_id !== undefined &&
      sourceSet.has(ref.artifact_id) &&
      !targetStageIds.has(ref.artifact_id)
    ) {
      failVal(
        'migration',
        'Target stage.json dropped a Stage artifact referenced by task evidence.',
      )
    }
  }
}

export function validateBoardTargetSet(options: {
  readonly liveDir: string
  readonly resolveFile: (name: BoardManagedFileName) => string | null
  readonly expectedVersion: number
  readonly swarmId: string
  readonly policy: BoardFormatPolicy
  readonly sourceStageArtifactIds?: readonly string[]
}): void {
  const { liveDir, resolveFile, expectedVersion, swarmId, policy } = options
  const membersPath = resolveFile('members.json')
  const runtimePath = resolveFile('runtime.json')
  const boardPath = resolveFile('board.jsonl')
  const seqFloorPath = resolveFile('seq-floor.json')

  if (runtimePath === null || !existsSync(runtimePath)) {
    if (expectedVersion !== 1) failVal('runtime', 'Target runtime.json is missing.')
  } else if (parseRuntimeVersionHeader(runtimePath).version !== expectedVersion) {
    failVal(
      'runtime',
      `Target runtime.json format_version does not match ${String(expectedVersion)}.`,
    )
  }
  if (membersPath === null || !existsSync(membersPath)) {
    failVal('members', 'Target members.json is missing.')
  }

  const customReader = policy.readers.get(expectedVersion)
  let runtimeObj: ReturnType<typeof validateRuntimeFileShape>
  if (customReader !== undefined && expectedVersion !== 1 && expectedVersion !== 2) {
    runtimeObj = customReader.readMetadata({
      dir: liveDir,
      membersFile: membersPath,
      runtimeFile: runtimePath ?? join(liveDir, 'runtime.json'),
      swarmId,
      defaultCreatedAt: nowIso(),
    }).runtime
  } else {
    const membersRes = readJsonStrict(membersPath, 'members', (raw) => {
      if (!isPlainObject(raw) || !isPlainObject(raw['members'])) return null
      for (const entry of Object.values(raw['members'])) {
        if (!isPlainObject(entry) || !Object.keys(entry).every((k) => NATIVE_KEY_SET.has(k))) {
          return null
        }
      }
      return validateMembersFileShape(raw)
    })
    if (!membersRes.found) failVal('members', 'Target members.json failed validation.')
    const runtimeRes =
      runtimePath !== null && existsSync(runtimePath)
        ? readJsonStrict(runtimePath, 'runtime', validateRuntimeFileShape)
        : { found: false as const }
    if (!runtimeRes.found) failVal('runtime', 'Target runtime.json failed validation.')
    runtimeObj = runtimeRes.value
    if (expectedVersion === 2) {
      for (const [name, nat] of Object.entries(membersRes.value.members)) {
        if (nat.role === 'coordinator') continue
        const rt = runtimeObj.members[name] ?? runtimeObj.members[name.toLowerCase()]
        if (rt === undefined || rt.public_role === undefined) {
          failVal('extensions', 'Target v2 runtime.json is missing member public_role metadata.')
        }
        const expectedRole = rt.public_role === 'verifier' ? 'worker' : rt.public_role
        if (
          (rt.public_role === 'verifier') !== (rt.duty === 'verifier') ||
          nat.role !== expectedRole
        ) {
          failVal('extensions', 'Target v2 member role and runtime identity extension disagree.')
        }
      }
    }
  }

  let headSeq = 0
  const posts: BoardPostRecord[] = []
  if (boardPath !== null && existsSync(boardPath)) {
    const parsedBoard = parseBoardLogFile(boardPath)
    if (parsedBoard.corruptSegments.length > 0 || parsedBoard.hasUnterminatedTail) {
      failVal('board', 'Target board.jsonl contains corrupt or out-of-order entries.')
    }
    headSeq = parsedBoard.headSeq
    for (const record of parsedBoard.records) {
      if (!isControlRecord(record)) posts.push(record)
    }
  }

  let maxBoardSeq = headSeq
  if (seqFloorPath !== null && existsSync(seqFloorPath)) {
    const floorState = readSeqFloorState(join(seqFloorPath, '..'))
    if (floorState.floor < headSeq || floorState.committed > floorState.floor) {
      failVal('seq_floor', 'Target seq-floor.json disagrees with board.jsonl head.')
    }
    maxBoardSeq = Math.max(headSeq, floorState.floor)
  }

  const { events, eventHead } = validateEventsFile(resolveFile('events.jsonl'), maxBoardSeq)
  validateReceiptsFile(resolveFile('receipts.jsonl'), maxBoardSeq)

  const lifecycle = runtimeObj?.lifecycle
  if (lifecycle !== undefined) {
    if (lifecycle.event_seq > eventHead + 1 || lifecycle.board_seq > maxBoardSeq) {
      failVal('runtime', 'Target runtime.json lifecycle exceeds board or event sequences.')
    }
    if (lifecycle.done_seq !== undefined) {
      const donePost = posts.find(
        (p) =>
          p.seq === lifecycle.done_seq && p.agent === 'coordinator' && /^\s*\[done\]/u.test(p.text),
      )
      if (runtimeObj?.finished !== true || donePost === undefined) {
        failVal('runtime', 'Target lifecycle done_seq does not match a coordinator [done] post.')
      }
    }
  }

  const taskSnap = validateTasksSnapshot(
    runtimeObj?.swarm_id ?? swarmId,
    resolveFile('tasks.json'),
    events,
    eventHead,
    new Set(posts.map((p) => p.seq)),
    posts.length > 0,
  )
  validateStageReferences(resolveFile('stage.json'), taskSnap, options.sourceStageArtifactIds)
}
