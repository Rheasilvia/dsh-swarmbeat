import type { z } from 'zod'
import { parseMentions, type PostDeliveryDetail, type SwarmMemberRecord } from '@shared'
import type { Board, ReadBoardResult } from '@host/board'
import type { WakeEngine } from '@host/wake'
import type { PostMessageArgsSchema, ReadBoardArgsSchema } from './command-schemas.ts'
import {
  collectUnreadMentionWarning,
  hasEffectiveBoardMention,
  isCheckpointPost,
  shouldTrackUnaddressedWorkerPost,
  shouldWarnUnaddressedPost,
} from './helpers.ts'
import { assertIndependentReviewsAccepted } from './independent-review.ts'
import type { SwarmLifecycle } from './lifecycle.ts'
import { collectReadOnlyMentionWarning } from './narrator-guards.ts'
import {
  applyCoordinatorSuggestPrompt,
  resolveCoordinatorSuggestPrompt,
} from './prompt-suggestion.ts'
import type { SwarmReadBoardResult } from './tool-outcomes.ts'

export interface ExecuteBoardPostOutcome {
  readonly ok: true
  readonly seq: number
  readonly warnings: readonly string[]
  readonly head: number
  readonly read_seq: number
  readonly queued?: readonly string[]
  readonly suppressed?: readonly string[]
  readonly unresolved?: readonly string[]
  readonly duplicate?: true
  readonly delivery_seq?: number
}

function pickDefined<T extends Record<string, unknown>>(
  obj: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v
  return out as { [K in keyof T]?: Exclude<T[K], undefined> }
}

export async function executeBoardPost(
  deps: {
    readonly board: Board
    readonly wake: WakeEngine
    readonly lifecycle: SwarmLifecycle
    readonly hasPendingAdds: () => boolean
    readonly coordinatorDeferredPark?: boolean
    readonly canMonitorPostStall?: (actor: SwarmMemberRecord) => boolean
    readonly assertMonitorCanPost?: (actor: SwarmMemberRecord, text: string) => void
    readonly onBoardProgress?: () => void
    readonly onWorkerPost?: (
      memberName: string,
      seq: number,
      outcome: {
        readonly addressed: boolean
        readonly checkpoint: boolean
        readonly warned: boolean
      },
    ) => void
  },
  actor: SwarmMemberRecord,
  input: z.infer<typeof PostMessageArgsSchema>,
): Promise<ExecuteBoardPostOutcome> {
  const suggestedPrompt = resolveCoordinatorSuggestPrompt(actor, input.suggest_prompt)
  deps.assertMonitorCanPost?.(actor, input.text)
  if (
    /\[stall\]/i.test(input.text) &&
    deps.canMonitorPostStall !== undefined &&
    !deps.canMonitorPostStall(actor)
  ) {
    throw new Error('monitor is not active; stale [stall] post rejected')
  }
  const postFields = {
    text: input.text,
    ...pickDefined({
      channel: input.channel,
      request_id: input.request_id,
      suggest_prompt: input.suggest_prompt,
      kind: input.kind,
      task_id: input.task_id,
      thread_id: input.thread_id,
    }),
  }
  const formatOutcome = (
    res: {
      readonly seq: number
      readonly warnings: readonly string[]
      readonly duplicate?: boolean
    },
    warnings = res.warnings,
    dup = res.duplicate,
  ): ExecuteBoardPostOutcome => {
    const currentActor = deps.board.member(actor.name) ?? actor
    const detail = deps.board.deliveryDetail(res.seq)
    const queued = detail.recipients.filter((r) => r.status === 'queued').map((r) => r.recipient)
    const suppressed = detail.recipients
      .filter((r) => r.status === 'suppressed')
      .map((r) => r.recipient)
    const unresolved = [...detail.unresolved]
    return {
      ok: true,
      ...(dup ? { duplicate: true as const } : {}),
      seq: res.seq,
      warnings: [...warnings],
      head: deps.board.head,
      read_seq: currentActor.last_read_seq,
      delivery_seq: res.seq,
      ...(queued.length > 0 ? { queued } : {}),
      ...(suppressed.length > 0 ? { suppressed } : {}),
      ...(unresolved.length > 0 ? { unresolved } : {}),
    }
  }
  const isCoordinatorLeadingDone = actor.role === 'coordinator' && /^\s*\[done\]/.test(input.text)
  const hasMention =
    isCoordinatorLeadingDone &&
    parseMentions(input.text, {
      roster: deps.board.memberNames(),
      channels: deps.board.listChannels().map((ch) => ch.name),
      acceptUnknownChannels: true,
    }).ordered.length > 0
  const existingDuplicate = deps.board.lookupRequestId({
    agent: actor.name,
    ...postFields,
  })
  const resumeUnfinishedDone =
    existingDuplicate !== null &&
    isCoordinatorLeadingDone &&
    !hasMention &&
    !deps.board.finished &&
    existingDuplicate.seq >= deps.board.currentRoundStartSeq() &&
    !deps.board.hasFinishedPostSeq(existingDuplicate.seq)
  if (existingDuplicate !== null && !resumeUnfinishedDone) {
    return formatOutcome(existingDuplicate, existingDuplicate.warnings, true)
  }
  if (isCoordinatorLeadingDone && !hasMention) {
    const posted = await deps.lifecycle.finishFromCoordinatorPost(actor, {
      hasPendingAdds: deps.hasPendingAdds(),
      postMessage: async () => {
        const entry =
          existingDuplicate ??
          (await deps.board.append({
            agent: actor.name,
            ...postFields,
            beforeCommit: () => assertIndependentReviewsAccepted(deps.board),
          }))
        if (!entry.duplicate || resumeUnfinishedDone) {
          applyCoordinatorSuggestPrompt(deps.board, actor, suggestedPrompt, entry.seq, {
            clearWhenMissing: true,
          })
        }
        return entry
      },
    })
    return formatOutcome(posted, posted.warnings, resumeUnfinishedDone || posted.duplicate)
  }
  const posted = await deps.board.append({
    agent: actor.name,
    ...postFields,
  })
  if (posted.duplicate) {
    return formatOutcome(posted, posted.warnings, true)
  }
  deps.onBoardProgress?.()
  const extraWarnings: string[] = []
  if (isCoordinatorLeadingDone) {
    extraWarnings.push(
      '[done] line was not treated as completion because it contains a mention or channel mention; remove @ mentions to finish the swarm',
    )
  }
  if (suggestedPrompt !== undefined) {
    extraWarnings.push(
      isCoordinatorLeadingDone
        ? 'suggest_prompt on post_message was ignored because this [done] post has @ mentions; remove @ mentions to close, or pass suggest_prompt on swarm_wait while active.'
        : 'suggest_prompt on post_message applies only to an unaddressed [done] closing post and was ignored; pass suggest_prompt on swarm_wait while active.',
    )
  }
  if (shouldTrackUnaddressedWorkerPost(actor)) {
    const addressed = hasEffectiveBoardMention(deps.board, actor.name, input.text)
    const checkpoint = isCheckpointPost(input.text)
    const warned =
      !addressed &&
      shouldWarnUnaddressedPost(deps.board, actor, input.text, {
        coordinatorDeferredPark: deps.coordinatorDeferredPark === true,
      })
    if (warned) {
      extraWarnings.push(
        'No member was @mentioned; @coordinator is parked in mentions mode and will not wake from this post. Post a follow-up mentioning @coordinator (or the next @peer) if someone should act now.',
      )
    }
    deps.onWorkerPost?.(actor.name, posted.seq, { addressed, checkpoint, warned })
  }
  const unreadWarning = collectUnreadMentionWarning(deps.board, deps.wake, actor, posted.seq)
  if (unreadWarning !== null) extraWarnings.push(unreadWarning)
  const readOnlyWarning = collectReadOnlyMentionWarning(deps.board, actor, input.text)
  if (readOnlyWarning !== null) extraWarnings.push(readOnlyWarning)
  if (extraWarnings.length > 0) {
    deps.board.recordPostWarnings(posted.seq, extraWarnings)
  }
  const warnings = [...new Set([...posted.warnings, ...extraWarnings])]
  return formatOutcome(posted, warnings, false)
}

export function executeReadBoard(
  deps: {
    readonly board: Board
    readonly channelsEnabled: boolean
    readonly emitStateChanged: () => void
  },
  actor: SwarmMemberRecord,
  input: z.infer<typeof ReadBoardArgsSchema>,
): SwarmReadBoardResult & { readonly delivery?: Readonly<Record<string, PostDeliveryDetail>> } {
  if (!deps.channelsEnabled && input.channel !== undefined && input.channel !== null) {
    throw new Error('channels are disabled: read_board does not accept channel')
  }
  if (input.status === true) {
    const status = deps.board.status()
    const text = deps.board.formatMonitorStatus(status, { channels: deps.channelsEnabled })
    return { ok: true as const, status, text }
  }
  const beforeRead = actor.last_read_seq
  const beforeNudged = actor.last_nudged_seq
  const page: ReadBoardResult = deps.board.read(actor.name, {
    since: input.since ?? null,
    acknowledgeMentions: 'tool',
    limit: input.limit ?? 20,
    seqs: input.seqs ?? null,
    channel: input.channel ?? null,
    ...pickDefined({
      member: input.member,
      direction: input.direction,
      kind: input.kind,
      task_id: input.task_id,
      thread_id: input.thread_id,
      query: input.query,
      include_delivery: input.include_delivery,
    }),
  })
  const delivery =
    input.include_delivery === true
      ? deps.board.deliveryDetails(page.messages.map((m) => m.seq))
      : undefined
  const after = deps.board.member(actor.name)
  if (
    after !== null &&
    (after.last_read_seq !== beforeRead ||
      after.last_nudged_seq !== beforeNudged ||
      page.messages.some((m) => m.addressed_members?.includes(actor.name)))
  ) {
    deps.emitStateChanged()
  }
  return {
    ok: true as const,
    ...page,
    ...(delivery !== undefined ? { delivery } : {}),
  }
}
