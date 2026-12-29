import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  createAssistantMessage,
  createUserMessage,
  type AssistantMessage,
  type ToolCallId,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  SessionLogOffset,
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import type { ResumeAgentOptions } from '@deepseek-ai/dsh-agent'
import type { Dsh03CreateAgentOptions as CreateAgentOptions } from '@host/adapter/dsh-03'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { SwarmMemberRecord } from '@shared'
import {
  DshAgentAdapter,
  type DshCreateMemberSessionInput,
  type DshMemberSeedInput,
  type DshRuntimeProvider,
} from '@host/adapter'
import { createDsh03RuntimeProvider, createDsh04RuntimeProvider } from '@fixtures/dsh-runtime'
import { SwarmAddCodedError, type PreparedForkSnapshot } from '@host/swarm'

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

function makeOrdinaryClosedTurnEvents(): SessionEvent[] {
  return [
    { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
    {
      type: 'step/start',
      seq: SessionSeq(1),
      time: 1_700_000_000_001,
      data: { turn: 1, step: 1 },
    },
    makeUserEvent(2, 'ordinary input'),
    makeAssistantTextEvent(3, 1, 1, 'ORDINARY_FACT'),
    { type: 'step/end', seq: SessionSeq(4), time: 1_700_000_000_004, data: { turn: 1, step: 1 } },
    {
      type: 'turn/end',
      seq: SessionSeq(5),
      time: 1_700_000_000_005,
      data: { turn: 1, reason: { kind: 'completed' } },
    },
  ]
}

function makeInterruptedToolEvents(): SessionEvent[] {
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
  return [
    { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
    {
      type: 'step/start',
      seq: SessionSeq(1),
      time: 1_700_000_000_001,
      data: { turn: 1, step: 1 },
    },
    makeUserEvent(2, 'inspect files'),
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
  ]
}

function makeOpenStepErrorEvents(): SessionEvent[] {
  return [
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
}

function makeLiveAgent(sessionId: string, events: readonly SessionEvent[]) {
  const snapshotSpy = vi.fn((from = 0, to = events.length) =>
    Object.freeze(events.slice(Number(from), Number(to))),
  )
  const agent = {
    id: sessionId as SessionId,
    session: {
      id: sessionId as SessionId,
      header: { id: sessionId as SessionId, cwd: '/ws', isSeeded: false },
      get seq() {
        return SessionLogOffset(events.length)
      },
      snapshotEvents: snapshotSpy,
    },
    options: {},
    ctx: new Context(),
  } as unknown as Agent
  return { agent, snapshotSpy }
}

function makeSourceMember(
  name: string,
  sessionId: string,
  overrides: Partial<SwarmMemberRecord> = {},
): SwarmMemberRecord {
  return {
    name,
    role: 'coordinator',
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

function createRecordingProvider(
  onCreate?: (input: DshCreateMemberSessionInput) => Promise<void> | void,
) {
  const receivedInputs: DshCreateMemberSessionInput[] = []
  const provider: DshRuntimeProvider = {
    line: '0.3',
    canActivateViaSubagent: () => false,
    createMemberSession: async (input) => {
      receivedInputs.push(input)
      await onCreate?.(input)
      return {
        sessionId: input.childId,
        cleanup: async () => undefined,
      }
    },
    resumeMemberSession: async () => {
      throw new Error('unexpected resume')
    },
    resolveVerifierConfinement: () => 'verified',
    bindMemberWorkspaces: async () => [],
    registerRequestFailureHook: () => () => undefined,
  }
  return { provider, receivedInputs }
}

function makeForkMemberSpec(
  childName: string,
  sourceSessionId: string,
  snapshot?: PreparedForkSnapshot,
  sourceName = 'coordinator',
) {
  return {
    name: childName,
    role: 'worker' as const,
    selection: { provider: 'mock', model: 'mock-fast' },
    brief: 'verify fork boundary',
    systemPrompt: 'worker prompt',
    workspace: { kind: 'inherit' as const, path: '/ws', owned: false },
    addedBy: 'coordinator',
    forkFrom: {
      name: sourceName,
      conversationId: sourceSessionId,
      dshSessionId: sourceSessionId,
      forkNotice: '<fork_notice>\n</fork_notice>',
      forkPreamble: `You are @${childName}.`,
      sourceState: 'active' as const,
      ...(snapshot !== undefined ? { snapshot } : {}),
    },
  }
}

async function expectForkBoundaryUnsupported(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run()
  } catch (error) {
    expect(error).toBeInstanceOf(SwarmAddCodedError)
    expect((error as SwarmAddCodedError).code).toBe('fork_boundary_unsupported')
    return error as Error
  }
  throw new Error('Expected fork_boundary_unsupported rejection')
}

describe('fork repair metadata fidelity and strict boundary validation', () => {
  it('preserves repaired flag, verbatim parentEndSeq, and full inheritedEventCount to provider.createMemberSession', async () => {
    const ordinaryCtx = new Context()
    const ordinaryRoot = makeLiveAgent('sess-ordinary', makeOrdinaryClosedTurnEvents())
    const ordinaryRecorder = createRecordingProvider()
    const ordinaryAdapter = new DshAgentAdapter(ordinaryCtx, ordinaryRoot.agent, {
      provider: ordinaryRecorder.provider,
    })

    const ordinaryCursor = ordinaryAdapter.captureForkCursor(
      makeSourceMember('coordinator', 'sess-ordinary'),
    )
    expect(ordinaryCursor.ok).toBe(true)
    if (!ordinaryCursor.ok) return
    const ordinarySnap = await ordinaryAdapter.prepareForkSnapshot(ordinaryCursor.value)
    expect(ordinarySnap.ok).toBe(true)
    if (!ordinarySnap.ok) return

    await ordinaryAdapter.createMember(
      makeForkMemberSpec('ordinary-child', 'sess-ordinary', ordinarySnap.value),
    )
    expect(ordinaryRecorder.receivedInputs).toHaveLength(1)
    const ordinarySeed = ordinaryRecorder.receivedInputs[0]!.seed as DshMemberSeedInput
    expect(ordinarySeed.repaired).toBe(false)
    expect(ordinarySeed.parentEndSeq).toBe(6)
    expect(ordinarySeed.inheritedEventCount).toBe(6)
    expect(ordinarySeed.events).toHaveLength(6)
    ordinaryAdapter.dispose()

    const repairedCtx = new Context()
    const repairedRoot = makeLiveAgent('sess-repaired', makeInterruptedToolEvents())
    const repairedRecorder = createRecordingProvider()
    const repairedAdapter = new DshAgentAdapter(repairedCtx, repairedRoot.agent, {
      provider: repairedRecorder.provider,
    })

    const repairedCursor = repairedAdapter.captureForkCursor(
      makeSourceMember('coordinator', 'sess-repaired'),
    )
    expect(repairedCursor.ok).toBe(true)
    if (!repairedCursor.ok) return
    const repairedSnap = await repairedAdapter.prepareForkSnapshot(repairedCursor.value)
    expect(repairedSnap.ok).toBe(true)
    if (!repairedSnap.ok) return

    await repairedAdapter.createMember(
      makeForkMemberSpec('repaired-child', 'sess-repaired', repairedSnap.value),
    )
    expect(repairedRecorder.receivedInputs).toHaveLength(1)
    const repairedSeed = repairedRecorder.receivedInputs[0]!.seed as DshMemberSeedInput
    expect(repairedSeed.repaired).toBe(true)
    expect(repairedSeed.parentEndSeq).toBe(5)
    expect(repairedSeed.inheritedEventCount).toBe(9)
    expect(repairedSeed.events).toHaveLength(9)
    repairedAdapter.dispose()

    const openStepCtx = new Context()
    const openStepEvents = makeOpenStepErrorEvents()
    openStepCtx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id },
        read: async () => ({ events: openStepEvents }),
        close: async () => undefined,
      }),
    })
    const openStepRoot = makeLiveAgent('sess-open-step-root', makeOrdinaryClosedTurnEvents())
    const openStepRecorder = createRecordingProvider()
    const openStepAdapter = new DshAgentAdapter(openStepCtx, openStepRoot.agent, {
      provider: openStepRecorder.provider,
    })
    const persistedCursor = openStepAdapter.captureForkCursor(
      makeSourceMember('alpha', 'sess-persisted-open-step', {
        role: 'worker',
        status: 'stopped',
        phase: 'stopped',
      }),
    )
    expect(persistedCursor.ok).toBe(true)
    if (!persistedCursor.ok) return
    const persistedSnap = await openStepAdapter.prepareForkSnapshot(persistedCursor.value)
    expect(persistedSnap.ok).toBe(true)
    if (!persistedSnap.ok) return
    expect(persistedSnap.value.repaired).toBe(true)
    expect(persistedSnap.value.endSeq).toBe(3)
    expect(persistedSnap.value.inheritedEventCount).toBe(5)

    await openStepAdapter.createMember(
      makeForkMemberSpec(
        'open-step-child',
        'sess-persisted-open-step',
        persistedSnap.value,
        'alpha',
      ),
    )
    const openStepSeed = openStepRecorder.receivedInputs[0]!.seed as DshMemberSeedInput
    expect(openStepSeed.repaired).toBe(true)
    expect(openStepSeed.parentEndSeq).toBe(3)
    expect(openStepSeed.inheritedEventCount).toBe(5)
    expect(openStepSeed.events).toHaveLength(5)
    openStepAdapter.dispose()
  })

  it('rejects missing, malformed, clamped, mismatched, and unverified repair fork boundaries without live re-reads', async () => {
    const ctx = new Context()
    const ordinaryEvents = makeOrdinaryClosedTurnEvents()
    const root = makeLiveAgent('sess-strict', ordinaryEvents)
    const unregistered: string[] = []
    const recorder = createRecordingProvider()
    const adapter = new DshAgentAdapter(ctx, root.agent, {
      provider: recorder.provider,
      onChildUnregistered: (id) => unregistered.push(id),
    })

    const cursor = adapter.captureForkCursor(makeSourceMember('coordinator', 'sess-strict'))
    expect(cursor.ok).toBe(true)
    if (!cursor.ok) return
    const validSnap = await adapter.prepareForkSnapshot(cursor.value)
    expect(validSnap.ok).toBe(true)
    if (!validSnap.ok) return

    const repairedSourceCtx = new Context()
    const repairedSourceRoot = makeLiveAgent('sess-strict-repair', makeInterruptedToolEvents())
    const repairedSourceAdapter = new DshAgentAdapter(repairedSourceCtx, repairedSourceRoot.agent, {
      provider: createRecordingProvider().provider,
    })
    const repCursor = repairedSourceAdapter.captureForkCursor(
      makeSourceMember('coordinator', 'sess-strict-repair'),
    )
    expect(repCursor.ok).toBe(true)
    if (!repCursor.ok) return
    const realRepairedSnap = await repairedSourceAdapter.prepareForkSnapshot(repCursor.value)
    expect(realRepairedSnap.ok).toBe(true)
    if (!realRepairedSnap.ok) return
    repairedSourceAdapter.dispose()

    root.snapshotSpy.mockClear()

    const invalidCases: ReadonlyArray<{
      readonly label: string
      readonly snapshot?: PreparedForkSnapshot
    }> = [
      { label: 'missing-snapshot' },
      {
        label: 'empty-payload',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 0,
          inheritedEventCount: 0,
          repaired: false,
          sourceState: 'active',
          payload: [],
        },
      },
      {
        label: 'malformed-payload',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 6,
          inheritedEventCount: 6,
          repaired: false,
          sourceState: 'active',
          payload: [{ type: 'turn/start', seq: 'bad-seq', time: 1, data: {} }],
        },
      },
      {
        label: 'missing-inherited-count',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 6,
          repaired: false,
          sourceState: 'active',
          payload: ordinaryEvents,
        },
      },
      {
        label: 'mismatched-inherited-count',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 6,
          inheritedEventCount: 5,
          repaired: false,
          sourceState: 'active',
          payload: ordinaryEvents,
        },
      },
      {
        label: 'missing-repaired-flag',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 6,
          inheritedEventCount: 6,
          sourceState: 'active',
          payload: ordinaryEvents,
        },
      },
      {
        label: 'oversized-end-seq-no-clamp',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 99,
          inheritedEventCount: 6,
          repaired: false,
          sourceState: 'active',
          payload: ordinaryEvents,
        },
      },
      {
        label: 'negative-end-seq',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: -1,
          inheritedEventCount: 6,
          repaired: false,
          sourceState: 'active',
          payload: ordinaryEvents,
        },
      },
      {
        label: 'ordinary-with-shorter-end-seq',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 4,
          inheritedEventCount: 6,
          repaired: false,
          sourceState: 'active',
          payload: ordinaryEvents,
        },
      },
      {
        label: 'repaired-with-equal-end-seq',
        snapshot: {
          ...validSnap.value,
          repaired: true,
        },
      },
      {
        label: 'forged-repaired-on-ordinary-events',
        snapshot: {
          ...validSnap.value,
          endSeq: 3,
          repaired: true,
        },
      },
      {
        label: 'unverified-repaired-claim-copied-payload',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 5,
          inheritedEventCount: 9,
          repaired: true,
          sourceState: 'active',
          payload: realRepairedSnap.value.payload,
        },
      },
      {
        label: 'mismatched-source-session-id',
        snapshot: {
          ...validSnap.value,
          sourceSessionId: 'sess-other',
        },
      },
      {
        label: 'mismatched-source-name',
        snapshot: {
          ...validSnap.value,
          sourceName: 'other-worker',
        },
      },
      {
        label: 'trailing-open-event',
        snapshot: {
          sourceName: 'coordinator',
          sourceSessionId: 'sess-strict',
          endSeq: 3,
          inheritedEventCount: 3,
          repaired: false,
          sourceState: 'active',
          payload: ordinaryEvents.slice(0, 3),
        },
      },
    ]

    for (const testCase of invalidCases) {
      await expectForkBoundaryUnsupported(() =>
        adapter.createMember(
          makeForkMemberSpec(`child-${testCase.label}`, 'sess-strict', testCase.snapshot),
        ),
      )
    }

    expect(recorder.receivedInputs).toHaveLength(0)
    expect(root.snapshotSpy).not.toHaveBeenCalled()
    expect(unregistered).toHaveLength(invalidCases.length)
    adapter.dispose()
  })

  it.each(['direct', 'cause-wrapped', 'message only'])(
    'maps an inherited-count mismatch from %s evidence to fork_boundary_unsupported',
    async (evidence) => {
      const root = makeLiveAgent('parent', makeOrdinaryClosedTurnEvents())
      const mismatch = Object.assign(new Error('request rejected'), {
        code: 'SESSION_FORK_INHERITED_COUNT_MISMATCH',
      })
      const recorder = createRecordingProvider(() => {
        if (evidence === 'message only') throw new Error('fork inherits 9 events but shares 5')
        if (evidence === 'cause-wrapped') throw new Error('storage rejected', { cause: mismatch })
        throw mismatch
      })
      const adapter = new DshAgentAdapter(new Context(), root.agent, {
        provider: recorder.provider,
      })
      onTestFinished(() => adapter.dispose())
      const cursor = adapter.captureForkCursor(makeSourceMember('coordinator', 'parent'))
      if (!cursor.ok) throw new Error(cursor.reason)
      const snapshot = await adapter.prepareForkSnapshot(cursor.value)
      if (!snapshot.ok) throw new Error(snapshot.reason)
      await expect(
        adapter.createMember(makeForkMemberSpec('child', 'parent', snapshot.value)),
      ).rejects.toMatchObject({
        code: 'fork_boundary_unsupported',
      })
      expect(recorder.receivedInputs).toHaveLength(1)
    },
  )

  it('maps SESSION_FORK_INHERITED_COUNT_MISMATCH (direct and cause-wrapped) to fork_boundary_unsupported while leaving unrelated errors intact', async () => {
    const ctx = new Context()
    const root = makeLiveAgent('sess-mismatch', makeOrdinaryClosedTurnEvents())
    let nextError: unknown = null
    const unregistered: string[] = []
    const recorder = createRecordingProvider(() => {
      if (nextError !== null) {
        const err = nextError
        nextError = null
        throw err
      }
    })
    const adapter = new DshAgentAdapter(ctx, root.agent, {
      provider: recorder.provider,
      onChildUnregistered: (id) => unregistered.push(id),
    })

    const cursor = adapter.captureForkCursor(makeSourceMember('coordinator', 'sess-mismatch'))
    expect(cursor.ok).toBe(true)
    if (!cursor.ok) return
    const snap = await adapter.prepareForkSnapshot(cursor.value)
    expect(snap.ok).toBe(true)
    if (!snap.ok) return

    nextError = Object.assign(
      new Error('session "child-1": fork inherits 9 events but shares 5 with its parent'),
      {
        code: 'SESSION_FORK_INHERITED_COUNT_MISMATCH',
        name: 'HarnessError',
      },
    )
    await expectForkBoundaryUnsupported(() =>
      adapter.createMember(makeForkMemberSpec('child-direct', 'sess-mismatch', snap.value)),
    )

    nextError = new Error('storage write rejected', {
      cause: Object.assign(
        new Error('session "child-2": fork inherits 9 events but shares 5 with its parent'),
        {
          code: 'SESSION_FORK_INHERITED_COUNT_MISMATCH',
          name: 'HarnessError',
        },
      ),
    })
    await expectForkBoundaryUnsupported(() =>
      adapter.createMember(makeForkMemberSpec('child-cause', 'sess-mismatch', snap.value)),
    )

    nextError = new Error('disk space exhausted')
    await expect(
      adapter.createMember(makeForkMemberSpec('child-unrelated', 'sess-mismatch', snap.value)),
    ).rejects.toThrow('disk space exhausted')

    expect(unregistered).toHaveLength(3)
    adapter.dispose()
  })

  describe.each([
    ['0.3', createDsh03RuntimeProvider],
    ['0.4', createDsh04RuntimeProvider],
  ] as const)('DSH %s persisted fork boundaries', (_line, createProvider) => {
    it.each(['a sequence gap', 'a missing recorded end'])(
      'rejects %s as source_unavailable and closes the read handle once',
      async (fault) => {
        const ctx = new Context()
        const events = makeOrdinaryClosedTurnEvents()
        if (fault === 'a sequence gap') events[2] = { ...events[2]!, seq: SessionSeq(3) }
        const close = vi.fn(async () => undefined)
        const open = vi.fn(async (id: string, _access: string) => ({
          header: { id },
          read: async () => ({ events }),
          close,
        }))
        ctx.provide('sessionPersistence', { open })
        const root = makeLiveAgent('root', [])
        const provider = createProvider()
        const create = vi.spyOn(provider, 'createMemberSession')
        const adapter = new DshAgentAdapter(ctx, root.agent, { provider })
        onTestFinished(() => adapter.dispose())
        const source = makeSourceMember('offline', 'worker', {
          role: 'worker',
          status: 'waiting',
          desired_state: 'waiting',
          dsh_last_turn_end: fault === 'a sequence gap' ? 5 : 9,
        })
        const cursor = adapter.captureForkCursor(source)
        if (!cursor.ok) throw new Error(cursor.reason)
        expect(await adapter.prepareForkSnapshot(cursor.value)).toMatchObject({
          ok: false,
          code: 'source_unavailable',
        })
        expect(open.mock.calls).toEqual([['worker', 'read']])
        expect(close).toHaveBeenCalledOnce()
        expect(create).not.toHaveBeenCalled()
      },
    )
  })

  it('forks unloaded waiting members through read-only persistence while keeping active sourceState and rejecting unloaded working or stopping members', async () => {
    const ctx = new Context()
    const root = makeLiveAgent('sess-root', makeOrdinaryClosedTurnEvents())
    const persistedEvents = makeOrdinaryClosedTurnEvents()
    const openCalls: Array<{ readonly id: string; readonly access: string }> = []
    let closeCalls = 0
    ctx.provide('agents', {
      get: (id: string) => (id === 'sess-root' ? root.agent : undefined),
    })
    ctx.provide('sessionPersistence', {
      open: async (id: string, access: string) => {
        openCalls.push({ id, access })
        return {
          header: { id },
          read: async () => ({ events: persistedEvents }),
          close: async () => {
            closeCalls += 1
          },
        }
      },
    })
    const recorder = createRecordingProvider()
    const adapter = new DshAgentAdapter(ctx, root.agent, { provider: recorder.provider })

    const unloadedWaiting = makeSourceMember('cold-w', 'sess-cold-waiting', {
      role: 'worker',
      status: 'waiting',
      desired_state: 'waiting',
      dsh_last_turn_end: 5,
    })
    const cursor = adapter.captureForkCursor(unloadedWaiting)
    expect(cursor).toEqual({
      ok: true,
      value: {
        sourceName: 'cold-w',
        sourceSessionId: 'sess-cold-waiting',
        exclusiveOffset: null,
        requiredTurnEnd: 5,
        sourceState: 'active',
      },
    })
    if (cursor.ok) {
      const snapshot = await adapter.prepareForkSnapshot(cursor.value)
      expect(snapshot.ok).toBe(true)
      if (snapshot.ok) {
        expect(snapshot.value.sourceState).toBe('active')
        expect(snapshot.value.inheritedEventCount).toBe(6)
        expect(snapshot.value.repaired).toBe(false)
      }
    }
    expect(openCalls).toEqual([{ id: 'sess-cold-waiting', access: 'read' }])
    expect(closeCalls).toBe(1)

    const laggingWaiting = makeSourceMember('lag-w', 'sess-cold-waiting', {
      role: 'worker',
      status: 'waiting',
      desired_state: 'waiting',
      dsh_last_turn_end: 9,
    })
    const lagCursor = adapter.captureForkCursor(laggingWaiting)
    expect(lagCursor.ok).toBe(true)
    if (lagCursor.ok) {
      expect(await adapter.prepareForkSnapshot(lagCursor.value)).toMatchObject({
        ok: false,
        code: 'source_unavailable',
      })
    }

    const unloadedWorking = makeSourceMember('work-w', 'sess-unloaded-working', {
      role: 'worker',
      status: 'working',
      desired_state: 'working',
    })
    expect(adapter.captureForkCursor(unloadedWorking)).toMatchObject({
      ok: false,
      code: 'source_unavailable',
    })

    const stoppingPause = makeSourceMember('pause-w', 'sess-stopping-pause', {
      role: 'worker',
      status: 'waiting',
      desired_state: 'waiting',
      manual_pause: {
        id: 'pause-req-1',
        session: 'sess-stopping-pause',
        turn: 1,
        state: 'stopping',
        brief: 'pause',
      },
    })
    expect(adapter.captureForkCursor(stoppingPause)).toMatchObject({
      ok: false,
      code: 'source_unavailable',
    })

    adapter.dispose()
  })
})

function makeMutableSession(
  id: string,
  initialEvents: readonly SessionEvent[] = [],
  meta: {
    readonly isSeeded?: boolean
    readonly origin?: 'subagent'
    readonly delegationDepth?: number
  } = {},
): Session {
  const events: SessionEvent[] = [...initialEvents]
  const header = buildSessionHeader(id as SessionId, {
    cwd: '/ws',
    isSeeded: meta.isSeeded ?? false,
    ...(meta.origin !== undefined ? { origin: meta.origin } : {}),
    ...(meta.delegationDepth !== undefined ? { delegationDepth: meta.delegationDepth } : {}),
  })
  return {
    id: id as SessionId,
    header,
    get seq() {
      return SessionLogOffset(events.length)
    },
    snapshotEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(Number(from), Number(to)))
    },
    append(type: string, data: unknown) {
      events.push({
        type: type as SessionEvent['type'],
        seq: SessionSeq(events.length),
        time: 1_700_000_000_000 + events.length,
        data,
      } as unknown as SessionEvent)
    },
  } as unknown as Session
}

function readLastEventData(
  session: Session,
  eventType: string,
): Readonly<Record<string, unknown>> | undefined {
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (ev !== undefined && String(ev.type) === eventType) {
      return ev.data as unknown as Readonly<Record<string, unknown>>
    }
  }
  return undefined
}

function makeProviderAgent(
  id: string,
  ctx: Context,
  session: Session,
  options: {
    readonly initialQueue?: readonly string[]
    readonly throwOnClear?: Error
    readonly onClear?: () => void
  } = {},
) {
  const queue = [...(options.initialQueue ?? [])]
  let clearCalls = 0
  const agent = {
    id: id as SessionId,
    ctx,
    session,
    options: {},
    model: {
      current: () => ({ provider: 'mock', model: 'mock-fast' }),
      select: vi.fn(),
    },
    inbox: {
      get nextTurn() {
        return [...queue]
      },
      nextStep: [],
      clear: () => {
        clearCalls += 1
        options.onClear?.()
        if (options.throwOnClear !== undefined) throw options.throwOnClear
        queue.length = 0
      },
    },
  } as unknown as Agent
  return {
    agent,
    queue,
    get clearCalls() {
      return clearCalls
    },
  }
}

describe('DSH provider shared fork hygiene and Verifier preset enforcement', () => {
  it('clears forked child inbox during setup without touching source, cold-start, or resumed inboxes, and rejects invalid seeds before creation', async () => {
    const ctx = new Context()
    const provider = createDsh03RuntimeProvider()
    const timeline: string[] = []
    const parentSession = makeMutableSession('parent-inbox', makeOrdinaryClosedTurnEvents())
    const parent = makeProviderAgent('parent-inbox', ctx, parentSession, {
      initialQueue: ['PARENT_QUEUED_ITEM'],
    })

    const createdHandles = new Map<
      string,
      ReturnType<typeof makeProviderAgent> & { disposed: boolean }
    >()
    let nextChildThrowOnClear: Error | undefined
    let createCalls = 0

    ctx.provide('agents', {
      create: async (opts: CreateAgentOptions) => {
        createCalls += 1
        const childSession = makeMutableSession(opts.sessionId, opts.seed ?? [], {
          isSeeded: Boolean(opts.meta?.isSeeded),
          origin: 'subagent',
        })
        const throwOnClear = nextChildThrowOnClear
        nextChildThrowOnClear = undefined
        const child = makeProviderAgent(opts.sessionId, ctx, childSession, {
          initialQueue: opts.meta?.isSeeded ? ['PARENT_QUEUED_ITEM'] : ['COLD_QUEUED_ITEM'],
          ...(throwOnClear !== undefined ? { throwOnClear } : {}),
          onClear: () => timeline.push(`clear:${opts.sessionId}`),
        })
        const tracked = Object.assign(child, { disposed: false })
        createdHandles.set(opts.sessionId, tracked)
        timeline.push(`setup-start:${opts.sessionId}`)
        await opts.setup?.(child.agent.ctx, child.agent)
        timeline.push(`setup-end:${opts.sessionId}`)
        timeline.push(`agent-created:${opts.sessionId}`)
        return {
          agent: child.agent,
          dispose: async () => {
            tracked.disposed = true
          },
        }
      },
      resume: async (opts: ResumeAgentOptions) => {
        const resumedSession = makeMutableSession(opts.resumeSessionId)
        const resumed = makeProviderAgent(opts.resumeSessionId, ctx, resumedSession, {
          initialQueue: ['RESUMED_QUEUED_ITEM'],
          onClear: () => timeline.push(`clear:${opts.resumeSessionId}`),
        })
        const tracked = Object.assign(resumed, { disposed: false })
        createdHandles.set(opts.resumeSessionId, tracked)
        await opts.setup?.(resumed.agent.ctx, resumed.agent)
        return {
          agent: resumed.agent,
          dispose: async () => {
            tracked.disposed = true
          },
        }
      },
    })

    const ordinaryEvents = makeOrdinaryClosedTurnEvents()
    await provider.createMemberSession({
      ctx,
      rootAgent: parent.agent,
      parentAgent: parent.agent,
      childId: 'child-fork' as SessionId,
      dshSubagentName: 'child-fork',
      spec: makeForkMemberSpec('child-fork', 'parent-inbox'),
      seed: {
        sourceName: 'coordinator',
        sourceSessionId: 'parent-inbox',
        events: ordinaryEvents,
        inheritedEventCount: ordinaryEvents.length,
        parentEndSeq: ordinaryEvents.length,
        repaired: false,
      },
      initialTurnViaSubagent: false,
    })

    const forkedChild = createdHandles.get('child-fork')!
    expect(forkedChild.clearCalls).toBe(1)
    expect(forkedChild.queue).toEqual([])
    expect(parent.clearCalls).toBe(0)
    expect(parent.queue).toEqual(['PARENT_QUEUED_ITEM'])
    expect(timeline.indexOf('clear:child-fork')).toBeGreaterThan(
      timeline.indexOf('setup-start:child-fork'),
    )
    expect(timeline.indexOf('clear:child-fork')).toBeLessThan(
      timeline.indexOf('setup-end:child-fork'),
    )
    expect(timeline.indexOf('clear:child-fork')).toBeLessThan(
      timeline.indexOf('agent-created:child-fork'),
    )

    await provider.createMemberSession({
      ctx,
      rootAgent: parent.agent,
      parentAgent: parent.agent,
      childId: 'child-cold' as SessionId,
      dshSubagentName: 'child-cold',
      spec: {
        ...makeForkMemberSpec('child-cold', 'parent-inbox'),
        forkFrom: null,
      },
      seed: null,
      initialTurnViaSubagent: false,
    })
    const coldChild = createdHandles.get('child-cold')!
    expect(coldChild.clearCalls).toBe(0)
    expect(coldChild.queue).toEqual(['COLD_QUEUED_ITEM'])

    await provider.resumeMemberSession({
      ctx,
      rootAgent: parent.agent,
      referenceParent: parent.agent,
      member: makeSourceMember('resumed-worker', 'sess-resumed', { role: 'worker' }),
      sessionId: 'sess-resumed' as SessionId,
    })
    const resumedChild = createdHandles.get('sess-resumed')!
    expect(resumedChild.clearCalls).toBe(0)
    expect(resumedChild.queue).toEqual(['RESUMED_QUEUED_ITEM'])

    nextChildThrowOnClear = new Error('inbox locked')
    await expectForkBoundaryUnsupported(() =>
      provider.createMemberSession({
        ctx,
        rootAgent: parent.agent,
        parentAgent: parent.agent,
        childId: 'child-clear-fail' as SessionId,
        dshSubagentName: 'child-clear-fail',
        spec: makeForkMemberSpec('child-clear-fail', 'parent-inbox'),
        seed: {
          sourceName: 'coordinator',
          sourceSessionId: 'parent-inbox',
          events: ordinaryEvents,
          inheritedEventCount: ordinaryEvents.length,
          parentEndSeq: ordinaryEvents.length,
          repaired: false,
        },
        initialTurnViaSubagent: false,
      }),
    )

    const createsBeforeInvalid = createCalls
    await expectForkBoundaryUnsupported(() =>
      provider.createMemberSession({
        ctx,
        rootAgent: parent.agent,
        parentAgent: parent.agent,
        childId: 'child-bad-seed' as SessionId,
        dshSubagentName: 'child-bad-seed',
        spec: makeForkMemberSpec('child-bad-seed', 'parent-inbox'),
        seed: {
          sourceName: 'coordinator',
          sourceSessionId: 'parent-inbox',
          events: ordinaryEvents,
          inheritedEventCount: ordinaryEvents.length,
          parentEndSeq: 3,
          repaired: true,
        },
        initialTurnViaSubagent: false,
      }),
    )
    expect(createCalls).toBe(createsBeforeInvalid)
  })

  it('never copies elevated permission/preset onto read-only Verifiers under DSH 0.4 preset derivation and pinInitialPermission', async () => {
    const ctx = new Context()
    const provider = createDsh03RuntimeProvider()
    let forceLeakedElevatedPreset: string | undefined

    const derivePreset = (session: Session): string => {
      if (forceLeakedElevatedPreset !== undefined && session.header.origin === 'subagent') {
        return forceLeakedElevatedPreset
      }
      const preset = readLastEventData(session, 'permission/preset')?.['preset']
      const sandbox = readLastEventData(session, 'sandbox/mode')?.['mode'] ?? 'workspace-write'
      const approval = readLastEventData(session, 'approval/policy')?.['policy'] ?? 'ask'
      if (preset === 'auto' && sandbox === 'danger-full-access' && approval === 'never') {
        return 'auto'
      }
      if (sandbox === 'read-only' && approval === 'ask') return 'read-only'
      if (sandbox === 'workspace-write' && approval === 'ask') return 'workspace-write'
      if (sandbox === 'danger-full-access' && approval === 'never') return 'danger-full-access'
      return 'custom'
    }

    const pinInitialPermission = (session: Session): void => {
      const preset = readLastEventData(session, 'permission/preset')?.['preset']
      if (preset === 'auto') {
        throw new Error('permission: cannot restore preset "auto" without its active integration')
      }
    }

    const resolveSandbox = (session: Session): string | undefined => {
      const mode = readLastEventData(session, 'sandbox/mode')?.['mode']
      return typeof mode === 'string' ? mode : undefined
    }

    ctx.provide('permissionPresets', { current: derivePreset })
    ctx.provide('sandboxPolicy', {
      defaultMode: 'workspace-write',
      overrideOf: resolveSandbox,
      resolve: (req?: { readonly session?: Session }) => ({
        mode:
          (req?.session !== undefined ? resolveSandbox(req.session) : undefined) ??
          'workspace-write',
      }),
    })
    ctx.provide('approval', {
      overrideOf: (session: Session) => {
        const policy = readLastEventData(session, 'approval/policy')?.['policy']
        return typeof policy === 'string' ? policy : undefined
      },
    })

    const children = new Map<string, { readonly agent: Agent; disposed: boolean }>()
    ctx.provide('agents', {
      create: async (opts: CreateAgentOptions) => {
        const childSession = makeMutableSession(opts.sessionId, opts.seed ?? [], {
          isSeeded: Boolean(opts.meta?.isSeeded),
          origin: 'subagent',
        })
        const child = makeProviderAgent(opts.sessionId, ctx, childSession)
        const tracked = { agent: child.agent, disposed: false }
        children.set(opts.sessionId, tracked)
        await opts.setup?.(child.agent.ctx, child.agent)
        pinInitialPermission(child.agent.session)
        return {
          agent: child.agent,
          dispose: async () => {
            tracked.disposed = true
          },
        }
      },
    })

    const makeElevatedParent = (id: string, preset: 'auto' | 'danger-full-access') => {
      const session = makeMutableSession(id, makeOrdinaryClosedTurnEvents())
      ;(session as unknown as { append(t: string, d: unknown): void }).append('sandbox/mode', {
        mode: 'danger-full-access',
        source: 'user',
      })
      ;(session as unknown as { append(t: string, d: unknown): void }).append('approval/policy', {
        policy: 'never',
        source: 'user',
      })
      ;(session as unknown as { append(t: string, d: unknown): void }).append('permission/preset', {
        preset,
      })
      return makeProviderAgent(id, ctx, session)
    }

    const dfaParent = makeElevatedParent('parent-dfa', 'danger-full-access')
    expect(derivePreset(dfaParent.agent.session)).toBe('danger-full-access')

    await provider.createMemberSession({
      ctx,
      rootAgent: dfaParent.agent,
      parentAgent: dfaParent.agent,
      childId: 'verifier-cold-from-dfa' as SessionId,
      dshSubagentName: 'verifier',
      spec: {
        ...makeForkMemberSpec('verifier', 'parent-dfa'),
        duty: 'verifier',
        publicRole: 'verifier',
        forkFrom: null,
      },
      seed: null,
      initialTurnViaSubagent: false,
    })
    const coldFromDfa = children.get('verifier-cold-from-dfa')!
    expect(readLastEventData(coldFromDfa.agent.session, 'sandbox/mode')).toEqual({
      mode: 'read-only',
      source: 'delegation',
    })
    expect(readLastEventData(coldFromDfa.agent.session, 'permission/preset')).toBeUndefined()
    expect(derivePreset(coldFromDfa.agent.session)).toBe('custom')

    const autoParent = makeElevatedParent('parent-auto', 'auto')
    expect(derivePreset(autoParent.agent.session)).toBe('auto')

    await provider.createMemberSession({
      ctx,
      rootAgent: autoParent.agent,
      parentAgent: autoParent.agent,
      childId: 'verifier-cold-from-auto' as SessionId,
      dshSubagentName: 'verifier-2',
      spec: {
        ...makeForkMemberSpec('verifier-2', 'parent-auto'),
        duty: 'verifier',
        publicRole: 'verifier',
        forkFrom: null,
      },
      seed: null,
      initialTurnViaSubagent: false,
    })
    const coldFromAuto = children.get('verifier-cold-from-auto')!
    expect(readLastEventData(coldFromAuto.agent.session, 'sandbox/mode')).toEqual({
      mode: 'read-only',
      source: 'delegation',
    })
    expect(readLastEventData(coldFromAuto.agent.session, 'permission/preset')).toBeUndefined()
    expect(derivePreset(coldFromAuto.agent.session)).toBe('custom')

    const seedWithAutoPreset: SessionEvent[] = [
      {
        type: 'permission/preset' as SessionEvent['type'],
        seq: SessionSeq(0),
        time: 1_700_000_000_000,
        data: { preset: 'auto' },
      } as unknown as SessionEvent,
      { type: 'turn/start', seq: SessionSeq(1), time: 1_700_000_000_001, data: { turn: 1 } },
      makeUserEvent(2, 'prior verifier check'),
      makeAssistantTextEvent(3, 1, 1, 'VERIFIER_HISTORY'),
      {
        type: 'turn/end',
        seq: SessionSeq(4),
        time: 1_700_000_000_004,
        data: { turn: 1, reason: { kind: 'completed' } },
      },
    ]

    await provider.createMemberSession({
      ctx,
      rootAgent: autoParent.agent,
      parentAgent: autoParent.agent,
      childId: 'verifier-fork-from-auto-seed' as SessionId,
      dshSubagentName: 'verifier-3',
      spec: {
        ...makeForkMemberSpec('verifier-3', 'parent-auto'),
        duty: 'verifier',
        publicRole: 'verifier',
      },
      seed: {
        sourceName: 'verifier-source',
        sourceSessionId: 'parent-auto',
        events: seedWithAutoPreset,
        inheritedEventCount: seedWithAutoPreset.length,
        parentEndSeq: seedWithAutoPreset.length,
        repaired: false,
      },
      initialTurnViaSubagent: false,
    })
    const forkFromAutoSeed = children.get('verifier-fork-from-auto-seed')!
    expect(readLastEventData(forkFromAutoSeed.agent.session, 'sandbox/mode')).toEqual({
      mode: 'read-only',
      source: 'delegation',
    })
    expect(readLastEventData(forkFromAutoSeed.agent.session, 'permission/preset')).toEqual({
      preset: 'read-only',
    })
    expect(derivePreset(forkFromAutoSeed.agent.session)).toBe('custom')

    await provider.createMemberSession({
      ctx,
      rootAgent: dfaParent.agent,
      parentAgent: dfaParent.agent,
      childId: 'worker-from-dfa' as SessionId,
      dshSubagentName: 'worker-1',
      spec: {
        ...makeForkMemberSpec('worker-1', 'parent-dfa'),
        forkFrom: null,
      },
      seed: null,
      initialTurnViaSubagent: false,
    })
    const workerFromDfa = children.get('worker-from-dfa')!
    expect(readLastEventData(workerFromDfa.agent.session, 'sandbox/mode')).toEqual({
      mode: 'danger-full-access',
      source: 'delegation',
    })
    expect(readLastEventData(workerFromDfa.agent.session, 'permission/preset')).toEqual({
      preset: 'danger-full-access',
    })

    forceLeakedElevatedPreset = 'danger-full-access'
    await expectForkBoundaryUnsupported(() =>
      provider.createMemberSession({
        ctx,
        rootAgent: dfaParent.agent,
        parentAgent: dfaParent.agent,
        childId: 'verifier-leaked-preset' as SessionId,
        dshSubagentName: 'verifier-leaked',
        spec: {
          ...makeForkMemberSpec('verifier-leaked', 'parent-dfa'),
          duty: 'verifier',
          publicRole: 'verifier',
          forkFrom: null,
        },
        seed: null,
        initialTurnViaSubagent: false,
      }),
    )
    expect(children.get('verifier-leaked-preset')?.disposed).toBe(true)
  })
})
