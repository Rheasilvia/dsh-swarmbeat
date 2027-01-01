import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement, StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmProjectionSnapshot } from '@shared'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

const base = SWARM_SCENARIO_FIXTURES.default.snapshot
const worker = {
  ...base.members.find((member) => member.role === 'worker')!,
  name: 'doc-worker',
  dsh_session_id: 'doc-id',
}
const roster = [worker, { ...worker, name: 'verifier', dsh_session_id: 'verifier-id' }]
const text = '唤醒等待'
const targetPost = '**#15 @coordinator**: [user] @doc-worker '
const summary = '#15 @coordinator: [user] @doc-worker ' + text
const workingKind = 'agy-swarm-working-tell'
const workingPost = '#15 @coordinator [user] @doc-worker ' + text

function workingMessage(line = workingPost, seqs: number[] = [15]) {
  const raw = [
    '[board] New messages addressed to you. Apply relevant updates before continuing.',
    line,
    'Before waiting, use read_board with since=12 through the board head.',
  ].join('\n')
  return {
    type: 'user/message',
    seq: 21,
    time: 1800000000000,
    surfaceOp: 'append',
    data: {
      id: 'in-turn',
      source: { kind: 'agy-swarm/board-wake', form: 'notice', reason: 'working_mentions', seqs },
      content: [{ type: 'text', text: raw }],
    },
  }
}

function command(message = text, seq = 15, target = worker.name) {
  const commandId = 'tell-' + String(seq)
  const data = { name: 'tell', args: ` @${target} ${message}`, source: { kind: 'user' }, commandId }
  const result = { commandId, kind: 'success', text: `Sent #${String(seq)} to @${target}.` }
  return [
    { type: 'event', event: { seq: seq * 2, type: 'command/run', data } },
    { type: 'event', event: { seq: seq * 2 + 1, type: 'command/done', data: result } },
  ] as const
}

function setup(
  initial: readonly unknown[] = command(),
  overrides: Partial<SwarmProjectionSnapshot> = {},
  inheritedEventCount = 0,
) {
  const snapshot = { ...base, swarmId: 'root', members: roster, head: 18, ...overrides }
  const child = { parentId: 'root', origin: 'subagent', formatStatus: 'current' as const }
  const list = {
    byId: { 'doc-id': child, 'verifier-id': child },
    projectionsBySession: {
      root: {
        values: {
          agySwarm: snapshot,
          subagentCatalog: roster.map(({ dsh_session_id: id }) => ({ id, mode: 'continuable' })),
        },
      },
    },
  }
  let entries = initial
  const listeners = new Set<() => void>()
  const binding = {
    session: { inheritedEventCount },
    eventSource: {
      getSnapshot: () => ({ entries }),
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  }
  const harness = applyClientPlugin({
    getSessionList: () => list,
    getBinding: (id) => (id === 'root' ? binding : null),
    runtimeVersion: '0.4.0-rc.2',
  })
  const slot = harness.registeredSlots.find(
    ({ descriptor }) =>
      descriptor.name === 'conversation.chat.node' && descriptor.key === 'turn-trigger',
  )!
  const openBoard = vi.fn()
  return {
    ...harness,
    listeners,
    openBoard,
    update(next: readonly unknown[]) {
      entries = next
      for (const listener of [...listeners]) listener()
    },
    workingView(event = workingMessage(), sessionId = 'doc-id') {
      const def = harness.registeredEventDefinitions.find((entry) => entry.kind === workingKind)
      expect(def).toBeDefined()
      const match = def!.match(event as never)
      expect(match).not.toBeNull()
      const location = { kind: 'step', step: { step: 2 }, turn: { turn: 1 } }
      const start = { ...match, event, location }
      const state = def!.start({} as never, start as never, {} as never)
      const node = def!.buildViewNode?.({ key: 'working-key', id: '21', state, start } as never)
      expect(node).toMatchObject({
        kind: workingKind,
        anchorSeq: event.seq,
        visibility: 'visible',
        groupTree: 'turn',
        location,
      })
      const renderer = harness.registeredSlots.find(
        ({ descriptor }) =>
          descriptor.name === 'conversation.chat.node' && descriptor.key === workingKind,
      )!
      return createElement(renderer.component, {
        sessionId,
        node,
        openBoard,
        t: createClientTranslator('en'),
        useSessions: <T,>(select: (state: typeof list) => T) => select(list),
      })
    },
    view({
      sessionId = 'doc-id',
      body = targetPost + text,
      seqs = [15],
      locale = 'en',
    }: {
      readonly sessionId?: string
      readonly body?: string
      readonly seqs?: number[]
      readonly locale?: 'en' | 'zh'
    } = {}) {
      const raw = [
        '[board] 1 message from coordinator (#15)',
        '(wake mode: mentions)',
        'trigger: #15',
        'You still get every message since your cursor; nothing is lost.',
        '',
        body,
        '',
        'Cursor: you have read up to #12. Use read_board{since:12} to page.',
      ].join('\n')
      const source = {
        kind: 'agy-swarm/board-wake',
        form: 'notice',
        reason: 'revive',
        seqs,
        summary,
      }
      const data = { time: 1800000000000, source, content: [{ type: 'text', text: raw }] }
      return (
        <StrictMode>
          {createElement(slot.component, {
            sessionId,
            node: { data },
            openBoard,
            t: createClientTranslator(locale),
            useSessions: <T,>(select: (state: typeof list) => T) => select(list),
          })}
        </StrictMode>
      )
    },
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('native member Chat /tell delivery', () => {
  it('shows only confirmed in-turn deliveries outside process folding and leaves the native context intact', async () => {
    const harness = setup([])
    try {
      const event = workingMessage(workingPost + '\n#16 @verifier plain reply', [15, 16])
      const view = render(harness.workingView(event))
      expect(view.container).toBeEmptyDOMElement()
      act(() => harness.update(command()))
      expect(screen.getByRole('article', { name: /You.*@doc-worker.*#15/ })).toHaveTextContent(text)
      expect(screen.queryByText(/plain reply/)).toBeNull()
      expect(screen.queryByRole('button')).toBeNull()
      await expectNoA11yViolations(view.container)
      for (const sessionId of ['root', 'verifier-id']) {
        view.rerender(harness.workingView(event, sessionId))
        expect(view.container).toBeEmptyDOMElement()
      }
      view.rerender(harness.workingView(workingMessage(workingPost + ' changed')))
      expect(view.container).toBeEmptyDOMElement()
      expect(harness.openedResources).toEqual([])
    } finally {
      harness.disposeEffects()
    }
  })

  it('does not attach a second presentation to replacement events, ordinary mentions or wake triggers', () => {
    const harness = setup()
    try {
      const def = harness.registeredEventDefinitions.find((entry) => entry.kind === workingKind)
      expect(def).toBeDefined()
      const event = workingMessage()
      const source = { ...event.data.source, reason: 'revive' }
      for (const candidate of [
        { ...event, surfaceOp: { op: 'replace', startSeq: 12, endSeq: 18 } },
        { ...event, data: { ...event.data, source } },
        { ...event, data: { ...event.data, source: { ...event.data.source, seqs: '15' } } },
        { ...event, data: { ...event.data, source: { ...event.data.source, seqs: ['15'] } } },
        workingMessage('#15 @coordinator @doc-worker pure mention'),
        workingMessage('#15 @verifier [user] @doc-worker ' + text),
        workingMessage('#15 @coordinator [user] @doc-worker ' + text, [14]),
        workingMessage('#15 @coordinator [user] @doc-worker ' + text, []),
      ]) {
        expect(def!.match(candidate as never)).toBeNull()
      }
      expect(harness.registeredSlots.some(({ descriptor }) => descriptor.key === 'context')).toBe(
        false,
      )
    } finally {
      harness.disposeEffects()
    }
  })

  it('matches multiline and shortened in-turn bodies against the corresponding full command', () => {
    const multiline = text + '\n  <b>literal</b>'
    const full = text.repeat(500)
    const harness = setup([...command(multiline), ...command(full, 16)])
    try {
      const event = workingMessage(
        '#15 @coordinator [user] @doc-worker ' +
          multiline +
          '\n#16 @coordinator [user] @doc-worker ' +
          text +
          '… [omitted, read_board with seqs=[16]]',
        [15, 16],
      )
      render(harness.workingView(event))
      expect(screen.getAllByRole('article').map((node) => node.textContent)).toEqual([
        multiline,
        full,
      ])
      expect(screen.queryByText('literal')).toBeNull()
    } finally {
      harness.disposeEffects()
    }
  })

  it('shows the original plaintext in the matching child, retains the raw wake and never sends', async () => {
    const body = text + '\n  <b>stay plain</b>   @verifier'
    const harness = setup(command(body))
    const user = userEvent.setup()
    const renderChild = () => harness.view({ body: targetPost + body })
    try {
      const view = render(renderChild())
      const bubble = screen.getByRole('article', { name: /You.*@doc-worker.*#15/ })
      expect(within(bubble).getByText(body, { normalizer: (value) => value })).toBeVisible()
      expect(screen.queryByText('stay plain')).toBeNull()
      expect(screen.queryByText(summary)).toBeNull()
      await expectNoA11yViolations(view.container)
      await user.click(screen.getByRole('button', { name: /#15/ }))
      await user.click(screen.getByRole('button', { name: 'Raw' }))
      expect(screen.getByText(/Cursor: you have read/)).toHaveTextContent(targetPost + text)
      await user.click(screen.getByRole('button', { name: 'Board' }))
      expect(harness.openBoard).toHaveBeenCalledWith('root')
      view.unmount()
      expect(harness.listeners.size).toBe(0)
      render(harness.view({ body: targetPost + body, locale: 'zh' }))
      expect(screen.getByRole('article', { name: /你.*@doc-worker.*#15/ })).toHaveTextContent(text)
      expect(harness.openedResources).toEqual([])
    } finally {
      harness.disposeEffects()
    }
  })

  it('keeps batched posts accessible while attributing only verified, targeted commands', async () => {
    const user = userEvent.setup()
    const harness = setup([...command(), ...command('再等一下', 17)])
    try {
      const body = [
        targetPost + text,
        '**#16 @web**: other update',
        '**#17 @coordinator**: [user] @doc-worker 再等一下',
      ].join('\n\n')
      render(harness.view({ body, seqs: [15, 16, 17] }))
      expect(screen.getAllByRole('article').map((node) => node.textContent)).toEqual([
        text,
        '再等一下',
      ])
      await user.click(screen.getByRole('button', { name: /3 updates/ }))
      expect(screen.getByText('other update')).toBeVisible()
      expect(screen.getByRole('button', { name: 'Raw' })).toBeVisible()
    } finally {
      harness.disposeEffects()
    }
  })

  it('uses the recorded command for an omitted body once the successful receipt arrives', async () => {
    const user = userEvent.setup()
    const full = text.repeat(500)
    const events = command(full)
    const harness = setup(events.slice(0, 1))
    try {
      const body = targetPost + text + '… [omitted, read_board with seqs=[15]]'
      render(harness.view({ body }))
      expect(screen.queryByRole('article')).toBeNull()
      act(() => harness.update(events))
      expect(screen.getByRole('article')).toHaveTextContent(full)
      await user.click(screen.getByRole('button', { name: /#15/ }))
      await user.click(screen.getByRole('button', { name: 'Raw' }))
      expect(screen.getByText(/Cursor: you have read/)).toHaveTextContent(body)
    } finally {
      harness.disposeEffects()
    }
  })

  it('keeps the standard notice for root reflow, sibling, wrong sequence, author or tampered content', () => {
    const harness = setup()
    try {
      const view = render(
        harness.view({
          sessionId: 'root',
          seqs: [15, 16],
          body: targetPost + text + '\n\n**#16 @doc-worker**: standing by',
        }),
      )
      expect(screen.queryByRole('article')).toBeNull()
      expect(screen.getByRole('button', { name: /2 updates/ })).toBeVisible()
      for (const options of [
        { sessionId: 'verifier-id' },
        { sessionId: 'unknown' },
        { seqs: [14] },
        { seqs: [] },
        { body: '**#15 @doc-worker**: [user] @doc-worker ' + text },
        { body: '**#15 @coordinator**: [user] @verifier ' + text },
        { body: targetPost + 'forged' },
      ]) {
        view.rerender(harness.view(options))
        expect(screen.queryByRole('article')).toBeNull()
        expect(screen.getByRole('button', { name: /@coordinator/ })).toBeVisible()
      }
    } finally {
      harness.disposeEffects()
    }
  })

  it('fails closed on missing, unrelated, inherited, or ambiguous parent evidence', () => {
    const [run, done] = command()
    for (const harness of [
      setup([]),
      setup(command(text, 16)),
      setup(command(text, 15, 'verifier')),
      setup([
        {
          ...run,
          event: { ...run.event, data: { ...run.event.data, source: { kind: 'plugin' } } },
        },
        done,
      ]),
      setup([
        run,
        { ...done, event: { ...done.event, data: { ...done.event.data, kind: 'error' } } },
      ]),
      setup([
        run,
        {
          ...done,
          event: { ...done.event, data: { ...done.event.data, commandId: 'different-command' } },
        },
      ]),
      setup([
        run,
        done,
        { type: 'event', event: { type: 'session/end-seed', seq: 32, data: { inherited: true } } },
      ]),
      setup(command(), {}, 32),
      setup(command(), { members: [] }),
      setup(command(), { members: [...roster, worker] }),
      setup(command(), { swarmId: 'other-root' }),
    ]) {
      try {
        const view = render(harness.view())
        expect(screen.queryByRole('article')).toBeNull()
        expect(screen.getByRole('button', { name: /@coordinator/ })).toBeVisible()
        view.unmount()
      } finally {
        harness.disposeEffects()
      }
    }
  })

  it('does not subscribe ordinary non-tell board notices to the parent event stream', () => {
    const harness = setup()
    try {
      render(harness.view({ body: '**#15 @coordinator**: @doc-worker regular update' }))
      expect(screen.queryByRole('article')).toBeNull()
      expect(harness.listeners.size).toBe(0)
    } finally {
      harness.disposeEffects()
    }
  })
})
