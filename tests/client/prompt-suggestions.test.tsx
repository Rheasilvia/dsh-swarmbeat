import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  parseSwarmOverviewView,
  type DecoratedBoardMessage,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
} from '@shared'
import {
  createPromptSuggestionDismissalStore,
  en,
  resolvePromptSuggestion,
  SwarmInputPlaceholder,
  SwarmPromptFillButton,
  zh,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

function makeSnapshot(overrides: Partial<SwarmProjectionSnapshot> = {}): SwarmProjectionSnapshot {
  const base = SWARM_SCENARIO_FIXTURES.default.snapshot
  return {
    ...base,
    swarmId: 'swarm-a2',
    head: 4,
    finished: false,
    latest_post: null,
    members: base.members.map((member) => {
      if (member.name === 'coordinator') {
        return { ...member, state: 'waiting' as const, paused: false }
      }
      if (member.name === 'api') {
        return { ...member, state: 'working' as const, paused: false }
      }
      return { ...member, state: 'waiting' as const, paused: false }
    }),
    ...overrides,
  }
}

function makeMessage(
  seq: number,
  agent: string,
  text: string,
  mentions: readonly string[] = [],
): DecoratedBoardMessage {
  return {
    seq,
    agent,
    text,
    time: `2026-12-18T10:00:${String(seq).padStart(2, '0')}.000Z`,
    channel: 'main',
    mentions,
  }
}

function makeOverview(overrides: Partial<SwarmOverviewView> = {}): SwarmOverviewView {
  return {
    ...SWARM_SCENARIO_FIXTURES.default.overview!,
    as_of_seq: 4,
    attention: [],
    ...overrides,
  }
}

function makeArtifact(overrides: Partial<StageArtifactView> = {}): StageArtifactView {
  return {
    id: 'art-1',
    dedupeKey: 'share:@webgl:dist/nebula.html',
    member: 'webgl',
    workspaceMode: 'share',
    target: 'dist/nebula.html',
    title: 'Particle Nebula',
    kind: 'html',
    revision: 1,
    seq: 5,
    updatedAt: '2026-12-18T10:05:00.000Z',
    workspaceReleased: false,
    ...overrides,
  }
}

function makeStage(
  artifacts: readonly StageArtifactView[],
  head = 5,
  swarmId = 'swarm-a2',
): StageSnapshot {
  return { swarmId, head, artifacts }
}

describe('A-02 zero-token parked priority overrides and overview suggestions', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('enforces 4-tier priority ordering (blocker > artifact > coordinator > fallback) in en and zh', () => {
    const enT = createClientTranslator('en')
    const zhT = createClientTranslator('zh')
    const snapshot = makeSnapshot({
      head: 7,
      prompt_suggestion: {
        text: 'Ask @api to benchmark endpoints',
        seq: 4,
        updatedAt: '2026-12-18T10:04:00.000Z',
      },
    })

    const overviewWithSuggestion = makeOverview({
      as_of_seq: 6,
      suggested_prompt: 'Ask @web to verify responsive layout',
      attention: [
        {
          id: 'att-decision',
          kind: 'decision',
          severity: 'high',
          short: { title: 'Choose OAuth provider', line: 'GitHub vs Google login' },
          refs: ['#7', '@api'],
        },
      ],
    })
    const stage = makeStage([makeArtifact({ seq: 6 })], 7)

    const tier1En = resolvePromptSuggestion(snapshot, null, {
      overview: overviewWithSuggestion,
      stage,
      t: enT,
    })
    expect(tier1En).toMatchObject({ origin: 'blocker', seq: 7 })
    expect(tier1En?.text).toContain('@api')
    expect(tier1En?.text).toContain('Choose OAuth provider')

    const tier1Zh = resolvePromptSuggestion(snapshot, null, {
      overview: overviewWithSuggestion,
      stage,
      t: zhT,
    })
    expect(tier1Zh).toMatchObject({ origin: 'blocker', seq: 7 })
    expect(tier1Zh?.text).toContain('@api')
    expect(tier1Zh?.text).toContain('Choose OAuth provider')
    expect(tier1Zh?.text).not.toBe(tier1En?.text)

    const noBlockerOverview = makeOverview({
      as_of_seq: 6,
      suggested_prompt: 'Ask @web to verify responsive layout',
      attention: [],
    })
    const tier2En = resolvePromptSuggestion(snapshot, null, {
      overview: noBlockerOverview,
      stage,
      t: enT,
    })
    expect(tier2En).toMatchObject({
      origin: 'artifact',
      seq: 6,
      artifactSignature: 'art-1:1:2026-12-18T10:05:00.000Z',
    })
    expect(tier2En?.text).toContain('@webgl')
    expect(tier2En?.text).toContain('Particle Nebula')

    const tier2Zh = resolvePromptSuggestion(snapshot, null, {
      overview: noBlockerOverview,
      stage,
      t: zhT,
    })
    expect(tier2Zh?.origin).toBe('artifact')
    expect(tier2Zh?.text).toContain('@webgl')
    expect(tier2Zh?.text).toContain('Particle Nebula')
    expect(tier2Zh?.text).not.toBe(tier2En?.text)

    const tier3Narrator = resolvePromptSuggestion(snapshot, null, {
      overview: noBlockerOverview,
      stage: makeStage([]),
      t: enT,
    })
    expect(tier3Narrator).toEqual({
      origin: 'coordinator',
      seq: 6,
      text: 'Ask @web to verify responsive layout',
    })

    const olderOverview = makeOverview({
      as_of_seq: 4,
      suggested_prompt: 'Stale narrator prompt',
    })
    const tier3Coord = resolvePromptSuggestion(snapshot, null, {
      overview: olderOverview,
      stage: makeStage([]),
      t: enT,
    })
    expect(tier3Coord).toEqual({
      origin: 'coordinator',
      seq: 4,
      text: 'Ask @api to benchmark endpoints',
    })

    const noPromptSnap = makeSnapshot({ head: 4, prompt_suggestion: null })
    const tier4En = resolvePromptSuggestion(noPromptSnap, null, { t: enT })
    expect(tier4En).toMatchObject({ origin: 'fallback', seq: 4 })
    expect(tier4En?.text).toContain('@api')

    const tier4Zh = resolvePromptSuggestion(noPromptSnap, null, { t: zhT })
    expect(tier4Zh).toMatchObject({ origin: 'fallback', seq: 4 })
    expect(tier4Zh?.text).toContain('@api')
    expect(tier4Zh?.text).not.toBe(tier4En?.text)
  })

  it('does not clobber parked Coordinator suggest_prompt on routine progress or older items', () => {
    const enT = createClientTranslator('en')
    const snapshot = makeSnapshot({
      head: 8,
      prompt_suggestion: {
        text: 'Confirm @api schema freeze',
        seq: 5,
        updatedAt: '2026-12-18T10:05:00.000Z',
      },
      latest_post: {
        seq: 8,
        agent: 'web',
        channel: 'main',
        time: '2026-12-18T10:08:00.000Z',
        preview: '[progress] Completed CSS refactor; no [blocked] issues left',
      },
    })

    const routineMessages: readonly DecoratedBoardMessage[] = [
      makeMessage(6, 'api', '@coordinator [progress] Running migration tests'),
      makeMessage(7, 'web', '@coordinator [checkpoint] Built dashboard cards'),
      makeMessage(8, 'web', '[progress] Completed CSS refactor; no [blocked] issues left'),
    ]

    const overviewWithNonBlockerAndOldBlocker = makeOverview({
      as_of_seq: 8,
      attention: [
        {
          id: 'att-old',
          kind: 'decision',
          severity: 'high',
          short: { title: 'Resolved early choice', line: 'At seq 4' },
          refs: ['#4', '@api'],
        },
        {
          id: 'att-low',
          kind: 'error',
          severity: 'low',
          short: { title: 'Minor lint note', line: 'Non-blocking' },
          refs: ['#7'],
        },
        {
          id: 'att-review',
          kind: 'review',
          severity: 'high',
          short: { title: 'Ready for review', line: 'Check diff' },
          refs: ['#8'],
        },
      ],
    })

    const olderArtifact = makeArtifact({
      id: 'art-old',
      seq: 5,
      updatedAt: '2026-12-18T10:04:00.000Z',
    })

    const resolved = resolvePromptSuggestion(snapshot, null, {
      messages: routineMessages,
      overview: overviewWithNonBlockerAndOldBlocker,
      stage: makeStage([olderArtifact], 8),
      t: enT,
    })

    expect(resolved).toEqual({
      origin: 'coordinator',
      seq: 5,
      text: 'Confirm @api schema freeze',
    })
  })

  it('triggers Tier 1 blocker from board messages, latest_post fallback, system errors, and paused workers', () => {
    const enT = createClientTranslator('en')
    const base = makeSnapshot({
      head: 6,
      prompt_suggestion: { text: 'Wait for @api', seq: 4 },
    })

    const tagged = resolvePromptSuggestion(base, null, {
      messages: [
        makeMessage(5, 'api', '@coordinator [blocked] Need production API key'),
        makeMessage(6, 'web', '[progress] Styling buttons'),
      ],
      t: enT,
    })
    expect(tagged).toMatchObject({ origin: 'blocker', seq: 5 })
    expect(tagged?.text).toContain('@api')
    expect(tagged?.text).toContain('Need production API key')

    const resolvedBlocker = resolvePromptSuggestion(base, null, {
      messages: [
        makeMessage(5, 'api', '@coordinator [blocked] Need production API key'),
        makeMessage(6, 'api', '@coordinator [done] Key found in env, tests passing'),
      ],
      t: enT,
    })
    expect(resolvedBlocker).toEqual({
      origin: 'coordinator',
      seq: 4,
      text: 'Wait for @api',
    })

    const latestPostFallback = resolvePromptSuggestion(
      makeSnapshot({
        head: 6,
        prompt_suggestion: { text: 'Wait for @api', seq: 4 },
        latest_post: {
          seq: 6,
          agent: 'system',
          channel: 'main',
          time: '2026-12-18T10:06:00.000Z',
          preview: '@coordinator [error] api failed its turn: socket timeout',
        },
      }),
      null,
      { t: enT },
    )
    expect(latestPostFallback).toMatchObject({ origin: 'blocker', seq: 6 })
    expect(latestPostFallback?.text).toContain('@api')

    const pausedMember = resolvePromptSuggestion(
      makeSnapshot({
        head: 6,
        prompt_suggestion: { text: 'Wait for @api', seq: 4 },
        members: base.members.map((m) =>
          m.name === 'api' ? { ...m, state: 'waiting' as const, paused: true } : m,
        ),
      }),
      null,
      { t: enT },
    )
    expect(pausedMember).toMatchObject({ origin: 'blocker', seq: 6 })
    expect(pausedMember?.text).toContain('@api')
  })

  it('activates Tier 2 on silent stage_artifact arrivals at unchanged board head via updatedAt', () => {
    const enT = createClientTranslator('en')
    const snapshot = makeSnapshot({
      head: 5,
      prompt_suggestion: {
        text: 'Inspect @webgl shader math',
        seq: 5,
        updatedAt: '2026-12-18T10:05:00.000Z',
      },
    })
    const silentArtifact = makeArtifact({
      id: 'art-silent',
      seq: 5,
      revision: 1,
      updatedAt: '2026-12-18T10:05:03.000Z',
      title: 'Orbital Telemetry SVG',
    })

    const resolved = resolvePromptSuggestion(snapshot, null, {
      stage: makeStage([silentArtifact], 5),
      t: enT,
    })
    expect(resolved).toMatchObject({
      origin: 'artifact',
      seq: 5,
      artifactSignature: 'art-silent:1:2026-12-18T10:05:03.000Z',
    })
    expect(resolved?.text).toContain('@webgl')
    expect(resolved?.text).toContain('Orbital Telemetry SVG')
  })

  it('resets Escape dismissal on higher-priority events, artifactSignature changes, and never overrides post-done', () => {
    const enT = createClientTranslator('en')
    const store = createPromptSuggestionDismissalStore()

    const fallbackSnap = makeSnapshot({ head: 4, prompt_suggestion: null })
    const fallbackResolved = resolvePromptSuggestion(fallbackSnap, store.getSession('s-1'), {
      t: enT,
    })!
    expect(fallbackResolved.origin).toBe('fallback')
    store.dismiss('s-1', fallbackSnap, fallbackResolved)
    expect(resolvePromptSuggestion(fallbackSnap, store.getSession('s-1'), { t: enT })).toBeNull()

    const artifactV1 = makeArtifact({
      id: 'art-live',
      revision: 1,
      seq: 4,
      updatedAt: '2026-12-18T10:04:10.000Z',
      title: 'Live Canvas',
    })
    const resolvedArtifactV1 = resolvePromptSuggestion(fallbackSnap, store.getSession('s-1'), {
      stage: makeStage([artifactV1], 4),
      t: enT,
    })!
    expect(resolvedArtifactV1.origin).toBe('artifact')

    store.dismiss('s-1', fallbackSnap, resolvedArtifactV1)
    expect(
      resolvePromptSuggestion(fallbackSnap, store.getSession('s-1'), {
        stage: makeStage([artifactV1], 4),
        t: enT,
      }),
    ).toBeNull()

    const artifactV2 = {
      ...artifactV1,
      revision: 2,
      updatedAt: '2026-12-18T10:04:20.000Z',
    }
    const resolvedArtifactV2 = resolvePromptSuggestion(fallbackSnap, store.getSession('s-1'), {
      stage: makeStage([artifactV2], 4),
      t: enT,
    })!
    expect(resolvedArtifactV2.origin).toBe('artifact')
    expect(resolvedArtifactV2.artifactSignature).toBe('art-live:2:2026-12-18T10:04:20.000Z')

    store.dismiss('s-1', fallbackSnap, resolvedArtifactV2)
    const blockerSnap = makeSnapshot({
      head: 5,
      latest_post: {
        seq: 5,
        agent: 'api',
        channel: 'main',
        time: '2026-12-18T10:05:00.000Z',
        preview: '[decision] Pick SQLite or Postgres',
      },
    })
    const blockerResolved = resolvePromptSuggestion(blockerSnap, store.getSession('s-1'), {
      stage: makeStage([artifactV2], 5),
      t: enT,
    })
    expect(blockerResolved).toMatchObject({ origin: 'blocker', seq: 5 })

    const finishedSnap = makeSnapshot({
      head: 9,
      finished: true,
      prompt_suggestion: { text: 'Run release smoke check', seq: 9 },
    })
    expect(
      resolvePromptSuggestion(finishedSnap, store.getSession('s-1'), {
        messages: [makeMessage(9, 'api', '[blocked] ignored after finish')],
        stage: makeStage([artifactV2], 9),
        overview: makeOverview({ as_of_seq: 9, suggested_prompt: 'Ignored narrator after finish' }),
        t: enT,
      }),
    ).toEqual({
      origin: 'post-done',
      seq: 9,
      text: 'Run release smoke check',
    })
  })

  it('returns null for Tier 4 when no workers are working so coordinator-working renders', () => {
    const enT = createClientTranslator('en')
    const waitingWorkersSnap = makeSnapshot({
      head: 3,
      prompt_suggestion: null,
      members: makeSnapshot().members.map((m) =>
        m.role === 'coordinator'
          ? { ...m, state: 'working' as const }
          : { ...m, state: 'waiting' as const },
      ),
    })
    expect(resolvePromptSuggestion(waitingWorkersSnap, null, { t: enT })).toBeNull()

    render(
      <main>
        <SwarmInputPlaceholder snapshot={waitingWorkersSnap} t={enT} />
      </main>,
    )
    expect(screen.getByText('Message coordinator on next step…')).toBeInTheDocument()
  })

  it('integrates live BoardSyncStore across root composer slots and SwarmBoardTab via single SSE stream and passes axe', async () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())

    const enT = createClientTranslator('en')
    const activeSnapshot = makeSnapshot({
      swarmId: 'sess-live-a2',
      head: 4,
      finished: false,
      prompt_suggestion: {
        text: 'Ask @api about latency',
        seq: 4,
        updatedAt: '2026-12-18T10:04:00.000Z',
      },
    })

    let currentList: SessionListSnapshot = {
      projectionsBySession: {
        'sess-live-a2': { values: { agySwarm: activeSnapshot } },
      },
    }

    let sseController: ReadableStreamDefaultController<Uint8Array> | null = null
    const encoder = new TextEncoder()
    let openedStreamUrls: string[] = []
    let closedStreamCount = 0

    const initialOverview = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 4,
      updated_at: '2026-12-18T10:04:00.000Z',
      headline: 'Live swarm active',
      phase: { label: 'Build', index: 1, total: 2 },
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/events')) {
        openedStreamUrls.push(url)
        init?.signal?.addEventListener(
          'abort',
          () => {
            closedStreamCount += 1
          },
          { once: true },
        )
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            sseController = controller
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: [makeMessage(4, 'coordinator', '@api implement feature')],
            head: 4,
            tail_from_seq: 4,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(JSON.stringify(makeStage([], 4, 'sess-live-a2')), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: initialOverview, head: 4 }), {
        status: 200,
      })
    })

    const { registeredSlots, notifySessionList, disposeEffects } = applyClientPlugin({
      getSessionList: () => currentList,
    })

    try {
      const overlaySlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-prompt-suggestion-keybind',
      )!
      const leftSlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.left' &&
          entry.descriptor.id === 'swarmbeat-prompt-fill',
      )!
      const placeholderSlot = registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.placeholder',
      )!
      const sidebarSlot = registeredSlots.find(
        (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
      )!

      const setDraft = vi.fn()
      const submit = vi.fn()
      const useSessions = (selector: (list: SessionListSnapshot) => unknown) =>
        selector(currentList)
      const currentInput = {
        draft: '',
        attachmentIds: [] as readonly string[],
        phase: 'plain' as const,
      }
      const useInput = (selector: (input: typeof currentInput) => unknown) => selector(currentInput)

      const view = render(
        <main>
          <div data-composer-card="">
            <div data-composer-overlay="">
              {createElement(overlaySlot.component, {
                sessionId: 'sess-live-a2',
                useSessions,
                useInput,
                inputActions: { setDraft, submit },
                t: enT,
              })}
            </div>
            <div data-input-scroll="">
              <div id="composer-ph-a2" aria-hidden="true">
                {createElement(placeholderSlot.component, {
                  sessionId: 'sess-live-a2',
                  matched: { active: true },
                  useSessions,
                  t: enT,
                })}
              </div>
              <textarea data-composer-input="" aria-labelledby="composer-ph-a2" />
            </div>
            {createElement(leftSlot.component, {
              sessionId: 'sess-live-a2',
              useSessions,
              useInput,
              inputActions: { setDraft, submit },
              t: enT,
            })}
          </div>
          {createElement(sidebarSlot.component, {
            sessionId: 'sess-live-a2',
            useTabInfo: () => ({
              tab: {
                navigation: { address: 'dsh-resource://agy-swarm/session/sess-live-a2' },
                actions: { openResource: vi.fn() },
              },
            }),
            t: enT,
          })}
        </main>,
      )

      const textbox = screen.getByRole('textbox')
      const placeholderHost = document.getElementById('composer-ph-a2')!
      await waitFor(() => {
        expect(
          within(placeholderHost).getByText('Ask @api about latency').closest('[data-origin]'),
        ).toHaveAttribute('data-origin', 'coordinator')
      })
      await waitFor(() => {
        expect(openedStreamUrls).toEqual(['/api/agy-swarm/events?swarmIds=sess-live-a2'])
      })

      const emitSse = (type: string, payload: unknown) => {
        act(() => {
          const envelope = JSON.stringify({ swarmId: 'sess-live-a2', data: payload })
          sseController?.enqueue(encoder.encode(`event: ${type}\ndata: ${envelope}\n\n`))
        })
      }

      emitSse(
        'stage',
        makeStage(
          [
            makeArtifact({
              id: 'art-sse',
              member: 'webgl',
              title: 'Shader Stage Preview',
              seq: 4,
              revision: 1,
              updatedAt: '2026-12-18T10:04:05.000Z',
            }),
          ],
          4,
          'sess-live-a2',
        ),
      )

      await waitFor(() => {
        expect(
          within(placeholderHost)
            .getByText(/Shader Stage Preview/)
            .closest('[data-origin]'),
        ).toHaveAttribute('data-origin', 'artifact')
      })
      expect(textbox).toHaveAccessibleName(/Shader Stage Preview.*Press Tab to fill suggestion/)

      act(() => {
        textbox.focus()
      })
      const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      act(() => {
        textbox.dispatchEvent(tabEvent)
      })
      expect(tabEvent.defaultPrevented).toBe(true)
      expect(setDraft).toHaveBeenLastCalledWith(expect.stringContaining('Shader Stage Preview'))

      const escEvent = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      act(() => {
        textbox.dispatchEvent(escEvent)
      })
      expect(escEvent.defaultPrevented).toBe(true)
      await waitFor(() => {
        expect(within(placeholderHost).queryByText(/Shader Stage Preview/)).toBeNull()
        expect(screen.queryByRole('button', { name: /Fill suggestion:/ })).toBeNull()
      })

      emitSse(
        'stage',
        makeStage(
          [
            makeArtifact({
              id: 'art-sse',
              member: 'webgl',
              title: 'Shader Stage Preview',
              seq: 4,
              revision: 2,
              updatedAt: '2026-12-18T10:04:15.000Z',
            }),
          ],
          4,
          'sess-live-a2',
        ),
      )
      await waitFor(() => {
        expect(
          within(placeholderHost)
            .getByText(/Shader Stage Preview/)
            .closest('[data-origin]'),
        ).toHaveAttribute('data-origin', 'artifact')
      })

      emitSse(
        'message',
        makeMessage(5, 'api', '@coordinator [blocked] Need staging bucket credentials'),
      )

      await waitFor(() => {
        expect(
          within(placeholderHost)
            .getByText(/Need staging bucket credentials/)
            .closest('[data-origin]'),
        ).toHaveAttribute('data-origin', 'blocker')
      })
      expect(textbox).toHaveAccessibleName(
        /Need staging bucket credentials.*Press Tab to fill suggestion/,
      )

      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: /Fill suggestion:/ }))
      expect(setDraft).toHaveBeenLastCalledWith(
        expect.stringContaining('Need staging bucket credentials'),
      )

      await expectNoA11yViolations(view.container)

      const placeholderEl = within(placeholderHost)
        .getByText(/Need staging bucket credentials/)
        .closest('[data-seq]')
      expect(placeholderEl).toHaveAttribute('data-seq', '5')

      currentList = {
        projectionsBySession: {
          'sess-live-a2': {
            values: {
              agySwarm: {
                ...activeSnapshot,
                head: 6,
                finished: true,
                prompt_suggestion: { text: 'Ship final summary', seq: 6 },
              },
            },
          },
        },
      }
      act(() => {
        notifySessionList()
      })
      expect(closedStreamCount).toBe(0)
    } finally {
      disposeEffects()
    }
  })

  it('registers placeholder slot for stopped-worker active swarm when BoardSyncStore loads overview suggested_prompt and handles action refs', async () => {
    const enT = createClientTranslator('en')
    const stoppedSnap = makeSnapshot({
      swarmId: 'sess-stopped-a2',
      head: 4,
      finished: false,
      prompt_suggestion: null,
      members: makeSnapshot().members.map((m) =>
        m.role === 'coordinator'
          ? m
          : { ...m, state: 'stopped' as const, status: 'stopped' as const },
      ),
    })

    const overviewWithActions = makeOverview({
      as_of_seq: 4,
      suggested_prompt: 'Ask @api to resume stopped slice',
      attention: [
        {
          id: 'att-action',
          kind: 'error',
          severity: 'med',
          short: { title: 'Worker hit transient error', line: 'Check run log' },
          refs: ['general'],
          actions: [
            { kind: 'board_post', label: 'Jump', seq: 4 },
            { kind: 'open_conv', label: 'Open', target: 'api' },
          ],
        },
      ],
    })
    const attentionResolved = resolvePromptSuggestion(
      makeSnapshot({ head: 4, prompt_suggestion: { text: 'Existing', seq: 2 } }),
      null,
      { overview: overviewWithActions, t: enT },
    )
    expect(attentionResolved).toMatchObject({ origin: 'blocker', seq: 4 })
    expect(attentionResolved?.text).toContain('@api')
    expect(attentionResolved?.text).toContain('Worker hit transient error')

    const bareSystemFail = resolvePromptSuggestion(
      makeSnapshot({ head: 5, prompt_suggestion: { text: 'Existing', seq: 3 } }),
      null,
      {
        messages: [makeMessage(5, 'system', 'web failed its turn: out of memory')],
        t: enT,
      },
    )
    expect(bareSystemFail).toMatchObject({ origin: 'blocker', seq: 5 })
    expect(bareSystemFail?.text).toContain('@web')

    const currentList: SessionListSnapshot = {
      projectionsBySession: {
        'sess-stopped-a2': { values: { agySwarm: stoppedSnap } },
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(stoppedSnap), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: [makeMessage(4, 'coordinator', '@api paused')],
            head: 4,
            tail_from_seq: 4,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(JSON.stringify(makeStage([], 4, 'sess-stopped-a2')), { status: 200 })
      }
      return new Response(
        JSON.stringify({
          ok: true,
          view: makeOverview({
            as_of_seq: 4,
            attention: [],
            suggested_prompt: 'Ask @api to resume stopped slice',
          }),
          head: 4,
        }),
        { status: 200 },
      )
    })

    const { registeredSlots, disposeEffects } = applyClientPlugin({
      getSessionList: () => currentList,
    })

    const overlaySlot = registeredSlots.find(
      (entry) =>
        entry.descriptor.name === 'conversation.input.overlay' &&
        entry.descriptor.id === 'swarmbeat-prompt-suggestion-keybind',
    )
    expect(overlaySlot).toBeDefined()
    expect(
      registeredSlots.find((entry) => entry.descriptor.name === 'conversation.input.placeholder'),
    ).toBeUndefined()

    const useSessions = (selector: (list: SessionListSnapshot) => unknown) => selector(currentList)
    const inputState = {
      draft: '',
      attachmentIds: [] as readonly string[],
      phase: 'plain' as const,
    }
    const useInput = (selector: (input: typeof inputState) => unknown) => selector(inputState)
    const inputActions = { setDraft: vi.fn(), submit: vi.fn() }
    const overlayView = render(
      createElement(
        'main',
        null,
        createElement(
          'div',
          { 'data-composer-card': '' },
          createElement(
            'div',
            { 'data-composer-overlay': '' },
            createElement(overlaySlot!.component, {
              sessionId: 'sess-stopped-a2',
              useSessions,
              useInput,
              inputActions,
              t: enT,
            }),
          ),
          createElement(
            'div',
            { 'data-input-scroll': '' },
            createElement('textarea', { 'data-composer-input': '' }),
          ),
        ),
      ),
    )

    try {
      await waitFor(() => {
        expect(
          registeredSlots.find(
            (entry) => entry.descriptor.name === 'conversation.input.placeholder',
          ),
        ).toBeDefined()
      })
      const placeholderSlot = registeredSlots.find(
        (entry) => entry.descriptor.name === 'conversation.input.placeholder',
      )!
      const { container, unmount } = render(
        createElement(placeholderSlot.component, {
          sessionId: 'sess-stopped-a2',
          matched: { active: true },
          useSessions,
          t: enT,
        }),
      )
      try {
        await waitFor(() => {
          expect(
            within(container).getByText('Ask @api to resume stopped slice'),
          ).toBeInTheDocument()
        })
      } finally {
        unmount()
      }
    } finally {
      overlayView.unmount()
      disposeEffects()
    }
  })

  it('passes props cleanly to SwarmInputPlaceholder and SwarmPromptFillButton for blocker and artifact contexts', async () => {
    const enT = createClientTranslator('en')
    const snapshot = makeSnapshot({ head: 5, prompt_suggestion: null })
    const stage = makeStage([makeArtifact({ seq: 5, title: 'Audio Loop' })], 5)
    const { container } = render(
      <main>
        <SwarmInputPlaceholder snapshot={snapshot} stage={stage} t={enT} />
        <SwarmPromptFillButton
          snapshot={snapshot}
          stage={stage}
          canAccept
          onFill={vi.fn()}
          t={enT}
        />
      </main>,
    )

    const suggestionText = screen.getByText(/Audio Loop/)
    expect(suggestionText).toBeInTheDocument()
    expect(suggestionText.closest('[data-origin]')).toHaveAttribute('data-origin', 'artifact')
    expect(screen.getByRole('button', { name: /Fill suggestion:.*Audio Loop/ })).toBeInTheDocument()
    await expectNoA11yViolations(container)
  })

  it('prefers fresher narrator suggested_prompt over older coordinator suggest_prompt at equal seq', () => {
    const enT = createClientTranslator('en')
    const snapshot = makeSnapshot({
      head: 4,
      finished: false,
      prompt_suggestion: {
        text: 'Older coordinator wait prompt',
        seq: 4,
        updatedAt: '2026-12-18T10:00:05.000Z',
      },
    })
    const fresherOverview = makeOverview({
      as_of_seq: 4,
      updated_at: '2026-12-18T10:00:12.000Z',
      suggested_prompt: 'Review @designer architecture diagram in Stage',
    })
    expect(
      resolvePromptSuggestion(snapshot, null, {
        overview: fresherOverview,
        stage: makeStage([]),
        t: enT,
      }),
    ).toEqual({
      origin: 'coordinator',
      seq: 4,
      text: 'Review @designer architecture diagram in Stage',
    })

    const olderOverview = makeOverview({
      as_of_seq: 4,
      updated_at: '2026-12-18T10:00:01.000Z',
      suggested_prompt: 'Stale narrator prompt',
    })
    expect(
      resolvePromptSuggestion(snapshot, null, {
        overview: olderOverview,
        stage: makeStage([]),
        t: enT,
      }),
    ).toEqual({
      origin: 'coordinator',
      seq: 4,
      text: 'Older coordinator wait prompt',
    })
  })

  it('detects [stall], [quota], attention quota, and quota-paused members (including coordinator) even at unchanged head', () => {
    const enT = createClientTranslator('en')
    const base = makeSnapshot({
      head: 4,
      prompt_suggestion: { text: 'Wait for @api', seq: 4 },
    })

    const stallPost = resolvePromptSuggestion(
      makeSnapshot({ head: 5, prompt_suggestion: { text: 'Wait for @api', seq: 4 } }),
      null,
      {
        messages: [makeMessage(5, 'api', '@coordinator [stall] Missing fixture data')],
        t: enT,
      },
    )
    expect(stallPost).toMatchObject({ origin: 'blocker', seq: 5 })
    expect(stallPost?.text).toContain('@api')
    expect(stallPost?.text).toContain('Missing fixture data')

    const quotaPost = resolvePromptSuggestion(
      makeSnapshot({ head: 5, prompt_suggestion: { text: 'Wait for @api', seq: 4 } }),
      null,
      {
        messages: [makeMessage(5, 'api', '@coordinator [quota] Model limit hit')],
        t: enT,
      },
    )
    expect(quotaPost).toMatchObject({ origin: 'blocker', seq: 5 })
    expect(quotaPost?.text).toContain('@api')
    expect(quotaPost?.text).toContain('Model limit hit')

    const quotaAttention = resolvePromptSuggestion(base, null, {
      overview: makeOverview({
        as_of_seq: 5,
        attention: [
          {
            id: 'att-quota',
            kind: 'quota',
            severity: 'high',
            short: { title: 'Switch @api model', line: 'Quota exhausted' },
            refs: ['#5', '@api'],
          },
        ],
      }),
      t: enT,
    })
    expect(quotaAttention).toMatchObject({ origin: 'blocker', seq: 5 })
    expect(quotaAttention?.text).toContain('@api')

    const pausedWorkerSameHead = resolvePromptSuggestion(
      makeSnapshot({
        head: 4,
        prompt_suggestion: { text: 'Wait for @api', seq: 4 },
        members: base.members.map((m) =>
          m.name === 'api' ? { ...m, state: 'waiting' as const, paused: true } : m,
        ),
      }),
      null,
      { t: enT },
    )
    expect(pausedWorkerSameHead).toMatchObject({ origin: 'blocker', seq: 4 })
    expect(pausedWorkerSameHead?.text).toContain('@api')

    const pausedCoordinatorSameHead = resolvePromptSuggestion(
      makeSnapshot({
        head: 4,
        prompt_suggestion: { text: 'Wait for @api', seq: 4 },
        members: base.members.map((m) =>
          m.role === 'coordinator' ? { ...m, state: 'waiting' as const, paused: true } : m,
        ),
      }),
      null,
      { t: enT },
    )
    expect(pausedCoordinatorSameHead).toMatchObject({ origin: 'blocker', seq: 4 })
    expect(pausedCoordinatorSameHead?.text).toBe('Resolve blocker')

    const manualPausedMember = resolvePromptSuggestion(
      makeSnapshot({
        head: 4,
        prompt_suggestion: { text: 'Wait for explicit resume', seq: 4 },
        members: base.members.map((m) =>
          m.name === 'api'
            ? { ...m, state: 'waiting' as const, paused: true, pauseState: 'paused' as const }
            : m,
        ),
      }),
      null,
      { t: enT },
    )
    expect(manualPausedMember).toMatchObject({
      origin: 'coordinator',
      text: 'Wait for explicit resume',
    })
  })

  it('prevents Round-1 artifacts, blockers, and Narrator prompts from leaking into reopened Round 2 via round_start_seq or [reopened] fallback', () => {
    const enT = createClientTranslator('en')
    const round1Artifact = makeArtifact({
      id: 'art-round1',
      seq: 5,
      title: 'Round 1 Chart',
      updatedAt: '2026-12-18T10:05:00.000Z',
    })
    const round1Overview = makeOverview({
      as_of_seq: 7,
      updated_at: '2026-12-18T10:07:00.000Z',
      suggested_prompt: 'Round 1 narrator prompt',
      attention: [
        {
          id: 'att-r1',
          kind: 'decision',
          severity: 'high',
          short: { title: 'Round 1 unresolved', line: 'Old choice' },
          refs: ['#6', '@api'],
        },
      ],
    })
    const round1Messages: readonly DecoratedBoardMessage[] = [
      makeMessage(6, 'api', '@coordinator [blocked] Round 1 blocker'),
      makeMessage(7, 'coordinator', '[done] Round 1 finished'),
      makeMessage(8, 'system', '[reopened] Starting a new swarm round on this board.'),
    ]

    const reopenedWithField = makeSnapshot({
      head: 8,
      round_start_seq: 8,
      finished: false,
      prompt_suggestion: null,
    })
    const afterReopen = resolvePromptSuggestion(reopenedWithField, null, {
      messages: round1Messages,
      overview: round1Overview,
      stage: makeStage([round1Artifact], 8),
      t: enT,
    })
    expect(afterReopen?.origin).toBe('fallback')

    const reopenedFallbackScan = makeSnapshot({
      head: 8,
      finished: false,
      prompt_suggestion: null,
    })
    const afterReopenFallback = resolvePromptSuggestion(reopenedFallbackScan, null, {
      messages: round1Messages,
      overview: round1Overview,
      stage: makeStage([round1Artifact], 8),
      t: enT,
    })
    expect(afterReopenFallback?.origin).toBe('fallback')

    const round2Stage = makeArtifact({
      id: 'art-round2',
      seq: 9,
      title: 'Round 2 Mockup',
      updatedAt: '2026-12-18T10:09:00.000Z',
    })
    const round2ArtifactSuggestion = resolvePromptSuggestion(
      makeSnapshot({ head: 9, round_start_seq: 8, prompt_suggestion: null }),
      null,
      {
        messages: round1Messages,
        overview: round1Overview,
        stage: makeStage([round1Artifact, round2Stage], 9),
        t: enT,
      },
    )
    expect(round2ArtifactSuggestion).toMatchObject({ origin: 'artifact', seq: 9 })
    expect(round2ArtifactSuggestion?.text).toContain('Round 2 Mockup')

    const round2Blocker = resolvePromptSuggestion(
      makeSnapshot({ head: 10, round_start_seq: 8, prompt_suggestion: null }),
      null,
      {
        messages: [...round1Messages, makeMessage(10, 'api', '@coordinator [stall] Round 2 stall')],
        overview: round1Overview,
        stage: makeStage([round1Artifact, round2Stage], 10),
        t: enT,
      },
    )
    expect(round2Blocker).toMatchObject({ origin: 'blocker', seq: 10 })
    expect(round2Blocker?.text).toContain('Round 2 stall')
  })

  it('keeps dismissed or submitted suggestions suppressed across head bumps and compares derived origins locale-independently', () => {
    const enT = createClientTranslator('en')
    const zhT = createClientTranslator('zh')
    const store = createPromptSuggestionDismissalStore()

    const coordSnap = makeSnapshot({
      head: 4,
      prompt_suggestion: { text: 'Review @api results', seq: 4 },
    })
    const coordResolved = resolvePromptSuggestion(coordSnap, store.getSession('s-head'), {
      t: enT,
    })!
    store.dismiss('s-head', coordSnap, coordResolved)
    expect(
      resolvePromptSuggestion(
        makeSnapshot({
          head: 7,
          prompt_suggestion: { text: 'Review @api results', seq: 4 },
        }),
        store.getSession('s-head'),
        { t: enT },
      ),
    ).toBeNull()

    const blockerSnap = makeSnapshot({ head: 5, prompt_suggestion: null })
    const blockerMsgs = [makeMessage(5, 'api', '@coordinator [blocked] Need key')]
    const enBlocker = resolvePromptSuggestion(blockerSnap, store.getSession('s-loc'), {
      messages: blockerMsgs,
      t: enT,
    })!
    expect(enBlocker.origin).toBe('blocker')
    store.dismiss('s-loc', blockerSnap, enBlocker)
    expect(
      resolvePromptSuggestion(
        makeSnapshot({ head: 6, prompt_suggestion: null }),
        store.getSession('s-loc'),
        {
          messages: [...blockerMsgs, makeMessage(6, 'web', '[progress] Working')],
          t: zhT,
        },
      ),
    ).toBeNull()

    const artifactSnap = makeSnapshot({ head: 7, prompt_suggestion: null })
    const art = makeArtifact({ id: 'art-loc', seq: 7, title: 'Chart' })
    const enArtifact = resolvePromptSuggestion(artifactSnap, store.getSession('s-art'), {
      stage: makeStage([art], 7),
      t: enT,
    })!
    store.dismiss('s-art', artifactSnap, enArtifact)
    expect(
      resolvePromptSuggestion(
        makeSnapshot({ head: 8, prompt_suggestion: null }),
        store.getSession('s-art'),
        { stage: makeStage([art], 8), t: zhT },
      ),
    ).toBeNull()

    const fallbackSnap = makeSnapshot({ head: 4, prompt_suggestion: null })
    const enFallback = resolvePromptSuggestion(fallbackSnap, store.getSession('s-fb'), { t: enT })!
    expect(enFallback.origin).toBe('fallback')
    store.dismiss('s-fb', fallbackSnap, enFallback)
    expect(
      resolvePromptSuggestion(
        makeSnapshot({ head: 6, prompt_suggestion: null }),
        store.getSession('s-fb'),
        { t: zhT },
      ),
    ).toBeNull()
    const expandedFallback = resolvePromptSuggestion(
      makeSnapshot({
        head: 6,
        prompt_suggestion: null,
        members: makeSnapshot().members.map((m) =>
          m.name === 'web' ? { ...m, state: 'working' as const, paused: false } : m,
        ),
      }),
      store.getSession('s-fb'),
      { t: enT },
    )
    expect(expandedFallback?.origin).toBe('fallback')
    expect(expandedFallback?.text).toContain('@web')
    const reopenedFallback = resolvePromptSuggestion(
      makeSnapshot({ head: 7, round_start_seq: 7, prompt_suggestion: null }),
      store.getSession('s-fb'),
      { t: enT },
    )
    expect(reopenedFallback?.origin).toBe('fallback')

    const pausedSnap = makeSnapshot({
      head: 4,
      prompt_suggestion: null,
      members: makeSnapshot().members.map((m) =>
        m.name === 'api' ? { ...m, state: 'waiting' as const, paused: true } : m,
      ),
    })
    const enPaused = resolvePromptSuggestion(pausedSnap, store.getSession('s-paused'), { t: enT })!
    expect(enPaused.origin).toBe('blocker')
    store.dismiss('s-paused', pausedSnap, enPaused)
    expect(
      resolvePromptSuggestion(
        makeSnapshot({
          head: 6,
          prompt_suggestion: null,
          members: pausedSnap.members,
        }),
        store.getSession('s-paused'),
        { t: zhT },
      ),
    ).toBeNull()
    expect(
      resolvePromptSuggestion(
        makeSnapshot({
          head: 7,
          prompt_suggestion: null,
          members: pausedSnap.members,
        }),
        store.getSession('s-paused'),
        {
          messages: [makeMessage(7, 'api', '@coordinator [blocked] Need production key')],
          t: enT,
        },
      ),
    ).toMatchObject({ origin: 'blocker', seq: 7 })
  })
})
