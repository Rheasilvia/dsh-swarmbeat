import {
  isMemberWakeBlocked,
  matchGroupMembers,
  parseMentions,
  type BoardPostRecord,
  type BoardRecord,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import { BoardStorageError } from './diagnostics.ts'
import type { BoardEventsLog } from './events-log.ts'
import { computePostIntentHash, validateRequestId, type RequestIdIndex } from './idempotency.ts'
import type { BoardLog } from './log.ts'
import type { BoardRateLimiter } from './rate-limiter.ts'
import type { BoardReceiptStore } from './receipts.ts'
import * as queries from './queries.ts'
import type { BoardTaskStore } from './tasks.ts'
import type {
  AppendPostInput,
  AppendPostResult,
  BoardReadView,
  InternalChannelState,
  MutableMemberRecord,
} from './types.ts'
import { prepareBoardPost } from './validation.ts'

export interface PostExecutionDeps {
  readonly log: BoardLog
  readonly requestIds: RequestIdIndex
  readonly receipts: BoardReceiptStore
  readonly rateLimiter: BoardRateLimiter
  readonly membersMap: ReadonlyMap<string, MutableMemberRecord>
  readonly channelsMap: ReadonlyMap<string, InternalChannelState>
  readonly tasks?: BoardTaskStore
  readonly events?: BoardEventsLog
  readonly homeChannelOf: (member: SwarmMemberRecord) => string
  readonly isFinished: () => boolean
  readonly readView: () => BoardReadView
  readonly onPost: (message: DecoratedBoardMessage) => void
}

export function isUncommittedAssignBrief(
  tasks: BoardTaskStore | undefined,
  record: BoardPostRecord,
): boolean {
  return (
    record.assign_ver !== undefined &&
    record.task_id !== undefined &&
    tasks !== undefined &&
    !tasks.isCommittedAssignBrief(record.task_id, record.seq)
  )
}

export function findCurrentRoundStartSeq(
  records: readonly BoardRecord[],
  events?: BoardEventsLog,
): number {
  let seq = findRoundStartSeq(records)
  if (events !== undefined) {
    const all = events.all()
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const ev = all[i]
      if (ev?.type === 'swarm_reopened' && ev.board_seq > seq) {
        seq = ev.board_seq
        break
      }
    }
  }
  return seq
}

export function hasFinishedDoneSeq(events: BoardEventsLog, seq: number): boolean {
  return events
    .all()
    .some(
      (ev) => ev.type === 'swarm_finished' && (ev.data['done_seq'] === seq || ev.board_seq === seq),
    )
}

function initTargets(
  deps: Pick<PostExecutionDeps, 'receipts' | 'membersMap' | 'channelsMap' | 'isFinished'>,
  roundStartSeq: number,
  rec: BoardPostRecord,
  msg: DecoratedBoardMessage,
  warnings: readonly string[],
): void {
  recordInitialPostTargets(
    deps.receipts,
    deps.membersMap,
    deps.channelsMap,
    deps.isFinished(),
    roundStartSeq,
    rec,
    msg,
    warnings,
  )
}

export function flushPendingPostBroadcast(
  deps: Pick<
    PostExecutionDeps,
    | 'log'
    | 'receipts'
    | 'membersMap'
    | 'channelsMap'
    | 'tasks'
    | 'events'
    | 'isFinished'
    | 'readView'
    | 'onPost'
  >,
  seq: number,
  decorated?: DecoratedBoardMessage,
): void {
  const roundStartSeq = findCurrentRoundStartSeq(deps.log.records, deps.events)
  if (!deps.receipts.isPendingBroadcast(seq) || deps.isFinished() || seq < roundStartSeq) return
  const rec = deps.log.posts().find((p) => p.seq === seq)
  if (rec === undefined || isUncommittedAssignBrief(deps.tasks, rec)) return
  const msg = decorated ?? queries.decorateBoardMessage(deps.readView(), rec)
  if (!deps.receipts.hasTargetsFor(seq)) initTargets(deps, roundStartSeq, rec, msg, [])
  deps.receipts.markBroadcastDispatched(seq, roundStartSeq)
  deps.onPost(msg)
}

export function lookupDuplicatePost(
  deps: Pick<
    PostExecutionDeps,
    | 'log'
    | 'requestIds'
    | 'receipts'
    | 'membersMap'
    | 'channelsMap'
    | 'tasks'
    | 'events'
    | 'isFinished'
    | 'readView'
    | 'onPost'
  >,
  input: {
    readonly agent: string
    readonly request_id?: string | null
    readonly text: string
    readonly channel?: string | null
    readonly suggest_prompt?: string | null
    readonly kind?: AppendPostInput['kind']
    readonly task_id?: string | null
    readonly thread_id?: string | null
    readonly deferBroadcast?: boolean
  },
): AppendPostResult | null {
  deps.log.syncCommittedFloor()
  const fp = resolveRequestFingerprint(input)
  if (fp === null) return null
  const existing = deps.requestIds.lookup(input.agent, fp.requestId, fp.requestHash)
  if (existing === null) return null
  if (isUncommittedAssignBrief(deps.tasks, existing.record) && input.deferBroadcast !== true) {
    throw new Error('assignment brief not committed; retry via swarm task assign')
  }
  const decorated = queries.decorateBoardMessage(deps.readView(), existing.record)
  if (input.deferBroadcast !== true) {
    flushPendingPostBroadcast(deps, existing.seq, decorated)
  }
  return {
    seq: existing.seq,
    message: decorated,
    warnings: deps.receipts.getWarnings(existing.seq),
    duplicate: true,
  }
}

export async function executeAppendPost(
  deps: PostExecutionDeps,
  input: AppendPostInput,
): Promise<AppendPostResult> {
  return deps.log.runSerialized(() => {
    const dup = lookupDuplicatePost(deps, input)
    if (dup !== null) return dup
    const fp = resolveRequestFingerprint(input)
    if (!input.system && deps.isFinished()) {
      throw new Error('swarm is finished; reopen with /swarmit first')
    }
    const prepared = prepareBoardPost(deps.membersMap, deps.channelsMap, deps.homeChannelOf, input)
    if (!input.system && deps.log.diagnostics().channelHistoryUncertain) {
      const failUncertain = (msg: string): never => {
        throw new BoardStorageError('channel_history_uncertain', 'board', msg)
      }
      if (
        prepared.channel !== 'main' ||
        (input.channel != null &&
          input.channel.trim().length > 0 &&
          input.channel.trim().toLowerCase() !== 'main')
      ) {
        failUncertain('channel history uncertain; non-main blocked')
      }
      if (
        parseMentions(prepared.text, {
          roster: [...deps.membersMap.keys()],
          channels: deps.channelsMap.keys(),
          acceptUnknownChannels: true,
        }).channels.length > 0
      ) {
        failUncertain('channel history uncertain; @#channel blocked')
      }
    }
    if (!input.system && deps.tasks !== undefined) {
      if (input.task_id != null) {
        const task = deps.tasks.getTask(input.task_id)
        if (task === null) {
          throw new Error(`unknown task_id: ${JSON.stringify(input.task_id)}`)
        }
        if (input.thread_id != null && task.thread_id !== input.thread_id) {
          throw new Error(`task ${input.task_id} does not belong to thread ${input.thread_id}`)
        }
      }
      if (input.thread_id != null) {
        const hasThread = deps.tasks.snapshot().threads.some((th) => th.id === input.thread_id)
        if (!hasThread) {
          throw new Error(`unknown thread_id: ${JSON.stringify(input.thread_id)}`)
        }
      }
    }
    const limitDecision = deps.rateLimiter.allow()
    if (!limitDecision.allowed) throw limitDecision.error
    input.beforeCommit?.()
    const roundStartSeq = findCurrentRoundStartSeq(deps.log.records, deps.events)
    const record = deps.log.appendPost(
      {
        agent: prepared.agent,
        text: prepared.text,
        channel: prepared.channel,
        ...(fp !== null ? { request_id: fp.requestId, request_hash: fp.requestHash } : {}),
        ...(input.kind != null ? { kind: input.kind } : {}),
        ...(input.task_id != null ? { task_id: input.task_id } : {}),
        ...(input.thread_id != null ? { thread_id: input.thread_id } : {}),
        ...(input.assign_ver !== undefined ? { assign_ver: input.assign_ver } : {}),
      },
      (durableRecord) => {
        if (fp !== null) {
          deps.requestIds.record(durableRecord.agent, fp.requestId, fp.requestHash, durableRecord)
        }
        deps.receipts.markPendingBroadcast(durableRecord.seq, roundStartSeq)
        if (input.assign_ver === undefined) {
          initTargets(
            deps,
            roundStartSeq,
            durableRecord,
            queries.decorateBoardMessage(deps.readView(), durableRecord),
            prepared.warnings,
          )
        }
      },
    )
    input.onCommitted?.(record)
    const decorated = queries.decorateBoardMessage(deps.readView(), record)
    if (input.deferBroadcast !== true) {
      deps.receipts.markBroadcastDispatched(record.seq, roundStartSeq)
      deps.onPost(decorated)
    }
    return { seq: record.seq, message: decorated, warnings: prepared.warnings }
  })
}

export function findRoundStartSeq(records: readonly BoardRecord[]): number {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i]
    if (
      rec !== undefined &&
      !('control' in rec) &&
      rec.agent.toLowerCase() === 'system' &&
      /^\s*\[reopened\]/i.test(rec.text)
    ) {
      return rec.seq
    }
  }
  return 0
}

export function resolveRequestFingerprint(input: {
  readonly request_id?: string | null
  readonly text: string
  readonly channel?: string | null
  readonly suggest_prompt?: string | null
  readonly kind?: AppendPostInput['kind']
  readonly task_id?: string | null
  readonly thread_id?: string | null
}): { readonly requestId: string; readonly requestHash: string } | null {
  const requestId = validateRequestId(input.request_id)
  if (requestId === undefined) return null
  const channelPresent = input.channel !== undefined
  const channelNormalized =
    typeof input.channel === 'string' && input.channel.trim().length > 0
      ? input.channel.trim().toLowerCase()
      : null
  const requestHash = computePostIntentHash({
    text: input.text,
    channelPresent,
    channelNormalized,
    suggestPrompt: input.suggest_prompt ?? null,
    kind: input.kind ?? null,
    taskId: input.task_id ?? null,
    threadId: input.thread_id ?? null,
  })
  return { requestId, requestHash }
}

export function recordInitialPostTargets(
  receipts: BoardReceiptStore,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  boardFinished: boolean,
  roundStartSeq: number,
  record: BoardPostRecord,
  decorated: DecoratedBoardMessage,
  warnings: readonly string[],
): void {
  const parsed = parseMentions(record.text, {
    roster: [...membersMap.keys()],
    channels: channelsMap.keys(),
    acceptUnknownChannels: true,
  })
  const resolved = new Set<string>()
  for (const token of decorated.mentions) {
    const lower = token.toLowerCase()
    if (membersMap.has(lower)) {
      resolved.add(lower)
    } else {
      for (const matched of matchGroupMembers(lower, membersMap.keys())) {
        resolved.add(matched.toLowerCase())
      }
    }
  }
  for (const via of decorated.via_channel ?? []) resolved.add(via.toLowerCase())
  if (decorated.all === true) {
    for (const m of membersMap.values()) {
      if (!m.killed && m.retired !== true && m.name !== record.agent) resolved.add(m.name)
    }
  }
  resolved.delete(record.agent.toLowerCase())
  receipts.recordTargets({
    seq: record.seq,
    agent: record.agent,
    resolved: [...resolved],
    unresolved: parsed.unknown,
    warnings,
    roundStartSeq,
  })
  for (const name of resolved) {
    const target = membersMap.get(name)
    if (target === undefined) continue
    if (isMemberWakeBlocked(target, boardFinished)) {
      const reason = target.killed
        ? 'killed'
        : target.retired
          ? 'retired'
          : target.manual_pause
            ? 'manual_pause'
            : 'finished'
      receipts.recordOutcome({
        seq: record.seq,
        recipient: name,
        status: 'suppressed',
        reason,
        roundStartSeq,
      })
    } else {
      const path = target.wake_mode === 'working' ? 'in_turn' : 'wake'
      receipts.recordOutcome({
        seq: record.seq,
        recipient: name,
        status: 'queued',
        path,
        roundStartSeq,
      })
    }
  }
}
