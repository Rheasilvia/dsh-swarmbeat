import { join } from 'node:path'
import { ChannelRegistry } from './channels.ts'
import { BoardEventsLog } from './events-log.ts'
import { RequestIdIndex } from './idempotency.ts'
import { BoardLog } from './log.ts'
import type { BoardRateLimiter } from './rate-limiter.ts'
import { sharedRateLimiter } from './rate-limiter.ts'
import { BoardReceiptStore } from './receipts.ts'
import { BoardRoster } from './roster.ts'
import { resolveBoardWorkspaceRoot } from './roster-hydration.ts'
import { BoardStageStore } from './stage.ts'
import { BoardTaskStore } from './tasks.ts'
import type { AddMemberInput, BoardOptions, BoardReadView } from './types.ts'
import { BoardWriterLease } from './writer-lock.ts'
import { executeAppendPost } from './posting.ts'
import type {
  DecoratedBoardMessage,
  MemberLifecycleTransition,
  StageSnapshot,
  SwarmMemberRecord,
  TaskBoardSnapshot,
} from '@shared'

export interface MountedBoardParts {
  readonly workspaceRoot: string
  readonly writerLease: BoardWriterLease | null
  readonly rateLimiter: BoardRateLimiter
  readonly log: BoardLog
  readonly requestIds: RequestIdIndex
  readonly receipts: BoardReceiptStore
  readonly roster: BoardRoster
  readonly channelRegistry: ChannelRegistry
  readonly stageStore: BoardStageStore
  readonly events: BoardEventsLog
  readonly tasks: BoardTaskStore
}

export function mountBoardParts(params: {
  readonly dir: string
  readonly swarmId: string
  readonly options: BoardOptions
  readonly readOnly: boolean
  readonly emitChange: () => void
  readonly emitStage: (snapshot: StageSnapshot) => void
}): MountedBoardParts {
  const { dir, swarmId, options, readOnly, emitChange, emitStage } = params
  const boardFile = join(dir, 'board.jsonl')
  const membersFile = join(dir, 'members.json')
  const runtimeFile = join(dir, 'runtime.json')
  const stageFile = join(dir, 'stage.json')
  const writerLease = readOnly ? null : BoardWriterLease.acquire(dir)
  try {
    const workspaceRoot = resolveBoardWorkspaceRoot(
      runtimeFile,
      options.workspaceRoot,
      options.fallbackWorkspaceRoot,
      readOnly,
    )
    const rateLimiter = options.rateLimiter ?? sharedRateLimiter()
    const recoverOnMount = !readOnly && options.recoverOnMount !== false
    const log = new BoardLog(boardFile, { readOnly, writerLease })
    const requestIds = new RequestIdIndex(log.records)
    const receipts = new BoardReceiptStore(dir, { readOnly })
    const roster = new BoardRoster({
      swarmId,
      workspaceRoot,
      membersFile,
      runtimeFile,
      recoverOnMount,
      ...(options.liveMemberStates !== undefined
        ? { liveMemberStates: options.liveMemberStates }
        : {}),
      onChange: emitChange,
    })
    const channelRegistry = new ChannelRegistry({ log, roster, onChange: emitChange })
    const events = new BoardEventsLog(dir, { readOnly })
    const buildCheckpointForMembers = (taskSnap: TaskBoardSnapshot) => {
      const members: Record<string, Record<string, unknown>> = {}
      for (const [name, m] of roster.membersMap.entries()) {
        members[name] = {
          name: m.name,
          role: m.role,
          ...(m.duty !== undefined ? { duty: m.duty } : {}),
          ...(m.public_role !== undefined ? { public_role: m.public_role } : {}),
          killed: m.killed,
          ...(m.retired === true ? { retired: true } : {}),
          ...(m.retired_at !== undefined ? { retired_at: m.retired_at } : {}),
          ...(m.retired_seq !== undefined ? { retired_seq: m.retired_seq } : {}),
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
    const tasks = new BoardTaskStore({
      swarmId,
      dir,
      readOnly,
      events,
      getHead: () => log.head,
      getCheckpoint: buildCheckpointForMembers,
      onChange: emitChange,
    })
    const stageStore = new BoardStageStore({
      swarmId,
      stageFile,
      workspaceRoot,
      boardDir: dir,
      readOnly,
      getHead: () => log.head,
      getMembersMap: () => roster.membersMap,
      onStage: emitStage,
      onArtifactMutated: (event) => tasks.invalidateAcceptanceForArtifact(event),
      getCheckpoint: () => buildCheckpointForMembers(tasks.snapshot()),
      events,
    })
    if (!readOnly) {
      const snap = tasks.snapshot()
      for (const task of snap.tasks) {
        const subId = task.accepted_submission_id
        if (subId === null) continue
        const sub = snap.submissions.find((e) => e.id === subId)
        const vrd = snap.verdicts.find(
          (e) => e.submission_id === subId && e.decision === 'accepted',
        )
        const stale = [...(sub?.evidence ?? []), ...(vrd?.evidence ?? [])].find((ref) => {
          if (ref.artifact_id === undefined) return false
          const live = stageStore.artifact(ref.artifact_id)
          return (
            live === null ||
            live.fileMissing === true ||
            live.workspaceReleased ||
            (ref.content_sha256 !== undefined &&
              stageStore.artifactContentSha256(ref.artifact_id) !== ref.content_sha256)
          )
        })
        if (stale?.artifact_id !== undefined) {
          tasks.invalidateAcceptanceForArtifact({
            kind: 'removed',
            artifactId: stale.artifact_id,
            actor: 'system',
          })
        }
      }
    }
    return {
      workspaceRoot,
      writerLease,
      rateLimiter,
      log,
      requestIds,
      receipts,
      roster,
      channelRegistry,
      stageStore,
      events,
      tasks,
    }
  } catch (error) {
    writerLease?.release()
    throw error
  }
}

export function buildBoardReadView(swarmId: string, parts: MountedBoardParts): BoardReadView {
  const { roster, log, channelRegistry } = parts
  return {
    swarmId,
    title: roster.title,
    finished: roster.finished,
    promptSuggestion: roster.promptSuggestion,
    createdAt: roster.createdAt,
    head: log.head,
    records: log.records,
    membersMap: roster.membersMap,
    channelsMap: channelRegistry.channelsMap,
    taskVersion: parts.tasks.version,
    eventHead: parts.events.eventHead,
    firstMissingSeq: parts.log.firstMissingSeq,
    getRecordedTargets: (seq) => parts.receipts.getResolvedTargets(seq),
    ...(roster.monitorMode !== undefined ? { monitorMode: roster.monitorMode } : {}),
    ...(roster.monitorThresholdMs !== undefined
      ? { monitorThresholdMs: roster.monitorThresholdMs }
      : {}),
    stallAlert: roster.stallAlert,
    monitorStatusNote: roster.monitorStatusNote,
  }
}

export function buildReplayCheckpoint(parts: MountedBoardParts): Readonly<Record<string, unknown>> {
  const tasks = parts.tasks.snapshot()
  const members: Record<string, Record<string, unknown>> = {}
  for (const [name, m] of parts.roster.membersMap.entries()) {
    members[name] = {
      name: m.name,
      role: m.role,
      ...(m.duty !== undefined ? { duty: m.duty } : {}),
      ...(m.public_role !== undefined ? { public_role: m.public_role } : {}),
      killed: m.killed,
      ...(m.retired === true ? { retired: true } : {}),
      ...(m.retired_at !== undefined ? { retired_at: m.retired_at } : {}),
      ...(m.retired_seq !== undefined ? { retired_seq: m.retired_seq } : {}),
    }
  }
  return {
    goal: tasks.goal,
    threads: tasks.threads,
    tasks: tasks.tasks,
    submissions: tasks.submissions,
    verdicts: tasks.verdicts,
    members,
    finished: parts.roster.finished,
  }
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

export function appendBoardPostWithParts(
  swarmId: string,
  parts: MountedBoardParts,
  input: Parameters<typeof executeAppendPost>[1],
  onPost: (message: DecoratedBoardMessage) => void,
) {
  return executeAppendPost(
    {
      log: parts.log,
      requestIds: parts.requestIds,
      receipts: parts.receipts,
      rateLimiter: parts.rateLimiter,
      membersMap: parts.roster.membersMap,
      channelsMap: parts.channelRegistry.channelsMap,
      tasks: parts.tasks,
      homeChannelOf: (member) => parts.channelRegistry.homeChannelOf(member),
      isFinished: () => parts.roster.finished,
      readView: () => buildBoardReadView(swarmId, parts),
      onPost,
    },
    input,
  )
}
