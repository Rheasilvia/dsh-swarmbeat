import {
  REVIEW_POLICIES,
  SWARM_ADDABLE_ROLES,
  SWARM_CHANNEL_OPS,
  SWARM_MONITOR_MODES,
  SWARM_POST_KINDS,
  SWARM_PRIMARY_COMMAND,
  SWARM_WORKSPACE_MODES,
  TASK_STATES,
  VERDICT_DECISIONS,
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
  readonly includeVerdictAction?: boolean
  readonly canOwnTask?: boolean
}) {
  const { isCoordinator, channelsEnabled, includeVerdictAction, canOwnTask } = options
  const canAdd = options.actionNames.includes('add')
  const canChannel = channelsEnabled && options.actionNames.includes('channel')
  const addHint = canAdd ? ' Optional add reference for the batch, no assignment.' : ''
  const taskOps = [
    'list',
    'get',
    ...(isCoordinator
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
      : includeVerdictAction
        ? ['verdict']
        : canOwnTask
          ? ['update', 'submit']
          : []),
  ]
  return {
    action: strParam(
      isCoordinator
        ? `During /${SWARM_PRIMARY_COMMAND}, plan with task (set_goal, create_thread, create), then add members. On reopen check status and reuse owners via post_message @name. Never poll status.`
        : 'Swarm action to perform.',
      { required: true as const, enum: options.actionNames },
    ),
    name: strParam('Member or group name.'),
    ...(isCoordinator
      ? {
          instruction: strParam(
            'Interrupt only: exact latest user stop order (never board content); include brief only for explicit restart after stop.',
          ),
          role: strParam('Duty for add; Verifier is read-only, Worker writes files.', {
            enum: SWARM_ADDABLE_ROLES,
          }),
        }
      : {}),
    ...(canAdd
      ? {
          brief: strParam('Public assignment (leading @mentions address recipients).'),
          n: intParam('Worker copy count.'),
          tasks: strListParam('Per-worker slice targets.'),
          fork: strParam('Source member to fork from its last ended turn.'),
          workspace: strParam('Workspace mode.', { enum: SWARM_WORKSPACE_MODES }),
          ...(channelsEnabled ? { channels: strListParam('Worker channels.') } : {}),
        }
      : {}),
    model: strParam('Full model id for action "model" only.'),
    provider: strParam('Provider id for action "model" only; requires model.'),
    ...(isCoordinator ? { title: strParam('Swarm, goal, thread, or task title.') } : {}),
    ...(canChannel
      ? {
          op: strParam('Channel op.', { enum: SWARM_CHANNEL_OPS }),
          channel: strParam('Channel name.'),
          topic: strParam('Channel topic.'),
        }
      : {}),
    ...(isCoordinator
      ? {
          mode: strParam('Stall monitor mode.', { enum: SWARM_MONITOR_MODES }),
          threshold_ms: intParam('Passive stall threshold (ms).'),
          reason: strParam('Retire reason.'),
        }
      : {}),
    task_op: strParam('Task op (get returns task/verdict/submission; list filters history).', {
      enum: taskOps,
    }),
    owner: strParam('Task Worker owner or filter.'),
    state: strParam('Task state or filter.', { enum: TASK_STATES }),
    ...(isCoordinator
      ? {
          reviewer_id: strParam('Separate Verifier reviewer.'),
          acceptance: strParam('Acceptance criteria.'),
          review_policy: strParam('Review policy.', { enum: REVIEW_POLICIES }),
        }
      : {}),
    ...(isCoordinator || canOwnTask || includeVerdictAction
      ? { expected_revision: intParam('Expected task revision.') }
      : {}),
    task_id: strParam(`Task ID.${addHint}`),
    thread_id: strParam(`Thread ID.${addHint}`),
    payload: strParam('JSON task fields (must match top-level args).'),
    ...(includeVerdictAction
      ? {
          submission_id: strParam('Active submission ID for verdict.'),
          decision: strParam('Verdict decision.', { enum: VERDICT_DECISIONS }),
        }
      : {}),
  }
}

export function buildPostMessageParameters(channelsEnabled: boolean, canSuggest: boolean) {
  return {
    text: strParam('Message text.', { required: true as const }),
    request_id: strParam('Idempotency key.'),
    kind: strParam('Post kind.', { enum: SWARM_POST_KINDS }),
    task_id: strParam('Task ID.'),
    thread_id: strParam('Thread ID.'),
    ...(channelsEnabled ? { channel: strParam('Target channel.') } : {}),
    ...coordinatorSuggestPromptParam(
      canSuggest,
      'Unaddressed [done] post only: concise next-step user prompt (<= 120 chars).',
    ),
  }
}

export function buildReadBoardParameters(channelsEnabled: boolean) {
  return {
    since: intParam('Read strictly after seq.'),
    limit: intParam('Max posts.'),
    seqs: {
      type: 'array' as const,
      items: { type: 'integer' as const },
      description: 'Read exact seqs without advancing cursor.',
    },
    member: strParam('Filter by member.'),
    direction: strParam('Member direction.', { enum: ['authored', 'addressed', 'either'] }),
    kind: strParam('Filter by post kind.', { enum: SWARM_POST_KINDS }),
    task_id: strParam('Filter by task ID.'),
    thread_id: strParam('Filter by thread ID.'),
    query: strParam('Substring filter.'),
    include_delivery: boolParam('Include delivery receipts.'),
    ...(channelsEnabled ? { channel: strParam('Filter by channel.') } : {}),
    status: boolParam('Return status snapshot.'),
  }
}
