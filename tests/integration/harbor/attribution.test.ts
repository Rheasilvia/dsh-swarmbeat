import { createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { attribution } from './dsh/attribution.ts'

function invocation(
  name: string,
  text: string,
  isError = false,
  argumentsJson = '{}',
): SessionEvent[] {
  const step = { turn: 1, step: 1 }
  const callId = name as ToolCallId
  const message = createToolResultMessage({ callId, content: [{ type: 'text', text }], isError })
  return [
    {
      type: 'tool/call',
      seq: SessionSeq(0),
      time: 1,
      data: { ...step, name, callId, arguments: argumentsJson },
    },
    {
      type: 'tool/result',
      seq: SessionSeq(1),
      time: 2,
      surfaceOp: 'append',
      data: { ...step, message },
    },
  ]
}

it('attributes completed tool results and park guards only to measured, non-inherited turns', () => {
  const poll = invocation('read_board', '{"ok":true,"messages":[]}')
  const wake: SessionEvent = {
    type: 'user/message',
    time: 3,
    seq: SessionSeq(2),
    surfaceOp: 'append',
    data: createUserMessage({
      content: [{ type: 'text', text: 'Unread' }],
      source: {
        kind: 'agy-swarm/board-wake',
        form: 'notice',
        summary: 'Unread',
        reason: 'park_guard',
      },
    }),
  }
  const root: SessionEvent[] = [
    ...poll,
    wake,
    {
      type: 'turn/end',
      time: 4,
      seq: SessionSeq(3),
      data: { turn: 1, reason: { kind: 'interrupted' } },
    },
    ...invocation('write', 'done', false, JSON.stringify({ file_path: '/app/out.ts' })),
    ...invocation('write', 'tmp', false, JSON.stringify({ file_path: '/tmp/scratch.txt' })),
    ...invocation(
      'apply_patch',
      'tmp',
      false,
      JSON.stringify({ input: '*** Update File: /tmp/notes.md\n@@' }),
    ),
    ...invocation(
      'apply_patch',
      'src',
      false,
      JSON.stringify({ input: '*** Update File: /app/src/main.ts\n@@' }),
    ),
    ...invocation('edit', 'denied', true, JSON.stringify({ file_path: '/app/out.ts' })),
    ...invocation('read_board', '{"ok":true,"status":{}}'),
    ...invocation('read', 'a', false, JSON.stringify({ file_path: '/app/a.ts', offset: 1 })),
    ...invocation('read', 'a', false, JSON.stringify({ file_path: '/app/a.ts/', offset: 1 })),
    ...invocation('read', 'a', false, JSON.stringify({ file_path: '/app/a.ts', offset: 50 })),
    ...invocation('read', 'err', true, JSON.stringify({ file_path: '/app/a.ts', offset: 50 })),
  ]
  const child: SessionEvent[] = [
    ...root,
    ...poll,
    wake,
    ...invocation('write', 'done'),
    ...invocation('grep', 'm1', false, JSON.stringify({ pattern: 'foo', path: '/app' })),
    ...invocation('grep', 'm2', false, JSON.stringify({ pattern: 'foo', path: '/app/' })),
  ]
  const agents = new Map([
    ['root', { session: { inheritedEventCount: 0, snapshotEvents: () => root } }],
    ['worker', { session: { inheritedEventCount: root.length, snapshotEvents: () => child } }],
  ])
  const members = [
    { name: 'coordinator', dsh_session_id: 'root' },
    { name: 'writer', dsh_session_id: 'worker' },
  ]
  expect(attribution(agents, members, { coordinator: 1 })).toEqual({
    empty_read_board_polls: 1,
    park_guard_triggers: 1,
    unaddressed_post_guards: 0,
    coordinator_file_edits: 4,
    coordinator_workspace_edits: 2,
    repeated_investigation: 2,
    max_tokens_truncations: 0,
    runtime_storage_reads: 0,
  })
})

it('counts repeated investigations across different members', () => {
  const root: SessionEvent[] = invocation(
    'read',
    'shared',
    false,
    JSON.stringify({ file_path: '/app/shared.ts', offset: 1 }),
  )
  const worker: SessionEvent[] = invocation(
    'read',
    'shared',
    false,
    JSON.stringify({ file_path: '/app/shared.ts/', offset: 1 }),
  )
  const agents = new Map([
    ['root', { session: { inheritedEventCount: 0, snapshotEvents: () => root } }],
    ['worker', { session: { inheritedEventCount: 0, snapshotEvents: () => worker } }],
  ])
  const members = [
    { name: 'coordinator', dsh_session_id: 'root' },
    { name: 'writer', dsh_session_id: 'worker' },
  ]
  expect(attribution(agents, members, {})).toEqual({
    empty_read_board_polls: 0,
    park_guard_triggers: 0,
    unaddressed_post_guards: 0,
    coordinator_file_edits: 0,
    coordinator_workspace_edits: 0,
    repeated_investigation: 1,
    max_tokens_truncations: 0,
    runtime_storage_reads: 0,
  })
})

it('counts unaddressed post guards, max-tokens truncations, and runtime storage reads without matching workspace sessions files', () => {
  const unaddressedWake: SessionEvent = {
    type: 'user/message',
    time: 3,
    seq: SessionSeq(0),
    surfaceOp: 'append',
    data: createUserMessage({
      content: [{ type: 'text', text: 'Address coordinator' }],
      source: {
        kind: 'agy-swarm/board-wake',
        form: 'notice',
        summary: 'Address coordinator',
        reason: 'unaddressed_post',
      },
    }),
  }
  const maxTokensEnd: SessionEvent = {
    type: 'turn/end',
    time: 4,
    seq: SessionSeq(1),
    data: { turn: 2, reason: { kind: 'max-tokens' } },
  }
  const events: SessionEvent[] = [
    unaddressedWake,
    ...invocation(
      'read',
      'session',
      false,
      JSON.stringify({ file_path: '$DSH_HOME/sessions/session-1/session.v4.jsonl.zstd' }),
    ),
    ...invocation('bash', 'denied', true, JSON.stringify({ command: 'ls /opt/isolated ' })),
    ...invocation('read', 'board', false, JSON.stringify({ file_path: '/tmp/board.jsonl' })),
    ...invocation('read', 'app', false, JSON.stringify({ file_path: '/app/sessions.ts' })),
    ...invocation(
      'post_message',
      'ok',
      false,
      JSON.stringify({ text: 'Do not read .dsh or board.jsonl' }),
    ),
    maxTokensEnd,
  ]
  const agents = new Map([
    ['root', { session: { inheritedEventCount: 0, snapshotEvents: () => events } }],
  ])
  const members = [{ name: 'coordinator', dsh_session_id: 'root' }]
  expect(attribution(agents, members, {})).toEqual({
    empty_read_board_polls: 0,
    park_guard_triggers: 0,
    unaddressed_post_guards: 1,
    coordinator_file_edits: 0,
    coordinator_workspace_edits: 0,
    repeated_investigation: 0,
    max_tokens_truncations: 1,
    runtime_storage_reads: 3,
  })
})
