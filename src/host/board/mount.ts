import { join } from 'node:path'
import { ChannelRegistry } from './channels.ts'
import { BoardEventsLog } from './events-log.ts'
import { RequestIdIndex } from './idempotency.ts'
import { BoardLog } from './log.ts'
import type { BoardRateLimiter } from './rate-limiter.ts'
import { sharedRateLimiter } from './rate-limiter.ts'
import { BoardReceiptStore } from './receipts.ts'
import { BoardRoster } from './roster.ts'
import { copyDefined, resolveBoardWorkspaceRoot } from './roster-hydration.ts'
import { BoardStageStore } from './stage.ts'
import { BoardTaskStore } from './tasks.ts'
import type { AddMemberInput, BoardOptions, BoardReadView } from './types.ts'
import { BoardWriterLease } from './writer-lock.ts'
import { executeAppendPost, isUncommittedAssignBrief } from './posting.ts'
import type {
  DecoratedBoardMessage,
  MemberLifecycleTransition,
  StageSnapshot,
  SwarmMemberRecord,
  TaskBoardSnapshot,
} from '@shared'

export interface MountedBoardParts {
  readonly wsRoot: string
  readonly lease: BoardWriterLease | null
  readonly checkW: () => void
  readonly lim: BoardRateLimiter
  readonly log: BoardLog
  readonly reqs: RequestIdIndex
  readonly receipts: BoardReceiptStore
  readonly roster: BoardRoster
  readonly ch: ChannelRegistry
  readonly stage: BoardStageStore
  readonly events: BoardEventsLog
  readonly tasks: BoardTaskStore
}

const CHECKPOINT_MEMBER_KEYS = ['duty', 'public_role', 'retired_at', 'retired_seq'] as const

function buildMemberCheckpoint(
  roster: BoardRoster,
  taskSnap: TaskBoardSnapshot,
): Readonly<Record<string, unknown>> {
  const members: Record<string, Record<string, unknown>> = {}
  for (const [name, m] of roster.membersMap.entries()) {
    members[name] = {
      name: m.name,
      role: m.role,
      killed: m.killed,
      ...(m.retired === true ? { retired: true } : {}),
      ...copyDefined(m, CHECKPOINT_MEMBER_KEYS),
    }
  }
  return {
    goal: taskSnap.goal,
    threads: taskSnap.threads,
    tasks: taskSnap.tasks,
    submissions: taskSnap.submissions,
    verdicts: taskSnap.verdicts,
    members,
    finished: roster.finished,
  }
}

export function mountBoardParts(params: {
  readonly dir: string
  readonly swarmId: string
  readonly options: BoardOptions
  readonly readOnly: boolean
  readonly isClosed: () => boolean
  readonly emitChange: () => void
  readonly emitStage: (snapshot: StageSnapshot) => void
}): MountedBoardParts {
  const { dir, swarmId, options, readOnly, isClosed, emitChange, emitStage } = params
  const boardFile = join(dir, 'board.jsonl')
  const membersFile = join(dir, 'members.json')
  const runtimeFile = join(dir, 'runtime.json')
  const stageFile = join(dir, 'stage.json')
  const writerLease = readOnly ? null : BoardWriterLease.acquire(dir)
  const assertWritable = (): void => {
    if (readOnly) throw new Error('read-only board')
    if (isClosed()) throw new Error('board is closed')
    writerLease?.assertHeld()
  }
  try {
    const workspaceRoot = resolveBoardWorkspaceRoot(
      runtimeFile,
      options.workspaceRoot,
      options.fallbackWorkspaceRoot,
      readOnly,
    )
    const rateLimiter = options.rateLimiter ?? sharedRateLimiter()
    const recoverOnMount = !readOnly && options.recoverOnMount !== false
    const log = new BoardLog(boardFile, { readOnly, writerLease, assertWritable })
    const requestIds = new RequestIdIndex(log.records)
    const receipts = new BoardReceiptStore(dir, { readOnly })
    const roster = new BoardRoster({
      swarmId,
      workspaceRoot,
      membersFile,
      runtimeFile,
      recoverOnMount,
      assertWritable,
      ...(options.liveMemberStates !== undefined
        ? { liveMemberStates: options.liveMemberStates }
        : {}),
      onChange: emitChange,
    })
    const channelRegistry = new ChannelRegistry({ log, roster, onChange: emitChange })
    const events = new BoardEventsLog(dir, { readOnly, assertWritable })
    const tasks = new BoardTaskStore({
      swarmId,
      dir,
      readOnly,
      assertWritable,
      events,
      getHead: () => log.head,
      getCheckpoint: (taskSnap) => buildMemberCheckpoint(roster, taskSnap),
      onChange: emitChange,
    })
    const stageStore = new BoardStageStore({
      swarmId,
      stageFile,
      workspaceRoot,
      boardDir: dir,
      readOnly,
      assertWritable,
      getHead: () => log.head,
      getMembersMap: () => roster.membersMap,
      onStage: emitStage,
      onArtifactMutated: (event) => tasks.invalidateAcceptanceForArtifact(event),
      getCheckpoint: () => buildMemberCheckpoint(roster, tasks.snapshot()),
      events,
    })
    reconcileAcceptedTaskEvidence({ log, tasks, stage: stageStore }, readOnly)
    return {
      wsRoot: workspaceRoot,
      lease: writerLease,
      checkW: assertWritable,
      lim: rateLimiter,
      log,
      reqs: requestIds,
      receipts,
      roster,
      ch: channelRegistry,
      stage: stageStore,
      events,
      tasks,
    }
  } catch (error) {
    writerLease?.release()
    throw error
  }
}

export function reconcileAcceptedTaskEvidence(
  parts: Pick<MountedBoardParts, 'log' | 'tasks' | 'stage'>,
  readOnly: boolean,
): void {
  const postSeqs = new Set(parts.log.posts().map((p) => p.seq))
  const staleIds = new Set<string>()
  const snap = readOnly ? parts.tasks.baseSnapshot() : parts.tasks.snapshot()
  for (const task of snap.tasks) {
    const subId = task.accepted_submission_id
    if (subId === null) continue
    const sub = snap.submissions.find((e) => e.id === subId)
    const vrd = snap.verdicts.find((e) => e.submission_id === subId && e.decision === 'accepted')
    const refs = [...(sub?.evidence ?? []), ...(vrd?.evidence ?? [])]
    const missingSeq =
      sub?.seq !== undefined && !postSeqs.has(sub.seq)
        ? sub.seq
        : refs.find((r) => r.seq !== undefined && !postSeqs.has(r.seq))?.seq
    if (missingSeq !== undefined) {
      if (readOnly) staleIds.add(task.id)
      else parts.tasks.invalidateAcceptanceForMissingPost(task.id, missingSeq)
      continue
    }
    let hasDurable = sub?.seq !== undefined || refs.some((r) => r.seq !== undefined)
    let staleArtifactId: string | undefined
    for (const ref of refs) {
      if (ref.artifact_id === undefined) continue
      try {
        if (parts.stage.verifyEvidence(ref)?.kind !== 'localhost') hasDurable = true
      } catch {
        staleArtifactId = ref.artifact_id
        break
      }
    }
    if (staleArtifactId !== undefined) {
      if (readOnly) staleIds.add(task.id)
      else
        parts.tasks.invalidateAcceptanceForArtifact({
          kind: 'removed',
          artifactId: staleArtifactId,
          actor: 'system',
        })
    } else if (!hasDurable && task.review_policy === 'independent') {
      if (readOnly) staleIds.add(task.id)
      else parts.tasks.invalidateAcceptanceForMissingPost(task.id, 0)
    }
  }
  if (readOnly) parts.tasks.applyReadOnlyInvalidations(staleIds)
}

export function buildBoardReadView(swarmId: string, parts: MountedBoardParts): BoardReadView {
  const { roster, log, ch } = parts
  return {
    swarmId,
    title: roster.title,
    finished: roster.finished,
    promptSuggestion: roster.promptSuggestion,
    createdAt: roster.createdAt,
    head: log.head,
    records: log.records,
    membersMap: roster.membersMap,
    channelsMap: ch.channelsMap,
    taskVersion: parts.tasks.version,
    eventHead: parts.events.eventHead,
    firstMissingSeq: parts.log.firstMissingSeq,
    getRecordedTargets: (seq) => parts.receipts.getResolvedTargets(seq),
    isPostVisible: (post) => !isUncommittedAssignBrief(parts.tasks, post),
    ...(roster.monitorMode !== undefined ? { monitorMode: roster.monitorMode } : {}),
    ...(roster.monitorThresholdMs !== undefined
      ? { monitorThresholdMs: roster.monitorThresholdMs }
      : {}),
    stallAlert: roster.stallAlert,
    monitorStatusNote: roster.monitorStatusNote,
  }
}

export function buildReplayCheckpoint(parts: MountedBoardParts): Readonly<Record<string, unknown>> {
  return buildMemberCheckpoint(parts.roster, parts.tasks.snapshot())
}

export function recordLifecycleEvent(
  parts: MountedBoardParts,
  actor: string,
  type: string,
  objectId: string | undefined,
  data: Readonly<Record<string, unknown>>,
): void {
  parts.events.append({
    boardSeq: parts.log.head,
    cutPhase: 'between_posts',
    actor,
    type,
    ...(objectId !== undefined ? { objectId } : {}),
    data,
    checkpoint: buildReplayCheckpoint(parts),
  })
}

export function applyBoardTransition(
  parts: MountedBoardParts,
  name: string,
  transition: MemberLifecycleTransition,
): SwarmMemberRecord {
  const prev = parts.roster.member(name)
  const wasKilled = prev?.killed === true
  const wasRetired = prev?.retired === true
  const member = parts.roster.transitionMember(name, transition).member
  if (transition.type === 'kill' && !wasKilled) {
    recordLifecycleEvent(parts, 'coordinator', 'member_killed', member.name, { name: member.name })
  } else if (transition.type === 'retire' && !wasRetired) {
    recordLifecycleEvent(parts, 'coordinator', 'member_retired', member.name, {
      name: member.name,
      retired_at: transition.retiredAt,
      retired_seq: transition.retiredSeq,
    })
  }
  return member
}

export function addBoardMemberWithEvent(
  parts: MountedBoardParts,
  input: AddMemberInput,
): SwarmMemberRecord {
  const added = parts.roster.addMember(input)
  recordLifecycleEvent(parts, input.added_by ?? 'host', 'member_added', added.name, {
    member: {
      name: added.name,
      role: added.role,
      ...(added.duty !== undefined ? { duty: added.duty } : {}),
      ...(added.public_role !== undefined ? { public_role: added.public_role } : {}),
      killed: added.killed,
    },
  })
  return added
}

export function buildPostExecutionDeps(
  swarmId: string,
  parts: MountedBoardParts,
  onPost: (message: DecoratedBoardMessage) => void,
) {
  return {
    log: parts.log,
    requestIds: parts.reqs,
    receipts: parts.receipts,
    rateLimiter: parts.lim,
    membersMap: parts.roster.membersMap,
    channelsMap: parts.ch.channelsMap,
    tasks: parts.tasks,
    events: parts.events,
    homeChannelOf: (member: SwarmMemberRecord) => parts.ch.homeChannelOf(member),
    isFinished: () => parts.roster.finished,
    readView: () => buildBoardReadView(swarmId, parts),
    onPost,
  }
}

export function setBoardFinishedWithEvent(
  parts: MountedBoardParts,
  swarmId: string,
  finished: boolean,
  doneSeq: number | undefined,
  bumpEpoch: () => void,
): void {
  parts.checkW()
  const prev = parts.roster.finished
  parts.roster.setFinished(finished)
  if (prev === finished) return
  bumpEpoch()
  try {
    recordLifecycleEvent(
      parts,
      'coordinator',
      finished ? 'swarm_finished' : 'swarm_reopened',
      swarmId,
      { finished, ...(doneSeq !== undefined ? { done_seq: doneSeq } : {}) },
    )
  } catch (error) {
    try {
      parts.roster.setFinished(prev)
    } catch {
      throw error
    }
    throw error
  }
}

export function appendBoardPostWithParts(
  swarmId: string,
  parts: MountedBoardParts,
  input: Parameters<typeof executeAppendPost>[1],
  onPost: (message: DecoratedBoardMessage) => void,
) {
  return executeAppendPost(buildPostExecutionDeps(swarmId, parts, onPost), input)
}
