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
  type SessionId,
} from '@deepseek-ai/dsh-session'
import { Session, validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { describe, expect, it } from 'vitest'
import {
  buildSessionHeaderFallback,
  checkSessionLogFallback,
  normalizeCompletedTurnForkPrefix,
} from '@host/adapter'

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

describe('normalizeCompletedTurnForkPrefix', () => {
  it('returns no_ended_turn for empty, metadata-only, and open-first-turn logs', () => {
    const empty = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha',
      events: [],
    })
    expect(empty.ok).toBe(false)
    if (!empty.ok) {
      expect(empty.code).toBe('no_ended_turn')
    }

    const metadataOnly = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha',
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

    const openFirstTurn = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha',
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

  it('preserves failed and cancelled closed turns through turn/end and excludes later events', () => {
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

    const failedNormalized = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha',
      events: failedLog,
      exclusiveOffset: 8,
    })
    expect(failedNormalized.ok).toBe(true)
    if (failedNormalized.ok) {
      expect(failedNormalized.value.repaired).toBe(false)
      expect(failedNormalized.value.inheritedEventCount).toBe(6)
      expect(failedNormalized.value.parentEndSeq).toBe(6)
      expect(failedNormalized.value.events).toHaveLength(6)
      expect(failedNormalized.value.events[5]?.type).toBe('turn/end')
      expect(JSON.stringify(failedNormalized.value.events)).toContain('FAILED_TURN_FACT')
      expect(JSON.stringify(failedNormalized.value.events)).not.toContain('LATER_OPEN_FACT')

      const childSession = constructChildSession(
        'sess-child-failed',
        failedNormalized.value.events,
        failedNormalized.value.inheritedEventCount,
      )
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

    const cancelledNormalized = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha',
      events: cancelledLog,
      exclusiveOffset: 7,
    })
    expect(cancelledNormalized.ok).toBe(true)
    if (cancelledNormalized.ok) {
      expect(cancelledNormalized.value.repaired).toBe(false)
      expect(cancelledNormalized.value.inheritedEventCount).toBe(6)
      expect(cancelledNormalized.value.parentEndSeq).toBe(6)
      expect(JSON.stringify(cancelledNormalized.value.events)).toContain('CANCELLED_TURN_FACT')
      expect(JSON.stringify(cancelledNormalized.value.events)).not.toContain('TURN_2_EXCLUDED')
    }
  })

  it('repairs unclosed tool-call blocks, tool/call entries, and open step/start before cancelled turn/end', () => {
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

    const result = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-alpha',
      events,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.value.repaired).toBe(true)
    expect(result.value.parentEndSeq).toBe(5)
    expect(result.value.inheritedEventCount).toBe(9)
    expect(result.value.events.map((e) => e.type)).toEqual([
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
    expect(result.value.events.map((e) => Number(e.seq))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])

    const startedResult = result.value.events[5]
    const notStartedResult = result.value.events[6]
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
    expect(result.value.events[7]).toMatchObject({ type: 'step/end', data: { turn: 1, step: 1 } })
    expect(result.value.events[8]).toMatchObject({
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'aborted' } },
    })

    const childSession = constructChildSession(
      'sess-child-repaired-abort',
      result.value.events,
      result.value.inheritedEventCount,
    )
    const messages = childSession.deriveMessages()
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool'])
    const toolMsgs = messages.filter((m) => m.role === 'tool')
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual([callStarted, callNotStarted])
  })

  it('repairs missing tool/result before existing step/end and closes open step/start without tool calls on error turn/end', () => {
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

    const closedStepRes = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-closed-step',
      events: eventsWithClosedStep,
    })
    expect(closedStepRes.ok).toBe(true)
    if (closedStepRes.ok) {
      expect(closedStepRes.value.repaired).toBe(true)
      expect(closedStepRes.value.parentEndSeq).toBe(7)
      expect(closedStepRes.value.inheritedEventCount).toBe(10)
      expect(closedStepRes.value.events.map((e) => e.type)).toEqual([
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
      const repairedEvent = closedStepRes.value.events[7]
      expect(repairedEvent?.type).toBe('tool/result')
      if (repairedEvent?.type === 'tool/result') {
        expect(repairedEvent.data.message.toolCallId).toBe(callMissing)
        expect(repairedEvent.data.error?.code).toBe(TOOL_OUTCOME_UNKNOWN)
        expect(repairedEvent.sourceEventSeqs).toEqual([6])
      }
      const child = constructChildSession(
        'sess-child-closed-step',
        closedStepRes.value.events,
        closedStepRes.value.inheritedEventCount,
      )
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

    const openStepRes = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-open-step',
      events: openStepNoTools,
    })
    expect(openStepRes.ok).toBe(true)
    if (openStepRes.ok) {
      expect(openStepRes.value.repaired).toBe(true)
      expect(openStepRes.value.parentEndSeq).toBe(3)
      expect(openStepRes.value.inheritedEventCount).toBe(5)
      expect(openStepRes.value.events.map((e) => e.type)).toEqual([
        'turn/start',
        'step/start',
        'user/message',
        'step/end',
        'turn/end',
      ])
      expect(openStepRes.value.events[3]).toMatchObject({
        type: 'step/end',
        seq: 3,
        data: { turn: 1, step: 1 },
      })
      expect(openStepRes.value.events[4]).toMatchObject({
        type: 'turn/end',
        seq: 4,
        data: { turn: 1 },
      })
    }
  })

  it('remaps downstream seq references (sourceEventSeqs, replace, headerSeq) when inserting earlier repair events', () => {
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

    const result = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-remap',
      events,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.value.repaired).toBe(true)
    expect(result.value.parentEndSeq).toBe(4)
    expect(result.value.inheritedEventCount).toBe(18)

    const devMsg = result.value.events[10]
    expect(devMsg?.type).toBe('developer/message')
    if (devMsg?.type === 'developer/message') {
      expect(devMsg.data.headerSeq).toBe(7)
    }
    const replaceMsg = result.value.events[15]
    expect(replaceMsg?.type).toBe('tool/result')
    if (replaceMsg?.type === 'tool/result') {
      expect(replaceMsg.surfaceOp).toEqual({ op: 'replace', startSeq: 14, endSeq: 14 })
      expect(replaceMsg.sourceEventSeqs).toEqual([14])
    }

    const childId = 'sess-child-remap' as SessionId
    validateSessionLog(
      buildSessionHeader(childId, { isSeeded: true }),
      result.value.events,
      SessionLogOffset(result.value.inheritedEventCount),
    )
    const child = constructChildSession(
      childId,
      result.value.events,
      result.value.inheritedEventCount,
    )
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

  it('fails closed with fork_boundary_unsupported on non-contiguous seqs, corrupted envelopes, and invalid surface transitions', () => {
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
    const gapWithOffset = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-gap',
      events: gapBeforeTurnEnd,
      exclusiveOffset: 4,
    })
    expect(gapWithOffset.ok).toBe(false)
    if (!gapWithOffset.ok) {
      expect(gapWithOffset.code).toBe('fork_boundary_unsupported')
    }

    const gapOpenOnly: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      makeUserEvent(2, 'gap without turn end'),
    ]
    const gapOpenRes = normalizeCompletedTurnForkPrefix({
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
    const invalidSurfaceRes = normalizeCompletedTurnForkPrefix({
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
    const unknownRes = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-unknown-required',
      events: unknownRequiredEvent,
    })
    expect(unknownRes.ok).toBe(false)
    if (!unknownRes.ok) {
      expect(unknownRes.code).toBe('fork_boundary_unsupported')
    }
  })

  it('fails closed with fork_boundary_unsupported on unrepairable tool/turn/step structures', () => {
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
    const orphanCallRes = normalizeCompletedTurnForkPrefix({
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
    const orphanResultRes = normalizeCompletedTurnForkPrefix({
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
    const completedDanglingRes = normalizeCompletedTurnForkPrefix({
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
    const mismatchedRes = normalizeCompletedTurnForkPrefix({
      sourceName: 'alpha',
      sourceSessionId: 'sess-mismatch-turn',
      events: mismatchedTurnEnd,
    })
    expect(mismatchedRes.ok).toBe(false)
    if (!mismatchedRes.ok) {
      expect(mismatchedRes.code).toBe('fork_boundary_unsupported')
    }
  })

  it('validates contiguous 0.2.2-rc.5 headers and seed boundaries via fallback helpers', () => {
    const id = 'sess-fallback-check' as SessionId
    const header = buildSessionHeaderFallback(id, { isSeeded: true })
    expect(header.id).toBe(id)
    expect(header.isSeeded).toBe(true)

    const events = [makeUserEvent(0, 'hello')]
    const checked = checkSessionLogFallback(id, header, events, SessionLogOffset(1))
    expect(checked.events).toHaveLength(1)
    expect(Number(checked.inheritedEventCount)).toBe(1)

    const unseededHeader = buildSessionHeaderFallback(id, { isSeeded: false })
    const unseededChecked = checkSessionLogFallback(
      id,
      unseededHeader,
      [makeUserEvent(0, 'open turn without turn/end')],
      SessionLogOffset(0),
    )
    expect(unseededChecked.events).toHaveLength(1)
    expect(Number(unseededChecked.inheritedEventCount)).toBe(0)

    expect(() => checkSessionLogFallback(id, unseededHeader, events, SessionLogOffset(1))).toThrow(
      /unseeded/i,
    )

    expect(() =>
      checkSessionLogFallback('other-id' as SessionId, header, events, SessionLogOffset(1)),
    ).toThrow(/mismatch/i)
    expect(() =>
      checkSessionLogFallback(id, header, [makeUserEvent(2, 'gap')], SessionLogOffset(1)),
    ).toThrow(/contiguous/i)
    expect(() =>
      checkSessionLogFallback(
        id,
        header,
        [
          {
            type: 'user/message',
            seq: SessionSeq(0),
            time: 1_700_000_000_000,
            data: BigInt(1) as unknown as UserMessage,
            surfaceOp: 'append',
          },
        ],
        SessionLogOffset(1),
      ),
    ).toThrow()
    expect(() => checkSessionLogFallback(id, header, events, SessionLogOffset(5))).toThrow(
      /inheritedEventCount/i,
    )
    expect(() =>
      checkSessionLogFallback(
        id,
        header,
        [makeUserEvent(0, 'a'), makeUserEvent(1, 'b')],
        SessionLogOffset(1),
      ),
    ).toThrow(/end-seed/i)
  })

  it('ignores synthetic ignorable and forked turn/end markers when scanning for a Fork Point', () => {
    const ignorableOnly = normalizeCompletedTurnForkPrefix({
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

    const realPlusSynthetic = normalizeCompletedTurnForkPrefix({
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
      expect(realPlusSynthetic.value.parentEndSeq).toBe(4)
      expect(JSON.stringify(realPlusSynthetic.value.events)).toContain('REAL_TURN_1')
      expect(JSON.stringify(realPlusSynthetic.value.events)).not.toContain('turn 2 synthetic')
    }
  })
})
