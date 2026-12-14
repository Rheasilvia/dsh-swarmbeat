import { createToolResultMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { attribution } from './dsh/attribution.ts'

function invocation(name: string, text: string, isError = false): SessionEvent[] {
  const step = { turn: 1, step: 1 }
  const callId = name as ToolCallId
  const message = createToolResultMessage({ callId, content: [{ type: 'text', text }], isError })
  return [
    {
      type: 'tool/call',
      seq: SessionSeq(0),
      time: 1,
      data: { ...step, name, callId, arguments: '{}' },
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
    ...invocation('write', 'done'),
    ...invocation('edit', 'denied', true),
    ...invocation('read_board', '{"ok":true,"status":{}}'),
  ]
  const child: SessionEvent[] = [...root, ...poll, wake, ...invocation('write', 'done')]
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
    unauthorized_coordinator_edits: 1,
  })
})
