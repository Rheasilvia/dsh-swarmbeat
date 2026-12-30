import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StageArtifactView } from '@shared'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import {
  SwarmBoardTab,
  SwarmStagePipWindow,
  type StageCodeRendererInput,
  type StageCodeScrollNavigation,
  type StageDocumentRenderers,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin } from './helpers/client-slot-harness.ts'
import { createReactiveSessionList } from './helpers/reactive-sessions.ts'
import { selectBoardStageItem } from './helpers/stage-nav.ts'
import { createClientTranslator } from './helpers/translator.ts'

function makeArtifact(
  id: string,
  target: string,
  title: string,
  kind: StageArtifactView['kind'],
  seq = 1,
  revision = 1,
): StageArtifactView {
  return {
    id,
    dedupeKey: `inherit:${target}`,
    member: 'api',
    workspaceMode: 'inherit',
    target,
    title,
    kind,
    revision,
    seq,
    updatedAt: `2026-12-10T10:0${String(seq)}:00.000Z`,
    workspaceReleased: false,
  }
}

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

describe('Stage code viewer, renderCode seam, fallback, and Variant D1', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('delegates non-diff code, Markdown Source, and JSON raw fallback to renderCode, toggles Wrap without stacked bars, and degrades on null or onLoadFailure', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const tsArt = makeArtifact('art-ts', 'src/server.ts', 'Server Entry', 'code', 1)
    const mdArt = makeArtifact('art-md', 'docs/spec.md', 'Spec Doc', 'markdown', 2)
    const badJsonArt = makeArtifact('art-bad-json', 'data/broken.json', 'Broken JSON', 'data', 3)
    const plainJsonArt = makeArtifact('art-json', 'data/config.json', 'Plain JSON', 'data', 4)

    const tsCode = 'export const port = 3000\nexport function start() {\n  return port\n}'
    const mdCode = '# Title\n\nBody text'
    const badJsonCode = '{ invalid json'
    const validJsonCode = '{"port":3000,"host":"127.0.0.1"}'

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input)
      if (url.includes('artifactId=art-ts')) {
        return new Response(tsCode, { status: 200, headers: { 'Content-Type': 'text/plain' } })
      }
      if (url.includes('artifactId=art-md')) {
        return new Response(mdCode, { status: 200, headers: { 'Content-Type': 'text/markdown' } })
      }
      if (url.includes('artifactId=art-bad-json')) {
        return new Response(badJsonCode, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('artifactId=art-json')) {
        return new Response(validJsonCode, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(null, { status: 404 })
    })

    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const seenInputs: StageCodeRendererInput[] = []
    let latestOnLoadFailure: (() => void) | undefined
    const renderCode = vi.fn((input: StageCodeRendererInput) => {
      seenInputs.push(input)
      latestOnLoadFailure = input.onLoadFailure
      return (
        <section
          aria-label={`Hosted code ${input.path ?? ''}`}
          data-wrap={String(input.wrap === true)}
          data-partial={String(input.partial === true)}
        >
          {input.code}
        </section>
      )
    })
    const documentRenderers: StageDocumentRenderers = { renderCode }

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 4,
            artifacts: [tsArt, mdArt, badJsonArt, plainJsonArt],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
        documentRenderers={documentRenderers}
      />,
    )

    const jsonRegion = await screen.findByRole('region', { name: 'Hosted code data/config.json' })
    expect(jsonRegion).toHaveTextContent('"port": 3000')
    expect(jsonRegion).toHaveAttribute('data-wrap', 'false')
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()

    await selectBoardStageItem(user, 'art-bad-json')
    const badJsonRegion = await screen.findByRole('region', {
      name: 'Hosted code data/broken.json',
    })
    expect(badJsonRegion).toHaveTextContent(badJsonCode)
    expect(screen.getByText(/Structured preview unavailable/)).toBeInTheDocument()

    await selectBoardStageItem(user, 'art-md')
    await screen.findByRole('button', { name: 'Source' })
    await user.click(screen.getByRole('button', { name: 'Source' }))
    const mdSourceRegion = await screen.findByRole('region', {
      name: 'Hosted code docs/spec.md',
    })
    expect(mdSourceRegion).toHaveTextContent('# Title')
    const mdWrapBtn = screen.getByRole('button', { name: 'Wrap' })
    expect(mdWrapBtn).toHaveAttribute('aria-pressed', 'false')
    await user.click(mdWrapBtn)
    expect(mdWrapBtn).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('region', { name: 'Hosted code docs/spec.md' })).toHaveAttribute(
      'data-wrap',
      'true',
    )

    await selectBoardStageItem(user, 'art-ts')
    const tsRegion = await screen.findByRole('region', { name: 'Hosted code src/server.ts' })
    expect(tsRegion).toHaveTextContent('export const port = 3000')
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Previous hunk' })).toBeNull()

    const wrapBtn = screen.getByRole('button', { name: 'Wrap' })
    await user.click(wrapBtn)
    expect(screen.getByRole('region', { name: 'Hosted code src/server.ts' })).toHaveAttribute(
      'data-wrap',
      'false',
    )
    await user.click(wrapBtn)
    expect(screen.getByRole('region', { name: 'Hosted code src/server.ts' })).toHaveAttribute(
      'data-wrap',
      'true',
    )

    expect(typeof latestOnLoadFailure).toBe('function')
    act(() => {
      latestOnLoadFailure?.()
    })
    expect(screen.queryByRole('region', { name: 'Hosted code src/server.ts' })).toBeNull()
    const fallbackCode = screen.getByRole('region', { name: 'src/server.ts' })
    expect(fallbackCode).toHaveTextContent('export const port = 3000')
    expect(fallbackCode.querySelector('[data-line="3"]')).toHaveTextContent('return port')

    const fallbackCopyBtn = screen.getByRole('button', { name: 'Copy' })
    await user.click(fallbackCopyBtn)
    expect(writeText).toHaveBeenCalledWith(tsCode)

    cleanup()
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 4,
            artifacts: [tsArt],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
        documentRenderers={{ renderCode: () => null }}
      />,
    )
    const nullFallback = await screen.findByRole('region', { name: 'src/server.ts' })
    expect(within(nullFallback).getByText('export const port = 3000')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
  })

  it('renders Variant D1 single-file slim diff bar with hunk jump, truncation tilde prefix, and fallback diff tinting without multi-file toggle', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const diffArt = makeArtifact('art-diff', 'patches/fix.diff', 'Fix Patch', 'code', 1)
    const truncPatch = makeArtifact('art-patch', 'patches/large.patch', 'Large Patch', 'code', 2)

    const singleDiff = [
      'diff --git a/src/app.ts b/src/app.ts',
      'index 1111111..2222222 100644',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -10,3 +10,5 @@ export function boot() {',
      ' const ok = true',
      '-const oldPort = 8080',
      '+const port = 9090',
      '+const host = "127.0.0.1"',
      '@@ -40,2 +42,3 @@ export function stop() {',
      ' return true',
      '+export const done = true',
    ].join('\n')

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input)
      if (url.includes('artifactId=art-diff')) {
        return new Response(singleDiff, { status: 200 })
      }
      if (url.includes('artifactId=art-patch')) {
        return new Response(singleDiff, {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-524287/1048576' },
        })
      }
      return new Response(null, { status: 404 })
    })

    const revealLine = vi.fn()
    const restoreScroll = vi.fn()
    const nav: StageCodeScrollNavigation = { revealLine, restoreScroll }
    const renderCode = vi.fn((input: StageCodeRendererInput) => (
      <section
        ref={(el) => input.scrollportRef?.(el, nav)}
        aria-label={`Hosted diff ${input.path ?? ''}`}
        data-wrap={String(input.wrap === true)}
        data-partial={String(input.partial === true)}
      >
        {input.code}
      </section>
    ))

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 2,
            artifacts: [diffArt, truncPatch],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
        documentRenderers={{ renderCode }}
      />,
    )

    expect(
      await screen.findByRole('region', { name: 'Hosted diff patches/large.patch' }),
    ).toHaveAttribute('data-partial', 'true')
    expect(screen.getByText(/File is large/)).toBeInTheDocument()
    expect(screen.getByText('~+2')).toBeInTheDocument()
    expect(screen.getByText('-1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /files/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()

    await selectBoardStageItem(user, 'art-diff')
    expect(
      await screen.findByRole('region', { name: 'Hosted diff patches/fix.diff' }),
    ).toBeInTheDocument()
    expect(screen.getByText('+3')).toBeInTheDocument()
    expect(screen.getByText('-1')).toBeInTheDocument()
    expect(document.querySelector('[data-diff-ratio]')).not.toBeNull()
    const hunkBadge = screen.getByText('@@ L10 (1/2)')
    expect(hunkBadge).toHaveAttribute(
      'title',
      'src/app.ts · @@ -10,3 +10,5 @@ export function boot() {',
    )

    await user.click(screen.getByRole('button', { name: 'Next hunk' }))
    expect(screen.getByText('@@ L42 (2/2)')).toBeInTheDocument()
    expect(revealLine).toHaveBeenCalledWith(10)

    await user.click(screen.getByRole('button', { name: 'Previous hunk' }))
    expect(screen.getByText('@@ L10 (1/2)')).toBeInTheDocument()
    expect(revealLine).toHaveBeenLastCalledWith(5)

    const wrapBtn = screen.getByRole('button', { name: 'Wrap' })
    await user.click(wrapBtn)
    expect(screen.getByRole('region', { name: 'Hosted diff patches/fix.diff' })).toHaveAttribute(
      'data-wrap',
      'true',
    )

    cleanup()
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 1,
            artifacts: [diffArt],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )
    const fallbackDiff = await screen.findByRole('region', { name: 'patches/fix.diff' })
    expect(fallbackDiff.querySelector('[data-line="1"]')).toHaveAttribute('data-diff', 'meta')
    expect(fallbackDiff.querySelector('[data-line="5"]')).toHaveAttribute('data-diff', 'hunk')
    expect(fallbackDiff.querySelector('[data-line="7"]')).toHaveAttribute('data-diff', 'del')
    expect(fallbackDiff.querySelector('[data-line="8"]')).toHaveAttribute('data-diff', 'add')
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Next hunk' }))
    expect(fallbackDiff.querySelector('[data-line="10"]')).toHaveAttribute('data-revealed', 'true')
  })

  it('renders Variant D1 multi-file floating file-index popover, filters at 6+ files, adapts to compact PiP, and passes axe WCAG 2.2 AA', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const twoFileArt = makeArtifact('art-2f', 'patches/two.diff', 'Two File Patch', 'code', 1)
    const sixFileArt = makeArtifact('art-6f', 'patches/six.diff', 'Six File Patch', 'code', 2)

    const twoFileDiff = [
      'diff --git a/src/host/service.ts b/src/host/service.ts',
      '--- a/src/host/service.ts',
      '+++ b/src/host/service.ts',
      '@@ -1,2 +1,3 @@',
      ' export const a = 1',
      '+export const b = 2',
      'diff --git a/src/host/hooks.ts b/src/host/hooks.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/host/hooks.ts',
      '@@ -0,0 +1,2 @@',
      '+export const hook = true',
      '+export const ready = true',
    ].join('\n')

    const sixFileDiff = [
      'diff --git a/src/a/alpha.ts b/src/a/alpha.ts',
      '--- a/src/a/alpha.ts',
      '+++ b/src/a/alpha.ts',
      '@@ -1,1 +1,2 @@',
      ' const a = 1',
      '+const a2 = 2',
      'diff --git a/src/b/beta.ts b/src/b/beta.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/b/beta.ts',
      '@@ -0,0 +1,1 @@',
      '+export const beta = 1',
      'diff --git a/src/c/gamma.ts b/src/c/gamma.ts',
      'deleted file mode 100644',
      '--- a/src/c/gamma.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-export const gamma = 1',
      'diff --git a/src/d/delta.ts b/src/d/delta.ts',
      '--- a/src/d/delta.ts',
      '+++ b/src/d/delta.ts',
      '@@ -5,1 +5,2 @@',
      ' const d = 1',
      '+const d2 = 2',
      'diff --git a/src/e/epsilon.ts b/src/e/epsilon.ts',
      '--- a/src/e/epsilon.ts',
      '+++ b/src/e/epsilon.ts',
      '@@ -8,1 +8,2 @@',
      ' const e = 1',
      '+const e2 = 2',
      'diff --git a/src/f/zeta.ts b/src/f/zeta.ts',
      '--- a/src/f/zeta.ts',
      '+++ b/src/f/zeta.ts',
      '@@ -12,1 +12,2 @@',
      ' const z = 1',
      '+const z2 = 2',
    ].join('\n')

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input)
      if (url.includes('artifactId=art-2f')) return new Response(twoFileDiff, { status: 200 })
      if (url.includes('artifactId=art-6f')) return new Response(sixFileDiff, { status: 200 })
      return new Response(null, { status: 404 })
    })

    const revealLine = vi.fn()
    const nav: StageCodeScrollNavigation = { revealLine, restoreScroll: vi.fn() }
    const renderCode = vi.fn((input: StageCodeRendererInput) => (
      <section
        ref={(el) => input.scrollportRef?.(el, nav)}
        aria-label={`Hosted multi ${input.path ?? ''}`}
      >
        {input.code}
      </section>
    ))

    const rendered = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 2,
            artifacts: [twoFileArt, sixFileArt],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
        documentRenderers={{ renderCode }}
      />,
    )

    expect(
      await screen.findByRole('region', { name: 'Hosted multi patches/six.diff' }),
    ).toBeInTheDocument()
    const sixToggle = screen.getByRole('button', { name: /6 files/ })
    expect(sixToggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(sixToggle)
    expect(sixToggle).toHaveAttribute('aria-expanded', 'true')

    const popover = screen.getByRole('region', { name: 'Changed files' })
    const filterInput = within(popover).getByRole('searchbox', { name: 'Filter 6 files…' })
    expect(within(popover).getByText('src/a/')).toBeInTheDocument()
    expect(within(popover).getByText('alpha.ts')).toBeInTheDocument()
    expect(within(popover).getByText('A')).toBeInTheDocument()
    expect(within(popover).getByText('D')).toBeInTheDocument()
    await expectNoA11yViolations(rendered.container)

    await user.type(filterInput, 'gamma')
    expect(within(popover).getAllByRole('button')).toHaveLength(1)
    expect(within(popover).getByRole('button', { name: /gamma\.ts/ })).toBeInTheDocument()

    await user.clear(filterInput)
    await user.type(filterInput, 'no-such-file')
    expect(within(popover).getByText('No matching files')).toBeInTheDocument()

    await user.clear(filterInput)
    await user.click(within(popover).getByRole('button', { name: /gamma\.ts/ }))
    expect(revealLine).toHaveBeenCalledWith(13)
    expect(screen.queryByRole('region', { name: 'Changed files' })).toBeNull()
    expect(screen.getByText('gamma.ts · @@ L0 (3/6)')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /6 files/ }))
    expect(screen.getByRole('region', { name: 'Changed files' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: 'Changed files' })).toBeNull()

    await user.click(screen.getByRole('button', { name: /6 files/ }))
    expect(screen.getByRole('region', { name: 'Changed files' })).toBeInTheDocument()
    await user.click(screen.getByRole('heading', { name: base.snapshot.title, level: 2 }))
    expect(screen.queryByRole('region', { name: 'Changed files' })).toBeNull()

    await selectBoardStageItem(user, 'art-2f')
    expect(
      await screen.findByRole('region', { name: 'Hosted multi patches/two.diff' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /2 files/ }))
    const twoPopover = screen.getByRole('region', { name: 'Changed files' })
    expect(within(twoPopover).queryByRole('searchbox')).toBeNull()
    await user.click(within(twoPopover).getByRole('button', { name: /hooks\.ts/ }))
    expect(revealLine).toHaveBeenLastCalledWith(7)

    cleanup()
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setSwarmStageHost(base.snapshot.swarmId, 'pip')
    prefsStore.updateStageRuntime(base.snapshot.swarmId, (cur) => ({
      ...cur,
      open: true,
      minimized: false,
      userClosed: false,
      selectedArtifactId: 'art-6f',
    }))
    try {
      const pipRendered = render(
        <SwarmStagePipWindow
          syncState={createStaticBoardSyncState({
            snapshot: base.snapshot,
            messages: base.messages,
            stage: {
              swarmId: base.snapshot.swarmId,
              head: 2,
              artifacts: [sixFileArt],
            },
          })}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
          fetchImpl={fetchMock}
          documentRenderers={{ renderCode }}
        />,
      )
      expect(
        await screen.findByRole('region', { name: 'Hosted multi patches/six.diff' }),
      ).toBeInTheDocument()
      expect(document.querySelector('[data-diff-ratio]')).toBeNull()

      await user.click(screen.getByRole('button', { name: /6 files/ }))
      const pipPopover = screen.getByRole('region', { name: 'Changed files' })
      expect(pipPopover).toHaveAttribute('data-compact', 'true')
      expect(within(pipPopover).queryByText('src/a/')).toBeNull()
      expect(within(pipPopover).getByText('alpha.ts')).toBeInTheDocument()
      await expectNoA11yViolations(pipRendered.container)
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('region', { name: 'Changed files' })).toBeNull()

      await user.click(screen.getByRole('button', { name: 'Maximize PiP' }))
      expect(screen.getByRole('button', { name: 'Restore PiP size' })).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /6 files/ }))
      expect(screen.getByRole('region', { name: 'Changed files' })).toBeInTheDocument()
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('region', { name: 'Changed files' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Restore PiP size' })).toBeInTheDocument()
    } finally {
      prefsStore.dispose()
    }
  })

  it('bridges DSH 0.4 code.viewer factory reactively on Board Stage and Stage PiP while falling back cleanly on DSH 0.3 hosts', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const activeSnapshot = { ...base.snapshot, swarmId: 'swarm-code-bridge', finished: false }
    const codeArt = makeArtifact('art-bridge-ts', 'src/bridge.ts', 'Bridge Source', 'code', 1)

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input)
      if (url.includes('artifactId=art-bridge-ts')) {
        return new Response('export const bridged = true\n', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })
      }
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: base.messages,
            head: activeSnapshot.head,
            tail_from_seq: 0,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(
          JSON.stringify({
            swarmId: activeSnapshot.swarmId,
            head: activeSnapshot.head,
            artifacts: [codeArt],
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true, view: base.overview, head: 1 }), {
        status: 200,
      })
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchMock)

    const t = createClientTranslator('en')
    const sessions = createReactiveSessionList({
      projectionsBySession: {
        [activeSnapshot.swarmId]: { values: { agySwarm: activeSnapshot } },
      },
    })
    const harness = applyClientPlugin({
      runtimeVersion: '0.4.0-rc.1',
      getSessionList: sessions.getSnapshot,
      registeredFactories: [],
    })

    try {
      const sidebarSlot = harness.registeredSlots.find(
        (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
      )
      const pipSlot = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-stage-pip',
      )
      expect(sidebarSlot).toBeDefined()
      expect(pipSlot).toBeDefined()

      let capturedOnLoadFailure: (() => void) | undefined
      const renderRegistered = vi.fn((name: string, props: Record<string, unknown>) => {
        const code = typeof props['code'] === 'string' ? props['code'] : ''
        const path = typeof props['path'] === 'string' ? props['path'] : ''
        capturedOnLoadFailure = props['onLoadFailure'] as (() => void) | undefined
        return <section aria-label={`DSH factory ${name} ${path}`}>{code}</section>
      })
      const renderFactorySlot = harness.createRenderFactorySlot(renderRegistered)

      const sidebarView = render(
        createElement(sidebarSlot!.component, {
          sessionId: activeSnapshot.swarmId,
          useTabInfo: () => ({
            tab: {
              id: 'tab-1',
              navigation: { address: `dsh-resource://agy-swarm/session/${activeSnapshot.swarmId}` },
            },
          }),
          t,
          renderFactorySlot,
        }),
      )

      await user.click(await screen.findByRole('tab', { name: /Stage/ }))
      expect(await screen.findByRole('region', { name: 'src/bridge.ts' })).toHaveTextContent(
        'export const bridged = true',
      )
      expect(renderRegistered).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()

      act(() => {
        harness.setFactoryRegistered('code.viewer', true)
      })
      expect(
        await screen.findByRole('region', { name: 'DSH factory code.viewer src/bridge.ts' }),
      ).toHaveTextContent('export const bridged = true')
      const firstCall = renderRegistered.mock.calls[0]
      expect(firstCall?.[0]).toBe('code.viewer')
      expect(firstCall?.[1]).toMatchObject({
        code: 'export const bridged = true\n',
        path: 'src/bridge.ts',
        wrap: false,
        partial: false,
      })
      expect(typeof firstCall?.[1]?.['onLoadFailure']).toBe('function')
      expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()

      act(() => {
        harness.setFactoryRegistered('code.viewer', false)
      })
      expect(await screen.findByRole('region', { name: 'src/bridge.ts' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()

      act(() => {
        harness.setFactoryRegistered('code.viewer', true)
      })
      expect(
        await screen.findByRole('region', { name: 'DSH factory code.viewer src/bridge.ts' }),
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()

      act(() => {
        capturedOnLoadFailure?.()
      })
      expect(await screen.findByRole('region', { name: 'src/bridge.ts' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
      sidebarView.unmount()
    } finally {
      harness.disposeEffects()
    }

    localStorage.clear()
    const pipHarness = applyClientPlugin({
      runtimeVersion: '0.4.0-rc.1',
      getSessionList: sessions.getSnapshot,
      registeredFactories: ['code.viewer'],
    })
    try {
      const pipSlot = pipHarness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-stage-pip',
      )
      expect(pipSlot).toBeDefined()
      const pipFactory = pipHarness.createRenderFactorySlot((name, props) => {
        const code = typeof props['code'] === 'string' ? props['code'] : ''
        const path = typeof props['path'] === 'string' ? props['path'] : ''
        return <section aria-label={`PiP factory ${name} ${path}`}>{code}</section>
      })
      render(
        <div data-conversation-content="true">
          {createElement(pipSlot!.component, {
            sessionId: activeSnapshot.swarmId,
            useSessions: sessions.useSessions,
            t,
            renderFactorySlot: pipFactory,
          })}
        </div>,
      )
      expect(
        await screen.findByRole('region', { name: 'PiP factory code.viewer src/bridge.ts' }),
      ).toHaveTextContent('export const bridged = true')
    } finally {
      pipHarness.disposeEffects()
    }
  })

  it('handles hunkless files, hunk-body triple-sign lines, quoted Git paths, artifact switch reset, and defaultPrevented Escape', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const hunklessArt = makeArtifact('art-hunkless', 'patches/mixed.diff', 'Mixed Patch', 'code', 3)
    const trickyArt = makeArtifact('art-tricky', 'patches/tricky.diff', 'Tricky Patch', 'code', 2)
    const plainCodeArt = makeArtifact('art-plain', 'src/plain.ts', 'Plain File', 'code', 1)

    const mixedDiff = [
      'diff --git a/assets/logo.png b/assets/logo.png',
      'new file mode 100644',
      'Binary files /dev/null and b/assets/logo.png differ',
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,1 +1,2 @@',
      ' const x = 1',
      '+const y = 2',
      'diff --git a/docs/empty.md b/docs/empty.md',
      'new file mode 100644',
    ].join('\n')

    const trickyDiff = [
      'diff --git "a/dir/my file.ts" "b/dir/my file.ts"',
      'index 1111111..2222222 100644',
      '--- "a/dir/my file.ts"',
      '+++ "b/dir/my file.ts"',
      '@@ -1,3 +1,3 @@',
      ' keep',
      '--- note',
      '----',
      '+++ count',
      '+++i',
    ].join('\n')

    const plainCode = 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\n'

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input)
      if (url.includes('artifactId=art-hunkless')) return new Response(mixedDiff, { status: 200 })
      if (url.includes('artifactId=art-tricky')) return new Response(trickyDiff, { status: 200 })
      if (url.includes('artifactId=art-plain')) return new Response(plainCode, { status: 200 })
      return new Response(null, { status: 404 })
    })

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 3,
            artifacts: [plainCodeArt, trickyArt, hunklessArt],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const mixedRegion = await screen.findByRole('region', { name: 'patches/mixed.diff' })
    expect(mixedRegion).toBeInTheDocument()
    const initialBadge = screen.getByText('logo.png')
    expect(initialBadge).toHaveAttribute('title', 'assets/logo.png')

    await user.click(screen.getByRole('button', { name: 'Next hunk' }))
    const appBadge = screen.getByText('app.ts · @@ L1 (1/1)')
    expect(appBadge).toHaveAttribute('title', 'src/app.ts · @@ -1,1 +1,2 @@')
    expect(mixedRegion.querySelector('[data-line="7"]')).toHaveAttribute('data-revealed', 'true')

    await user.click(screen.getByRole('button', { name: /3 files/ }))
    const popover = screen.getByRole('region', { name: 'Changed files' })
    const preventedEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    preventedEscape.preventDefault()
    act(() => {
      window.dispatchEvent(preventedEscape)
    })
    expect(screen.getByRole('region', { name: 'Changed files' })).toBeInTheDocument()

    await user.click(within(popover).getByRole('button', { name: /empty\.md/ }))
    expect(screen.queryByRole('region', { name: 'Changed files' })).toBeNull()
    const emptyBadge = screen.getByText('empty.md')
    expect(emptyBadge).toHaveAttribute('title', 'docs/empty.md')

    await selectBoardStageItem(user, 'art-tricky')
    const trickyRegion = await screen.findByRole('region', { name: 'patches/tricky.diff' })
    expect(screen.queryByRole('button', { name: /files/i })).toBeNull()
    expect(screen.getByText('+2')).toBeInTheDocument()
    expect(screen.getByText('-2')).toBeInTheDocument()
    const trickyBadge = screen.getByText('@@ L1 (1/1)')
    expect(trickyBadge).toHaveAttribute('title', 'dir/my file.ts · @@ -1,3 +1,3 @@')
    expect(trickyRegion.querySelector('[data-line="7"]')).toHaveAttribute('data-diff', 'del')
    expect(trickyRegion.querySelector('[data-line="8"]')).toHaveAttribute('data-diff', 'del')
    expect(trickyRegion.querySelector('[data-line="9"]')).toHaveAttribute('data-diff', 'add')
    expect(trickyRegion.querySelector('[data-line="10"]')).toHaveAttribute('data-diff', 'add')
    expect(trickyRegion.querySelector('[data-revealed="true"]')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Next hunk' }))
    expect(trickyRegion.querySelector('[data-line="5"]')).toHaveAttribute('data-revealed', 'true')

    await selectBoardStageItem(user, 'art-plain')
    const plainRegion = await screen.findByRole('region', { name: 'src/plain.ts' })
    expect(plainRegion.querySelector('[data-revealed="true"]')).toBeNull()
  })
})
