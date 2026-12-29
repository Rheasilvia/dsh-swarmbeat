import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DecoratedBoardMessage, StageArtifactView, SwarmMemberView } from '@shared'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import {
  en,
  SwarmBoardTab,
  SwarmPromptFillButton,
  SwarmStagePipWindow,
  SwarmStatusBar,
  zh,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { findBoardStageItem, selectBoardStageItem } from './helpers/stage-nav.ts'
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

function readSrcFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8')
}

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

async function findStageIframe(title: string): Promise<HTMLIFrameElement> {
  const panel = screen.getByRole('region', { name: title })
  return (await within(panel).findByTitle(title)) as HTMLIFrameElement
}

function getArtifactButtons(container: HTMLElement): HTMLElement[] {
  return within(container)
    .getAllByRole('button')
    .filter((el) => el.dataset['artifactId'] !== undefined)
}

describe('stage viewers, sandbox CSP/caps, PiP layout/perf, and WCAG 2.2 AA hardening', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
    delete document.documentElement.dataset['theme']
    document.documentElement.classList.remove('dark', 'light')
  })

  it('finds only the target artifact among two containers with identical button names', () => {
    render(<button type="button" aria-label="map.png" data-artifact-id="a" />)
    const { container } = render(<button type="button" aria-label="map.png" data-artifact-id="b" />)
    expect(getArtifactButtons(container).map((item) => item.dataset['artifactId'])).toEqual(['b'])
  })

  it('injects strict HTML CSP after real head/doctype, fixes link attr replacement and data MIME spaces, inlines 1-hop transitive assets, and avoids re-fetch on object identity churn', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const htmlWithDoctypeOnly = makeArtifact(
      'art-dt',
      'pages/doctype.html',
      'Doctype Page',
      'html',
      1,
    )
    const htmlRich = makeArtifact('art-rich', 'pages/rich.html', 'Rich Page', 'html', 2)
    let richHtmlFetches = 0

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(urlStr, 'http://localhost')
      const artifactId = parsed.searchParams.get('artifactId')
      const asset = parsed.searchParams.get('asset')

      if (artifactId === 'art-dt' && asset === null) {
        return new Response('<!-- <head> --><!DOCTYPE html><body><main>No head</main></body>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      }
      if (artifactId === 'art-rich' && asset === null) {
        richHtmlFetches += 1
        return new Response(
          '<!-- <head> --><html><head><link rel="icon" href="icon"><link rel="stylesheet" href="styles/app.css"></head><body><script type="module" src="js/main.js"></script></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        )
      }
      if (artifactId === 'art-rich' && asset === 'icon') {
        return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
          status: 200,
          headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' },
        })
      }
      if (artifactId === 'art-rich' && asset === 'styles/app.css') {
        return new Response(
          'body{background:url("./bg.png")}@font-face{src:url("../fonts/f.woff2")}',
          {
            status: 200,
            headers: { 'Content-Type': 'text/css; charset=utf-8' },
          },
        )
      }
      if (artifactId === 'art-rich' && asset === 'styles/bg.png') {
        return new Response(Uint8Array.from([137, 80, 78, 71]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      }
      if (artifactId === 'art-rich' && asset === 'fonts/f.woff2') {
        return new Response(Uint8Array.from([119, 79, 70, 50]), {
          status: 200,
          headers: { 'Content-Type': 'font/woff2' },
        })
      }
      if (artifactId === 'art-rich' && asset === 'js/main.js') {
        return new Response("import { x } from './dep.js'; console.log(x);", {
          status: 200,
          headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
        })
      }
      if (artifactId === 'art-rich' && asset === 'js/dep.js') {
        return new Response("import { y } from './deep.js'; export const x = y;", {
          status: 200,
          headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
        })
      }
      if (artifactId === 'art-rich' && asset === 'js/deep.js') {
        return new Response('export const y = 1;', {
          status: 200,
          headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
        })
      }
      return new Response(null, { status: 404 })
    })

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 1, artifacts: [htmlWithDoctypeOnly] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const dtFrame = await findStageIframe('Doctype Page')
    const dtSrc = dtFrame.getAttribute('srcdoc') ?? ''
    const doctypeIdx = dtSrc.indexOf('<!DOCTYPE html>')
    const cspIdx = dtSrc.indexOf('http-equiv="Content-Security-Policy"')
    expect(doctypeIdx).toBeGreaterThan(-1)
    expect(cspIdx).toBeGreaterThan(doctypeIdx)
    expect(dtSrc).toContain("default-src 'none'")
    expect(dtSrc).toContain("connect-src 'none'")
    expect(dtSrc).toContain("form-action 'none'")
    expect(dtSrc).toContain("base-uri 'none'")
    expect(dtSrc).toContain('e.source!==parent')
    expect(dtSrc).toContain('204')
    expect(dtSrc).toContain('205')
    expect(dtSrc).toContain('304')
    expect(dtSrc).toContain('15000')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 2, artifacts: [htmlRich] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const richFrame = await findStageIframe('Rich Page')
    const richSrc = richFrame.getAttribute('srcdoc') ?? ''
    const commentEnd = richSrc.indexOf('-->')
    const realHeadIdx = richSrc.indexOf('<head>', commentEnd)
    expect(realHeadIdx).toBeGreaterThan(commentEnd)
    expect(richSrc.indexOf('http-equiv="Content-Security-Policy"')).toBeGreaterThan(realHeadIdx)
    expect(richSrc).toContain('<link rel="icon" href="data:image/svg+xml;charset=utf-8;base64,')
    expect(richSrc).not.toContain('data:image/svg+xml; charset=utf-8')
    expect(richSrc).toContain('url("data:image/png;base64,')
    expect(richSrc).toContain('url("data:font/woff2;base64,')
    expect(richSrc).toContain("from 'data:text/javascript;charset=utf-8;base64,")
    expect(fetchMock.mock.calls.some((call) => requestUrl(call[0]).includes('js%2Fdeep.js'))).toBe(
      false,
    )

    const callsBeforeClone = richHtmlFetches
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot },
          messages: [...base.messages],
          stage: { swarmId: base.snapshot.swarmId, head: 2, artifacts: [{ ...htmlRich }] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )
    await act(async () => {})
    expect(richHtmlFetches).toBe(callsBeforeClone)
  })

  async function mountAssetBridge(fetchAsset: () => Promise<Response>) {
    const base = SWARM_SCENARIO_FIXTURES.default
    const page = makeArtifact('budget', 'index.html', 'Request Budget', 'html')
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(requestUrl(input), 'http://localhost')
      return url.searchParams.has('asset')
        ? fetchAsset()
        : new Response('<html><body>ok</body></html>')
    }
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          ...base,
          stage: { swarmId: base.snapshot.swarmId, head: 1, artifacts: [page] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchImpl}
      />,
    )
    const iframe = await findStageIframe(page.title)
    const postMessage = vi.fn()
    Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: { postMessage } })
    return {
      request(id: number) {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: iframe.contentWindow,
            data: {
              type: 'swarm-stage-fetch',
              id,
              asset: `asset-${String(id)}.json`,
              method: 'GET',
            },
          }),
        )
      },
      expectStatus(id: number, status: number) {
        expect(postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'swarm-stage-fetch-result', id, status }),
          '*',
          expect.any(Array),
        )
      },
    }
  }

  it('accepts the sixth concurrent iframe fetch and rejects the seventh with 429', async () => {
    const pending = Promise.withResolvers<void>()
    const fetchAsset = vi.fn(async () => {
      await pending.promise
      return Response.json({})
    })
    const bridge = await mountAssetBridge(fetchAsset)
    for (let id = 1; id <= 7; id += 1) bridge.request(id)
    expect(fetchAsset).toHaveBeenCalledTimes(6)
    bridge.expectStatus(7, 429)
    await act(async () => {
      pending.resolve()
      await pending.promise
    })
    bridge.expectStatus(6, 200)
  })

  it('allows exactly 64 sequential iframe fetches and rejects the 65th with 429', async () => {
    const fetchAsset = vi.fn(async () => Response.json({}))
    const bridge = await mountAssetBridge(fetchAsset)
    for (let id = 1; id <= 65; id += 1) {
      await act(async () => bridge.request(id))
      bridge.expectStatus(id, id <= 64 ? 200 : 429)
    }
    expect(fetchAsset).toHaveBeenCalledTimes(64)
  })

  it('enforces swarm-stage-fetch concurrency, request budget, Content-Length and 4MB byte caps, and disables bridge on non-gltf 3D models', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const htmlArt = makeArtifact('art-cap', 'pages/cap.html', 'Cap Page', 'html', 1)
    const glbArt = makeArtifact('art-glb', 'models/a.glb', 'GLB Model', 'model3d', 2)
    const gltfArt = makeArtifact('art-gltf', 'models/a.gltf', 'GLTF Model', 'model3d', 3)

    const pendingResolvers: Array<() => void> = []
    let bridgeFetchCount = 0

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(urlStr, 'http://localhost')
      const artifactId = parsed.searchParams.get('artifactId')
      const asset = parsed.searchParams.get('asset')

      if (artifactId === 'art-cap' && asset === null) {
        return new Response('<html><head></head><body>ok</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })
      }
      if ((artifactId === 'art-glb' || artifactId === 'art-gltf') && asset === null) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      }
      if (asset?.startsWith('slow-')) {
        bridgeFetchCount += 1
        await new Promise<void>((resolvePromise) => {
          pendingResolvers.push(resolvePromise)
        })
        return new Response('{}', { status: 200 })
      }
      if (asset === 'header-big.bin') {
        return new Response('x', {
          status: 200,
          headers: { 'Content-Length': String(4 * 1024 * 1024 + 1) },
        })
      }
      if (asset === 'stream-big.bin') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(2 * 1024 * 1024))
            controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 10))
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      }
      if (asset?.startsWith('seq-')) {
        bridgeFetchCount += 1
        return new Response('ok', { status: 200 })
      }
      return new Response(null, { status: 404 })
    })

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 1, artifacts: [htmlArt] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const iframe = await findStageIframe('Cap Page')
    const replySpy = vi.fn()
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: replySpy },
    })

    await act(async () => {
      for (let i = 1; i <= 7; i += 1) {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: iframe.contentWindow,
            data: {
              type: 'swarm-stage-fetch',
              id: i,
              asset: `slow-${String(i)}.json`,
              method: 'GET',
            },
          }),
        )
      }
    })
    expect(bridgeFetchCount).toBe(6)
    expect(replySpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'swarm-stage-fetch-result', id: 7, status: 429 }),
      '*',
      expect.any(Array),
    )

    await act(async () => {
      while (pendingResolvers.length > 0) {
        pendingResolvers.shift()?.()
      }
    })

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { type: 'swarm-stage-fetch', id: 101, asset: 'header-big.bin', method: 'GET' },
        }),
      )
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { type: 'swarm-stage-fetch', id: 102, asset: 'stream-big.bin', method: 'GET' },
        }),
      )
    })
    await waitFor(() => {
      expect(replySpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'swarm-stage-fetch-result', id: 101, status: 413 }),
        '*',
        expect.any(Array),
      )
      expect(replySpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'swarm-stage-fetch-result', id: 102, status: 413 }),
        '*',
        expect.any(Array),
      )
    })

    for (let i = 1; i <= 60; i += 1) {
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: iframe.contentWindow,
            data: {
              type: 'swarm-stage-fetch',
              id: 200 + i,
              asset: `seq-${String(i)}.txt`,
              method: 'GET',
            },
          }),
        )
      })
    }
    expect(replySpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'swarm-stage-fetch-result', id: 260, status: 429 }),
      '*',
      expect.any(Array),
    )

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 2, artifacts: [glbArt] },
        })}
        initialTab="stage"
        t={createClientTranslator('zh')}
        fetchImpl={fetchMock}
      />,
    )
    const glbFrame = await findStageIframe('GLB Model')
    const glbSrc = glbFrame.getAttribute('srcdoc') ?? ''
    expect(glbSrc).toContain("connect-src 'none'")
    expect(glbSrc).toContain("form-action 'none'")
    expect(glbSrc).not.toContain('swarm-stage-fetch')
    expect(glbSrc).toContain('e.source!==parent')
    expect(glbSrc).toContain('12000')
    expect(glbSrc).toContain("K.addEventListener('change'")
    expect(glbSrc).toContain('document.hidden')
    expect(glbSrc).toContain('.dispose')
    expect(glbSrc).toContain(':focus-visible')
    expect(glbSrc).toContain('prefers-reduced-motion')
    expect(glbSrc).toContain('swarm-stage-escape')
    expect(glbSrc).toContain(zh['stage.3d.hint'])

    const glbReply = vi.fn()
    Object.defineProperty(glbFrame, 'contentWindow', {
      configurable: true,
      value: { postMessage: glbReply },
    })
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: glbFrame.contentWindow,
          data: { type: 'swarm-stage-fetch', id: 1, asset: 'side.bin', method: 'GET' },
        }),
      )
    })
    expect(glbReply).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'swarm-stage-fetch-result', id: 1, status: 403 }),
      '*',
      expect.any(Array),
    )

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 3, artifacts: [gltfArt] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )
    const gltfFrame = await findStageIframe('GLTF Model')
    expect(gltfFrame.getAttribute('srcdoc') ?? '').toContain('swarm-stage-fetch')
  })

  it('handles 3D/Mermaid offline Retry, distinct parse errors, host theme sync, proportional wheel zoom, and status roles', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const glbArt = makeArtifact('art-3d-err', 'models/bad.glb', 'Bad 3D', 'model3d', 1)
    const mmdArt = makeArtifact('art-mmd-err', 'diagrams/bad.mmd', 'Bad Mermaid', 'mermaid', 2)

    document.documentElement.dataset['theme'] = 'dark'

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const urlStr = requestUrl(input)
      if (urlStr.includes('artifactId=art-3d-err')) {
        return new Response(Uint8Array.from([1, 2, 3, 4]), { status: 200 })
      }
      if (urlStr.includes('artifactId=art-mmd-err')) {
        return new Response('graph TD\nA-->', { status: 200 })
      }
      return new Response(null, { status: 404 })
    })

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 2, artifacts: [glbArt, mmdArt] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const mmdFrame = await findStageIframe('Bad Mermaid')
    const mmdSrc = mmdFrame.getAttribute('srcdoc') ?? ''
    expect(mmdSrc).toContain("connect-src 'none'")
    expect(mmdSrc).toContain("form-action 'none'")
    expect(mmdSrc).toContain('e.source!==parent')
    expect(mmdSrc).toContain('12000')
    expect(mmdSrc).toContain('Math.exp')
    expect(mmdSrc).toContain('swarm-stage-escape')
    expect(mmdSrc).toContain("'dark'")

    const mmdPostSpy = vi.fn()
    Object.defineProperty(mmdFrame, 'contentWindow', {
      configurable: true,
      value: { postMessage: mmdPostSpy },
    })

    await act(async () => {
      document.documentElement.dataset['theme'] = 'light'
    })
    await waitFor(() => {
      expect(mmdPostSpy).toHaveBeenCalledWith(
        { type: 'swarm-stage-mermaid-theme', theme: 'light' },
        '*',
      )
    })

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: mmdFrame.contentWindow,
          data: { type: 'swarm-stage-mermaid-offline', reason: 'timeout' },
        }),
      )
    })
    const mmdPanel = screen.getByRole('region', { name: 'Bad Mermaid' })
    const mmdOfflineNotice = within(mmdPanel).getByRole('status')
    expect(mmdOfflineNotice).toHaveTextContent('Mermaid preview requires network access')
    expect(within(mmdOfflineNotice).getByRole('button', { name: 'Retry' })).toBeInTheDocument()

    await user.click(within(mmdOfflineNotice).getByRole('button', { name: 'Retry' }))
    const mmdFrameRetry = await findStageIframe('Bad Mermaid')
    const mmdRetryWin = { postMessage: vi.fn() }
    Object.defineProperty(mmdFrameRetry, 'contentWindow', {
      configurable: true,
      value: mmdRetryWin,
    })

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: mmdFrameRetry.contentWindow,
          data: { type: 'swarm-stage-mermaid-error', reason: 'Parse error' },
        }),
      )
    })
    const mmdErrorNotice = within(mmdPanel).getByRole('alert')
    expect(mmdErrorNotice).toHaveTextContent('Failed to render Mermaid diagram')
    expect(within(mmdErrorNotice).getByText(/graph TD/)).toBeInTheDocument()

    await selectBoardStageItem(user, 'art-3d-err')
    const threeFrame = await findStageIframe('Bad 3D')
    const threeWin = { postMessage: vi.fn() }
    Object.defineProperty(threeFrame, 'contentWindow', {
      configurable: true,
      value: threeWin,
    })
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: threeFrame.contentWindow,
          data: { type: 'swarm-stage-3d-offline', reason: 'timeout' },
        }),
      )
    })
    const threePanel = screen.getByRole('region', { name: 'Bad 3D' })
    const offline3d = within(threePanel).getByRole('status')
    expect(offline3d).toHaveTextContent('3D preview requires network access')
    await user.click(within(offline3d).getByRole('button', { name: 'Retry' }))

    const threeFrame2 = await findStageIframe('Bad 3D')
    const threeWin2 = { postMessage: vi.fn() }
    Object.defineProperty(threeFrame2, 'contentWindow', {
      configurable: true,
      value: threeWin2,
    })
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: threeFrame2.contentWindow,
          data: { type: 'swarm-stage-3d-error', reason: 'Invalid GLB' },
        }),
      )
    })
    const error3d = within(threePanel).getByRole('alert')
    expect(error3d).toHaveTextContent('Failed to parse 3D model.')
    expect(within(error3d).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(within(error3d).getByRole('link', { name: 'Download' })).toBeInTheDocument()

    const goneFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 410 }))
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 2,
            artifacts: [glbArt],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={goneFetch}
      />,
    )
    expect(
      await within(screen.getByRole('region', { name: 'Bad 3D' })).findByRole('status'),
    ).toHaveTextContent('Workspace released')
  })

  it('requests bounded Range previews, handles empty 416 and 206 truncation, memoizes parsing, and sorts empty CSV cells last on desc', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const mdArt = makeArtifact('art-md', 'docs/notes.md', 'Notes', 'markdown', 1)
    const emptyMdArt = makeArtifact('art-empty', 'docs/empty.md', 'Empty', 'markdown', 2)
    const csvArt = makeArtifact('art-csv', 'data/gaps.csv', 'Gaps CSV', 'data', 3)
    const truncatedCsvArt = makeArtifact('art-big-csv', 'data/big.csv', 'Big CSV', 'data', 4)

    const seenRanges: string[] = []
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const headers = new Headers(init?.headers)
      const rangeHeader = headers.get('range') ?? ''
      seenRanges.push(rangeHeader)
      const urlStr = requestUrl(input)
      if (urlStr.includes('artifactId=art-md')) {
        return new Response('# Hello', { status: 206, headers: { 'Content-Range': 'bytes 0-6/7' } })
      }
      if (urlStr.includes('artifactId=art-empty')) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': 'bytes */0' },
        })
      }
      if (urlStr.includes('artifactId=art-csv')) {
        return new Response('Name,Rank\nAlpha,2\nEmpty,\nBeta,10', { status: 200 })
      }
      if (urlStr.includes('artifactId=art-big-csv')) {
        return new Response('Col\nVal1\nVal2\npartial', {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-524287/1048576' },
        })
      }
      return new Response(null, { status: 404 })
    })

    const renderMarkdownSpy = vi.fn((text: string) => (
      <section aria-label="Custom markdown">{text}</section>
    ))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    })

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 4,
            artifacts: [csvArt, emptyMdArt, mdArt, truncatedCsvArt],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
        documentRenderers={{ renderMarkdown: renderMarkdownSpy }}
      />,
    )

    expect(await screen.findByText(/Showing 2 of 2 rows/)).toBeInTheDocument()
    expect(screen.getByText(/File is large/)).toBeInTheDocument()
    expect(seenRanges.some((r) => r === 'bytes=0-524287')).toBe(true)

    await selectBoardStageItem(user, 'art-md')
    expect(await screen.findByRole('region', { name: 'Custom markdown' })).toHaveTextContent(
      '# Hello',
    )
    expect(renderMarkdownSpy).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(renderMarkdownSpy).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Source' }))
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    expect(renderMarkdownSpy).toHaveBeenCalledTimes(1)

    await selectBoardStageItem(user, 'art-empty')
    expect(await screen.findByRole('region', { name: 'Custom markdown' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()

    await selectBoardStageItem(user, 'art-csv')
    const table = await screen.findByRole('table', { name: 'data/gaps.csv' })
    const rankSortBtn = within(table).getByRole('button', { name: 'Sort by Rank' })
    await user.click(rankSortBtn)
    const ascNames = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]!.textContent)
    expect(ascNames).toEqual(['Alpha', 'Beta', 'Empty'])

    await user.click(rankSortBtn)
    const descNames = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]!.textContent)
    expect(descNames).toEqual(['Beta', 'Alpha', 'Empty'])

    const csvCss = readSrcFile('src/client/features/stage/viewers/StageCsvTable.module.css')
    expect(csvCss).toContain('content-visibility: auto')
    expect(csvCss).toContain('font-variant-numeric: tabular-nums')
    expect(csvCss).not.toMatch(/\.summary\s*\{[^}]*white-space:\s*nowrap/u)
  })

  it('re-attaches image wheel zoom after error+Retry, preserves background audio on sibling retry, fixes Round-2 overview state, and dedupes normalized reel paths', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const imgArt = makeArtifact('art-img-retry', 'img/shot.png', 'Shot', 'image', 1)
    const audioA = makeArtifact('art-audio-a', 'audio/a.mp3', 'Audio A', 'audio', 2)
    const audioB = makeArtifact('art-audio-b', 'audio/b.mp3', 'Audio B', 'audio', 3)
    const reelDup = makeArtifact('art-reel-dup', 'screens/home.png', 'Home Shot', 'image', 4)

    let failImgHead = true
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input)
      if (url.includes('artifactId=art-img-retry')) {
        return new Response(null, { status: failImgHead ? 404 : 200 })
      }
      return new Response(null, { status: 200 })
    })

    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'api',
        text: '@coordinator [done] Completed round 1.',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 2,
        agent: 'web',
        text: '@coordinator [done] Completed round 1.',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]
    const round2Members: readonly SwarmMemberView[] = [
      {
        ...base.snapshot.members[0]!,
        name: 'coordinator',
        role: 'coordinator',
        state: 'waiting',
        finished: false,
        paused: false,
        killed: false,
      },
      {
        ...base.snapshot.members[1]!,
        name: 'api',
        role: 'worker',
        state: 'working',
        finished: false,
        paused: false,
        killed: false,
      },
      {
        ...base.snapshot.members[2]!,
        name: 'web',
        role: 'worker',
        state: 'waiting',
        finished: false,
        paused: true,
        killed: false,
      },
    ]

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, finished: false, members: round2Members },
          messages,
          overview: { status: 'empty' },
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 4,
            artifacts: [imgArt, audioA, audioB, reelDup],
          },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const wsRegion = screen.getByRole('region', { name: 'Workstreams' })
    expect(within(wsRegion).getByText('@api').closest('article')).toHaveTextContent('active')
    expect(within(wsRegion).getByText('@web').closest('article')).toHaveTextContent('blocked')

    await user.click(screen.getByRole('tab', { name: /Stage/ }))
    await selectBoardStageItem(user, 'art-img-retry')
    fireEvent.error(screen.getByRole('img', { name: 'Shot' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Artifact file not found')
    failImgHead = false
    await user.click(screen.getByRole('button', { name: 'Retry' }))

    const surface = await screen.findByRole('region', { name: 'Zoomable artifact image' })
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 300,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    })
    fireEvent.wheel(surface, { deltaY: -120, clientX: 200, clientY: 150 })
    expect(screen.getByRole('button', { name: /Reset view$/ })).not.toHaveTextContent('100%')

    await selectBoardStageItem(user, 'art-audio-a')
    const elAudioA = document.querySelector<HTMLAudioElement>(
      'audio[data-artifact-id="art-audio-a"]',
    )!
    const initialSrcA = elAudioA.getAttribute('src')
    fireEvent.play(elAudioA)

    await selectBoardStageItem(user, 'art-audio-b')
    const activeAudioB = document.querySelector<HTMLAudioElement>(
      'audio[data-artifact-id="art-audio-b"]',
    )!
    const bgAudioA = document.querySelector<HTMLAudioElement>(
      'audio[data-artifact-id="art-audio-a"]',
    )!
    fireEvent.error(activeAudioB)
    await user.click(screen.getByRole('button', { name: 'Retry' }))

    const retriedAudioB = document.querySelector<HTMLAudioElement>(
      'audio[data-artifact-id="art-audio-b"]',
    )!
    expect(retriedAudioB.getAttribute('src')).toContain('&r=1')
    expect(bgAudioA.getAttribute('src')).toBe(initialSrcA)

    cleanup()

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages,
          overview: {
            ...base.overview!,
            reel: {
              frames: [
                { path: './screens/home.png', seq: 1, caption: 'Dup slash' },
                { path: 'screens\\home.png', seq: 1, caption: 'Dup backslash' },
                { path: 'screens/other.png', seq: 2, caption: 'Unique frame' },
              ],
            },
          },
          stage: {
            swarmId: base.snapshot.swarmId,
            head: 2,
            artifacts: [{ ...reelDup, explicit: true, revision: 2 }],
          },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    const reelRegion = screen.getByRole('region', { name: 'Reel' })
    expect(within(reelRegion).queryByText('Dup slash')).toBeNull()
    expect(within(reelRegion).queryByText('Dup backslash')).toBeNull()
    expect(within(reelRegion).queryByText('Unique frame')).toBeNull()
    expect(within(reelRegion).getByText('Home Shot')).toBeInTheDocument()
    const revBadge = within(reelRegion).getByText('r2')
    expect(revBadge.className).toContain('tabular')
  })

  it('clamps PiP to ResizeObserver bounds, snapshots bounds at pointerdown, cancels on lostpointercapture, handles iframe Escape, compacts 260px header, and restores focus', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    prefsStore.setStagePipGeometry({ width: 720, height: 640, offsetX: -500, offsetY: 400 })
    const activeSnapshot = {
      ...SWARM_SCENARIO_FIXTURES.stall.snapshot,
      finished: false,
      members: SWARM_SCENARIO_FIXTURES.stall.snapshot.members.map((m) =>
        m.role === 'worker' ? { ...m, state: 'working' as const, finished: false } : m,
      ),
    }
    const htmlArt = makeArtifact('art-pip-html', 'web/app.html', 'PiP HTML', 'html', 1)
    prefsStore.updateStageRuntime(activeSnapshot.swarmId, (cur) => ({ ...cur, open: true }))
    const syncState = createStaticBoardSyncState({
      snapshot: activeSnapshot,
      messages: SWARM_SCENARIO_FIXTURES.stall.messages,
      stage: { swarmId: activeSnapshot.swarmId, head: 1, artifacts: [htmlArt] },
    })

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response('<html><head></head><body>Hi</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    })

    let hostWidth = 680
    let hostHeight = 420
    const callbacks: Array<() => void> = []
    const originalRO = globalThis.ResizeObserver
    globalThis.ResizeObserver = class MockRO {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(() => cb([], this as unknown as ResizeObserver))
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    let rectCalls = 0
    try {
      const { container } = render(
        <div>
          <div
            ref={(el) => {
              if (el !== null) {
                Object.defineProperty(el, 'getBoundingClientRect', {
                  configurable: true,
                  value: () => {
                    rectCalls += 1
                    return {
                      width: hostWidth,
                      height: hostHeight,
                      top: 0,
                      left: 0,
                      right: hostWidth,
                      bottom: hostHeight,
                    }
                  },
                })
              }
            }}
          >
            <SwarmStagePipWindow
              syncState={syncState}
              prefsStore={prefsStore}
              t={createClientTranslator('en')}
              fetchImpl={fetchMock}
            />
          </div>
          <button type="button" data-stage-pip-trigger="status">
            External PiP Trigger
          </button>
        </div>,
      )

      const pipWindow = await screen.findByRole('region', { name: 'PiP' })
      expect(pipWindow).toHaveAttribute('data-stage-host', 'pip')
      expect(pipWindow.style.getPropertyValue('--pip-w')).toBe('656px')
      expect(pipWindow.style.getPropertyValue('--pip-h')).toBe('396px')
      expect(pipWindow.style.getPropertyValue('--pip-x')).toBe('0px')
      expect(pipWindow.style.getPropertyValue('--pip-y')).toBe('0px')

      const gripGlyph = within(pipWindow).getByText('⠿')
      const header = gripGlyph.closest('div')!
      expect(gripGlyph).toHaveAttribute('aria-hidden', 'true')
      const resizeGrips = within(pipWindow).getAllByTitle('Resize PiP')
      expect(resizeGrips).toHaveLength(2)
      expect(resizeGrips[0]).toHaveAttribute('aria-hidden', 'true')
      expect(resizeGrips[1]).toHaveAttribute('aria-hidden', 'true')

      const rectCallsBeforeDrag = rectCalls
      fireEvent.pointerDown(header, { pointerId: 9, button: 0, clientX: 300, clientY: 100 })
      const rectCallsAfterDown = rectCalls
      expect(rectCallsAfterDown).toBeGreaterThanOrEqual(rectCallsBeforeDrag)

      fireEvent.pointerMove(header, { pointerId: 9, clientX: 250, clientY: 120 })
      fireEvent.pointerMove(header, { pointerId: 9, clientX: 220, clientY: 130 })
      expect(rectCalls).toBe(rectCallsAfterDown)
      expect(pipWindow.dataset['manipulating']).toBe('true')

      fireEvent(header, new PointerEvent('lostpointercapture', { pointerId: 9, bubbles: true }))
      expect(pipWindow.dataset['manipulating']).toBeUndefined()
      expect(pipWindow.style.getPropertyValue('--pip-x')).toBe('0px')

      await user.click(within(pipWindow).getByRole('button', { name: 'Maximize PiP' }))
      expect(pipWindow).toHaveAttribute('data-maximized', 'true')
      const iframe = await findStageIframe('PiP HTML')
      const childWin = { postMessage: vi.fn() }
      Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: childWin })
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: childWin as unknown as Window,
            data: { type: 'swarm-stage-escape' },
          }),
        )
      })
      expect(pipWindow).not.toHaveAttribute('data-maximized')

      act(() => {
        prefsStore.setStagePipGeometry({ width: 260, height: 280, offsetX: 0, offsetY: 0 })
      })
      expect(pipWindow).toHaveAttribute('data-narrow-pip', 'true')
      expect(within(pipWindow).queryByRole('button', { name: 'Zoom out PiP' })).toBeNull()
      expect(within(pipWindow).queryByRole('button', { name: 'Zoom in PiP' })).toBeNull()
      expect(within(pipWindow).getByRole('button', { name: 'Minimize PiP' })).toBeVisible()
      expect(within(pipWindow).getByRole('button', { name: 'Close PiP' })).toBeVisible()

      await expectNoA11yViolations(container)

      await user.click(within(pipWindow).getByRole('button', { name: 'Minimize PiP' }))
      const expandChipBtn = screen.getByRole('button', { name: 'Restore PiP size' })
      expect(document.activeElement).toBe(expandChipBtn)
      await user.click(expandChipBtn)
      const restoredWindow = screen.getByRole('region', { name: 'PiP' })
      expect(restoredWindow).toHaveAttribute('data-stage-host', 'pip')
      expect(restoredWindow).toContainElement(document.activeElement as HTMLElement)
      await user.click(within(restoredWindow).getByRole('button', { name: 'Close PiP' }))
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'External PiP Trigger' }),
      )
    } finally {
      globalThis.ResizeObserver = originalRO
      prefsStore.dispose()
    }
  })

  it('hardens StageTabBar ARIA menu/focus/scroll buttons, WCAG 2.5.3 Fill suggestion label, copy live regions, CSS tokens, and useClipboardCopy unmount cleanup', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const artifacts: StageArtifactView[] = Array.from({ length: 6 }, (_, i) =>
      makeArtifact(
        `art-tab-${String(i + 1)}`,
        `files/file-${String(i + 1)}.md`,
        `Long Artifact Tab Title ${String(i + 1)}`,
        'markdown',
        i + 1,
      ),
    )
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response('Plain doc body', { status: 200 }),
    )

    let resolveWrite!: () => void
    const writeTextSpy = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveWrite = res
        }),
    )
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    })

    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.updateStageRuntime(base.snapshot.swarmId, (cur) => ({ ...cur, open: true }))
    const { container, rerender, unmount } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 6, artifacts },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    await selectBoardStageItem(user, 'art-tab-2')

    const updatedArtifacts = artifacts.map((art, index) =>
      index === 0 ? { ...art, revision: art.revision + 1 } : art,
    )
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 7, artifacts: updatedArtifacts },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const unreadRow = await findBoardStageItem(user, 'art-tab-1')
    expect(unreadRow).toHaveTextContent('unread')
    await expectNoA11yViolations(container)

    const copyBtn = screen.getByRole('button', { name: 'Copy path' })
    await user.click(copyBtn)
    unmount()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => {
      resolveWrite()
    })
    expect(errorSpy).not.toHaveBeenCalled()

    const pipRender = render(
      <SwarmStagePipWindow
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 7, artifacts: updatedArtifacts },
        })}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )
    const trigger = pipRender.getByRole('button', { name: 'Quick switch staged artifact' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    await user.click(trigger)
    const menu = pipRender.getByRole('dialog', { name: 'Quick switch staged artifact' })
    expect(menu.id).toBe(trigger.getAttribute('aria-controls'))
    expect(getArtifactButtons(menu)).toHaveLength(6)
    await expectNoA11yViolations(pipRender.container)

    await user.keyboard('{Escape}')
    expect(pipRender.queryByRole('dialog', { name: 'Quick switch staged artifact' })).toBeNull()
    expect(document.activeElement).toBe(trigger)

    await user.click(trigger)
    await user.click(
      getArtifactButtons(
        pipRender.getByRole('dialog', { name: 'Quick switch staged artifact' }),
      )[0]!,
    )
    expect(pipRender.queryByRole('dialog', { name: 'Quick switch staged artifact' })).toBeNull()
    expect(document.activeElement).toBe(trigger)

    const tablist = pipRender.getByRole('tablist', { name: 'Staged artifacts' })
    let scrollLeft = 0
    Object.defineProperties(tablist, {
      clientWidth: { configurable: true, value: 200 },
      scrollWidth: { configurable: true, value: 500 },
      scrollLeft: {
        configurable: true,
        get: () => scrollLeft,
        set: (val: number) => {
          scrollLeft = Math.max(0, Math.min(300, val))
        },
      },
    })
    fireEvent(tablist, new Event('scroll'))
    const nextBtn = pipRender.getByRole('button', { name: 'Scroll tabs right' })
    act(() => {
      nextBtn.focus()
    })
    scrollLeft = 300
    fireEvent(tablist, new Event('scroll'))
    expect(pipRender.getByRole('button', { name: 'Scroll tabs right' })).toBeDisabled()
    act(() => {
      trigger.focus()
    })
    expect(pipRender.queryByRole('button', { name: 'Scroll tabs right' })).toBeNull()
    pipRender.unmount()
    prefsStore.dispose()

    const fillSnap = {
      ...base.snapshot,
      finished: false,
      prompt_suggestion: { text: 'Review staged patch', seq: 5 },
    }
    const enT = createClientTranslator('en')
    render(<SwarmPromptFillButton snapshot={fillSnap} canAccept onFill={vi.fn()} t={enT} />)
    const fillBtn = screen.getByRole('button', { name: /^Fill suggestion:/ })
    expect(en['input.placeholder.fillActionLabel']).toBe('Fill suggestion: ')
    expect(fillBtn).toHaveAccessibleName('Fill suggestion: Review staged patch')
    expect(fillBtn.getAttribute('aria-label')).toContain(en['input.placeholder.fillAction'])

    const imgCss = readSrcFile('src/client/features/stage/viewers/StageImageViewport.module.css')
    expect(imgCss).not.toContain('--swarm-radius-full')
    expect(imgCss).toContain('999px')
    expect(imgCss).toContain('var(--swarm-image-outline)')
    const tokensCssText = readSrcFile('src/client/components/tokens.module.css')
    expect(tokensCssText).toContain(
      '--swarm-image-outline: light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.1))',
    )

    const metaCss = readSrcFile('src/client/features/stage/chrome/StageMetaBar.module.css')
    expect(metaCss).toMatch(/\.compactBtn\s*\{[^}]*min-height:\s*24px/u)
    expect(metaCss).toMatch(/\.compactBtn\s*\{[^}]*min-width:\s*24px/u)

    const tabCss = readSrcFile('src/client/features/stage/chrome/StageTabBar.module.css')
    expect(tabCss).toMatch(/\.tabScrollBtn\s*\{[^}]*width:\s*24px/u)
    expect(tabCss).toContain('prefers-reduced-motion: reduce')

    const statusCss = readSrcFile('src/client/features/session/SwarmStatusBar.module.css')
    expect(statusCss).toMatch(/\.workerButton[^{]*\{[^}]*min-height:\s*24px/u)

    const statusBar = render(
      <SwarmStatusBar
        snapshot={{
          ...base.snapshot,
          finished: false,
          members: base.snapshot.members.map((m) =>
            m.role === 'worker' ? { ...m, state: 'working', dsh_session_id: 's-w' } : m,
          ),
        }}
        t={enT}
        onOpenBoard={vi.fn()}
        onOpenWorkerChat={vi.fn()}
      />,
    )
    await expectNoA11yViolations(statusBar.container)
  })

  it('clears playingArtifactId when StageMediaSlot unmounts during active playback', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const swarmId = base.snapshot.swarmId
    const audioArt = makeArtifact('art-unmount-audio', 'demo.mp3', 'Demo Audio', 'audio', 4, 1)
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    const syncState = createStaticBoardSyncState({
      snapshot: base.snapshot,
      messages: base.messages,
      stage: { swarmId, head: 4, artifacts: [audioArt] },
    })
    const { unmount } = render(
      <SwarmBoardTab
        syncState={syncState}
        t={createClientTranslator('en')}
        prefsStore={prefsStore}
      />,
    )

    await user.click(screen.getByRole('tab', { name: /Stage/ }))
    const audioEl = await waitFor(() => {
      const el = document.querySelector<HTMLAudioElement>('audio[aria-label="Demo Audio"]')
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.play(audioEl)
    await waitFor(() => {
      expect(prefsStore.getStageRuntime(swarmId).playingArtifactId).toBe(audioArt.id)
    })

    unmount()
    expect(prefsStore.getStageRuntime(swarmId).playingArtifactId).toBeNull()
  })

  it('bridges relative Request and cloned Request objects inside sandboxed srcdoc despite base-resolved URLs', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const gltfArt = makeArtifact('art-gltf-req', 'models/cube.gltf', 'Cube GLTF', 'model3d', 1)
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response('{"asset":{"version":"2.0"}}', { status: 200 }),
    )

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 1, artifacts: [gltfArt] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const frame = await findStageIframe('Cube GLTF')
    const srcDoc = frame.getAttribute('srcdoc') ?? ''
    const match = /<script>(\(\(\)=>\{[\s\S]*?swarm-stage-fetch[\s\S]*?)<\/script>/.exec(srcDoc)
    expect(match?.[1]).toBeDefined()

    const listeners = new Map<string, (ev: unknown) => void>()
    const nativeFetch = vi.fn(async (input: unknown) => ({ ok: true, bypassed: input }))
    const parentTarget = { postMessage: vi.fn() }

    class BaseResolvedRequest {
      readonly url: string
      readonly method: string
      constructor(input: string | BaseResolvedRequest, init?: { readonly method?: string }) {
        const raw = typeof input === 'string' ? input : input.url
        this.url = new URL(raw, 'dsh-app://app/').href
        this.method = init?.method ?? (typeof input === 'string' ? 'GET' : input.method)
      }
    }

    const sandbox: Record<string, unknown> = {
      Request: BaseResolvedRequest,
      Response,
      URL,
      WeakMap,
      Map,
      Promise,
      Proxy,
      Reflect,
      TypeError,
      setTimeout,
      clearTimeout,
      parent: parentTarget,
      addEventListener: (eventName: string, fn: (ev: unknown) => void) => {
        listeners.set(eventName, fn)
      },
      fetch: nativeFetch,
    }
    sandbox['window'] = sandbox
    runInNewContext(match![1]!, sandbox)

    const patchedFetch = sandbox['fetch'] as (input: unknown) => Promise<unknown>
    const PatchedRequest = sandbox['Request'] as new (
      input: string | BaseResolvedRequest,
      init?: { readonly method?: string },
    ) => BaseResolvedRequest

    const firstReq = new PatchedRequest('cube.bin')
    expect(firstReq instanceof BaseResolvedRequest).toBe(true)
    expect(firstReq.url).toBe('dsh-app://app/cube.bin')

    const pendingFirst = patchedFetch(firstReq)
    expect(parentTarget.postMessage).toHaveBeenCalledWith(
      { type: 'swarm-stage-fetch', id: 1, asset: 'cube.bin', method: 'GET' },
      '*',
    )
    const msgHandler = listeners.get('message')!
    msgHandler({
      source: parentTarget,
      data: {
        type: 'swarm-stage-fetch-result',
        id: 1,
        status: 200,
        statusText: 'OK',
        contentType: 'application/octet-stream',
        buffer: new Uint8Array([1, 2, 3]).buffer,
      },
    })
    const res1 = (await pendingFirst) as Response
    expect(res1.status).toBe(200)
    expect(nativeFetch).not.toHaveBeenCalled()

    const clonedReq = new PatchedRequest(new PatchedRequest('textures/albedo.png'), {
      method: 'HEAD',
    })
    const pendingSecond = patchedFetch(clonedReq)
    expect(parentTarget.postMessage).toHaveBeenCalledWith(
      { type: 'swarm-stage-fetch', id: 2, asset: 'textures/albedo.png', method: 'HEAD' },
      '*',
    )
    msgHandler({
      source: parentTarget,
      data: {
        type: 'swarm-stage-fetch-result',
        id: 2,
        status: 204,
        statusText: 'No Content',
        contentType: '',
        buffer: new ArrayBuffer(0),
      },
    })
    await pendingSecond
    expect(nativeFetch).not.toHaveBeenCalled()

    await patchedFetch(new PatchedRequest('/api/secret'))
    await patchedFetch(new PatchedRequest('https://cdn.example.com/lib.js'))
    expect(nativeFetch).toHaveBeenCalledTimes(2)
    expect(parentTarget.postMessage).toHaveBeenCalledTimes(2)
  })

  it('bounds HTML sibling asset fetches to concurrency 3 while inlining all 24 capped assets', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const imgTags = Array.from(
      { length: 26 },
      (_, idx) => `<img src="assets/item-${String(idx)}.png" alt="item-${String(idx)}">`,
    ).join('')
    const htmlArt = makeArtifact('art-pool', 'pages/pool.html', 'Pool Page', 'html', 1)

    let inFlight = 0
    let maxInFlight = 0
    const requestedAssets: string[] = []

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const parsed = new URL(requestUrl(input), 'http://localhost')
      const asset = parsed.searchParams.get('asset')
      if (asset === null) {
        return new Response(`<html><head></head><body>${imgTags}</body></html>`, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      }
      requestedAssets.push(asset)
      inFlight += 1
      if (inFlight > maxInFlight) maxInFlight = inFlight
      await new Promise<void>((resolvePromise) => {
        setTimeout(resolvePromise, 5)
      })
      inFlight -= 1
      return new Response(Uint8Array.from([137, 80, 78, 71]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      })
    })

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          stage: { swarmId: base.snapshot.swarmId, head: 1, artifacts: [htmlArt] },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const frame = await findStageIframe('Pool Page')
    const srcdoc = frame.getAttribute('srcdoc') ?? ''
    expect(requestedAssets).toHaveLength(24)
    expect(maxInFlight).toBe(3)
    expect(srcdoc.match(/data:image\/png;base64,/g)).toHaveLength(24)
    expect(srcdoc).toContain('assets/item-24.png')
    expect(srcdoc).not.toContain('assets/item-0.png')
  })
})
