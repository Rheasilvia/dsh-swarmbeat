import type { z } from 'zod'
import {
  isMonitorMember,
  normalizedSelectors,
  parseMentions,
  type PostDeliveryDetail,
  type SwarmMemberRecord,
} from '@shared'
import type { Board, ReadBoardResult } from '@host/board'
import type { WakeEngine } from '@host/wake'
import type { PostMessageArgsSchema, ReadBoardArgsSchema } from './schemas.ts'
import { collectUnreadMentionWarning, shouldWarnUnaddressedPost } from '../helpers.ts'
import { assertIndependentReviewsAccepted } from '../tasks/review.ts'
import type { SwarmLifecycle } from '../lifecycle.ts'
import { collectReadOnlyMentionWarning } from './guards.ts'
import { applyCoordinatorSuggestPrompt, resolveCoordinatorSuggestPrompt } from './guards.ts'
import type { StallController } from '../stall.ts'
import type { SwarmReadBoardResult } from './outcomes.ts'
import type { TurnStateTracker } from '../turns.ts'
import type { WorkerSpawner } from '../members/spawner.ts'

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
    readonly channelsEnabled: boolean
    readonly wake: WakeEngine
    readonly lifecycle: SwarmLifecycle
    readonly spawner: WorkerSpawner
    readonly turnState: TurnStateTracker
    readonly stallController: StallController
  },
  actor: SwarmMemberRecord,
  input: z.infer<typeof PostMessageArgsSchema>,
): Promise<ExecuteBoardPostOutcome> {
  const to = input.to === undefined ? undefined : normalizedSelectors(input.to)
  const postFields = {
    text: input.text,
    ...pickDefined({
      to,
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
    !to?.length &&
    parseMentions(input.text, {
      roster: deps.board.memberNames(),
      channels: deps.board.listChannels().map((ch) => ch.name),
      acceptUnknownChannels: true,
    }).ordered.length > 0
  const closesRound = isCoordinatorLeadingDone && !to?.length && !hasMention
  const existingDuplicate = deps.board.lookupRequestId({
    agent: actor.name,
    closesRound,
    ...postFields,
  })
  const resumeUnfinishedDone =
    existingDuplicate !== null &&
    closesRound &&
    !deps.board.finished &&
    existingDuplicate.seq >= deps.board.currentRoundStartSeq() &&
    !deps.board.hasFinishedPostSeq(existingDuplicate.seq)
  if (existingDuplicate !== null && !resumeUnfinishedDone) {
    return formatOutcome(existingDuplicate, existingDuplicate.warnings, true)
  }
  if (!to && !resumeUnfinishedDone)
    throw new Error('to is required. Use [] for a board-only post or ["@name"] to address someone.')
  if (hasMention)
    throw new Error(
      'Conflicting [done] with an empty to and mentions. Use a plain [done] to finish, or set to explicitly.',
    )
  if (!deps.channelsEnabled && (input.channel != null || to?.some((s) => s.startsWith('@#'))))
    throw new Error('channels are disabled: post_message does not accept channel or @# recipients')
  const suggestedPrompt = resolveCoordinatorSuggestPrompt(actor, input.suggest_prompt)
  const recipients = to ?? []
  const validateMonitor = () =>
    deps.stallController.assertMonitorCanPost(actor, input.text, recipients)
  validateMonitor()
  const alert =
    isMonitorMember(actor) &&
    (input.kind === 'stall' || (input.kind === undefined && /^\s*\[stall\]/i.test(input.text)))
  if (closesRound) {
    const posted = await deps.lifecycle.finishFromCoordinatorPost(actor, {
      hasPendingAdds: deps.spawner.hasPendingAdds(),
      postMessage: async () => {
        const entry =
          existingDuplicate ??
          (await deps.board.append({
            agent: actor.name,
            closesRound,
            ...postFields,
            to: recipients,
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
    to: recipients,
    ...(alert ? { monitorAlert: true } : {}),
    ...(isMonitorMember(actor) ? { beforeCommit: validateMonitor } : {}),
  })
  if (posted.duplicate) {
    return formatOutcome(posted, posted.warnings, true)
  }
  deps.stallController.recordProgress()
  const extraWarnings: string[] = []
  if (isCoordinatorLeadingDone) {
    extraWarnings.push(
      '[done] with recipients is a directed post. Use to: [] without mentions to finish the swarm.',
    )
  }
  if (suggestedPrompt !== undefined) {
    extraWarnings.push(
      isCoordinatorLeadingDone
        ? 'suggest_prompt on post_message was ignored because this [done] post has recipients; use to: [] without mentions to close, or pass suggest_prompt on swarm_wait while active.'
        : 'suggest_prompt on post_message applies only to an unaddressed [done] closing post and was ignored; pass suggest_prompt on swarm_wait while active.',
    )
  }
  if (
    !posted.message.addressed_members?.length &&
    shouldWarnUnaddressedPost(deps.board, actor, input.text, {
      coordinatorDeferredPark: deps.turnState.deferredParkOf('coordinator').active,
    })
  )
    extraWarnings.push(
      'No member was addressed. Use to: ["@coordinator"] or name a peer in to if someone should act now.',
    )
  const unreadWarning = collectUnreadMentionWarning(deps.board, deps.wake, actor, posted.seq)
  if (unreadWarning !== null) extraWarnings.push(unreadWarning)
  const readOnlyWarning = collectReadOnlyMentionWarning(
    deps.board,
    actor,
    input.text,
    posted.message.mentions,
  )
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
