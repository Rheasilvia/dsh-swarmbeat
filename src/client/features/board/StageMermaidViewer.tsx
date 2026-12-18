import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { StageArtifactView } from '@shared'
import { CanvasZoomControls } from '@client/components/CanvasZoomControls'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { CanvasZoomControlsState } from '@client/domain/canvas-viewport'
import type { SwarmLocaleKey } from '@client/domain/locales'
import frameCss from './StageHtmlSandboxFrame.module.css'
import css from './StageMermaidViewer.module.css'
import {
  buildVersionedStageUrl,
  resolveStageHttpErrorStatus,
  runStageFetch,
  StageCopyButton,
  StageDownloadLink,
  StageLoadingNotice,
  StageStatusNotice,
} from './StageNotice.tsx'
import {
  buildMermaidViewerSrcDoc,
  detectHostColorTheme,
  hasStageMessageType,
} from './stage-content-url.ts'

export interface StageMermaidViewerProps {
  readonly swarmId: string
  readonly artifact: StageArtifactView
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly refreshNonce?: number | undefined
}

type MermaidLoadState =
  | { readonly status: 'loading'; readonly key: string }
  | { readonly status: 'released'; readonly key: string }
  | { readonly status: 'missing'; readonly key: string }
  | { readonly status: 'error'; readonly key: string }
  | {
      readonly status: 'ready'
      readonly key: string
      readonly srcDoc: string
      readonly source: string
    }

function resolveSvgExportName(target: string): string {
  const clean = target.trim().replaceAll('\\', '/')
  const base = clean.slice(clean.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  return `${stem || 'diagram'}.svg`
}

export function StageMermaidViewer({
  swarmId,
  artifact,
  t,
  fetchImpl = globalThis.fetch,
  refreshNonce = 0,
}: StageMermaidViewerProps) {
  const [retryNonce, setRetryNonce] = useState(0)
  const effectiveNonce = retryNonce + refreshNonce
  const artifactId = artifact.id
  const artifactRevision = artifact.revision
  const artifactTarget = artifact.target
  const artifactKey = `${swarmId}:${artifactId}:${String(artifactRevision)}:${String(effectiveNonce)}`
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const sourceRef = useRef<{ readonly key: string; readonly source: string } | null>(null)
  const [hostTheme, setHostTheme] = useState<'light' | 'dark'>(detectHostColorTheme)
  const hostThemeRef = useRef(hostTheme)
  useLayoutEffect(() => {
    hostThemeRef.current = hostTheme
  }, [hostTheme])

  const [state, setState] = useState<MermaidLoadState>({ status: 'loading', key: artifactKey })
  const [offlineKey, setOfflineKey] = useState<string | null>(null)
  const [parseErrorKey, setParseErrorKey] = useState<string | null>(null)
  const [sourceModeKey, setSourceModeKey] = useState<string | null>(null)
  const [renderedSvg, setRenderedSvg] = useState<{
    readonly key: string
    readonly svg: string
  } | null>(null)
  const [zoomState, setZoomState] = useState<{
    readonly key: string
    readonly value: number
    readonly transformed: boolean
  }>({
    key: artifactKey,
    value: 1,
    transformed: false,
  })

  const contentUrl = buildVersionedStageUrl(swarmId, artifactId, artifactRevision, effectiveNonce)

  useEffect(() => {
    const syncTheme = (): void => {
      const next = detectHostColorTheme()
      setHostTheme((prev) => (prev === next ? prev : next))
    }
    syncTheme()
    const observer =
      typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
        ? new MutationObserver(syncTheme)
        : null
    if (observer !== null && typeof document !== 'undefined') {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'class', 'style'],
      })
    }
    const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
    media?.addEventListener('change', syncTheme)
    return () => {
      observer?.disconnect()
      media?.removeEventListener('change', syncTheme)
    }
  }, [])

  useEffect(() => {
    if (state.status !== 'ready' || state.key !== artifactKey) return
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'swarm-stage-mermaid-theme', theme: hostTheme },
      '*',
    )
  }, [artifactKey, hostTheme, state.key, state.status])

  useEffect(() => {
    const controller = new AbortController()
    void runStageFetch(
      fetchImpl,
      contentUrl,
      controller.signal,
      (status) => setState({ status, key: artifactKey }),
      async (resp) => {
        if (!resp.ok) {
          setState({ status: resolveStageHttpErrorStatus(resp.status), key: artifactKey })
          return
        }
        const source = await resp.text()
        if (!controller.signal.aborted) {
          sourceRef.current = { key: artifactKey, source }
          setState({
            status: 'ready',
            key: artifactKey,
            srcDoc: buildMermaidViewerSrcDoc({ theme: hostThemeRef.current }),
            source,
          })
        }
      },
    )
    return () => controller.abort()
  }, [artifactKey, contentUrl, fetchImpl])

  useLayoutEffect(() => {
    const handleMessage = (event: MessageEvent<unknown>): void => {
      const frameWindow = iframeRef.current?.contentWindow
      if (frameWindow == null || event.source !== frameWindow) return
      if (hasStageMessageType(event.data, 'swarm-stage-mermaid-offline')) {
        setOfflineKey(artifactKey)
        return
      }
      if (hasStageMessageType(event.data, 'swarm-stage-mermaid-error')) {
        setParseErrorKey(artifactKey)
        return
      }
      if (hasStageMessageType(event.data, 'swarm-stage-mermaid-ready')) {
        const current = sourceRef.current
        if (current !== null && current.key === artifactKey) {
          frameWindow.postMessage({ type: 'swarm-stage-mermaid-data', source: current.source }, '*')
        }
        return
      }
      if (hasStageMessageType(event.data, 'swarm-stage-mermaid-rendered')) {
        const payload = event.data as { readonly svg?: unknown; readonly zoom?: unknown }
        if (typeof payload.svg === 'string') {
          setRenderedSvg({ key: artifactKey, svg: payload.svg })
        }
        if (typeof payload.zoom === 'number' && Number.isFinite(payload.zoom)) {
          setZoomState({
            key: artifactKey,
            value: payload.zoom,
            transformed: payload.zoom !== 1,
          })
        }
        return
      }
      if (hasStageMessageType(event.data, 'swarm-stage-mermaid-zoom')) {
        const payload = event.data as {
          readonly zoom?: unknown
          readonly transformed?: unknown
        }
        if (typeof payload.zoom === 'number' && Number.isFinite(payload.zoom)) {
          const transformed =
            typeof payload.transformed === 'boolean' ? payload.transformed : payload.zoom !== 1
          setZoomState({ key: artifactKey, value: payload.zoom, transformed })
        }
      }
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [artifactKey])

  const sendViewportAction = useCallback((action: 'in' | 'out' | 'reset'): void => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'swarm-stage-mermaid-viewport', action },
      '*',
    )
  }, [])

  const zoom = zoomState.key === artifactKey ? zoomState.value : 1
  const isTransformed = zoomState.key === artifactKey ? zoomState.transformed : false
  const zoomControls = useMemo<CanvasZoomControlsState>(
    () => ({
      zoom,
      isTransformed,
      zoomIn: () => sendViewportAction('in'),
      zoomOut: () => sendViewportAction('out'),
      reset: () => sendViewportAction('reset'),
    }),
    [isTransformed, sendViewportAction, zoom],
  )

  if (state.key !== artifactKey || state.status === 'loading') {
    return <StageLoadingNotice t={t} />
  }
  if (state.status === 'released' || state.status === 'missing' || state.status === 'error') {
    return (
      <StageStatusNotice
        kind={state.status}
        target={artifactTarget}
        t={t}
        onRetry={state.status === 'released' ? undefined : () => setRetryNonce((n) => n + 1)}
      />
    )
  }
  if (offlineKey === artifactKey || parseErrorKey === artifactKey) {
    return (
      <StageStatusNotice
        kind={parseErrorKey === artifactKey ? 'errorMermaid' : 'offlineMermaid'}
        target={artifactTarget}
        t={t}
        onRetry={() => setRetryNonce((n) => n + 1)}
      >
        <pre data-testid="swarm-stage-mermaid-fallback" className={frameCss['mermaidFallback']}>
          <code>{state.source}</code>
        </pre>
        <StageDownloadLink
          href={contentUrl}
          target={artifactTarget}
          t={t}
          className={frameCss['downloadLink']}
        />
      </StageStatusNotice>
    )
  }

  const isSource = sourceModeKey === artifactKey
  const currentSvg =
    renderedSvg !== null && renderedSvg.key === artifactKey ? renderedSvg.svg : null

  const exportSvg = (): void => {
    if (currentSvg === null || typeof URL.createObjectURL !== 'function') return
    const blob = new Blob([currentSvg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = resolveSvgExportName(artifactTarget)
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className={cx(primitives['col'], css['wrap'])}>
      <div data-testid="swarm-stage-mermaid-controls" className={css['toolbar']}>
        <div className={css['group']}>
          <button
            type="button"
            data-testid="swarm-stage-mermaid-mode-diagram"
            aria-pressed={!isSource}
            className={cx(primitives['focusRing'], css['btn'])}
            onClick={() => setSourceModeKey(null)}
          >
            {t('stage.diagram')}
          </button>
          <button
            type="button"
            data-testid="swarm-stage-mermaid-mode-source"
            aria-pressed={isSource}
            className={cx(primitives['focusRing'], css['btn'])}
            onClick={() => setSourceModeKey(artifactKey)}
          >
            {t('stage.source')}
          </button>
        </div>
        <div className={css['group']}>
          <StageCopyButton
            dataTestId="swarm-stage-mermaid-copy"
            idleKey="stage.copy"
            getText={() => state.source}
            t={t}
            className={cx(primitives['focusRing'], css['btn'])}
          />
          <button
            type="button"
            data-testid="swarm-stage-mermaid-export-svg"
            disabled={currentSvg === null}
            className={cx(primitives['focusRing'], css['btn'])}
            onClick={exportSvg}
          >
            {t('stage.exportSvg')}
          </button>
        </div>
      </div>
      {isSource ? (
        <pre data-testid="swarm-stage-mermaid-source" className={css['sourceBox']}>
          <code>{state.source}</code>
        </pre>
      ) : null}
      <div
        className={cx(
          primitives['col'],
          css['stageHost'],
          isSource ? css['hiddenFrame'] : undefined,
        )}
      >
        <iframe
          ref={iframeRef}
          key={artifactKey}
          title={artifact.title}
          srcDoc={state.srcDoc}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          hidden={isSource}
          data-testid="swarm-stage-iframe"
          className={css['frame']}
        />
        {!isSource ? <CanvasZoomControls controls={zoomControls} t={t} /> : null}
      </div>
    </div>
  )
}
