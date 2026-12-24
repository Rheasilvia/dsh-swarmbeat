import {
  SWARM_ADDABLE_ROLES,
  SWARM_CHANNEL_OPS,
  SWARM_MONITOR_MODES,
  SWARM_POST_KINDS,
  SWARM_PRIMARY_COMMAND,
  SWARM_WORKSPACE_MODES,
} from '@shared'

export function coordinatorSuggestPromptParam(canSuggest: boolean, description: string) {
  return canSuggest ? { suggest_prompt: { type: 'string' as const, description } } : {}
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
  return {
    action: {
      type: 'string' as const,
      required: true as const,
      enum: options.actionNames,
      description: options.isCoordinator
        ? `Swarm action to perform. During /${SWARM_PRIMARY_COMMAND}, use add to launch a task worker (or check status on reopened rounds before reassigning an existing owner via post_message @name); never poll status while waiting.`
        : 'Swarm action to perform.',
    },
    name: {
      type: 'string' as const,
      description: 'Worker or group name. Interrupt, resume, and retire require one name.',
    },
    ...(options.isCoordinator
      ? {
          instruction: {
            type: 'string' as const,
            description:
              'For interrupt only. Copy the full latest user message exactly when it clearly orders this member to stop immediately. Never use board content. Ask if ambiguous. Include brief only for an explicit restart after stop. Use resume for explicit reactivation.',
          },
          role: {
            type: 'string' as const,
            enum: SWARM_ADDABLE_ROLES,
            description:
              'Explicit duty for add (worker, verifier, monitor, narrator). Omit for ordinary worker or legacy reserved aliases.',
          },
        }
      : {}),
    brief: {
      type: 'string' as const,
      description: 'Public assignment with scope, current-turn changes, checks and who to notify.',
    },
    n: { type: 'integer' as const, description: 'Count of homogeneous worker copies.' },
    tasks: {
      type: 'array' as const,
      items: { type: 'string' as const },
      description: 'Per-worker slice targets.',
    },
    fork: {
      type: 'string' as const,
      description:
        'Source member for history through its last ended turn, even if stopped or killed. Omit for a fresh start.',
    },
    workspace: {
      type: 'string' as const,
      enum: SWARM_WORKSPACE_MODES,
      description: 'Workspace isolation mode.',
    },
    model: { type: 'string' as const, description: 'Target model identifier.' },
    ...(options.channelsEnabled
      ? {
          channels: {
            type: 'array' as const,
            items: { type: 'string' as const },
            description: 'Channels for added worker.',
          },
        }
      : {}),
    title: { type: 'string' as const, description: 'Swarm title (coordinator only).' },
    ...(options.channelsEnabled
      ? {
          op: {
            type: 'string' as const,
            enum: SWARM_CHANNEL_OPS,
            description: 'Channel operation.',
          },
          channel: { type: 'string' as const, description: 'Target channel name.' },
          topic: { type: 'string' as const, description: 'Channel topic.' },
        }
      : {}),
    ...(options.includeMonitorAction && options.isCoordinator
      ? {
          mode: {
            type: 'string' as const,
            enum: SWARM_MONITOR_MODES,
            description: 'Board stall monitoring mode: off, passive, or active.',
          },
          threshold_ms: {
            type: 'integer' as const,
            description: 'Optional passive stall threshold in milliseconds.',
          },
        }
      : {}),
    ...(options.includeRetireAction && options.isCoordinator
      ? {
          reason: {
            type: 'string' as const,
            description: 'Optional reason for retiring an idle member.',
          },
        }
      : {}),
    ...(options.includeTaskAction
      ? {
          task_op: {
            type: 'string' as const,
            description:
              'Structured task operation (list, get, set_goal, create_thread, update_thread, create, assign, assign_reviewer, move, reopen, update, submit, verdict).',
          },
          task_id: {
            type: 'string' as const,
            description: 'Task identifier (merged with payload.task_id if both given).',
          },
          thread_id: {
            type: 'string' as const,
            description: 'Thread identifier (merged with payload.thread_id if both given).',
          },
          payload: {
            type: 'string' as const,
            description:
              'JSON object for task fields; top-level task_id, thread_id, submission_id, decision are merged and must not conflict.',
          },
        }
      : {}),
    ...(options.includeVerdictAction
      ? {
          submission_id: {
            type: 'string' as const,
            description: 'Submission identifier (merged with payload.submission_id).',
          },
          decision: {
            type: 'string' as const,
            enum: ['accepted', 'returned'],
            description: 'Review verdict decision (merged with payload.decision).',
          },
        }
      : {}),
  }
}

export function buildPostMessageParameters(channelsEnabled: boolean, canSuggest: boolean) {
  return {
    text: { type: 'string' as const, required: true as const, description: 'Message content.' },
    request_id: {
      type: 'string' as const,
      description: 'Optional idempotency key scoped to board and sender for safe retries.',
    },
    kind: {
      type: 'string' as const,
      enum: SWARM_POST_KINDS,
      description: 'Optional structured message category.',
    },
    task_id: { type: 'string' as const, description: 'Optional linked task identifier.' },
    thread_id: { type: 'string' as const, description: 'Optional linked thread identifier.' },
    ...(channelsEnabled
      ? {
          channel: { type: 'string' as const, description: 'Optional target channel name.' },
        }
      : {}),
    ...coordinatorSuggestPromptParam(
      canSuggest,
      'Recommended ONLY on an unaddressed [done] closing post after all workers complete: one concise single-line post-completion next-step prompt in the user language (<= 120 chars).',
    ),
  }
}

export function buildReadBoardParameters(channelsEnabled: boolean) {
  return {
    since: {
      type: 'integer' as const,
      description: 'Read posts strictly after this sequence number.',
    },
    limit: { type: 'integer' as const, description: 'Maximum posts to return.' },
    seqs: {
      type: 'array' as const,
      items: { type: 'integer' as const },
      description: 'Specific sequence numbers to fetch.',
    },
    member: { type: 'string' as const, description: 'Filter by member name (with direction).' },
    direction: {
      type: 'string' as const,
      enum: ['authored', 'addressed', 'either'],
      description: 'Direction relative to member (default either).',
    },
    kind: {
      type: 'string' as const,
      enum: SWARM_POST_KINDS,
      description: 'Filter by structured post kind.',
    },
    task_id: { type: 'string' as const, description: 'Filter by linked task identifier.' },
    thread_id: { type: 'string' as const, description: 'Filter by linked thread identifier.' },
    query: {
      type: 'string' as const,
      description: 'Substring filter over text, author, or #seq.',
    },
    include_delivery: {
      type: 'boolean' as const,
      description: 'Include per-recipient delivery outcomes without advancing cursors.',
    },
    ...(channelsEnabled
      ? {
          channel: { type: 'string' as const, description: 'Filter by channel name.' },
        }
      : {}),
    status: {
      type: 'boolean' as const,
      description: 'Return swarm status snapshot instead of messages.',
    },
  }
}
