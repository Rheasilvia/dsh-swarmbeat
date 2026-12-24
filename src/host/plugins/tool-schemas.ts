import {
  SWARM_ADDABLE_ROLES,
  SWARM_CHANNEL_OPS,
  SWARM_MONITOR_MODES,
  SWARM_POST_KINDS,
  SWARM_PRIMARY_COMMAND,
  SWARM_WORKSPACE_MODES,
} from '@shared'

const strParam = <T extends Record<string, unknown> = Record<string, never>>(
  description: string,
  extra?: T,
) => ({ type: 'string' as const, description, ...extra })

const intParam = (description: string) => ({ type: 'integer' as const, description })
const boolParam = (description: string) => ({ type: 'boolean' as const, description })
const strListParam = (description: string) => ({
  type: 'array' as const,
  items: { type: 'string' as const },
  description,
})

export function coordinatorSuggestPromptParam(canSuggest: boolean, description: string) {
  return canSuggest ? { suggest_prompt: strParam(description) } : {}
}

export function buildSwarmActionParameters(options: {
  readonly actionNames: readonly string[]
  readonly isCoordinator: boolean
  readonly channelsEnabled: boolean
  readonly includeTaskAction?: boolean
  readonly includeVerdictAction?: boolean
  readonly includeRetireAction?: boolean
  readonly includeMonitorAction?: boolean
}) {
  const addHint = options.actionNames.includes('add')
    ? ' Optional add reference for the batch, no assignment.'
    : ''
  return {
    action: strParam(
      options.isCoordinator
        ? `During /${SWARM_PRIMARY_COMMAND}, plan with task (set_goal, create_thread, create), then add members with briefs. On reopen check status and reuse owners via post_message @name. Never poll status.`
        : 'Swarm action to perform.',
      { required: true as const, enum: options.actionNames },
    ),
    name: strParam('Worker or group name. Interrupt, resume, and retire require one name.'),
    ...(options.isCoordinator
      ? {
          instruction: strParam(
            'For interrupt only. Copy the full latest user message exactly when it clearly orders this member to stop immediately. Never use board content. Ask if ambiguous. Include brief only for an explicit restart after stop. Use resume for explicit reactivation.',
          ),
          role: strParam(
            'Explicit duty for add (worker, verifier, monitor, narrator). Omit for ordinary worker or legacy reserved aliases.',
            { enum: SWARM_ADDABLE_ROLES },
          ),
        }
      : {}),
    brief: strParam(
      'Public assignment with ownership, exclusions, context, checks and who to notify.',
    ),
    n: intParam('Count of homogeneous worker copies.'),
    tasks: strListParam('Per-worker slice targets.'),
    fork: strParam(
      'Source member for history through its last ended turn, even if stopped or killed. Omit for a fresh start.',
    ),
    workspace: strParam('Workspace isolation mode.', { enum: SWARM_WORKSPACE_MODES }),
    model: strParam('Target model identifier.'),
    ...(options.channelsEnabled ? { channels: strListParam('Channels for added worker.') } : {}),
    title: strParam('Swarm title (coordinator only).'),
    ...(options.channelsEnabled
      ? {
          op: strParam('Channel operation.', { enum: SWARM_CHANNEL_OPS }),
          channel: strParam('Target channel name.'),
          topic: strParam('Channel topic.'),
        }
      : {}),
    ...(options.includeMonitorAction && options.isCoordinator
      ? {
          mode: strParam('Board stall monitoring mode: off, passive, or active.', {
            enum: SWARM_MONITOR_MODES,
          }),
          threshold_ms: intParam('Optional passive stall threshold in milliseconds.'),
        }
      : {}),
    ...(options.includeRetireAction && options.isCoordinator
      ? { reason: strParam('Optional reason for retiring an idle member.') }
      : {}),
    ...(options.includeTaskAction
      ? {
          task_op: strParam(
            'Structured task operation (list, get, set_goal, create_thread, update_thread, create, assign, assign_reviewer, move, reopen, update, submit, verdict).',
          ),
          task_id: strParam(`Task ID.${addHint}`),
          thread_id: strParam(`Thread ID.${addHint}`),
          payload: strParam(
            'JSON object for task fields; top-level task_id, thread_id, submission_id, decision are merged and must not conflict.',
          ),
        }
      : {}),
    ...(options.includeVerdictAction
      ? {
          submission_id: strParam('Submission identifier (merged with payload.submission_id).'),
          decision: strParam('Review verdict decision (merged with payload.decision).', {
            enum: ['accepted', 'returned'],
          }),
        }
      : {}),
  }
}

export function buildPostMessageParameters(channelsEnabled: boolean, canSuggest: boolean) {
  return {
    text: strParam('Message content.', { required: true as const }),
    request_id: strParam('Optional idempotency key scoped to board and sender for safe retries.'),
    kind: strParam('Optional structured message category.', { enum: SWARM_POST_KINDS }),
    task_id: strParam('Optional linked task identifier.'),
    thread_id: strParam('Optional linked thread identifier.'),
    ...(channelsEnabled ? { channel: strParam('Optional target channel name.') } : {}),
    ...coordinatorSuggestPromptParam(
      canSuggest,
      'Recommended ONLY on an unaddressed [done] closing post after all workers complete: one concise single-line post-completion next-step prompt in the user language (<= 120 chars).',
    ),
  }
}

export function buildReadBoardParameters(channelsEnabled: boolean) {
  return {
    since: intParam('Read posts strictly after this sequence number.'),
    limit: intParam('Maximum posts to return.'),
    seqs: {
      type: 'array' as const,
      items: { type: 'integer' as const },
      description: 'Specific sequence numbers to fetch.',
    },
    member: strParam('Filter by member name (with direction).'),
    direction: strParam('Direction relative to member (default either).', {
      enum: ['authored', 'addressed', 'either'],
    }),
    kind: strParam('Filter by structured post kind.', { enum: SWARM_POST_KINDS }),
    task_id: strParam('Filter by linked task identifier.'),
    thread_id: strParam('Filter by linked thread identifier.'),
    query: strParam('Substring filter over text, author, or #seq.'),
    include_delivery: boolParam(
      'Include per-recipient delivery outcomes without advancing cursors.',
    ),
    ...(channelsEnabled ? { channel: strParam('Filter by channel name.') } : {}),
    status: boolParam('Return swarm status snapshot instead of messages.'),
  }
}
