import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmProjectionSnapshot } from '@shared'
import * as clientPlugin from '@client'

function makeSnapshot(overrides: Partial<SwarmProjectionSnapshot> = {}): SwarmProjectionSnapshot {
  return {
    swarmId: 'session-root-1',
    title: 'Rate limiter fix',
    head: 42,
    finished: false,
    counts: { members: 7, live: 6, waiting: 3, working: 2, killed: 1 },
    members: [
      {
        name: 'coordinator',
        role: 'coordinator',
        state: 'working',
        status: 'working',
        phase: 'running',
        paused: false,
        finished: false,
        parked_on: '—',
        read: 42,
        last_post: '#40 10:00',
        last_park_blocked_seq: 0,
        unread: 0,
        model: 'm',
        channels: ['main'],
        home_channel: 'main',
        workspace: null,
        fork_of: null,
        killed: false,
        conversation_id: null,
      },
      {
        name: 'narrator',
        role: 'narrator',
        state: 'waiting',
        status: 'waiting',
        phase: 'waiting',
        paused: false,
        finished: false,
        parked_on: '—',
        read: 42,
        last_post: '—',
        last_park_blocked_seq: 0,
        unread: 0,
        model: 'm',
        channels: ['main'],
        home_channel: 'main',
        workspace: null,
        fork_of: null,
        killed: false,
        conversation_id: null,
      },
      {
        name: 'old-worker',
        role: 'worker',
        state: 'stopped',
        status: 'stopped',
        phase: 'stopped',
        paused: false,
        finished: false,
        parked_on: '—',
        read: 18,
        last_post: '#18 09:00',
        last_park_blocked_seq: 0,
        unread: 0,
        model: 'm',
        channels: ['main'],
        home_channel: 'main',
        workspace: null,
        fork_of: null,
        killed: false,
        conversation_id: null,
      },
      {
        name: 'fix-worker',
        role: 'worker',
        state: 'working',
        status: 'working',
        phase: 'running',
        paused: false,
        finished: false,
        parked_on: '—',
        read: 42,
        last_post: '#42 10:05',
        last_park_blocked_seq: 0,
        unread: 0,
        model: 'm',
        channels: ['main'],
        home_channel: 'main',
        workspace: null,
        fork_of: null,
        killed: false,
        conversation_id: null,
      },
      {
        name: 'verifier',
        role: 'worker',
        duty: 'verifier',
        public_role: 'verifier',
        state: 'waiting',
        status: 'waiting',
        phase: 'waiting',
        paused: false,
        finished: false,
        parked_on: '—',
        read: 41,
        last_post: '#41 10:04',
        last_park_blocked_seq: 0,
        unread: 0,
        model: 'm',
        channels: ['main'],
        home_channel: 'main',
        workspace: null,
        fork_of: null,
        killed: false,
        conversation_id: null,
      },
      {
        name: 'paused-worker',
        role: 'worker',
        state: 'waiting',
        status: 'waiting',
        phase: 'paused',
        paused: true,
        pauseState: 'paused',
        finished: false,
        parked_on: '—',
        read: 30,
        last_post: '#30 09:30',
        last_park_blocked_seq: 0,
        unread: 0,
        model: 'm',
        channels: ['main'],
        home_channel: 'main',
        workspace: null,
        fork_of: null,
        killed: false,
        conversation_id: null,
      },
      {
        name: 'dead-worker',
        role: 'worker',
        state: 'killed',
        status: 'stopped',
        phase: 'killed',
        paused: false,
        finished: false,
        parked_on: '—',
        read: 5,
        last_post: '#5 08:00',
        last_park_blocked_seq: 0,
        unread: 0,
        model: 'm',
        channels: ['main'],
        home_channel: 'main',
        workspace: null,
        fork_of: null,
        killed: true,
        conversation_id: null,
      },
    ],
    channels: [],
    latest_post: null,
    monitor_mode: 'passive',
    monitor_threshold_ms: 1_200_000,
    ...overrides,
  }
}

function createTriggerClientContext(options: {
  readonly version: string
  readonly withDsh04Triggers: boolean
  readonly withClaimApi?: boolean
  readonly blankSessionIds?: ReadonlySet<string>
}) {
  const cleanups: Array<() => void> = []
  const registeredSources: Array<Record<string, unknown>> = []
  const registeredDecorations: Array<Record<string, unknown>> = []
  const setDraftCalls: unknown[] = []
  const notifyCalls: Array<{
    readonly sessionId: string
    readonly level: string
    readonly text: string
  }> = []
  const commandExecutedListeners: Array<
    (sessionId: string, name: string, result: unknown) => void
  > = []
  const inputOps: Array<Record<string, unknown>> = []
  const scopes = new Map<string, Record<string, unknown>>()
  let draftText = ''
  let draftRev = 0
  let caretEnd = 0
  let claimed = false
  const modules = {
    version: 'client',
    manifest: { rev: '1', release: { version: options.version }, modules: [], plugins: [] },
  }
  const getScope = (id: string): Record<string, unknown> => {
    const existing = scopes.get(id)
    if (existing !== undefined) return existing
    const scope: Record<string, unknown> = {
      get: (key: string) =>
        key === 'conversation'
          ? {
              input: {
                for: () => ({
                  state: {
                    getSnapshot: () => ({
                      draft: draftText,
                      draftRev,
                      phase: claimed ? 'claimed' : 'plain',
                    }),
                  },
                  caretSpan: () => ({ start: caretEnd, end: caretEnd }),
                  notify: (level: string, text: string) => {
                    notifyCalls.push({ sessionId: id, level, text })
                  },
                  setDraft: (draft: unknown) => {
                    setDraftCalls.push(draft)
                    if (typeof draft === 'string') {
                      draftText = draft
                      draftRev += 1
                      caretEnd = draft.length
                      claimed = false
                    }
                  },
                  ...(options.withClaimApi === true
                    ? {
                        beginCommand: (claim: unknown, span: unknown) => {
                          inputOps.push({ op: 'beginCommand', claim, span })
                          claimed = true
                          draftText = '/tell '
                          draftRev += 1
                          caretEnd = 1
                          return true
                        },
                        insertText: (text: string, span: unknown) => {
                          inputOps.push({ op: 'insertText', text, span })
                          draftText = `${draftText}${text}`
                          draftRev += 1
                          caretEnd += text.length
                          return true
                        },
                      }
                    : {}),
                }),
              },
            }
          : undefined,
    }
    scopes.set(id, scope)
    return scope
  }
  const services: Record<string, unknown> = {
    modules,
    ...(options.withDsh04Triggers
      ? {
          inputTriggers: {
            registerSource: (source: Record<string, unknown>) => {
              registeredSources.push(source)
              return () => undefined
            },
            ...(options.withClaimApi === true
              ? {
                  sessionOf: () => ({
                    resolveClaim: async (spelling: string) =>
                      spelling === '/tell'
                        ? { token: '/tell ', name: 'tell', kind: 'command' }
                        : null,
                  }),
                }
              : {}),
          },
          commandUi: {
            decorate: (decoration: Record<string, unknown>) => {
              registeredDecorations.push(decoration)
              return () => undefined
            },
          },
          sessions: {
            list: {
              getSnapshot: () => ({
                projectionsBySession: {},
                byId: Object.fromEntries(
                  [...(options.blankSessionIds ?? [])].map((id) => [id, { blank: true }]),
                ),
              }),
              subscribe: () => () => undefined,
            },
            scope: (id: string) => getScope(id),
          },
        }
      : {}),
  }

  const ctx = {
    modules,
    get: (key: string) => services[key],
    on: (event: string, listener: (...args: never[]) => void) => {
      if (event === 'command/executed') {
        const fn = listener as unknown as (sessionId: string, name: string, result: unknown) => void
        commandExecutedListeners.push(fn)
        return () => {
          const idx = commandExecutedListeners.indexOf(fn)
          if (idx >= 0) commandExecutedListeners.splice(idx, 1)
        }
      }
      return () => undefined
    },
    effect: (fn: () => (() => void) | void) => {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
    locale: {
      register: () => () => undefined,
      bind: () => (key: string) => key,
    },
    slots: {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: () => () => undefined,
    },
    inject: (deps: readonly string[], fn: (scope: ClientContext) => void) => {
      if (deps.every((dep) => services[dep] !== undefined)) {
        fn(ctx as unknown as ClientContext)
      }
      return () => undefined
    },
  } as unknown as ClientContext

  return {
    ctx,
    registeredSources,
    registeredDecorations,
    setDraftCalls,
    notifyCalls,
    emitCommandExecuted: (sessionId: string, name: string, result: unknown) => {
      for (const listener of [...commandExecutedListeners]) listener(sessionId, name, result)
    },
    inputOps,
    readDraftState: () => ({ draftText, draftRev, caretEnd, claimed }),
    dispose: () => {
      for (const fn of cleanups.splice(0).reverse()) fn()
    },
  }
}

describe('client @ SwarmBeat trigger group and /tell worker picker', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('registers top-pinned @ group with active-first sorting, plain-text pick, and dedicated /tell popup', async () => {
    let currentSnapshot: SwarmProjectionSnapshot | null = makeSnapshot()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('swarmId=session-root-1') && currentSnapshot !== null) {
        return new Response(JSON.stringify(currentSnapshot), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
    })

    const harness = createTriggerClientContext({
      version: '0.4.0-rc.2',
      withDsh04Triggers: true,
      withClaimApi: true,
    })
    clientPlugin.apply(harness.ctx)

    try {
      expect(harness.registeredSources).toHaveLength(1)
      const source = harness.registeredSources[0]!
      expect(source['trigger']).toBe('@')
      expect(source['order']).toBe(-10)

      const onLexiconChange = vi.fn()
      const unsubLexicon = (
        source['subscribeLexicon'] as (
          session: { readonly sessionId: string },
          fn: () => void,
        ) => () => void
      )({ sessionId: 'session-root-1' }, onLexiconChange)

      await vi.waitFor(() => {
        expect(onLexiconChange).toHaveBeenCalled()
      })

      const items = await (
        source['candidates'] as (
          session: { readonly sessionId: string },
          req: { readonly query: string; readonly signal: AbortSignal },
        ) => Promise<
          ReadonlyArray<{
            readonly name: string
            readonly section?: string
            readonly description?: string
          }>
        >
      )({ sessionId: 'session-root-1' }, { query: '', signal: new AbortController().signal })
      expect(items.map((item) => item.name)).toEqual([
        'fix-worker',
        'paused-worker',
        'verifier',
        'old-worker',
      ])
      expect(items[0]?.section).toBe('trigger.groupTitle')
      expect(items[0]?.description).toBe('role.worker · state.working · #42')

      const filtered = await (
        source['candidates'] as (
          session: { readonly sessionId: string },
          req: { readonly query: string; readonly signal: AbortSignal },
        ) => Promise<ReadonlyArray<{ readonly name: string }>>
      )({ sessionId: 'session-root-1' }, { query: 'ver', signal: new AbortController().signal })
      expect(filtered.map((item) => item.name)).toEqual(['verifier'])

      const quotedIgnored = await (
        source['candidates'] as (
          session: { readonly sessionId: string },
          req: { readonly query: string; readonly quoted?: boolean; readonly signal: AbortSignal },
        ) => Promise<readonly unknown[]>
      )(
        { sessionId: 'session-root-1' },
        { query: 'fix', quoted: true, signal: new AbortController().signal },
      )
      expect(quotedIgnored).toEqual([])

      const plainNoSwarm = await (
        source['candidates'] as (
          session: { readonly sessionId: string },
          req: { readonly query: string; readonly signal: AbortSignal },
        ) => Promise<readonly unknown[]>
      )({ sessionId: 'ordinary-session' }, { query: '', signal: new AbortController().signal })
      expect(plainNoSwarm).toEqual([])

      const picked = (
        source['onPick'] as (pick: {
          readonly candidate: { readonly name: string; readonly value?: string }
          readonly session: { readonly sessionId: string }
        }) => unknown
      )({
        candidate: { name: 'fix-worker', value: 'fix-worker' },
        session: { sessionId: 'session-root-1' },
      })
      expect(picked).toEqual({ text: '@fix-worker ' })

      const lexicon = (
        source['lexicon'] as (session: {
          readonly sessionId: string
        }) => readonly string[] | undefined
      )({ sessionId: 'session-root-1' })
      expect(lexicon).toEqual(['fix-worker', 'paused-worker', 'verifier', 'old-worker'])

      expect(harness.registeredDecorations).toHaveLength(1)
      const tellDec = harness.registeredDecorations[0]!
      expect(tellDec['name']).toBe('tell')
      const available = tellDec['available'] as (session: { readonly sessionId: string }) => boolean
      expect(available({ sessionId: 'ordinary-session' })).toBe(true)
      const ordinaryUi = tellDec['ui'] as {
        readonly kind: string
        readonly run?: (session: { readonly sessionId: string }) => void
      }
      expect(ordinaryUi.kind).toBe('action')
      ordinaryUi.run?.({ sessionId: 'ordinary-session' })
      expect(harness.notifyCalls).toEqual([
        { sessionId: 'ordinary-session', level: 'error', text: 'trigger.tellNoSwarm' },
      ])

      expect(available({ sessionId: 'session-root-1' })).toBe(true)
      const ui = tellDec['ui'] as {
        readonly kind: string
        readonly options: (
          session: { readonly sessionId: string },
          signal: AbortSignal,
        ) => Promise<ReadonlyArray<{ readonly id: string; readonly label: string }>>
        readonly onSelect: (
          option: { readonly id: string; readonly label: string },
          session: { readonly sessionId: string },
        ) => Promise<void> | void
      }
      expect(ui.kind).toBe('popupSelect')
      const tellOptions = await ui.options(
        { sessionId: 'session-root-1' },
        new AbortController().signal,
      )
      expect(tellOptions.map((opt) => opt.id)).toEqual(['fix-worker', 'verifier', 'old-worker'])

      await ui.onSelect({ id: 'fix-worker', label: 'fix-worker' }, { sessionId: 'session-root-1' })
      expect(harness.readDraftState()).toEqual({
        draftText: '/tell fix-worker ',
        draftRev: 3,
        caretEnd: 12,
        claimed: true,
      })
      expect(harness.inputOps).toEqual([
        {
          op: 'beginCommand',
          claim: { token: '/tell ', name: 'tell', kind: 'command' },
          span: { start: 0, end: 5, draftRev: 1 },
        },
        {
          op: 'insertText',
          text: 'fix-worker ',
          span: { start: 1, end: 1, draftRev: 2 },
        },
      ])

      currentSnapshot = makeSnapshot({ finished: true })
      unsubLexicon()
    } finally {
      harness.dispose()
    }
  })

  it('awaits cold snapshot for @ and /tell while loading and falls back to plain draft when claim API is absent', async () => {
    let resolveCold!: (res: Response) => void
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('swarmId=session-root-1')) {
        return new Promise<Response>((resolve) => {
          resolveCold = resolve
        })
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'not found' }), { status: 404 }))
    })

    const harness = createTriggerClientContext({
      version: '0.4.0-rc.2',
      withDsh04Triggers: true,
      withClaimApi: false,
      blankSessionIds: new Set(['blank-session']),
    })
    clientPlugin.apply(harness.ctx)
    try {
      const source = harness.registeredSources[0]!
      const tellDec = harness.registeredDecorations[0]!
      const available = tellDec['available'] as (session: { readonly sessionId: string }) => boolean
      expect(available({ sessionId: 'session-root-1' })).toBe(true)

      const pendingCandidates = (
        source['candidates'] as (
          session: { readonly sessionId: string },
          req: { readonly query: string; readonly signal: AbortSignal },
        ) => Promise<ReadonlyArray<{ readonly name: string }>>
      )({ sessionId: 'session-root-1' }, { query: 'fix', signal: new AbortController().signal })

      await vi.waitFor(() => {
        expect(resolveCold).toBeTypeOf('function')
      })
      resolveCold(
        new Response(JSON.stringify(makeSnapshot()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      const items = await pendingCandidates
      expect(items.map((item) => item.name)).toEqual(['fix-worker'])

      const ui = tellDec['ui'] as {
        readonly onSelect: (
          option: { readonly id: string; readonly label: string },
          session: { readonly sessionId: string },
        ) => Promise<void> | void
      }
      await ui.onSelect({ id: 'fix-worker', label: 'fix-worker' }, { sessionId: 'session-root-1' })
      expect(harness.setDraftCalls).toEqual(['/tell fix-worker '])

      const ordinaryItems = await (
        source['candidates'] as (
          session: { readonly sessionId: string },
          req: { readonly query: string; readonly signal: AbortSignal },
        ) => Promise<readonly unknown[]>
      )({ sessionId: 'ordinary-404' }, { query: '', signal: new AbortController().signal })
      expect(ordinaryItems).toEqual([])
      expect(available({ sessionId: 'ordinary-404' })).toBe(true)
      const ordinaryAction = tellDec['ui'] as {
        readonly kind: string
        readonly run?: (session: { readonly sessionId: string }) => void
      }
      expect(ordinaryAction.kind).toBe('action')
      ordinaryAction.run?.({ sessionId: 'ordinary-404' })

      expect(available({ sessionId: 'blank-session' })).toBe(true)
      const blankAction = tellDec['ui'] as {
        readonly kind: string
        readonly run?: (session: { readonly sessionId: string }) => void
      }
      expect(blankAction.kind).toBe('action')
      blankAction.run?.({ sessionId: 'blank-session' })

      harness.emitCommandExecuted('blank-session', 'tell', {
        kind: 'error',
        text: 'No active SwarmBeat swarm in this session. Run /swarmit first.',
      })
      harness.emitCommandExecuted('session-root-1', 'tell', {
        kind: 'error',
        text: 'Should not duplicate toast on non-blank session',
      })
      expect(harness.notifyCalls).toEqual([
        { sessionId: 'ordinary-404', level: 'error', text: 'trigger.tellNoSwarm' },
        { sessionId: 'blank-session', level: 'error', text: 'trigger.tellNoSwarm' },
        {
          sessionId: 'blank-session',
          level: 'error',
          text: 'No active SwarmBeat swarm in this session. Run /swarmit first.',
        },
      ])
    } finally {
      harness.dispose()
    }
  })

  it('degrades silently on DSH 0.3 when inputTriggers and commandUi are absent', () => {
    const harness = createTriggerClientContext({
      version: '0.3.0-rc.5',
      withDsh04Triggers: false,
    })
    expect(() => clientPlugin.apply(harness.ctx)).not.toThrow()
    expect(harness.registeredSources).toEqual([])
    expect(harness.registeredDecorations).toEqual([])
    harness.dispose()
  })
})
