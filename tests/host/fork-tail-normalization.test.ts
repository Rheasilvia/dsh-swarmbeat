import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  createAssistantMessage,
  createDeveloperMessage,
  createToolResultMessage,
  createUserMessage,
  type AssistantMessage,
  type ToolCallId,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  checkSessionLog,
  SessionLogOffset,
  SessionSeq,
  TOOL_NOT_STARTED,
  TOOL_OUTCOME_UNKNOWN,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import { Session, validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { describe, expect, it, vi } from 'vitest'
import type { SwarmMemberRecord } from '@shared'
import { DshAgentAdapter, type DshAgentAdapterOptions } from '@host/adapter'
import type { ForkBoundaryResult, PreparedForkSnapshot } from '@host/swarm'

function makeUserEvent(seq: number, text: string, time = 1_700_000_000_000 + seq): SessionEvent {
  const message: UserMessage = createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  })
  return {
    type: 'user/message',
    seq: SessionSeq(seq),
    time,
    data: message,
    surfaceOp: 'append',
  }
}

function makeAssistantTextEvent(
  seq: number,
  turn: number,
  step: number,
  text: string,
  time = 1_700_000_000_000 + seq,
): SessionEvent {
  const message: AssistantMessage = createAssistantMessage({
    content: [{ type: 'text', text }],
    source: { provider: 'mock', model: 'mock-fast' },
  })
  return {
    type: 'assistant/message',
    seq: SessionSeq(seq),
    time,
    data: { turn, step, message, stream: [] },
    surfaceOp: 'append',
  }
}

function constructChildSession(
  sessionId: string,
  events: readonly SessionEvent[],
  inheritedEventCount: number,
): Session {
  const id = sessionId as SessionId
  const checked = checkSessionLog(
    id,
    buildSessionHeader(id, { isSeeded: true }),
    events,
    SessionLogOffset(inheritedEventCount),
    'snapshot',
  )
  const log: SessionEvent[] = [...checked.events]
  const data = {
    header: checked.header,
    inheritedEventCount: checked.inheritedEventCount,
    get seq() {
      return SessionLogOffset(log.length)
    },
    get isEmpty() {
      return log.length === 0
    },
    async readEvents(from = 0, to = log.length) {
      return Object.freeze(log.slice(from, to))
    },
    eventAt(seq: SessionSeq) {
      return log[seq]
    },
    snapshotEvents(from = 0, to = log.length) {
      return Object.freeze(log.slice(from, to))
    },
    evaluateState() {
      return undefined as never
    },
    async fork() {
      throw new Error('not implemented in test')
    },
    append(added: readonly SessionEvent[]) {
      for (const item of added) log.push(item)
    },
    readonlyView() {
      return data as never
    },
  }
  return Session.fromData(data as never, { mode: 'create' })
}

function makeLiveAgent(sessionId: string, events: readonly SessionEvent[]): Agent {
  return {
    id: sessionId as SessionId,
    session: {
      id: sessionId as SessionId,
      get seq() {
        return SessionLogOffset(events.length)
      },
      snapshotEvents(from = 0, to = events.length) {
        return Object.freeze(events.slice(Number(from), Number(to)))
      },
    },
  } as unknown as Agent
}

function makeSourceMember(
  name: string,
  sessionId: string,
  overrides: Partial<SwarmMemberRecord> = {},
): SwarmMemberRecord {
  return {
    name,
    role: 'worker',
    conversation_id: sessionId,
    dsh_session_id: sessionId,
    model: 'mock-fast',
    desired_model: 'mock-fast',
    applied_model: 'mock-fast',
    desired_state: 'working',
    wake_mode: 'mentions',
    wait_since: 0,
    last_read_seq: 0,
    last_nudged_seq: 0,
    last_park_blocked_seq: 0,
    killed: false,
    added_by: 'coordinator',
    channels: ['general'],
    phase: 'running',
    status: 'working',
    paused: false,
    finished: false,
    fork_of: null,
    workspace: null,
    boardToolsUnlocked: true,
    step_count: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function snapshotEventsOf(snapshot: PreparedForkSnapshot): readonly SessionEvent[] {
  expect(Array.isArray(snapshot.payload)).toBe(true)
  return snapshot.payload as readonly SessionEvent[]
}

async function prepareForkViaAdapter(input: {
  readonly sourceName: string
  readonly sourceSessionId: string
  readonly events: readonly SessionEvent[]
  readonly postCursorEvents?: readonly SessionEvent[]
  readonly adapterOptions?: DshAgentAdapterOptions
  readonly persisted?: boolean
  readonly memberOverrides?: Partial<SwarmMemberRecord>
}): Promise<ForkBoundaryResult<PreparedForkSnapshot>> {
  const ctx = new Context()
  const mutableEvents = [...input.events]
  const rootAgent = makeLiveAgent(input.sourceSessionId, mutableEvents)
  if (input.persisted === true) {
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id },
        read: async () => ({ events: mutableEvents }),
        close: async () => undefined,
      }),
    })
  }
  const adapter = new DshAgentAdapter(ctx, rootAgent, input.adapterOptions)
  try {
    const source = makeSourceMember(
      input.sourceName,
      input.sourceSessionId,
      input.persisted === true
        ? { status: 'stopped', phase: 'stopped', ...input.memberOverrides }
        : input.memberOverrides,
    )
    const cursor = adapter.captureForkCursor(source)
    if (!cursor.ok) return cursor
    if (input.postCursorEvents !== undefined) {
      mutableEvents.push(...input.postCursorEvents)
    }
    return await adapter.prepareForkSnapshot(cursor.value)
  } finally {
    adapter.dispose()
  }
}

describe('DshAgentAdapter.prepareForkSnapshot', () => {
  it('returns no_ended_turn for empty, metadata-only, and open-first-turn logs', async () => {
    const empty = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha-empty',
      events: [],
    })
    expect(empty.ok).toBe(false)
    if (!empty.ok) {
      expect(empty.code).toBe('no_ended_turn')
    }

    const metadataOnly = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha-meta',
      events: [
        {
          type: 'request/header',
          seq: SessionSeq(0),
          time: 1_700_000_000_000,
          data: {
            header: { config: { provider: 'mock', model: 'mock-fast' } },
            reason: 'initial',
          },
        },
      ],
    })
    expect(metadataOnly.ok).toBe(false)
    if (!metadataOnly.ok) {
      expect(metadataOnly.code).toBe('no_ended_turn')
    }

    const openFirstTurn = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha-open',
      events: [
        { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
        makeUserEvent(1, 'hello'),
        makeAssistantTextEvent(2, 1, 1, 'OPEN_FACT'),
      ],
    })
    expect(openFirstTurn.ok).toBe(false)
    if (!openFirstTurn.ok) {
      expect(openFirstTurn.code).toBe('no_ended_turn')
    }
  })

  it('preserves failed and cancelled closed turns through turn/end and excludes later events', async () => {
    const failedLog: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'run failing step'),
      makeAssistantTextEvent(3, 1, 1, 'FAILED_TURN_FACT'),
      { type: 'step/end', seq: SessionSeq(4), time: 1_700_000_000_004, data: { turn: 1, step: 1 } },
      {
        type: 'turn/end',
        seq: SessionSeq(5),
        time: 1_700_000_000_005,
        data: {
          turn: 1,
          reason: { kind: 'error', error: { message: 'upstream failed', code: 'PROVIDER_ERROR' } },
        },
      },
      { type: 'turn/start', seq: SessionSeq(6), time: 1_700_000_000_006, data: { turn: 2 } },
      makeAssistantTextEvent(7, 2, 1, 'LATER_OPEN_FACT'),
    ]

    const failedNormalized = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha-failed',
      events: failedLog,
    })
    expect(failedNormalized.ok).toBe(true)
    if (failedNormalized.ok) {
      const payload = snapshotEventsOf(failedNormalized.value)
      expect(failedNormalized.value.endSeq).toBe(6)
      expect(payload).toHaveLength(6)
      expect(payload[5]?.type).toBe('turn/end')
      expect(JSON.stringify(payload)).toContain('FAILED_TURN_FACT')
      expect(JSON.stringify(payload)).not.toContain('LATER_OPEN_FACT')

      const childSession = constructChildSession('sess-child-failed', payload, payload.length)
      expect(childSession.inheritedEventCount).toBe(6)
    }

    const cancelledLog: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'run cancelled step'),
      makeAssistantTextEvent(3, 1, 1, 'CANCELLED_TURN_FACT'),
      { type: 'step/end', seq: SessionSeq(4), time: 1_700_000_000_004, data: { turn: 1, step: 1 } },
      {
        type: 'turn/end',
        seq: SessionSeq(5),
        time: 1_700_000_000_005,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      { type: 'turn/start', seq: SessionSeq(6), time: 1_700_000_000_006, data: { turn: 2 } },
      makeAssistantTextEvent(7, 2, 1, 'TURN_2_EXCLUDED'),
      {
        type: 'turn/end',
        seq: SessionSeq(8),
        time: 1_700_000_000_008,
        data: { turn: 2, reason: { kind: 'completed' } },
      },
    ]

    const cancelledNormalized = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha-cancelled',
      events: cancelledLog.slice(0, 7),
      postCursorEvents: cancelledLog.slice(7),
    })
    expect(cancelledNormalized.ok).toBe(true)
    if (cancelledNormalized.ok) {
      const payload = snapshotEventsOf(cancelledNormalized.value)
      expect(cancelledNormalized.value.endSeq).toBe(6)
      expect(payload).toHaveLength(6)
      expect(JSON.stringify(payload)).toContain('CANCELLED_TURN_FACT')
      expect(JSON.stringify(payload)).not.toContain('TURN_2_EXCLUDED')
    }
  })

  it('repairs unclosed tool-call blocks, tool/call entries, and open step/start before cancelled turn/end', async () => {
    const callStarted = 'call_started' as ToolCallId
    const callNotStarted = 'call_not_started' as ToolCallId
    const assistantMsg = createAssistantMessage({
      content: [
        { type: 'text', text: 'RUNNING_TOOLS' },
        { type: 'tool-call', id: callStarted, name: 'read_file', arguments: '{"path":"a.ts"}' },
        { type: 'tool-call', id: callNotStarted, name: 'read_file', arguments: '{"path":"b.ts"}' },
      ],
      source: { provider: 'mock', model: 'mock-fast' },
    })
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'inspect a.ts and b.ts'),
      {
        type: 'assistant/message',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: { turn: 1, step: 1, message: assistantMsg, stream: [] },
        surfaceOp: 'append',
      },
      {
        type: 'tool/call',
        seq: SessionSeq(4),
        time: 1_700_000_000_004,
        data: {
          turn: 1,
          step: 1,
          callId: callStarted,
          name: 'read_file',
          arguments: '{"path":"a.ts"}',
        },
      },
      {
        type: 'turn/end',
        seq: SessionSeq(5),
        time: 1_700_000_000_005,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      { type: 'turn/start', seq: SessionSeq(6), time: 1_700_000_000_006, data: { turn: 2 } },
      makeAssistantTextEvent(7, 2, 1, 'OPEN_TURN_2_SHOULD_EXCLUDE'),
    ]

    const result = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha-repair',
      events,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const payload = snapshotEventsOf(result.value)
    expect(result.value.endSeq).toBe(5)
    expect(payload).toHaveLength(9)
    expect(payload.map((e) => e.type)).toEqual([
      'turn/start',
      'step/start',
      'user/message',
      'assistant/message',
      'tool/call',
      'tool/result',
      'tool/result',
      'step/end',
      'turn/end',
    ])
    expect(payload.map((e) => Number(e.seq))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])

    const startedResult = payload[5]
    const notStartedResult = payload[6]
    expect(startedResult?.type).toBe('tool/result')
    if (startedResult?.type === 'tool/result') {
      expect(startedResult.data.message.toolCallId).toBe(callStarted)
      expect(startedResult.data.message.isError).toBe(true)
      expect(startedResult.data.error?.code).toBe(TOOL_OUTCOME_UNKNOWN)
      expect(startedResult.sourceEventSeqs).toEqual([4])
    }
    expect(notStartedResult?.type).toBe('tool/result')
    if (notStartedResult?.type === 'tool/result') {
      expect(notStartedResult.data.message.toolCallId).toBe(callNotStarted)
      expect(notStartedResult.data.message.isError).toBe(true)
      expect(notStartedResult.data.error?.code).toBe(TOOL_NOT_STARTED)
      expect(notStartedResult.sourceEventSeqs).toBeUndefined()
    }
    expect(payload[7]).toMatchObject({ type: 'step/end', data: { turn: 1, step: 1 } })
    expect(payload[8]).toMatchObject({
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'aborted' } },
    })

    const childSession = constructChildSession('sess-child-repaired-abort', payload, payload.length)
    const messages = childSession.deriveMessages()
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool'])
    const toolMsgs = messages.filter((m) => m.role === 'tool')
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual([callStarted, callNotStarted])
  })

  it('repairs missing tool/result before existing step/end and closes open step/start without tool calls on error turn/end', async () => {
    const callDone = 'call_done' as ToolCallId
    const callMissing = 'call_missing' as ToolCallId
    const assistantMsg = createAssistantMessage({
      content: [
        { type: 'tool-call', id: callDone, name: 'read_file', arguments: '{"path":"ok.ts"}' },
        { type: 'tool-call', id: callMissing, name: 'read_file', arguments: '{"path":"fail.ts"}' },
      ],
      source: { provider: 'mock', model: 'mock-fast' },
    })
    const eventsWithClosedStep: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'read both'),
      {
        type: 'assistant/message',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: { turn: 1, step: 1, message: assistantMsg, stream: [] },
        surfaceOp: 'append',
      },
      {
        type: 'tool/call',
        seq: SessionSeq(4),
        time: 1_700_000_000_004,
        data: { turn: 1, step: 1, callId: callDone, name: 'read_file', arguments: '{}' },
      },
      {
        type: 'tool/result',
        seq: SessionSeq(5),
        time: 1_700_000_000_005,
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            callId: callDone,
            content: [{ type: 'text', text: 'ok' }],
            isError: false,
          }),
        },
        surfaceOp: 'append',
      },
      {
        type: 'tool/call',
        seq: SessionSeq(6),
        time: 1_700_000_000_006,
        data: { turn: 1, step: 1, callId: callMissing, name: 'read_file', arguments: '{}' },
      },
      { type: 'step/end', seq: SessionSeq(7), time: 1_700_000_000_007, data: { turn: 1, step: 1 } },
      {
        type: 'turn/end',
        seq: SessionSeq(8),
        time: 1_700_000_000_008,
        data: {
          turn: 1,
          reason: { kind: 'error', error: { message: 'tool crashed', code: 'INTERNAL' } },
        },
      },
    ]

    const closedStepRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-closed-step',
      events: eventsWithClosedStep,
    })
    expect(closedStepRes.ok).toBe(true)
    if (closedStepRes.ok) {
      const payload = snapshotEventsOf(closedStepRes.value)
      expect(closedStepRes.value.endSeq).toBe(7)
      expect(payload).toHaveLength(10)
      expect(payload.map((e) => e.type)).toEqual([
        'turn/start',
        'step/start',
        'user/message',
        'assistant/message',
        'tool/call',
        'tool/result',
        'tool/call',
        'tool/result',
        'step/end',
        'turn/end',
      ])
      const repairedEvent = payload[7]
      expect(repairedEvent?.type).toBe('tool/result')
      if (repairedEvent?.type === 'tool/result') {
        expect(repairedEvent.data.message.toolCallId).toBe(callMissing)
        expect(repairedEvent.data.error?.code).toBe(TOOL_OUTCOME_UNKNOWN)
        expect(repairedEvent.sourceEventSeqs).toEqual([6])
      }
      const child = constructChildSession('sess-child-closed-step', payload, payload.length)
      expect(child.deriveMessages().map((m) => m.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'tool',
      ])
    }

    const openStepNoTools: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'abort before response'),
      {
        type: 'turn/end',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: {
          turn: 1,
          reason: { kind: 'error', error: { message: 'timeout', code: 'TIMEOUT' } },
        },
      },
    ]

    const openStepRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-open-step',
      events: openStepNoTools,
    })
    expect(openStepRes.ok).toBe(true)
    if (openStepRes.ok) {
      const payload = snapshotEventsOf(openStepRes.value)
      expect(openStepRes.value.endSeq).toBe(3)
      expect(payload).toHaveLength(5)
      expect(payload.map((e) => e.type)).toEqual([
        'turn/start',
        'step/start',
        'user/message',
        'step/end',
        'turn/end',
      ])
      expect(payload[3]).toMatchObject({
        type: 'step/end',
        seq: 3,
        data: { turn: 1, step: 1 },
      })
      expect(payload[4]).toMatchObject({
        type: 'turn/end',
        seq: 4,
        data: { turn: 1 },
      })
    }
  })

  it('remaps downstream seq references (sourceEventSeqs, replace, headerSeq) when inserting earlier repair events', async () => {
    const c1 = 'call_1' as ToolCallId
    const c2 = 'call_2' as ToolCallId
    const a1 = createAssistantMessage({
      content: [{ type: 'tool-call', id: c1, name: 'grep', arguments: '{}' }],
      source: { provider: 'mock', model: 'mock-fast' },
    })
    const a2 = createAssistantMessage({
      content: [{ type: 'tool-call', id: c2, name: 'read', arguments: '{}' }],
      source: { provider: 'mock', model: 'mock-fast' },
    })
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'step 1'),
      {
        type: 'assistant/message',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: { turn: 1, step: 1, message: a1, stream: [] },
        surfaceOp: 'append',
      },
      { type: 'step/end', seq: SessionSeq(4), time: 1_700_000_000_004, data: { turn: 1, step: 1 } },
      {
        type: 'turn/end',
        seq: SessionSeq(5),
        time: 1_700_000_000_005,
        data: { turn: 1, reason: { kind: 'error', error: { message: 'boom', code: 'ERR' } } },
      },
      {
        type: 'request/header',
        seq: SessionSeq(6),
        time: 1_700_000_000_006,
        data: {
          header: {
            config: { provider: 'mock', model: 'mock-fast' },
            tools: [{ name: 'read', description: 'read file', parameters: { type: 'object' } }],
          },
          reason: 'change',
        },
      },
      { type: 'turn/start', seq: SessionSeq(7), time: 1_700_000_000_007, data: { turn: 2 } },
      {
        type: 'step/start',
        seq: SessionSeq(8),
        time: 1_700_000_000_008,
        data: { turn: 2, step: 1 },
      },
      {
        type: 'developer/message',
        seq: SessionSeq(9),
        time: 1_700_000_000_009,
        data: {
          turn: 2,
          step: 1,
          headerSeq: SessionSeq(6),
          message: createDeveloperMessage({
            content: [{ type: 'tool-addition', toolName: 'read' }],
            source: { kind: 'tool-registry' },
          }),
        },
        surfaceOp: 'append',
      },
      makeUserEvent(10, 'step 2'),
      {
        type: 'assistant/message',
        seq: SessionSeq(11),
        time: 1_700_000_000_011,
        data: { turn: 2, step: 1, message: a2, stream: [] },
        surfaceOp: 'append',
      },
      {
        type: 'tool/call',
        seq: SessionSeq(12),
        time: 1_700_000_000_012,
        data: { turn: 2, step: 1, callId: c2, name: 'read', arguments: '{}' },
      },
      {
        type: 'tool/result',
        seq: SessionSeq(13),
        time: 1_700_000_000_013,
        data: {
          turn: 2,
          step: 1,
          message: {
            ...createToolResultMessage({
              callId: c2,
              content: [{ type: 'text', text: 'raw content' }],
              isError: false,
            }),
            id: 'msg-tool-c2' as never,
          },
        },
        surfaceOp: 'append',
        sourceEventSeqs: [SessionSeq(12)],
      },
      {
        type: 'tool/result',
        seq: SessionSeq(14),
        time: 1_700_000_000_014,
        data: {
          turn: 2,
          step: 1,
          message: {
            ...createToolResultMessage({
              callId: c2,
              content: [{ type: 'text', text: 'pruned content' }],
              isError: false,
            }),
            id: 'msg-tool-c2' as never,
          },
        },
        surfaceOp: { op: 'replace', startSeq: SessionSeq(13), endSeq: SessionSeq(13) },
        sourceEventSeqs: [SessionSeq(13)],
      },
      {
        type: 'step/end',
        seq: SessionSeq(15),
        time: 1_700_000_000_015,
        data: { turn: 2, step: 1 },
      },
      {
        type: 'turn/end',
        seq: SessionSeq(16),
        time: 1_700_000_000_016,
        data: { turn: 2, reason: { kind: 'completed' } },
      },
    ]

    const result = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-remap',
      events,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const payload = snapshotEventsOf(result.value)
    expect(result.value.endSeq).toBe(4)
    expect(payload).toHaveLength(18)

    const devMsg = payload[10]
    expect(devMsg?.type).toBe('developer/message')
    if (devMsg?.type === 'developer/message') {
      expect(devMsg.data.headerSeq).toBe(7)
    }
    const replaceMsg = payload[15]
    expect(replaceMsg?.type).toBe('tool/result')
    if (replaceMsg?.type === 'tool/result') {
      expect(replaceMsg.surfaceOp).toEqual({ op: 'replace', startSeq: 14, endSeq: 14 })
      expect(replaceMsg.sourceEventSeqs).toEqual([14])
    }

    const childId = 'sess-child-remap' as SessionId
    validateSessionLog(
      buildSessionHeader(childId, { isSeeded: true }),
      payload,
      SessionLogOffset(18),
    )
    const child = constructChildSession(childId, payload, payload.length)
    expect(child.deriveMessages().map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'developer',
      'user',
      'assistant',
      'tool',
    ])
  })

  it('fails closed with fork_boundary_unsupported on non-contiguous seqs, corrupted envelopes, and invalid surface transitions', async () => {
    const gapBeforeTurnEnd: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      makeUserEvent(1, 'hello'),
      makeAssistantTextEvent(3, 1, 1, 'GAP_SEQ_3'),
      {
        type: 'turn/end',
        seq: SessionSeq(4),
        time: 1_700_000_000_004,
        data: { turn: 1, reason: { kind: 'error', error: { message: 'err', code: 'ERR' } } },
      },
    ]
    const gapWithOffset = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-gap',
      events: gapBeforeTurnEnd,
    })
    expect(gapWithOffset.ok).toBe(false)
    if (!gapWithOffset.ok) {
      expect(gapWithOffset.code).toBe('fork_boundary_unsupported')
    }

    const gapOpenOnly: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      makeUserEvent(2, 'gap without turn end'),
    ]
    const gapOpenRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-gap-open',
      events: gapOpenOnly,
    })
    expect(gapOpenRes.ok).toBe(false)
    if (!gapOpenRes.ok) {
      expect(gapOpenRes.code).toBe('fork_boundary_unsupported')
    }

    const invalidSurfaceReplace: SessionEvent[] = [
      {
        type: 'system/message',
        seq: SessionSeq(0),
        time: 1_700_000_000_000,
        data: {
          turn: 1,
          step: 1,
          message: {
            id: 'sys-0' as never,
            role: 'system',
            source: { kind: 'system-prompt' },
            content: [{ type: 'text', text: 'system prompt' }],
          },
        },
        surfaceOp: 'append',
      },
      { type: 'turn/start', seq: SessionSeq(1), time: 1_700_000_000_001, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(2),
        time: 1_700_000_000_002,
        data: createUserMessage({
          content: [{ type: 'text', text: 'overwrite system head illegally' }],
          source: { kind: 'user' },
        }),
        surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) },
        sourceEventSeqs: [SessionSeq(0)],
      },
      {
        type: 'turn/end',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
    ]
    const invalidSurfaceRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-bad-surface',
      events: invalidSurfaceReplace,
    })
    expect(invalidSurfaceRes.ok).toBe(false)
    if (!invalidSurfaceRes.ok) {
      expect(invalidSurfaceRes.code).toBe('fork_boundary_unsupported')
    }

    const unknownRequiredEvent = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'future/required-event',
        seq: 1,
        time: 1_700_000_000_001,
        data: { ok: true },
      },
      {
        type: 'turn/end',
        seq: SessionSeq(2),
        time: 1_700_000_000_002,
        data: { turn: 1, reason: { kind: 'error', error: { message: 'err', code: 'ERR' } } },
      },
    ] as unknown as SessionEvent[]
    const unknownRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-unknown-required',
      events: unknownRequiredEvent,
    })
    expect(unknownRes.ok).toBe(false)
    if (!unknownRes.ok) {
      expect(unknownRes.code).toBe('fork_boundary_unsupported')
    }
  })

  it('fails closed with fork_boundary_unsupported on unrepairable tool/turn/step structures', async () => {
    const orphanCallId = 'call_orphan' as ToolCallId

    const orphanToolCall: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'orphan tool/call'),
      {
        type: 'tool/call',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: { turn: 1, step: 1, callId: orphanCallId, name: 'read_file', arguments: '{}' },
      },
      {
        type: 'turn/end',
        seq: SessionSeq(4),
        time: 1_700_000_000_004,
        data: { turn: 1, reason: { kind: 'error', error: { message: 'err', code: 'ERR' } } },
      },
    ]
    const orphanCallRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-orphan-call',
      events: orphanToolCall,
    })
    expect(orphanCallRes.ok).toBe(false)
    if (!orphanCallRes.ok) {
      expect(orphanCallRes.code).toBe('fork_boundary_unsupported')
    }

    const orphanToolResult: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'orphan tool/result'),
      {
        type: 'tool/result',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            callId: orphanCallId,
            content: [{ type: 'text', text: 'unexpected' }],
            isError: false,
          }),
        },
        surfaceOp: 'append',
      },
      { type: 'step/end', seq: SessionSeq(4), time: 1_700_000_000_004, data: { turn: 1, step: 1 } },
      {
        type: 'turn/end',
        seq: SessionSeq(5),
        time: 1_700_000_000_005,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
    ]
    const orphanResultRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-orphan-result',
      events: orphanToolResult,
    })
    expect(orphanResultRes.ok).toBe(false)
    if (!orphanResultRes.ok) {
      expect(orphanResultRes.code).toBe('fork_boundary_unsupported')
    }

    const completedWithDanglingToolCall: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'step/start',
        seq: SessionSeq(1),
        time: 1_700_000_000_001,
        data: { turn: 1, step: 1 },
      },
      makeUserEvent(2, 'completed with dangling tool call'),
      {
        type: 'assistant/message',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'tool-call', id: orphanCallId, name: 'read_file', arguments: '{}' }],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
        surfaceOp: 'append',
      },
      { type: 'step/end', seq: SessionSeq(4), time: 1_700_000_000_004, data: { turn: 1, step: 1 } },
      {
        type: 'turn/end',
        seq: SessionSeq(5),
        time: 1_700_000_000_005,
        data: { turn: 1, reason: { kind: 'completed' } },
      },
    ]
    const completedDanglingRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-completed-dangling',
      events: completedWithDanglingToolCall,
    })
    expect(completedDanglingRes.ok).toBe(false)
    if (!completedDanglingRes.ok) {
      expect(completedDanglingRes.code).toBe('fork_boundary_unsupported')
    }

    const mismatchedTurnEnd: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      makeUserEvent(1, 'wrong turn end number'),
      {
        type: 'turn/end',
        seq: SessionSeq(2),
        time: 1_700_000_000_002,
        data: { turn: 99, reason: { kind: 'error', error: { message: 'err', code: 'ERR' } } },
      },
    ]
    const mismatchedRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-mismatch-turn',
      events: mismatchedTurnEnd,
    })
    expect(mismatchedRes.ok).toBe(false)
    if (!mismatchedRes.ok) {
      expect(mismatchedRes.code).toBe('fork_boundary_unsupported')
    }
  })

  it('exercises DSH 0.2.2-rc.5 header, unseeded cut, serialization, and surface fallback through prepareForkSnapshot', async () => {
    const legacyProbeOptions: DshAgentAdapterOptions = {
      sessionCompatProbe: () => ({}),
    }
    const closedTurn: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      makeUserEvent(1, 'hello'),
      makeAssistantTextEvent(2, 1, 1, 'FALLBACK_COMPLETED_FACT'),
      {
        type: 'turn/end',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: { turn: 1, reason: { kind: 'completed' } },
      },
    ]

    const liveClosedRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-fallback-live',
      events: closedTurn,
      adapterOptions: legacyProbeOptions,
    })
    expect(liveClosedRes.ok).toBe(true)
    if (liveClosedRes.ok) {
      const payload = snapshotEventsOf(liveClosedRes.value)
      expect(liveClosedRes.value.endSeq).toBe(4)
      expect(payload).toHaveLength(4)
      expect(JSON.stringify(payload)).toContain('FALLBACK_COMPLETED_FACT')
    }

    const persistedClosedRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-fallback-persisted',
      events: closedTurn,
      persisted: true,
      adapterOptions: legacyProbeOptions,
    })
    expect(persistedClosedRes.ok).toBe(true)
    if (persistedClosedRes.ok) {
      expect(persistedClosedRes.value.sourceState).toBe('stopped')
      expect(persistedClosedRes.value.endSeq).toBe(4)
      expect(snapshotEventsOf(persistedClosedRes.value)).toHaveLength(4)
    }

    const openUnseededRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-fallback-unseeded',
      events: [makeUserEvent(0, 'open turn without turn/end')],
      adapterOptions: legacyProbeOptions,
    })
    expect(openUnseededRes.ok).toBe(false)
    if (!openUnseededRes.ok) {
      expect(openUnseededRes.code).toBe('no_ended_turn')
    }

    const nonSerializableOpenRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-fallback-bigint-open',
      events: [
        {
          type: 'user/message',
          seq: SessionSeq(0),
          time: 1_700_000_000_000,
          data: BigInt(1) as unknown as UserMessage,
          surfaceOp: 'append',
        },
      ],
      adapterOptions: legacyProbeOptions,
    })
    expect(nonSerializableOpenRes.ok).toBe(false)
    if (!nonSerializableOpenRes.ok) {
      expect(nonSerializableOpenRes.code).toBe('fork_boundary_unsupported')
    }

    const nonJsonClosedRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-fallback-func-closed',
      events: [
        { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
        {
          type: 'user/message',
          seq: SessionSeq(1),
          time: 1_700_000_000_001,
          data: (() => undefined) as unknown as UserMessage,
          surfaceOp: 'append',
        },
        {
          type: 'turn/end',
          seq: SessionSeq(2),
          time: 1_700_000_000_002,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
      ],
      adapterOptions: legacyProbeOptions,
    })
    expect(nonJsonClosedRes.ok).toBe(false)
    if (!nonJsonClosedRes.ok) {
      expect(nonJsonClosedRes.code).toBe('fork_boundary_unsupported')
      expect(nonJsonClosedRes.reason).toMatch(/not JSON-serializable/i)
    }

    const invalidFallbackSurfaceRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-fallback-surface',
      events: [
        { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
        {
          type: 'user/message',
          seq: SessionSeq(1),
          time: 1_700_000_000_001,
          data: createUserMessage({
            content: [{ type: 'text', text: 'invalid replace range' }],
            source: { kind: 'user' },
          }),
          surfaceOp: { op: 'replace', startSeq: SessionSeq(99), endSeq: SessionSeq(99) },
        },
        {
          type: 'turn/end',
          seq: SessionSeq(2),
          time: 1_700_000_000_002,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
      ],
      adapterOptions: legacyProbeOptions,
    })
    expect(invalidFallbackSurfaceRes.ok).toBe(false)
    if (!invalidFallbackSurfaceRes.ok) {
      expect(invalidFallbackSurfaceRes.code).toBe('fork_boundary_unsupported')
      expect(invalidFallbackSurfaceRes.reason).toMatch(/invalid surface replace range/i)
    }

    const observedValidations: Array<{
      readonly id: string
      readonly isSeeded: boolean | undefined
      readonly eventCount: number
      readonly inheritedCount: number
    }> = []
    const validateSpy = vi.fn(
      (header: SessionHeader, evs?: readonly SessionEvent[], inherited?: SessionLogOffset) => {
        observedValidations.push({
          id: header.id,
          isSeeded: header.isSeeded,
          eventCount: evs?.length ?? 0,
          inheritedCount: Number(inherited ?? 0),
        })
      },
    )

    const spiedClosed = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-compat-hook',
      events: closedTurn,
      adapterOptions: { sessionCompatProbe: () => ({ validateSessionLog: validateSpy }) },
    })
    expect(spiedClosed.ok).toBe(true)

    const spiedOpen = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-compat-hook-open',
      events: [makeUserEvent(0, 'open')],
      adapterOptions: { sessionCompatProbe: () => ({ validateSessionLog: validateSpy }) },
    })
    expect(spiedOpen.ok).toBe(false)
    if (!spiedOpen.ok) {
      expect(spiedOpen.code).toBe('no_ended_turn')
    }

    expect(observedValidations).toEqual([
      {
        id: 'sess-compat-hook',
        isSeeded: true,
        eventCount: 4,
        inheritedCount: 4,
      },
      {
        id: 'sess-compat-hook-open',
        isSeeded: false,
        eventCount: 1,
        inheritedCount: 0,
      },
    ])

    const rejectedRes = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-compat-hook-reject',
      events: closedTurn,
      adapterOptions: {
        sessionCompatProbe: () => ({
          validateSessionLog: () => {
            throw new Error('rejected by host store')
          },
        }),
      },
    })
    expect(rejectedRes.ok).toBe(false)
    if (!rejectedRes.ok) {
      expect(rejectedRes.code).toBe('fork_boundary_unsupported')
      expect(rejectedRes.reason).toContain('rejected by host store')
    }
  })

  it('ignores synthetic ignorable and forked turn/end markers when scanning for a Fork Point', async () => {
    const ignorableOnly = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-ignorable-turn-end',
      events: [
        { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
        makeUserEvent(1, 'open turn'),
        {
          type: 'turn/end',
          seq: SessionSeq(2),
          time: 1_700_000_000_002,
          ignorable: true,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
      ],
    })
    expect(ignorableOnly.ok).toBe(false)
    if (!ignorableOnly.ok) {
      expect(ignorableOnly.code).toBe('no_ended_turn')
    }

    const realPlusSynthetic = await prepareForkViaAdapter({
      sourceName: 'alpha',
      sourceSessionId: 'sess-real-plus-synthetic',
      events: [
        { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
        makeUserEvent(1, 'turn 1'),
        makeAssistantTextEvent(2, 1, 1, 'REAL_TURN_1'),
        {
          type: 'turn/end',
          seq: SessionSeq(3),
          time: 1_700_000_000_003,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
        { type: 'turn/start', seq: SessionSeq(4), time: 1_700_000_000_004, data: { turn: 2 } },
        makeUserEvent(5, 'turn 2 synthetic'),
        {
          type: 'turn/end',
          seq: SessionSeq(6),
          time: 1_700_000_000_006,
          data: { turn: 2, reason: { kind: 'forked' } },
        },
      ],
    })
    expect(realPlusSynthetic.ok).toBe(true)
    if (realPlusSynthetic.ok) {
      const payload = snapshotEventsOf(realPlusSynthetic.value)
      expect(realPlusSynthetic.value.endSeq).toBe(4)
      expect(JSON.stringify(payload)).toContain('REAL_TURN_1')
      expect(JSON.stringify(payload)).not.toContain('turn 2 synthetic')
    }
  })
})
