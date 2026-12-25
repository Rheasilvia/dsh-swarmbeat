import {
  REVIEW_POLICIES,
  SWARM_ADDABLE_ROLES,
  SWARM_CHANNEL_OPS,
  SWARM_MONITOR_MODES,
  SWARM_POST_KINDS,
  SWARM_PRIMARY_COMMAND,
  SWARM_WORKSPACE_MODES,
  TASK_STATES,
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
  readonly canOwnTask?: boolean
  readonly includeRetireAction?: boolean
  readonly includeMonitorAction?: boolean
}) {
  const addHint = options.actionNames.includes('add')
    ? ' Optional add reference for the batch, no assignment.'
    : ''
  const taskOps = [
    'list',
    'get',
    ...(options.isCoordinator
      ? [
          'set_goal',
          'create_thread',
          'update_thread',
          'create',
          'assign',
          'assign_reviewer',
          'move',
          'reopen',
          'update',
        ]
      : options.includeVerdictAction
        ? ['verdict']
        : options.canOwnTask
          ? ['update', 'submit']
          : []),
  ]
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
            'Duty for add. Verifier checks read-only and posts results. Assign file creation to a Worker.',
            { enum: SWARM_ADDABLE_ROLES },
          ),
        }
      : {}),
    brief: strParam(
      'Public assignment. Only leading @mentions add recipients. Put future contacts in the body.',
    ),
    n: intParam('Count of homogeneous worker copies.'),
    tasks: strListParam('Per-worker slice targets.'),
    fork: strParam(
      'Source member for history through its last ended turn, even if stopped or killed. Omit for a fresh start.',
    ),
    workspace: strParam('Workspace isolation mode.', { enum: SWARM_WORKSPACE_MODES }),
    model: strParam(
      'Full model id including slashes. For action "model" only; new adds follow /swarmit settings or inherit caller.',
    ),
    provider: strParam('Provider id from models. For action "model" only; requires model.'),
    ...(options.channelsEnabled ? { channels: strListParam('Channels for added worker.') } : {}),
    title: strParam(
      options.includeTaskAction
        ? 'Swarm title (coordinator only) or task, thread, or goal title.'
        : 'Swarm title (coordinator only).',
    ),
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
            'Task operation. get returns the task, latest verdict and referenced submissions; list returns history with optional thread_id, state, owner filters.',
            { enum: taskOps },
          ),
          owner: strParam('Worker owner for assign/create, or list filter.'),
          state: strParam('Task state or list filter.', { enum: TASK_STATES }),
          ...(options.isCoordinator
            ? {
                reviewer_id: strParam('Separate Verifier for assign_reviewer or create.'),
                acceptance: strParam('Acceptance criteria for create or update.'),
                review_policy: strParam('Review policy for create or update.', {
                  enum: REVIEW_POLICIES,
                }),
              }
            : {}),
          ...(options.isCoordinator || options.canOwnTask || options.includeVerdictAction
            ? {
                expected_revision: intParam('Optimistic concurrency guard for task updates.'),
              }
            : {}),
          task_id: strParam(`Task ID.${addHint}`),
          thread_id: strParam(`Thread ID.${addHint}`),
          payload: strParam(
            'JSON object for task fields (assign supports brief and request_id). Repeated top-level fields must agree.',
          ),
        }
      : {}),
    ...(options.includeVerdictAction
      ? {
          submission_id: strParam('Required for verdict. Use active_submission_id from get.'),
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
      description: 'Read exact posts without advancing the paging cursor.',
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
