import {
  isMemberWakeBlocked,
  parseMentions,
  type BoardPostRecord,
  type BoardRecord,
  type DecoratedBoardMessage,
} from '@shared'
import type { ChannelRegistry } from './channels.ts'
import { BoardStorageError } from '../diagnostics.ts'
import type { BoardEventsLog } from '../storage/events-log.ts'
import { computePostIntentHash, validateRequestId, type RequestIdIndex } from './idempotency.ts'
import type { BoardLog } from '../storage/log.ts'
import type { BoardRateLimiter } from './rate-limiter.ts'
import type { BoardReceiptStore } from './receipts.ts'
import type { BoardRoster } from '../roster/store.ts'
import * as queries from '../queries.ts'
import { collectAddressedMembers } from '../search.ts'
import type { BoardTaskStore } from '../tasks/store.ts'
import type { AppendPostInput, AppendPostResult, BoardReadView } from '../types.ts'
import { addressText, prepareBoardPost } from '../roster/validation.ts'

export interface PostExecutionParts {
  readonly log: BoardLog
  readonly reqs: RequestIdIndex
  readonly receipts: BoardReceiptStore
  readonly lim: BoardRateLimiter
  readonly roster: BoardRoster
  readonly ch: ChannelRegistry
  readonly tasks?: BoardTaskStore
  readonly events: BoardEventsLog
}

export interface PostExecutionDeps {
  readonly parts: PostExecutionParts
  readonly readView: () => BoardReadView
  readonly onPost: (message: DecoratedBoardMessage, retry?: readonly string[]) => void
}

export function findCurrentRoundStartSeq(
  records: readonly BoardRecord[],
  events: BoardEventsLog,
): number {
  const marker = records.findLast(
    (r) =>
      !('control' in r) && r.agent.toLowerCase() === 'system' && /^\s*\[reopened\]/i.test(r.text),
  )
  const event = events.all().findLast((e) => e.type === 'swarm_reopened')
  return Math.max(marker?.seq ?? 0, event?.board_seq ?? 0)
}

export function hasFinishedDoneSeq(events: BoardEventsLog, seq: number): boolean {
  return events
    .all()
    .some(
      (ev) => ev.type === 'swarm_finished' && (ev.data['done_seq'] === seq || ev.board_seq === seq),
    )
}

export function flushPendingPostBroadcast(
  deps: PostExecutionDeps,
  seq: number,
  decorated?: DecoratedBoardMessage,
): void {
  const { log, events, roster, receipts } = deps.parts
  const roundStartSeq = findCurrentRoundStartSeq(log.records, events)
  if (roster.finished || seq < roundStartSeq) return
  const rec = log.posts().find((p) => p.seq === seq)
  if (rec === undefined || !events.isPublished(rec)) return
  const msg = decorated ?? queries.decorateBoardMessage(deps.readView(), rec)
  if (!receipts.isPendingBroadcast(rec)) {
    const retry = receipts.pendingWakes(seq)
    if (retry.length) deps.onPost(msg, retry)
    return
  }
  if (!receipts.hasTargetsFor(seq)) initTargets(deps.parts, roundStartSeq, rec, msg, [])
  receipts.dispatch(rec, roundStartSeq, () => deps.onPost(msg))
}

export function lookupDuplicatePost(
  deps: PostExecutionDeps,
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
  const { log, reqs, events, receipts } = deps.parts
  log.syncCommittedFloor()
  const fp = resolveRequestFingerprint(input)
  if (fp === null) return null
  const existing = reqs.lookup(input.agent, fp.requestId, fp.requestHash)
  if (existing === null) return null
  if (!events.isPublished(existing.record) && input.deferBroadcast !== true) {
    throw new Error('assignment brief not committed; retry via swarm task assign')
  }
  const decorated = queries.decorateBoardMessage(deps.readView(), existing.record)
  if (input.deferBroadcast !== true) {
    flushPendingPostBroadcast(deps, existing.seq, decorated)
  }
  return {
    seq: existing.seq,
    message: decorated,
    warnings: receipts.getWarnings(existing.seq),
    duplicate: true,
  }
}

function resolvePostLinks(tasks: BoardTaskStore | undefined, input: AppendPostInput) {
  const { task_id, thread_id } = input
  const initial = input.directed_brief && input.assign_ver === undefined
  if (tasks && !input.system) {
    if (task_id != null) {
      const task = tasks.getTask(task_id)
      if (task === null) {
        if (initial) return {}
        throw new Error(`unknown task_id: ${JSON.stringify(task_id)}`)
      }
      if (thread_id != null && task.thread_id !== thread_id) {
        if (initial) return {}
        throw new Error(`task ${task_id} does not belong to thread ${thread_id}`)
      }
      if (initial) return { task_id, thread_id: task.thread_id }
    }
    if (thread_id != null && !tasks.snapshot().threads.some((th) => th.id === thread_id)) {
      if (initial) return {}
      throw new Error(`unknown thread_id: ${JSON.stringify(thread_id)}`)
    }
  }
  return { ...(task_id != null ? { task_id } : {}), ...(thread_id != null ? { thread_id } : {}) }
}

export async function executeAppendPost(
  deps: PostExecutionDeps,
  input: AppendPostInput,
): Promise<AppendPostResult> {
  const { log, reqs, receipts, lim, roster, ch, tasks, events } = deps.parts
  return log.runSerialized(() => {
    const dup = lookupDuplicatePost(deps, input)
    if (dup !== null) return dup
    const fp = resolveRequestFingerprint(input)
    if (!input.system && roster.finished) {
      throw new Error('swarm is finished; reopen with /swarmit first')
    }
    const prepared = prepareBoardPost(
      roster.membersMap,
      ch.channelsMap,
      (m) => ch.homeChannelOf(m),
      input,
    )
    if (!input.system && log.diagnostics().channelHistoryUncertain) {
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
        parseMentions(addressText(input), {
          roster: [...roster.membersMap.keys()],
          channels: ch.channelsMap.keys(),
          acceptUnknownChannels: true,
        }).channels.length > 0
      ) {
        failUncertain('channel history uncertain; @#channel blocked')
      }
    }
    const links = resolvePostLinks(tasks, input)
    const limitDecision = lim.allow()
    if (!limitDecision.allowed) throw limitDecision.error
    input.beforeCommit?.()
    const roundStartSeq = findCurrentRoundStartSeq(log.records, events)
    const record = log.appendPost(
      {
        agent: prepared.agent,
        text: prepared.text,
        channel: prepared.channel,
        ...(fp !== null ? { request_id: fp.requestId, request_hash: fp.requestHash } : {}),
        ...(input.kind != null ? { kind: input.kind } : {}),
        ...links,
        ...(input.directed_brief ? { directed_brief: true } : {}),
        ...(input.assign_ver !== undefined ? { assign_ver: input.assign_ver } : {}),
      },
      (durableRecord) => {
        if (fp !== null) {
          reqs.record(durableRecord.agent, fp.requestId, fp.requestHash, durableRecord)
        }
        receipts.markPendingBroadcast(durableRecord.seq, roundStartSeq)
        if (input.assign_ver === undefined) {
          initTargets(
            deps.parts,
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
      receipts.dispatch(record, roundStartSeq, () => deps.onPost(decorated))
    }
    return { seq: record.seq, message: decorated, warnings: prepared.warnings }
  })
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

function initTargets(
  { receipts, roster, ch }: PostExecutionParts,
  roundStartSeq: number,
  record: BoardPostRecord,
  decorated: DecoratedBoardMessage,
  warnings: readonly string[],
): void {
  const { membersMap, finished: boardFinished } = roster
  const { channelsMap } = ch
  const parsed = parseMentions(addressText(record), {
    roster: [...membersMap.keys()],
    channels: channelsMap.keys(),
    acceptUnknownChannels: true,
  })
  const resolved = collectAddressedMembers(membersMap, decorated, {
    excludeRetired: true,
    excludeAuthor: true,
  })
  receipts.recordTargets({
    seq: record.seq,
    agent: record.agent,
    resolved: [...resolved],
    late:
      record.assign_ver === undefined
        ? []
        : [...resolved].filter((name) => {
            const m = membersMap.get(name)
            return m && Math.max(m.last_read_seq, m.last_nudged_seq, m.wait_since) >= record.seq
          }),
    unresolved: parsed.unknown,
    warnings,
    roundStartSeq,
  })
  for (const name of resolved) {
    const target = membersMap.get(name)
    if (target === undefined) continue
    receipts.recordOutcome({
      seq: record.seq,
      recipient: name,
      roundStartSeq,
      ...(isMemberWakeBlocked(target, boardFinished)
        ? {
            status: 'suppressed' as const,
            reason: target.killed
              ? 'killed'
              : target.retired
                ? 'retired'
                : target.manual_pause
                  ? 'manual_pause'
                  : 'finished',
          }
        : {
            status: 'queued' as const,
            path: target.wake_mode === 'working' ? ('in_turn' as const) : ('wake' as const),
          }),
    })
  }
}
