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
import type { MemberLifecycleTransition, StageSnapshot, SwarmMemberRecord } from '@shared'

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
    const tasks = new BoardTaskStore({
      swarmId,
      dir,
      readOnly,
      events,
      getHead: () => log.head,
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
      events,
    })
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
